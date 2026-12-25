import { Router } from 'express';
import { askMatch } from '../ai.js';
import { matchFacts } from '../matchService.js';

export const askRouter = Router();

// "Ask the match": answers come from the stored scorecard. Common questions are
// answered without a model at all; open ones go to Gemini with the same facts
// and are rejected if they contain a number the facts do not have.
askRouter.post('/:id/ask', async (req, res, next) => {
  try {
    const question = String(req.body?.question || '').trim();
    if (!question) return res.status(400).json({ error: 'question is required' });
    if (question.length > 300) return res.status(400).json({ error: 'Keep the question under 300 characters' });

    const facts = await matchFacts(req.params.id);
    if (!facts) return res.status(404).json({ error: 'Match not found' });

    const result = await askMatch(question, facts);
    return res.json({ answer: result.answer, source: result.source });
  } catch (err) {
    return next(err);
  }
});
