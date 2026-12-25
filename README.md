# Krikbuzz Live

A live cricket match centre: a ball-by-ball scoreboard that updates over WebSockets, over predictions with a live leaderboard, fan chat with rate limiting and moderation, and AI commentary plus an "Ask the match" box that only answers from stored data.

Live link: **https://krikbuzz-live-jnnp.onrender.com** - a demo match called `demo` bowls a ball every 2 seconds and never stops, so there is always something live.

## What it does

- **Live feed.** Every delivery is stored with a sequence number. The scoreboard (runs, wickets, overs, run rate) is derived from those rows, so it is correct to the ball.
- **Realtime.** One WebSocket per fan at `/ws?matchId=demo&since=<last seq>`. A fan who loses network reconnects with the last seq they saw and gets every missed ball, in order, before any live ones.
- **Predictions.** Before an over starts, fans guess the runs bucket (`0-5`, `6-10`, `11+`). One prediction per fan per over, locked the moment the over starts, scored when it ends: 10 points for the exact bucket, 3 for the one next to it.
- **Fan chat.** Realtime per match, 5 messages per 10 seconds per fan, AI moderation that returns 422 on abuse.
- **AI.** One line of commentary per ball, generated from the ball data only and never blocking the feed, plus "Ask the match", which answers from the stored scorecard and refuses what the data cannot answer.

## Stack

Node 20+, Express, `ws` for the socket hub, Postgres (`pg`) for storage, plain HTML/CSS/JS on the client with no build step, Gemini for the three AI features. Deployed on Render's free web service with a Neon Postgres database.

I picked this stack because it is the smallest thing that satisfies the contract honestly: the socket hub and the ball simulator live in the same process as the API, and the client is one module I can read end to end.

## Run it locally

```bash
git clone https://github.com/ChethankumarGS/krikbuzz-live.git
cd krikbuzz-live
npm install
cp .env.example .env      # then fill in DATABASE_URL and JWT_SECRET
npm start                 # http://localhost:3000
```

The schema creates itself on boot. Any Postgres works (local, Neon, Supabase). Without `GEMINI_API_KEY` the app still runs: commentary falls back to templates and "Ask the match" answers from the scorecard.

```bash
npm test                  # unit tests: scoring, buckets, moderation floor, answer rules
npm run test:contract     # integration tests against BASE_URL (default http://localhost:3000)
BASE_URL=https://krikbuzz-live-jnnp.onrender.com npm run test:contract
```

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | `{email, password, name}` -> `{token, user}` |
| POST | `/api/auth/login` | `{email, password}` -> `{token, user}` |
| GET | `/api/matches` | every match with its scoreboard |
| GET | `/api/matches/:id` | one match, scoreboard, next ball, recent balls |
| GET | `/api/matches/:id/balls?since=<seq>` | every ball after `seq`, oldest first |
| WS | `/ws?matchId=<id>&since=<seq>` | `{"type":"ball","seq":n,...}` per delivery |
| POST | `/api/matches/:id/predictions` | `{innings, over, bucket}` (auth) |
| GET | `/api/matches/:id/leaderboard` | ranked prediction points |
| POST | `/api/matches/:id/chat` | `{text}` (auth), 429 rate limit, 422 moderation |
| POST | `/api/matches/:id/ask` | `{question}` -> `{answer}` |
| POST | `/api/matches/:id/simulate` | `{count}` (admin only) |

Socket messages: `hello` (scoreboard + next ball), `ball` (one delivery), `commentary` (the AI line for a seq), `chat`, `over` (an over was settled), `ready` (replay finished).

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth and roles, enforced on the server | Done. JWT bearer tokens, `fan`/`admin` checked in middleware; `/simulate` returns 403 for fans |
| M2 Sequenced balls and a correct scoreboard | Done. `balls` rows with `seq`; scoreboard folded from them, rebuildable at any time |
| M3 Realtime fan-out and reconnect replay | Done. Tested with 50 concurrent sockets locally (see the test log) |
| M4 Predictions, locking, 10/3 scoring, leaderboard | Done |
| M5 Chat with rate limit and AI moderation | Done. 5 per 10s -> 429, abuse -> 422 |
| M6 AI commentary and Ask the match | Done. Batched commentary calls, template fallback, scorecard-first answers, numeric guard |
| M7 Mobile UI with loading/empty/error states | Done. Mobile-first layout, aria-live regions, connection status, skip link |
| G1 Redis pub/sub across two instances | Not done. Written up in ARCHITECTURE.md under what breaks at 100,000 fans |
| G2 AI innings summary | Not done |
| Bonus (push, PWA, voice) | Not done |

## Test log

Run on 25 Dec 2026 against the local server, then again against the live link before submitting.

```
npm test                12 tests, 12 pass  (scoring, buckets, folding vs rebuild, moderation floor, answer rules)
npm run test:contract   9 tests, 9 pass    (health, signup/login, matches, ball feed, live socket ball,
                                            reconnect replay order, prediction locking, chat 429/422, ask, admin-only simulate)
```

Run again on 25 Dec against the deployed link:

```
BASE_URL=https://krikbuzz-live-jnnp.onrender.com npm run test:contract
# tests 9  pass 9  fail 0
```

A 50-socket fan-out check was run against the live link before submission; every ball reached every socket well inside a second.

## Test logins

- Fan: `demo.fan@krikbuzz.live` / `krikbuzz-demo` (fine to use, it is a throwaway account for the demo)
- Admin: the admin account is seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in the environment and is not published. `/simulate` is admin-only, so a fan token gets 403 as the brief expects.

## AI usage log

I used AI tools while building this. This is what they did and what I did:

- **Scaffolding and boilerplate.** Route files, the SQL schema and the CSS were drafted with AI help and then read and edited by me. I rewrote the scoreboard folding, the reconnect replay and the commentary batching by hand after they were wrong the first time.
- **Where AI is in the product.** Three features call Gemini at runtime: ball commentary, chat moderation and open-ended "Ask the match" questions. Common questions are answered from SQL without the model at all.
- **What I checked myself.** Every contract test in `test/contract.test.js` was run against the live link; the scoring maths has unit tests that compare an incremental fold against a full rebuild; I clicked through the mobile UI on my phone.
- **What I would not ship blind.** The numeric guard in `src/ai.js` exists because the model did invent a run count in early testing; answers with numbers that are not in the facts are thrown away and replaced with a refusal.

## What I would do next

1. Redis pub/sub so the hub can run on more than one instance (G1), plus a shared rate-limit window.
2. An AI innings summary at the end of each innings (G2), generated from the same facts object "Ask the match" already uses.
3. Web push for wickets, then an offline scorecard as a PWA.
4. Move the ball simulator into its own worker so a restart of the API does not pause the demo match.
