import { Router } from 'express';
import { query } from '../db.js';
import { requireAuth } from '../auth.js';
import { moderate } from '../ai.js';
import { rateLimit } from '../rateLimit.js';

export const chatRouter = Router();

const LIMIT = 5;
const WINDOW_MS = 10 * 1000;
const MAX_LENGTH = 280;

chatRouter.get('/:id/chat', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 200);
    const { rows } = await query(
      'SELECT id, name, body, created_at FROM chat_messages WHERE match_id = $1 ORDER BY id DESC LIMIT $2',
      [req.params.id, limit],
    );
    res.json({ messages: rows.reverse().map((r) => ({ id: Number(r.id), name: r.name, text: r.body, created_at: r.created_at })) });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/:id/chat', requireAuth, async (req, res, next) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    if (text.length > MAX_LENGTH) return res.status(400).json({ error: `Keep it under ${MAX_LENGTH} characters` });

    // 5 messages per 10 seconds per fan per match.
    const limit = rateLimit({ key: `chat:${req.params.id}:${req.user.id}`, limit: LIMIT, windowMs: WINDOW_MS });
    if (!limit.allowed) {
      return res.status(429).json({ error: 'Slow down: 5 messages per 10 seconds', retry_after_ms: limit.retryAfterMs });
    }

    // Local list first (instant), then the model for anything subtler.
    const verdict = await moderate(text);
    if (!verdict.allowed) {
      return res.status(422).json({ error: 'Message blocked by moderation', reason: verdict.reason });
    }

    const { rows } = await query(
      `INSERT INTO chat_messages (match_id, user_id, name, body) VALUES ($1, $2, $3, $4)
       RETURNING id, name, body, created_at`,
      [req.params.id, req.user.id, req.user.name, text],
    );
    const message = { id: Number(rows[0].id), name: rows[0].name, text: rows[0].body, created_at: rows[0].created_at };
    req.app.get('hub')?.broadcastChat(req.params.id, message);
    return res.status(201).json({ message });
  } catch (err) {
    return next(err);
  }
});
