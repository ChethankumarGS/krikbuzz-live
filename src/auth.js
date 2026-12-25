import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from './db.js';

const TOKEN_TTL = '7d';

function secret() {
  const value = process.env.JWT_SECRET;
  if (!value) throw new Error('JWT_SECRET is not set');
  return value;
}

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, name: user.name }, secret(), { expiresIn: TOKEN_TTL });
}

export function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

function normaliseEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export async function signup({ email, password, name }) {
  const cleanEmail = normaliseEmail(email);
  if (!cleanEmail || !cleanEmail.includes('@')) throw httpError(400, 'A valid email is required');
  if (!password || String(password).length < 6) throw httpError(400, 'Password must be at least 6 characters');
  const cleanName = String(name || '').trim() || cleanEmail.split('@')[0];

  const existing = await query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
  if (existing.rowCount) throw httpError(409, 'That email is already registered');

  const hash = await bcrypt.hash(String(password), 10);
  const { rows } = await query(
    'INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING *',
    [cleanEmail, cleanName, hash, 'fan'],
  );
  return rows[0];
}

export async function login({ email, password }) {
  const cleanEmail = normaliseEmail(email);
  const { rows } = await query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
  const user = rows[0];
  if (!user) throw httpError(401, 'Wrong email or password');
  const ok = await bcrypt.compare(String(password || ''), user.password_hash);
  if (!ok) throw httpError(401, 'Wrong email or password');
  return user;
}

// Bearer token -> req.user. Fans get 401, admins-only routes get 403 from requireAdmin.
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing bearer token' });
  try {
    const payload = jwt.verify(token, secret());
    req.user = { id: payload.sub, role: payload.role, name: payload.name };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  return next();
}

// The demo needs one admin account so /simulate can be exercised. It is seeded
// from env on boot and never committed.
export async function seedAdmin() {
  const email = normaliseEmail(process.env.ADMIN_EMAIL);
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  const hash = await bcrypt.hash(String(password), 10);
  await query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
    [email, 'Krikbuzz Admin', hash],
  );
}

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
