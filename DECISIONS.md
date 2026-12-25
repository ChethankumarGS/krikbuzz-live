# Decision log

Short notes on the choices that were not obvious, in the order they were made. This is what I would talk through in the walkthrough.

### 25 Dec - Node + Express + ws, not a framework

The brief allows any stack. A single Express process with a `ws` hub keeps the ball simulator, the API and the socket fan-out in one deployable, which is the smallest thing that can be explained end to end in 20 minutes. Next.js would have added a second runtime for the socket hub without helping the contract.

### 25 Dec - Postgres, scoreboard derived from the ball log

`balls` is the source of truth and the scoreboard is a fold over it, so "correct to the ball" is a property of the code rather than a hope. I keep the folded result in `match_state.scoreboard` (JSONB) so reads are O(1) instead of folding the whole innings on every request. A unit test folds the balls one at a time and compares the result with a rebuild from scratch.

### 25 Dec - `next_seq` in the database, one write queue per match

Sequence numbers cannot be handed out by the application from memory alone, or a restart would reissue seqs that fans have already seen. `match_state.next_seq` is incremented inside the ball transaction, and every write for a match goes through a promise queue so two balls cannot race for the same seq.

### 25 Dec - Replay is buffered, not raced

The reconnect requirement ("every missed ball, in order, before live ones") is easy to get almost right and wrong under load: if a live ball arrives while the replay query is still running, the fan sees a gap. So a new socket is added to the room immediately but its broadcasts are buffered until the replay has been sent and `ready` has gone out. That is the whole trick, and it is the first thing the walkthrough asks about.

### 25 Dec - Predictions lock against the server's clock, not the client's

A prediction is accepted only if the target over has not started: `(innings, over)` must be the over about to be bowled. The server exposes that over as `next.predictable` so the client never has to guess, and the insert is guarded by a unique key on `(user, match, innings, over)` so a double tap cannot score twice.

### 25 Dec - Commentary is batched, with a template floor

One model call per ball is 30 calls a minute, which a free tier will not take; early runs were getting 429s and most balls fell back to the template. Batching three balls per call keeps the same number of lines for a fifth of the requests. Every ball still gets a line immediately (the template), and the model's line arrives later as a separate `commentary` message, so the feed is never blocked and never silent.

### 25 Dec - Ask the match answers from SQL first, and guards the model's numbers

Common questions do not need a model and should not depend on one. Anything else goes to Gemini with a facts object built from the database, and any number in the reply that is not in those facts is treated as invented: the answer is discarded and replaced with a refusal. I added this after the model produced a run count that was not in the data.

### 25 Dec - Moderation: local list first, model second

A local blocklist gives an instant, deterministic 422 for obvious abuse, which is what the contract tests check. The model then looks at everything that got past it. If the model is slow or down, the message is allowed rather than blocking fans because of an outage.

### 25 Dec - Hosting: Render free + Neon, with a keep-alive

The live link has to work without me until 31 Jan, so it needs a host that keeps a WebSocket server and a real database running for free. Render's free web service supports long-lived sockets but sleeps after 15 minutes idle, and its free Postgres expires after 30 days, so: Render for the app, Neon's free Postgres for the data, and a scheduled GitHub Action that pings `/api/health` every 5 minutes to keep the instance warm. A paid instance would remove the cold-start risk; that is the trade-off I would call out rather than hide.

### 25 Dec - The plain `krikbuzz-live.onrender.com` is somebody else's app

Render subdomains are global, so the service named `krikbuzz-live` got `krikbuzz-live-jnnp.onrender.com`; the unsuffixed host already belongs to a different account and serves a different cricket app with a different API shape. Both the README and the keep-alive workflow use the suffixed host on purpose. If the URL is ever changed, check that `/api/matches` returns `{"matches":[{"id":"demo",...}]}` and not someone else's data before publishing it.
