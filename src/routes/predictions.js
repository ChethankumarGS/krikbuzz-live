import { Router } from 'express';
import { query } from '../db.js';
import { requireAuth } from '../auth.js';
import { isValidBucket } from '../scoring.js';
import { getState, leaderboard } from '../matchService.js';

export const predictionsRouter = Router();

// A prediction is for the runs bucket of one over. It is only accepted while
// that over has not started: the current over is already under way as soon as
// its first ball is bowled.
function overHasStarted(state, innings, over) {
  if (innings < state.innings) return true;
  if (innings > state.innings) return false;
  if (over < state.over_no) return true;
  if (over > state.over_no) return false;
  return state.ball_in_over > 1;
}

predictionsRouter.post('/:id/predictions', requireAuth, async (req, res, next) => {
  try {
    const { innings, over, bucket } = req.body || {};
    const matchId = req.params.id;
    if (!Number.isInteger(innings) || !Number.isInteger(over) || over < 1) {
      return res.status(400).json({ error: 'innings and over must be integers' });
    }
    if (!isValidBucket(bucket)) {
      return res.status(400).json({ error: 'bucket must be one of 0-5, 6-10, 11+' });
    }

    const state = await getState(matchId);
    if (!state) return res.status(404).json({ error: 'Match not found' });
    if (overHasStarted(state, innings, over)) {
      return res.status(409).json({ error: 'That over has started, predictions are locked' });
    }

    const inserted = await query(
      `INSERT INTO predictions (user_id, match_id, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, match_id, innings, over_no) DO NOTHING
       RETURNING id, innings, over_no, bucket, points, created_at`,
      [req.user.id, matchId, innings, over, bucket],
    );
    if (!inserted.rowCount) {
      return res.status(409).json({ error: 'You already predicted this over' });
    }
    return res.status(201).json({ prediction: inserted.rows[0] });
  } catch (err) {
    return next(err);
  }
});

predictionsRouter.get('/:id/predictions/mine', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT innings, over_no, bucket, points, created_at FROM predictions
        WHERE match_id = $1 AND user_id = $2 ORDER BY innings DESC, over_no DESC LIMIT 50`,
      [req.params.id, req.user.id],
    );
    res.json({ predictions: rows });
  } catch (err) {
    next(err);
  }
});

predictionsRouter.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const rows = await leaderboard(req.params.id, 20);
    res.json({
      leaderboard: rows.map((row, index) => ({
        rank: index + 1,
        name: row.name,
        points: row.points,
        predictions: row.predictions,
        settled: row.settled,
      })),
    });
  } catch (err) {
    next(err);
  }
});
