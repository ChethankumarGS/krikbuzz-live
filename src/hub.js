import { WebSocketServer } from 'ws';
import { query } from './db.js';
import { getBallsSince, getState, matchEvents, predictableOver } from './matchService.js';
import { queueCommentary } from './ai.js';

// One WebSocket hub for every match. A fan connects to /ws?matchId=demo&since=N
// and is put in that match's room.
//
// Ordering rule (the 20-point requirement): a reconnecting fan must receive
// every missed ball, in seq order, BEFORE any live ball. We get that by
// buffering live broadcasts for the whole time a socket is replaying.
export function createHub(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  const rooms = new Map(); // matchId -> Set<ws>

  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const matchId = url.searchParams.get('matchId') || 'demo';
    const since = Number(url.searchParams.get('since') || 0) || 0;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.matchId = matchId;
      ws.since = since;
      wss.emit('connection', ws, req);
    });
  });

  function room(matchId) {
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    return rooms.get(matchId);
  }

  function deliver(ws, message) {
    const text = JSON.stringify(message);
    if (ws.replaying) {
      ws.pending.push(text);
      return;
    }
    if (ws.readyState === ws.OPEN) ws.send(text);
  }

  function broadcast(matchId, message) {
    for (const ws of room(matchId)) deliver(ws, message);
  }

  wss.on('connection', async (ws) => {
    ws.replaying = true;
    ws.pending = [];
    room(ws.matchId).add(ws);

    try {
      const [state, missed] = await Promise.all([
        getState(ws.matchId),
        getBallsSince(ws.matchId, ws.since, 2000),
      ]);
      const scoreboard = state ? state.scoreboard : null;
      const next = state
        ? { innings: state.innings, over: state.over_no, ball: state.ball_in_over, predictable: predictableOver(state) }
        : null;
      deliver(ws, { type: 'hello', matchId: ws.matchId, since: ws.since, scoreboard, next });
      for (const ball of missed) {
        deliver(ws, { type: 'ball', ...ball, replay: true });
      }
      deliver(ws, { type: 'ready', matchId: ws.matchId, replayed: missed.length, lastSeq: scoreboard?.last_seq || 0 });
    } catch (err) {
      console.error('[ws] replay failed', err.message);
      deliver(ws, { type: 'error', error: 'could not load match history' });
    } finally {
      ws.replaying = false;
      for (const text of ws.pending) {
        if (ws.readyState === ws.OPEN) ws.send(text);
      }
      ws.pending = [];
    }

    ws.on('close', () => room(ws.matchId).delete(ws));
    ws.on('error', () => room(ws.matchId).delete(ws));
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
  });

  // Drop dead sockets so 50 idle test clients do not pin memory forever.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  heartbeat.unref();

  matchEvents.on('ball', ({ matchId, ball }) => {
    broadcast(matchId, { type: 'ball', ...ball });
    // AI commentary is a second, later message. The feed never waits for it.
    queueCommentary(ball, async (text) => {
      if (!text) return;
      try {
        await query('UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2', [matchId, ball.seq, text]);
      } catch (err) {
        console.error('[ws] could not store commentary', err.message);
      }
      broadcast(matchId, { type: 'commentary', matchId, seq: ball.seq, text });
    });
  });

  matchEvents.on('over_settled', ({ matchId, innings, over, runs }) => {
    broadcast(matchId, { type: 'over', matchId, innings, over, runs });
  });

  function broadcastChat(matchId, message) {
    broadcast(matchId, { type: 'chat', matchId, message });
  }

  function stats() {
    return { clients: wss.clients.size, rooms: [...rooms.entries()].map(([id, set]) => ({ matchId: id, fans: set.size })) };
  }

  return { broadcast, broadcastChat, stats, close: () => { clearInterval(heartbeat); wss.close(); } };
}
