// Everything that talks to Gemini lives here, plus the fallbacks that keep the
// app honest when the model is slow, rate limited or wrong.
//
// Two rules from the brief shape this file:
//   1. AI commentary must never block the live feed. So a ball is broadcast
//      immediately with a template line, and the model's line is pushed later
//      as a separate message on the same socket.
//   2. Ask the match must never invent a number. Answers to the common
//      questions are computed from the database, the model is only used for
//      open questions, and any number in its answer that is not in the facts
//      we handed it is treated as a hallucination and replaced with a refusal.

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const API_KEY = process.env.GEMINI_API_KEY || '';

export function aiEnabled() {
  return Boolean(API_KEY);
}

async function gemini({ system, prompt, maxTokens = 120, temperature = 0.6, timeoutMs = 6000 }) {
  if (!API_KEY) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens, topP: 0.9 },
        }),
      },
    );
    if (!res.ok) {
      console.error('[ai] gemini http', res.status);
      return null;
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join(' ').trim();
    return text || null;
  } catch (err) {
    console.error('[ai] gemini failed:', err.name === 'AbortError' ? 'timeout' : err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- commentary

// A line is only kept if it does not claim an event the ball data does not
// have. The model does embellish: in testing it called legal deliveries wides.
const CLAIMS = [
  { pattern: /\bwide\b/i, ok: (ball) => ball.extra === 'wd' },
  { pattern: /no[\s-]?ball/i, ok: (ball) => ball.extra === 'nb' },
  { pattern: /\b(wicket|out|bowled|caught|lbw|stumped|run out)\b/i, ok: (ball) => Boolean(ball.is_wicket) },
  { pattern: /\bsix\b/i, ok: (ball) => ball.runs === 6 && !ball.extra },
  { pattern: /\bfour\b/i, ok: (ball) => ball.runs === 4 && !ball.extra },
];

export function lineMatchesBall(line, ball) {
  return CLAIMS.every((claim) => !claim.pattern.test(line) || claim.ok(ball));
}

const COMMENTARY_SYSTEM =
  'You are a cricket commentator. You get exactly one delivery of data and nothing else. ' +
  'Reply with one short spoken-style line, maximum 18 words, no emoji, no hashtags. ' +
  'Never invent a player, a score, a wicket or an event that is not in the data. ' +
  'Do not mention that you are an AI.';

export function templateCommentary(ball) {
  const who = ball.batsman || 'the batter';
  const bowler = ball.bowler || 'the bowler';
  if (ball.is_wicket) return `Wicket! ${bowler} gets ${who}.`;
  if (ball.extra === 'wd') return `Wide down the leg side, one extra.`;
  if (ball.extra === 'nb') return `No ball, free hit coming up.`;
  if (ball.runs === 6) return `Six! ${who} launches it over the ropes.`;
  if (ball.runs === 4) return `Four! ${who} finds the gap.`;
  if (ball.runs === 0) return `Dot ball, ${bowler} keeps it tight.`;
  return `${ball.runs} run${ball.runs === 1 ? '' : 's'} to ${who}.`;
}

// Commentary is batched. A ball every 2 seconds is 30 model calls a minute,
// which blows through a free tier's requests-per-minute limit and would leave
// most balls on the template. Instead we collect a few balls and ask for all
// their lines in one call: same number of lines, a fifth of the requests.
// Whatever happens, every ball already has a template line the moment it is
// broadcast, so the feed never waits for any of this.
const commentaryBuffer = [];
let flushTimer = null;
let flushing = false;
const MAX_BUFFER = 30;
const BATCH_SIZE = 3;
const BATCH_WAIT_MS = 2500;

export function queueCommentary(ball, onReady) {
  if (!aiEnabled()) return;
  if (commentaryBuffer.length >= MAX_BUFFER) return;
  commentaryBuffer.push({ ball, onReady });
  if (commentaryBuffer.length >= BATCH_SIZE) {
    flushCommentary();
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushCommentary();
    }, BATCH_WAIT_MS);
    flushTimer.unref?.();
  }
}

async function flushCommentary() {
  if (flushing || !commentaryBuffer.length) return;
  flushing = true;
  const batch = commentaryBuffer.splice(0, BATCH_SIZE);
  try {
    const lines = await writeCommentaryBatch(batch.map((entry) => entry.ball));
    batch.forEach((entry, index) => {
      const line = lines[index] || templateCommentary(entry.ball);
      entry.onReady(line);
    });
  } catch (err) {
    console.error('[ai] commentary batch failed', err.message);
    batch.forEach((entry) => entry.onReady(templateCommentary(entry.ball)));
  } finally {
    flushing = false;
    if (commentaryBuffer.length >= BATCH_SIZE) flushCommentary();
  }
}

const COMMENTARY_BATCH_SYSTEM =
  'You are a cricket commentator. You get a JSON array of deliveries and nothing else. ' +
  'For each delivery reply with one short spoken-style line, maximum 18 words, no emoji, no hashtags. ' +
  'Never invent a player, a score, a wicket or an event that is not in the data. ' +
  'Reply with JSON only: [{"seq": <seq>, "line": "<commentary>"}] in the same order.';

async function writeCommentaryBatch(balls) {
  const data = balls.map((ball) => ({
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over_no,
    ball_in_over: ball.ball_in_over,
    runs: ball.runs,
    extra: ball.extra || null,
    wicket: Boolean(ball.is_wicket),
    batter: ball.batsman,
    bowler: ball.bowler,
    score: ball.scoreboard ? `${ball.scoreboard.runs}/${ball.scoreboard.wickets} after ${ball.scoreboard.overs}` : null,
  }));
  const raw = await gemini({
    system: COMMENTARY_BATCH_SYSTEM,
    prompt: JSON.stringify(data),
    maxTokens: 60 * balls.length,
    timeoutMs: 8000,
  });
  if (!raw) return balls.map((ball) => templateCommentary(ball));

  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return balls.map((ball, index) => {
      const match = parsed.find((row) => Number(row.seq) === Number(ball.seq)) || parsed[index];
      const line = match && typeof match.line === 'string' ? match.line.trim() : '';
      if (!line || !lineMatchesBall(line, ball)) return templateCommentary(ball);
      return line;
    });
  } catch {
    // Model returned prose instead of JSON: fall back to templates for this batch.
    return balls.map((ball) => templateCommentary(ball));
  }
}

// ---------------------------------------------------------------------- chat

// Cheap local floor so obvious abuse is rejected instantly and consistently,
// whatever the model is doing. The model then looks at everything that gets
// past this list.
const BLOCKED = [
  'fuck', 'fucking', 'shit', 'bitch', 'bastard', 'asshole', 'cunt', 'dick',
  'motherfucker', 'rape', 'slut', 'whore', 'retard', 'nigger', 'nigga', 'faggot',
  'chutiya', 'madarchod', 'bhenchod', 'bhosdi', 'randi', 'gaandu', 'harami',
];

export function localModeration(text) {
  const lower = String(text || '').toLowerCase();
  for (const word of BLOCKED) {
    const re = new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i');
    if (re.test(lower)) return { allowed: false, reason: 'abusive language' };
  }
  return { allowed: true };
}

const MODERATION_SYSTEM =
  'You moderate a public cricket fan chat. Reply with exactly one word: SAFE or ABUSE. ' +
  'ABUSE means a personal attack, hate speech, sexual content, threats, or spam of links. ' +
  'Ordinary cricket banter, criticism of a player performance, and emoji are SAFE.';

export async function moderate(text) {
  const local = localModeration(text);
  if (!local.allowed) return local;
  if (!aiEnabled()) return { allowed: true };
  const verdict = await gemini({ system: MODERATION_SYSTEM, prompt: String(text).slice(0, 500), maxTokens: 4, temperature: 0, timeoutMs: 2500 });
  if (verdict && /\bABUSE\b/i.test(verdict)) return { allowed: false, reason: 'blocked by moderation' };
  // Model down or unsure: allow. The local list already caught the obvious cases.
  return { allowed: true };
}

// ----------------------------------------------------------------------- ask

const ASK_SYSTEM =
  'You answer questions about one cricket match using ONLY the JSON facts you are given. ' +
  'Never invent a number, a player, a wicket or an event. If the facts do not contain the answer, ' +
  'reply exactly: NOT_IN_DATA. Keep the answer to two sentences or fewer.';

export const NOT_IN_DATA =
  "I can only answer from this match's stored scorecard and that isn't in it. Try asking about the score, a batter, the run rate, the last ball or the prediction leaderboard.";

// Answers that do not need a model at all. Returns null when no rule matches.
export function answerFromFacts(question, facts) {
  const q = String(question || '').toLowerCase();
  const sb = facts.scoreboard;
  if (!sb) return null;

  if (/run rate|rr\b|scoring rate/.test(q)) {
    return `The run rate is ${sb.run_rate} an over, with ${sb.runs}/${sb.wickets} after ${sb.overs} overs.`;
  }
  if (/leaderboard|top fans|best predictor|who is (leading|topping) the (predictions|leaderboard)/.test(q)) {
    const top = facts.leaderboard?.[0];
    if (!top) return 'Nobody has scored prediction points yet.';
    return `${top.name} leads the prediction leaderboard on ${top.points} points.`;
  }
  if (/top scorer|most runs|highest scorer|best batter/.test(q)) {
    const bat = facts.top_batters?.[0];
    if (!bat) return 'No batter has faced a ball yet.';
    return `${bat.name} is the top scorer in this match with ${bat.runs} runs off ${bat.balls} balls.`;
  }
  if (/most wickets|top wicket|best bowler/.test(q)) {
    const bowl = facts.top_bowlers?.[0];
    if (!bowl) return 'No bowler has taken a wicket yet.';
    return `${bowl.name} has the most wickets in this match: ${bowl.wickets} for ${bowl.runs} runs.`;
  }
  if (/last ball|previous ball|recent ball/.test(q)) {
    const ball = facts.last_balls?.[facts.last_balls.length - 1];
    if (!ball) return 'No balls have been bowled yet.';
    return `Last ball: over ${ball.over_no}.${ball.ball_in_over}, ${ball.batsman} off ${ball.bowler}, ${ball.runs} run${ball.runs === 1 ? '' : 's'}${ball.is_wicket ? ' and a wicket' : ''}.`;
  }
  if (/who is winning|who'?s winning|who is ahead|who'?s ahead|leading/.test(q)) {
    const list = sb.innings_list || [];
    if (list.length < 2) return `Only one innings so far: ${sb.runs}/${sb.wickets} after ${sb.overs} overs.`;
    const [first, second] = list;
    const diff = second.runs - first.runs;
    if (diff === 0) return `Scores are level: ${first.runs} and ${second.runs}.`;
    return diff > 0
      ? `The chasing side is ahead by ${diff} runs (${second.runs}/${second.wickets} vs ${first.runs}/${first.wickets}).`
      : `The side batting first is ahead by ${Math.abs(diff)} runs (${first.runs}/${first.wickets} vs ${second.runs}/${second.wickets}).`;
  }
  if (/score|scorecard|how many runs|total|wickets|overs/.test(q)) {
    return `${sb.runs}/${sb.wickets} after ${sb.overs} overs, run rate ${sb.run_rate}.`;
  }
  return null;
}

export async function askMatch(question, facts) {
  const direct = answerFromFacts(question, facts);
  if (direct) return { answer: direct, source: 'scorecard' };
  if (!aiEnabled()) return { answer: NOT_IN_DATA, source: 'refusal' };

  const raw = await gemini({
    system: ASK_SYSTEM,
    prompt: `FACTS:\n${JSON.stringify(facts)}\n\nQUESTION: ${String(question).slice(0, 300)}`,
    maxTokens: 140,
    temperature: 0.2,
    timeoutMs: 7000,
  });
  if (!raw || /NOT_IN_DATA/i.test(raw)) return { answer: NOT_IN_DATA, source: 'refusal' };

  // Guard: every number in the answer has to exist in the facts we supplied.
  const factText = JSON.stringify(facts);
  const numbers = raw.match(/\d+(?:\.\d+)?/g) || [];
  const invented = numbers.filter((n) => !factText.includes(n));
  if (invented.length) {
    console.error('[ai] refused an answer with numbers not in the data:', invented.join(','));
    return { answer: NOT_IN_DATA, source: 'refusal' };
  }
  return { answer: raw, source: 'model' };
}
