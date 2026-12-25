import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { migrate, query } from './db.js';
import { seedAdmin } from './auth.js';
import { DEMO_MATCH_ID, ensureMatch } from './matchService.js';
import { createHub } from './hub.js';
import { startSimulator, stopSimulator } from './simulator.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';
import { chatRouter } from './routes/chat.js';
import { askRouter } from './routes/ask.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const port = Number(process.env.PORT || 3000);

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(publicDir, { maxAge: '5m' }));

  // Health stays exactly {"status":"ok"} because the brief's tests read it.
  // /api/warmup is what a keep-alive pinger hits: it also runs a query, so the
  // database pool is warm before a real fan arrives.
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.get('/api/warmup', async (req, res) => {
    const started = Date.now();
    try {
      await query('SELECT 1');
      res.json({ status: 'ok', db: 'ok', ms: Date.now() - started });
    } catch (err) {
      res.status(503).json({ status: 'degraded', db: 'error', error: err.message });
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/matches', predictionsRouter);
  app.use('/api/matches', chatRouter);
  app.use('/api/matches', askRouter);

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.get('*', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error('[api]', err);
    res.status(status).json({ error: err.message || 'Server error' });
  });

  return app;
}

async function boot() {
  const app = createApp();
  const server = http.createServer(app);
  const hub = createHub(server);
  app.set('hub', hub);

  await migrate();
  await ensureMatch(DEMO_MATCH_ID, 'India vs Australia - Krikbuzz Live demo');
  await seedAdmin();

  server.listen(port, () => {
    console.log(`[krikbuzz] listening on ${port}`);
    startSimulator();
  });

  const shutdown = () => {
    console.log('[krikbuzz] shutting down');
    stopSimulator();
    hub.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  boot().catch((err) => {
    console.error('[krikbuzz] failed to start:', err.message);
    process.exit(1);
  });
}
