import { Router } from 'express';
import { login, publicUser, requireAuth, signToken, signup } from '../auth.js';

export const authRouter = Router();

authRouter.post('/signup', async (req, res, next) => {
  try {
    const user = await signup(req.body || {});
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const user = await login(req.body || {});
    res.json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.id, name: req.user.name, role: req.user.role } });
});
