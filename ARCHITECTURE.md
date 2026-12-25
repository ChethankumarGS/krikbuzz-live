# Architecture

```
                    ┌──────────────────────────────────────────────┐
  phone browser     │  Express (one Node process on Render)        │
  ┌───────────┐     │                                              │
  │ index.html│◄───►│  /api/*        REST (auth, matches, chat,    │
  │ app.js    │     │                predictions, ask, simulate)   │
  │           │     │  /ws           WebSocket hub (rooms per      │
  │  one       │◄───►│                match, replay, broadcast)    │
  │  WebSocket │     │  simulator     ball every 2s for "demo"      │
  └───────────┘     │  commentary    batched Gemini worker         │
                    └───────────────┬──────────────────────────────┘
                                    │ pg pool (5 connections)
                                    ▼
                          Postgres (Neon, Singapore)
                          users, matches, balls, match_state,
                          predictions, chat_messages
```

## Data model

| Table | What it holds | Why |
| --- | --- | --- |
| `users` | email, bcrypt hash, name, role (`fan` or `admin`) | role is checked on the server for every admin route |
| `matches` | id (`demo`), title, status | the demo match is created on boot |
| `balls` | `(match_id, seq)` primary key, innings, over, ball in over, runs, extra, wicket, batter, bowler, commentary | the event log; the scorecard is derived from it |
| `match_state` | current innings/over/ball, `next_seq`, scoreboard JSONB | lets the scoreboard be read and updated in O(1) instead of folding every ball on each request |
| `predictions` | user, match, innings, over, bucket, points | unique on `(user, match, innings, over)` is what enforces one prediction per over |
| `chat_messages` | match, user, name, body | chat history per match |

**Scoreboard.** `src/scoring.js` has one function that folds a single delivery into a scoreboard (`applyBall`). A full rebuild (`computeScoreboard`) is the same fold over every stored ball, so the incremental live path and a rebuild cannot drift; a unit test asserts they are equal. `match_state.scoreboard` is the incremental result, written in the same transaction as the ball insert.

**Sequence numbers.** `match_state.next_seq` is incremented inside the ball transaction, and every write for one match goes through a per-match promise queue. Two balls can never take the same seq, and seq only ever increases, including when the demo match rolls into a new innings.

## Realtime and the reconnect replay

A fan connects to `/ws?matchId=demo&since=N`. On connect the socket is put in the match room but every broadcast is **buffered**, then:

1. the server reads `balls WHERE seq > N ORDER BY seq` and sends each one;
2. it sends `{"type":"ready"}`;
3. the buffer is flushed, in order, and the socket goes live.

That ordering is the whole point: a fan who missed three balls during a tunnel gets those three before the next live one, with no gaps and no duplicates. The client keeps `lastSeq` in memory, reconnects with backoff, and asks for exactly what it missed.

Fan-out itself is a `Set` of sockets per match and a JSON `send` per ball. 50 sockets on a small instance is not close to a problem; the interesting limit is upstream (see below).

## AI, and how it is stopped from inventing stats

Three call sites, all in `src/ai.js`:

- **Commentary.** The ball is broadcast immediately with a template line. A batching worker collects up to 3 deliveries (or waits 2.5s), asks Gemini for all their lines in one JSON reply, stores them and pushes `{"type":"commentary", seq, text}`. Batching exists because 30 model calls a minute exceeds a free tier's requests-per-minute limit; without it most balls fell back to the template. The feed never waits for the model, and a failed call just leaves the template in place.
- **Chat moderation.** A local blocklist runs first and returns 422 immediately, so obvious abuse is rejected deterministically. Anything that gets past it goes to the model, which replies `SAFE` or `ABUSE`; a timeout or an error allows the message rather than blocking a fan because the model is down.
- **Ask the match.** Common questions (score, run rate, top scorer, most wickets, last ball, leaderboard, who is ahead) are answered from SQL, not the model. Open questions go to Gemini with a facts object built from the database only, and any number in its answer that does not appear in the facts is treated as invented: the answer is thrown away and replaced with a refusal.

## Trade-offs

- **Scoreboard in `match_state` as JSONB.** Fast reads, one row to update. The cost is that the scoreboard is not relational, so ad-hoc SQL over it needs the JSON operators. A full rebuild from `balls` is the escape hatch.
- **Simulator inside the API process.** One deployable, no queue to run. The cost is that a restart pauses the demo match for a few seconds, and the simulator competes with request handling for CPU on a free instance.
- **In-memory rate limits and rooms.** Correct for one instance, wrong for two. That is the first thing to move to Redis.
- **Templates for commentary as a floor.** Every ball always has a line; the model upgrades it when it can. Better than a feed that stalls on a rate limit.
- **No client build step.** One JS module, no bundler. Easy to read and to explain, at the cost of some manual DOM work.

## What breaks first at 100,000 fans

1. **The single process and its socket count.** One Node process holding 100k WebSockets is possible only with a lot of memory and file descriptors; in practice you hit the instance's memory and connection limits long before CPU. The fix is many instances behind a load balancer with sticky routing, and Redis pub/sub (G1) so a ball published on one instance reaches fans on all of them.
2. **The write path.** Every ball is one Postgres transaction plus a JSONB update. At 100k fans that is still one write per ball, so writes are fine; the reads are not. Every reconnect does a `balls WHERE seq > N` query, and a mass reconnect (app resume, network blip) turns into a thundering herd. The fix is caching the last N balls per match in memory or Redis and serving replays from there.
3. **Broadcast fan-out on one core.** Serialising one JSON message per socket per ball costs CPU; at 100k sockets that is the ceiling. The fix is per-instance batching and, beyond that, a proper fan-out layer.
4. **Rate limiting in process memory.** Two instances mean two windows. Redis, or a token bucket at the edge.

Everything above is a scaling change, not a redesign: the ball log, the seq contract and the replay-before-live rule stay the same.
