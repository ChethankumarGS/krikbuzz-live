import { EventEmitter } from 'node:events';
import { query, pool } from './db.js';
import { applyBall, emptyScoreboard, isLegalBall, scorePrediction } from './scoring.js';
import { templateCommentary } from './ai.js';

// Anything that changes a match emits here; the WebSocket hub and the AI
// commentary worker listen. Keeping it an emitter means the simulator, the
// REST API and the socket hub do not import each other.
export const matchEvents = new EventEmitter();

export const DEMO_MATCH_ID = 'demo';
export const OVERS_PER_INNINGS = 5;

const stateCache = new Map();
const matchLocks = new Map();

// Serialise every write for one match. Two balls can never take the same seq.
function withMatchLock(matchId, fn) {
  const previous = matchLocks.get(matchId) || Promise.resolve();
  const run = previous.then(fn, fn);
  matchLocks.set(matchId, run.then(() => {}, () => {}));
  return run;
}

export async function ensureMatch(id, title) {
  await query(
    `INSERT INTO matches (id, title, status) VALUES ($1, $2, 'live') ON CONFLICT (id) DO NOTHING`,
    [id, title],
  );
  await query(
    `INSERT INTO match_state (match_id, scoreboard) VALUES ($1, $2) ON CONFLICT (match_id) DO NOTHING`,
    [id, JSON.stringify(emptyScoreboard())],
  );
}

export async function getState(matchId) {
  if (stateCache.has(matchId)) return stateCache.get(matchId);
  const { rows } = await query('SELECT * FROM match_state WHERE match_id = $1', [matchId]);
  if (!rows.length) return null;
  const row = rows[0];
  const state = {
    innings: row.innings,
    over_no: row.over_no,
    ball_in_over: row.ball_in_over,
    nextSeq: Number(row.next_seq),
    scoreboard: row.scoreboard,
  };
  stateCache.set(matchId, state);
  return state;
}

// The over a fan can still predict: the one about to start. While an over is
// in progress the next one is open; after the last over of an innings the next
// innings' first over is open.
export function predictableOver(position) {
  if (position.ball_in_over === 1) return { innings: position.innings, over: position.over_no };
  if (position.over_no < OVERS_PER_INNINGS) return { innings: position.innings, over: position.over_no + 1 };
  return { innings: position.innings + 1, over: 1 };
}

export async function getScoreboard(matchId) {
  const state = await getState(matchId);
  return state ? state.scoreboard : null;
}

// The next position of the ball about to be bowled, from the last one.
function nextPosition(position, legal) {
  if (!legal) return { ...position }; // a wide or no-ball is re-bowled
  if (position.ball_in_over < 6) return { ...position, ball_in_over: position.ball_in_over + 1 };
  if (position.over_no < OVERS_PER_INNINGS) {
    return { innings: position.innings, over_no: position.over_no + 1, ball_in_over: 1 };
  }
  // Innings over. The demo never stops: the next innings simply continues, so
  // the live link is always mid-match.
  return { innings: position.innings + 1, over_no: 1, ball_in_over: 1 };
}

export function addBall(matchId, input) {
  return withMatchLock(matchId, async () => {
    const state = await getState(matchId);
    if (!state) throw Object.assign(new Error('Match not found'), { status: 404 });

    const position = {
      innings: input.innings ?? state.innings,
      over_no: input.over_no ?? state.over_no,
      ball_in_over: input.ball_in_over ?? state.ball_in_over,
    };

    const ball = {
      match_id: matchId,
      seq: state.nextSeq,
      innings: position.innings,
      over_no: position.over_no,
      ball_in_over: position.ball_in_over,
      runs: input.runs,
      extra: input.extra || null,
      is_wicket: Boolean(input.is_wicket),
      batsman: input.batsman || null,
      bowler: input.bowler || null,
    };
    ball.commentary = templateCommentary(ball);

    const scoreboard = applyBall(state.scoreboard, ball);
    const next = nextPosition(position, isLegalBall(ball));
    const overCompleted = isLegalBall(ball) && position.ball_in_over === 6;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO balls (match_id, seq, innings, over_no, ball_in_over, runs, extra, is_wicket, batsman, bowler, commentary)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [matchId, ball.seq, ball.innings, ball.over_no, ball.ball_in_over, ball.runs, ball.extra, ball.is_wicket, ball.batsman, ball.bowler, ball.commentary],
      );
      await client.query(
        `UPDATE match_state
            SET innings = $2, over_no = $3, ball_in_over = $4, next_seq = $5, scoreboard = $6, updated_at = now()
          WHERE match_id = $1`,
        [matchId, next.innings, next.over_no, next.ball_in_over, state.nextSeq + 1, JSON.stringify(scoreboard)],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    state.innings = next.innings;
    state.over_no = next.over_no;
    state.ball_in_over = next.ball_in_over;
    state.nextSeq += 1;
    state.scoreboard = scoreboard;

    if (overCompleted) {
      await settleOver(matchId, ball.innings, ball.over_no);
    }

    const payload = {
      ...ball,
      scoreboard,
      next: { innings: next.innings, over: next.over_no, ball: next.ball_in_over, predictable: predictableOver(next) },
    };
    matchEvents.emit('ball', { matchId, ball: payload });
    return payload;
  });
}

// When an over ends, every prediction for it is scored: 10 exact bucket,
// 3 for a neighbouring one, 0 otherwise.
export async function settleOver(matchId, innings, over) {
  const runs = await query(
    'SELECT COALESCE(SUM(runs), 0)::int AS runs FROM balls WHERE match_id = $1 AND innings = $2 AND over_no = $3',
    [matchId, innings, over],
  );
  const total = runs.rows[0].runs;
  const pending = await query(
    `SELECT id, bucket FROM predictions
      WHERE match_id = $1 AND innings = $2 AND over_no = $3 AND points IS NULL`,
    [matchId, innings, over],
  );
  for (const row of pending.rows) {
    await query('UPDATE predictions SET points = $2 WHERE id = $1', [row.id, scorePrediction(row.bucket, total)]);
  }
  if (pending.rowCount) {
    matchEvents.emit('over_settled', { matchId, innings, over, runs: total, predictions: pending.rowCount });
  }
  return { runs: total, settled: pending.rowCount };
}

export async function getBallsSince(matchId, since, limit = 2000) {
  const { rows } = await query(
    `SELECT seq, innings, over_no, ball_in_over, runs, extra, is_wicket, batsman, bowler, commentary, created_at
       FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
    [matchId, since, limit],
  );
  // bigint comes back as a string from pg; the contract says seq is an integer.
  return rows.map((row) => ({ ...row, seq: Number(row.seq) }));
}

export async function getRecentBalls(matchId, count = 12) {
  const { rows } = await query(
    `SELECT seq, innings, over_no, ball_in_over, runs, extra, is_wicket, batsman, bowler, commentary
       FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2`,
    [matchId, count],
  );
  return rows.reverse().map((row) => ({ ...row, seq: Number(row.seq) }));
}

export async function listMatches() {
  const { rows } = await query(
    `SELECT m.id, m.title, m.status, s.scoreboard, s.innings, s.over_no, s.ball_in_over
       FROM matches m LEFT JOIN match_state s ON s.match_id = m.id ORDER BY m.created_at ASC`,
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    scoreboard: row.scoreboard,
    next_ball: { innings: row.innings, over: row.over_no, ball: row.ball_in_over },
  }));
}

export async function getMatch(matchId) {
  const { rows } = await query(
    `SELECT m.id, m.title, m.status, m.created_at, s.scoreboard
       FROM matches m LEFT JOIN match_state s ON s.match_id = m.id WHERE m.id = $1`,
    [matchId],
  );
  if (!rows.length) return null;
  return rows[0];
}

export async function leaderboard(matchId, limit = 20) {
  const { rows } = await query(
    `SELECT u.name, u.id,
            COALESCE(SUM(p.points), 0)::int AS points,
            COUNT(p.id)::int AS predictions,
            COUNT(p.points)::int AS settled
       FROM predictions p JOIN users u ON u.id = p.user_id
      WHERE p.match_id = $1
      GROUP BY u.id, u.name
      ORDER BY points DESC, settled DESC, u.name ASC
      LIMIT $2`,
    [matchId, limit],
  );
  return rows;
}

// Everything "Ask the match" is allowed to know. Built from the database only.
export async function matchFacts(matchId) {
  const match = await getMatch(matchId);
  if (!match) return null;
  const scoreboard = match.scoreboard;
  const [recent, leaders] = await Promise.all([getRecentBalls(matchId, 6), leaderboard(matchId, 5)]);
  return {
    match: { id: match.id, title: match.title, status: match.status },
    scoreboard: {
      innings: scoreboard.innings,
      runs: scoreboard.runs,
      wickets: scoreboard.wickets,
      overs: scoreboard.overs,
      run_rate: scoreboard.run_rate,
      innings_list: scoreboard.innings_list,
    },
    top_batters: scoreboard.batting.slice(0, 5),
    top_bowlers: scoreboard.bowling.slice(0, 5),
    last_balls: recent.map((b) => ({
      seq: b.seq,
      innings: b.innings,
      over_no: b.over_no,
      ball_in_over: b.ball_in_over,
      runs: b.runs,
      extra: b.extra,
      is_wicket: b.is_wicket,
      batsman: b.batsman,
      bowler: b.bowler,
    })),
    leaderboard: leaders,
  };
}
