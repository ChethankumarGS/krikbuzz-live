import { Router } from 'express';
import { requireAdmin, requireAuth } from '../auth.js';
import { getBallsSince, getMatch, getRecentBalls, getState, listMatches, predictableOver } from '../matchService.js';
import { bowlOneBall } from '../simulator.js';

export const matchesRouter = Router();

matchesRouter.get('/', async (req, res, next) => {
  try {
    res.json({ matches: await listMatches() });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id', async (req, res, next) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const [recent, state] = await Promise.all([getRecentBalls(req.params.id, 12), getState(req.params.id)]);
    return res.json({
      match: { id: match.id, title: match.title, status: match.status },
      scoreboard: match.scoreboard,
      next_ball: state
        ? { innings: state.innings, over: state.over_no, ball: state.ball_in_over, predictable: predictableOver(state) }
        : null,
      recent_balls: recent,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/matches/:id/balls?since=<seq> -> every ball after seq, oldest first.
matchesRouter.get('/:id/balls', async (req, res, next) => {
  try {
    const since = Number(req.query.since || 0);
    if (Number.isNaN(since) || since < 0) return res.status(400).json({ error: 'since must be a number' });
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const balls = await getBallsSince(req.params.id, since);
    return res.json({ balls });
  } catch (err) {
    next(err);
  }
});

// POST /api/matches/:id/simulate - admin only. Bowls N balls on demand, which
// is how the demo match can be pushed forward without waiting for the timer.
matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const count = Math.min(Math.max(Number(req.body?.count || 1), 1), 50);
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const bowled = [];
    for (let i = 0; i < count; i += 1) {
      bowled.push(await bowlOneBall({ matchId: req.params.id }));
    }
    return res.status(201).json({ simulated: bowled.length, balls: bowled });
  } catch (err) {
    next(err);
  }
});
