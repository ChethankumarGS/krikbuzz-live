// Krikbuzz Live client. No framework, no build step: the whole app is this one
// module plus the stylesheet. It keeps a single WebSocket open and remembers the
// last seq it saw, so a reconnect asks for exactly the balls it missed.

const MATCH_ID = 'demo';

const state = {
  token: localStorage.getItem('kb_token'),
  user: null,
  lastSeq: 0,
  next: null,
  socket: null,
  retries: 0,
  seen: new Set(),
};

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------- helpers

async function api(path, { method = 'GET', body, auth = false } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (auth && state.token) headers.authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setConn(kind, text) {
  $('conn').dataset.state = kind;
  $('conn-text').textContent = text;
}

function note(el, text, isError = false) {
  el.textContent = text || '';
  el.classList.toggle('error', Boolean(isError));
}

// The demo engine runs forever, so `innings` in the API is a monotonic innings
// index that keeps counting across matches (predictions are keyed on it). The
// page shows where we are inside the current match instead: a match is two
// innings, so innings 968 reads as innings 2 of that match.
const INNINGS_PER_MATCH = 2;
const inn = (n) => ((n - 1) % INNINGS_PER_MATCH) + 1;

// ------------------------------------------------------------------ scoreboard

function renderScoreboard(sb) {
  if (!sb) return;
  $('runs').textContent = `${sb.runs}/${sb.wickets}`;
  $('overs').textContent = `(${sb.overs} ov)`;
  $('rr').textContent = sb.run_rate.toFixed(2);
  $('inn').textContent = `Innings ${inn(sb.innings)}`;
  $('score-empty').hidden = sb.legal_balls > 0;
}

function targetOver() {
  // The over a fan can still predict: the one that has not started yet.
  if (!state.next) return null;
  if (state.next.predictable) return state.next.predictable;
  return { innings: state.next.innings, over: state.next.over };
}

function renderNext() {
  if (!state.next) return;
  const now = state.next;
  $('next-over').textContent = `${inn(now.innings)}.${now.over}.${now.ball}`;
  const target = targetOver();
  if (!target) return;
  const sameInnings = target.innings === now.innings;
  $('pred-current').textContent = `On the field: innings ${inn(now.innings)}, over ${now.over}, ball ${now.ball}. Predicting: innings ${inn(target.innings)}, over ${target.over}${sameInnings ? '' : ' (next innings)'}.`;
  $('pred-hint').textContent = `How many runs will innings ${inn(target.innings)}, over ${target.over} score? Locked when it starts.`;
}

// ---------------------------------------------------------------- ball feed

function ballLabel(ball) {
  if (ball.is_wicket) return 'W';
  if (ball.extra === 'wd') return 'wd';
  if (ball.extra === 'nb') return 'nb';
  return String(ball.runs);
}

function addBall(ball) {
  if (state.seen.has(ball.seq)) return;
  state.seen.add(ball.seq);
  state.lastSeq = Math.max(state.lastSeq, ball.seq);
  if (ball.next) state.next = ball.next;

  const li = document.createElement('li');
  li.className = 'new';
  li.dataset.seq = ball.seq;

  const over = document.createElement('span');
  over.className = 'over';
  over.textContent = `${inn(ball.innings)}.${ball.over_no}.${ball.ball_in_over}`;
  over.title = `innings ${inn(ball.innings)}, over ${ball.over_no}, ball ${ball.ball_in_over}`;

  const pill = document.createElement('span');
  pill.className = 'pill';
  const label = ballLabel(ball);
  if (label === 'W') pill.classList.add('wicket');
  else if (label === '4') pill.classList.add('four');
  else if (label === '6') pill.classList.add('six');
  pill.textContent = label;

  const text = document.createElement('span');
  const line = document.createElement('span');
  line.className = 'line';
  line.textContent = `${ball.batsman || 'batter'} off ${ball.bowler || 'bowler'}`;
  const commentary = document.createElement('span');
  commentary.className = 'commentary';
  commentary.dataset.commentaryFor = ball.seq;
  commentary.textContent = ball.commentary || '';
  text.append(line, commentary);

  li.append(over, pill, text);
  $('feed').prepend(li);
  while ($('feed').children.length > 60) $('feed').lastElementChild.remove();
  $('feed-empty').hidden = true;
}

function setCommentary(seq, text) {
  const el = document.querySelector(`[data-commentary-for="${seq}"]`);
  if (el) el.textContent = text;
}

// --------------------------------------------------------------------- chat

function addChat(message) {
  const li = document.createElement('li');
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = message.name;
  li.append(who, document.createTextNode(message.text));
  $('chat').append(li);
  $('chat').scrollTop = $('chat').scrollHeight;
}

async function loadChat() {
  const data = await api(`/api/matches/${MATCH_ID}/chat?limit=40`);
  $('chat').replaceChildren();
  data.messages.forEach(addChat);
}

// -------------------------------------------------------------- leaderboard

async function loadLeaderboard() {
  const data = await api(`/api/matches/${MATCH_ID}/leaderboard`);
  const list = $('lb');
  list.replaceChildren();
  data.leaderboard.forEach((row) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${row.rank}. ${row.name}`;
    const points = document.createElement('span');
    points.className = 'points';
    points.textContent = `${row.points} pts`;
    li.append(name, points);
    list.append(li);
  });
  $('lb-empty').hidden = data.leaderboard.length > 0;
}

// ---------------------------------------------------------------- websocket

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/ws?matchId=${MATCH_ID}&since=${state.lastSeq}`;
  setConn(state.lastSeq ? 'retrying' : 'connecting', state.lastSeq ? 'reconnecting' : 'connecting');
  const socket = new WebSocket(url);
  state.socket = socket;

  socket.addEventListener('open', () => {
    state.retries = 0;
  });

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (message.type) {
      case 'hello':
        state.next = message.next || state.next;
        renderScoreboard(message.scoreboard);
        renderNext();
        setConn('live', 'live');
        break;
      case 'ball':
        renderScoreboard(message.scoreboard);
        addBall(message);
        renderNext();
        break;
      case 'commentary':
        setCommentary(message.seq, message.text);
        break;
      case 'ready':
        setConn('live', 'live');
        break;
      case 'chat':
        addChat(message.message);
        break;
      case 'over':
        loadLeaderboard().catch(() => {});
        break;
      default:
        break;
    }
  });

  socket.addEventListener('close', () => {
    state.retries += 1;
    setConn('offline', 'reconnecting');
    const wait = Math.min(1000 * state.retries, 8000);
    setTimeout(connect, wait);
  });

  socket.addEventListener('error', () => socket.close());
}

// ---------------------------------------------------------------------- auth

function renderAuth() {
  const signedIn = Boolean(state.user);
  $('auth-who').textContent = signedIn
    ? `Signed in as ${state.user.name} (${state.user.role}).`
    : 'You are browsing as a guest.';
  $('logout-row').hidden = !signedIn;
  $('signup-btn').hidden = signedIn;
  $('auth-form').hidden = signedIn;
  $('auth-heading').textContent = signedIn ? 'You are signed in' : 'Sign in to predict and chat';
}

async function submitAuth(mode) {
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const name = $('auth-name').value.trim();
  note($('auth-msg'), '');
  try {
    const data = await api(`/api/auth/${mode}`, { method: 'POST', body: { email, password, name } });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem('kb_token', data.token);
    renderAuth();
    note($('auth-msg'), mode === 'signup' ? 'Account created.' : 'Logged in.');
    loadLeaderboard().catch(() => {});
  } catch (err) {
    note($('auth-msg'), err.message, true);
  }
}

async function restoreSession() {
  if (!state.token) return renderAuth();
  try {
    const data = await api('/api/auth/me', { auth: true });
    state.user = data.user;
  } catch {
    state.token = null;
    localStorage.removeItem('kb_token');
  }
  return renderAuth();
}

// -------------------------------------------------------------- predictions

async function predict(bucket) {
  const target = targetOver();
  if (!target) return;
  if (!state.user) {
    note($('pred-msg'), 'Log in first to predict.', true);
    return;
  }
  note($('pred-msg'), 'Saving...');
  try {
    await api(`/api/matches/${MATCH_ID}/predictions`, {
      method: 'POST',
      auth: true,
      body: { innings: target.innings, over: target.over, bucket },
    });
    document.querySelectorAll('.buckets button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bucket === bucket)));
    note($('pred-msg'), `Locked in: ${bucket} runs for innings ${inn(target.innings)}, over ${target.over}.`);
  } catch (err) {
    note($('pred-msg'), err.message, true);
  }
}

// --------------------------------------------------------------------- wiring

function wire() {
  document.querySelectorAll('.buckets button').forEach((button) => {
    button.addEventListener('click', () => predict(button.dataset.bucket));
  });

  $('auth-form').addEventListener('submit', (event) => {
    event.preventDefault();
    submitAuth('login');
  });
  $('signup-btn').addEventListener('click', () => submitAuth('signup'));
  $('logout-btn').addEventListener('click', () => {
    state.token = null;
    state.user = null;
    localStorage.removeItem('kb_token');
    renderAuth();
    note($('auth-msg'), 'Logged out.');
  });

  $('chat-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;
    if (!state.user) return note($('chat-msg'), 'Log in first to chat.', true);
    note($('chat-msg'), '');
    try {
      await api(`/api/matches/${MATCH_ID}/chat`, { method: 'POST', auth: true, body: { text } });
      input.value = '';
    } catch (err) {
      note($('chat-msg'), err.message, true);
    }
  });

  $('ask-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('ask-input');
    const question = input.value.trim();
    if (!question) return;
    const answer = $('ask-answer');
    answer.classList.remove('error');
    answer.classList.add('pending');
    answer.textContent = 'Checking the scorecard...';
    try {
      const data = await api(`/api/matches/${MATCH_ID}/ask`, { method: 'POST', body: { question } });
      answer.classList.remove('pending');
      answer.textContent = data.answer;
    } catch (err) {
      answer.classList.remove('pending');
      answer.classList.add('error');
      answer.textContent = err.message;
    }
  });
}

async function loadInitial() {
  try {
    const data = await api(`/api/matches/${MATCH_ID}`);
    renderScoreboard(data.scoreboard);
    data.recent_balls.forEach(addBall);
  } catch {
    $('score-empty').textContent = 'Could not load the scoreboard. Retrying...';
  }
  loadChat().catch(() => {});
  loadLeaderboard().catch(() => {});
}

wire();
restoreSession();
loadInitial();
connect();
