import pg from 'pg';

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
}

// Managed Postgres (Neon/Supabase) hands out a URL with ?sslmode=require.
// node-postgres treats that as verify-full in some versions, which fails on
// their certificates, so we drop the parameter and set SSL ourselves.
function poolConfig(url) {
  const parsed = new URL(url);
  const sslmode = parsed.searchParams.get('sslmode');
  parsed.searchParams.delete('sslmode');
  parsed.searchParams.delete('channel_binding');
  const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
  return {
    connectionString: parsed.toString(),
    ssl: local || sslmode === 'disable' ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_MAX || 5),
    idleTimeoutMillis: 30000,
  };
}

export const pool = new Pool(poolConfig(process.env.DATABASE_URL));

pool.on('error', (err) => {
  console.error('[db] idle client error', err.message);
});

export function query(text, params) {
  return pool.query(text, params);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'live',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS balls (
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  innings int NOT NULL,
  over_no int NOT NULL,
  ball_in_over int NOT NULL,
  runs int NOT NULL,
  extra text,
  is_wicket boolean NOT NULL DEFAULT false,
  batsman text,
  bowler text,
  commentary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_match_seq_idx ON balls (match_id, seq);

CREATE TABLE IF NOT EXISTS match_state (
  match_id text PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  innings int NOT NULL DEFAULT 1,
  over_no int NOT NULL DEFAULT 1,
  ball_in_over int NOT NULL DEFAULT 1,
  next_seq bigint NOT NULL DEFAULT 1,
  scoreboard jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS predictions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings int NOT NULL,
  over_no int NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, innings, over_no)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id DESC);
`;

export async function migrate() {
  await pool.query(SCHEMA);
}
