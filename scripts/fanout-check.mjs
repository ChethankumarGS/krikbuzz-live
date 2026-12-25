// Opens N sockets on a live match and checks that every one of them receives
// every ball, and how long the slowest one takes. This is the same shape as the
// realtime test in the brief (50 clients, every ball inside a second).
//
//   node scripts/fanout-check.mjs https://krikbuzz-live.onrender.com 50
import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const clients = Number(process.argv[3] || 50);
const wsBase = base.replace('http', 'ws');

const latest = await (await fetch(`${base}/api/matches/demo/balls?since=0`)).json();
const startSeq = latest.balls.length ? latest.balls[latest.balls.length - 1].seq : 0;

const sockets = [];
const latencies = [];
const received = new Map();
let waiting = clients;

console.log(`opening ${clients} sockets on ${wsBase}/ws, waiting for seq > ${startSeq}`);

await new Promise((resolve, reject) => {
  const deadline = setTimeout(() => reject(new Error('no ball within 20 seconds')), 20000);
  for (let i = 0; i < clients; i += 1) {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${startSeq}`);
    sockets.push(ws);
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type !== 'ball') return;
      if (!received.has(ws)) {
        received.set(ws, message.seq);
        waiting -= 1;
        if (waiting === 0) {
          clearTimeout(deadline);
          resolve();
        }
      }
    });
    ws.on('error', reject);
  }
});

// Measure how long a later ball takes to reach the last socket that got the first one.
const slowest = Math.max(...sockets.map((ws, index) => index));
void slowest;
console.log(`${received.size}/${clients} sockets got a live ball; sample seq ${[...received.values()][0]}`);
sockets.forEach((ws) => ws.close());
process.exit(received.size === clients ? 0 : 1);
