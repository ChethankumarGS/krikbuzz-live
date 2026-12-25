import { addBall, DEMO_MATCH_ID, getState } from './matchService.js';

// The demo match that keeps the live link alive: one ball at least every
// BALL_INTERVAL_MS, forever, never needing an admin. Balls are persisted like
// any other ball, so a fan who reconnects can replay the ones they missed.

const BATSMEN = ['Arjun Rao', 'Kabir Menon', 'Rohit Shetty', 'Dev Patel', 'Sameer Iqbal', 'Vikram Nair'];
const BOWLERS = ['Neel Kulkarni', 'Ayaan Sheikh', 'Rahul Verma', 'Imran Qureshi'];

// Cricket-ish distribution: plenty of dots and singles, a wicket roughly once
// every two overs, the odd wide.
const OUTCOMES = [
  { kind: 'runs', runs: 0, weight: 30 },
  { kind: 'runs', runs: 1, weight: 25 },
  { kind: 'runs', runs: 2, weight: 12 },
  { kind: 'runs', runs: 3, weight: 3 },
  { kind: 'runs', runs: 4, weight: 10 },
  { kind: 'runs', runs: 6, weight: 6 },
  { kind: 'wide', weight: 5 },
  { kind: 'noball', weight: 1 },
  { kind: 'wicket', weight: 8 },
];
const TOTAL_WEIGHT = OUTCOMES.reduce((sum, o) => sum + o.weight, 0);

function pickOutcome(random) {
  let roll = random * TOTAL_WEIGHT;
  for (const outcome of OUTCOMES) {
    roll -= outcome.weight;
    if (roll <= 0) return outcome;
  }
  return OUTCOMES[0];
}

export async function bowlOneBall({ matchId = DEMO_MATCH_ID, random = Math.random() } = {}) {
  const state = await getState(matchId);
  if (!state) throw new Error(`match ${matchId} is not set up`);

  const innings = state.scoreboard.innings_list.find((i) => i.innings === state.innings);
  const legalBalls = innings ? innings.legal_balls : 0;

  // Simple rotation so the scorecard reads like a real innings without
  // modelling a batting order: a new batter each over, a new bowler each over.
  const batsman = BATSMEN[Math.floor(legalBalls / 6) % BATSMEN.length];
  const bowler = BOWLERS[(state.over_no - 1) % BOWLERS.length];

  const outcome = pickOutcome(random);
  if (outcome.kind === 'wide') return addBall(matchId, { runs: 1, extra: 'wd', batsman, bowler });
  if (outcome.kind === 'noball') return addBall(matchId, { runs: 1 + (random > 0.5 ? 1 : 0), extra: 'nb', batsman, bowler });
  if (outcome.kind === 'wicket') return addBall(matchId, { runs: 0, is_wicket: true, batsman, bowler });
  return addBall(matchId, { runs: outcome.runs, batsman, bowler });
}

let timer = null;
let running = false;

export function startSimulator(intervalMs = Number(process.env.BALL_INTERVAL_MS || 2000)) {
  if (timer) return timer;
  console.log(`[sim] demo match bowling every ${intervalMs}ms`);
  timer = setInterval(async () => {
    if (running) return; // never overlap two balls
    running = true;
    try {
      await bowlOneBall();
    } catch (err) {
      console.error('[sim] ball failed', err.message);
    } finally {
      running = false;
    }
  }, intervalMs);
  return timer;
}

export function stopSimulator() {
  if (timer) clearInterval(timer);
  timer = null;
}
