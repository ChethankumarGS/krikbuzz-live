// Pure cricket maths. Everything here is a function of the ball rows alone, so
// the scoreboard can be rebuilt from the database at any time and unit tested
// without a server. See ARCHITECTURE.md ("Scoreboard").

export const BUCKETS = ['0-5', '6-10', '11+'];
export const OVERS_PER_INNINGS = 5;
// A demo "match" is two innings. Batting and bowling figures are per match, so
// they reset when a new match starts; without this the demo accumulates
// session totals that read like fake data (8,000-run batters).
export const INNINGS_PER_MATCH = 2;

export function matchCycle(innings) {
  return Math.ceil(innings / INNINGS_PER_MATCH);
}

// The over a fan can still predict: the one that has not started. While an over
// is in progress that is the following over; after the last over of an innings
// it is the first over of the next innings.
export function predictableOver(position) {
  if (position.ball_in_over === 1) return { innings: position.innings, over: position.over_no };
  if (position.over_no < OVERS_PER_INNINGS) return { innings: position.innings, over: position.over_no + 1 };
  return { innings: position.innings + 1, over: 1 };
}

// A prediction is a guess at how many runs the next over will produce.
export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function isValidBucket(bucket) {
  return BUCKETS.includes(bucket);
}

// 10 points for the exact bucket, 3 for a neighbouring one, 0 otherwise.
export function scorePrediction(predictedBucket, actualRuns) {
  const actual = bucketForRuns(actualRuns);
  const distance = Math.abs(BUCKETS.indexOf(predictedBucket) - BUCKETS.indexOf(actual));
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

// Wides and no-balls do not count towards the over.
export function isLegalBall(ball) {
  return ball.extra !== 'wd' && ball.extra !== 'nb';
}

export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function emptyScoreboard() {
  return {
    innings: 1,
    runs: 0,
    wickets: 0,
    legal_balls: 0,
    overs: '0.0',
    run_rate: 0,
    innings_list: [],
    batting: [],
    bowling: [],
    last_seq: 0,
  };
}

function upsert(list, name, initial) {
  let row = list.find((r) => r.name === name);
  if (!row) {
    row = { name, ...initial };
    list.push(row);
  }
  return row;
}

// One delivery folded into the scoreboard. This is the only place that mutates
// a scoreboard, so the incremental live path and a full rebuild cannot drift.
export function applyBall(scoreboard, ball) {
  let base = scoreboard;
  const cycle = matchCycle(ball.innings);
  const sameMatch = scoreboard.innings_list.some((i) => matchCycle(i.innings) === cycle);
  if (!sameMatch) {
    // First ball of a new match: start the figures again.
    base = { ...scoreboard, innings_list: [], batting: [], bowling: [] };
  }
  const sb = {
    ...base,
    innings_list: base.innings_list.map((i) => ({ ...i })),
    batting: base.batting.map((b) => ({ ...b })),
    bowling: base.bowling.map((b) => ({ ...b })),
  };

  let innings = sb.innings_list.find((i) => i.innings === ball.innings);
  if (!innings) {
    innings = { innings: ball.innings, runs: 0, wickets: 0, legal_balls: 0, overs: '0.0', run_rate: 0 };
    sb.innings_list.push(innings);
    sb.innings_list.sort((a, b) => a.innings - b.innings);
  }

  innings.runs += ball.runs;
  if (ball.is_wicket) innings.wickets += 1;
  if (isLegalBall(ball)) innings.legal_balls += 1;
  innings.overs = formatOvers(innings.legal_balls);
  innings.run_rate = runRate(innings.runs, innings.legal_balls);

  if (ball.batsman) {
    const bat = upsert(sb.batting, ball.batsman, { runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
    // Byes, leg byes and wides are team runs, not the batter's.
    const batRuns = ['b', 'lb', 'wd'].includes(ball.extra) ? 0 : ball.runs;
    bat.runs += batRuns;
    if (isLegalBall(ball)) bat.balls += 1;
    if (batRuns === 4) bat.fours += 1;
    if (batRuns === 6) bat.sixes += 1;
    if (ball.is_wicket) bat.out = true;
  }

  if (ball.bowler) {
    const bowl = upsert(sb.bowling, ball.bowler, { balls: 0, runs: 0, wickets: 0 });
    if (isLegalBall(ball)) bowl.balls += 1;
    bowl.runs += ball.runs;
    if (ball.is_wicket) bowl.wickets += 1;
  }

  sb.batting.sort((a, b) => b.runs - a.runs);
  sb.bowling.sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);

  sb.innings = innings.innings;
  sb.runs = innings.runs;
  sb.wickets = innings.wickets;
  sb.legal_balls = innings.legal_balls;
  sb.overs = innings.overs;
  sb.run_rate = innings.run_rate;
  sb.last_seq = ball.seq;
  return sb;
}

// Full rebuild from stored balls, in sequence order.
export function computeScoreboard(balls) {
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  return ordered.reduce((sb, ball) => applyBall(sb, ball), emptyScoreboard());
}

// Runs scored in one over, used to settle predictions when the over ends.
export function runsInOver(balls, innings, over) {
  return balls
    .filter((b) => b.innings === innings && b.over_no === over)
    .reduce((total, b) => total + b.runs, 0);
}
