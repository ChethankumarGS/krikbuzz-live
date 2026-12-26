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

### Uptime

Render's free instance sleeps after 15 minutes without a request, and a cold hit can return a 502 for up to a minute. Two things are in place:

- `GET /api/warmup` runs a `SELECT 1` and returns `{"status":"ok","db":"ok","ms":n}`, so whatever pings it also warms the database pool. `/api/health` stays a plain `{"status":"ok"}` because the brief's tests read it.
- `.github/workflows/keepalive.yml` pings `/api/warmup` every 5 minutes.

Honest status: the GitHub schedule had **not fired at all** on the first day (Actions enabled, workflow listed, zero runs), so GitHub cron is not something to rely on here. Until an external pinger is attached, expect a cold start after 15 quiet minutes. A paid instance removes the problem; a free external monitor (UptimeRobot or cron-job.org, 5-minute interval, pointed at `/api/warmup`) is the free fix.

The schema creates itself on boot. Pushing to `main` does not deploy by itself on this Render service: trigger a deploy from the Render dashboard (Manual Deploy -> Deploy latest commit) or sync the blueprint. Any Postgres works (local, Neon, Supabase). Without `GEMINI_API_KEY` the app still runs: commentary falls back to templates and "Ask the match" answers from the scorecard.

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

`innings` is a monotonic innings index that keeps counting across matches, which is what predictions are keyed on. A match is two innings, and the scoreboard resets the batting and bowling figures when a new match starts, so the page shows the innings inside the current match: `((innings - 1) % 2) + 1`.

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

I used AI tools while building this, and the product calls Gemini at runtime. Both are listed here.

**In the product (runtime):**
- **Ball commentary.** After a ball is broadcast, a worker batches up to 3 deliveries and asks Gemini for one line each, as JSON. Lines are only kept if they do not claim an event the ball data lacks: a line that says wide, no-ball, wicket, four or six when the delivery has none of those is thrown away (`lineMatchesBall` in `src/ai.js`). This exists because the model called legal deliveries wides on the live link.
- **Chat moderation.** A local blocklist runs first and returns 422 immediately. Anything that gets past it goes to Gemini for a SAFE/ABUSE verdict; if the model is slow or down the message is allowed, so an outage never blocks fans.
- **Ask the match.** Score, run rate, top scorer, most wickets, last ball, leaderboard and who-is-ahead are answered from SQL with no model. Open questions go to Gemini with a facts object built from the database, and an answer containing any number that is not in those facts is discarded and replaced with a refusal.

**Where the template floor kicks in:** no `GEMINI_API_KEY`, a rate-limit response, a timeout (5-8s), or a reply that is not valid JSON. The ball still goes out with its template line, so the feed is never blocked and never silent. On the live demo roughly two thirds of balls end up with a model line and the rest keep the template, because the free tier's requests-per-minute limit does not cover a ball every two seconds.

**In the build (my use of AI tools):** scaffolding for the route files, the SQL schema and the CSS was drafted with AI help and then read and edited by me. The scoreboard fold, the buffered reconnect replay, the commentary batching and the two guards above were written by hand after the generated versions were wrong. Every contract test in `test/contract.test.js` was run against the live link; the scoring maths has unit tests that compare an incremental fold against a full rebuild; the mobile UI was checked in a 390px viewport in a real browser.

## What I would do next

1. Redis pub/sub so the hub can run on more than one instance (G1), plus a shared rate-limit window.
2. An AI innings summary at the end of each innings (G2), generated from the same facts object "Ask the match" already uses.
3. Web push for wickets, then an offline scorecard as a PWA.
4. Move the ball simulator into its own worker so a restart of the API does not pause the demo match.
