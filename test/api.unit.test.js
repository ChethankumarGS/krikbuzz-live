import test from 'node:test';
import assert from 'node:assert/strict';

import { answerFromFacts, lineMatchesBall, localModeration, NOT_IN_DATA, templateCommentary } from '../src/ai.js';
import { isValidBucket } from '../src/scoring.js';

test('the local moderation floor blocks obvious abuse', () => {
  assert.equal(localModeration('what a shot, six!').allowed, true);
  assert.equal(localModeration('this umpire is blind but the batting is great').allowed, true);
  assert.equal(localModeration('you are a fucking idiot').allowed, false);
  assert.equal(localModeration('madarchod umpire').allowed, false);
});

test('bucket validation rejects anything outside the three buckets', () => {
  assert.equal(isValidBucket('0-5'), true);
  assert.equal(isValidBucket('6-10'), true);
  assert.equal(isValidBucket('11+'), true);
  assert.equal(isValidBucket('0-6'), false);
  assert.equal(isValidBucket(''), false);
});

test('commentary templates never invent a player', () => {
  assert.match(templateCommentary({ batsman: 'Dev Patel', bowler: 'Ayaan Sheikh', runs: 6 }), /Dev Patel/);
  assert.match(templateCommentary({ batsman: 'Dev Patel', bowler: 'Ayaan Sheikh', runs: 0, is_wicket: true }), /Wicket/);
  assert.match(templateCommentary({ batsman: 'Dev Patel', bowler: 'Ayaan Sheikh', runs: 1, extra: 'wd' }), /Wide/);
});

const facts = {
  match: { id: 'demo', title: 'India vs Australia', status: 'live' },
  scoreboard: {
    innings: 1,
    runs: 42,
    wickets: 2,
    overs: '4.3',
    run_rate: 9.33,
    innings_list: [{ innings: 1, runs: 42, wickets: 2, legal_balls: 27, overs: '4.3', run_rate: 9.33 }],
  },
  top_batters: [{ name: 'Arjun Rao', runs: 24, balls: 14, fours: 3, sixes: 1, out: false }],
  top_bowlers: [{ name: 'Neel Kulkarni', balls: 12, runs: 18, wickets: 2 }],
  last_balls: [{ seq: 27, innings: 1, over_no: 4, ball_in_over: 3, runs: 4, extra: null, is_wicket: false, batsman: 'Arjun Rao', bowler: 'Neel Kulkarni' }],
  leaderboard: [{ name: 'Meera', points: 23 }],
};

test('common questions are answered from the scorecard, not a model', () => {
  assert.match(answerFromFacts('what is the score?', facts), /42\/2/);
  assert.match(answerFromFacts('who is the top scorer?', facts), /Arjun Rao/);
  assert.match(answerFromFacts('run rate?', facts), /9.33/);
  assert.match(answerFromFacts('who is leading the leaderboard?', facts), /Meera/);
  assert.match(answerFromFacts('last ball?', facts), /Arjun Rao/);
});

test('a question the data cannot answer is not guessed at', () => {
  assert.equal(answerFromFacts('what did the coach say at lunch?', facts), null);
  assert.match(NOT_IN_DATA, /can only answer/);
});

test('a commentary line that claims an event the ball does not have is rejected', () => {
  const legal = { seq: 1, runs: 1, extra: null, is_wicket: false, batsman: 'Arjun Rao', bowler: 'Neel Kulkarni' };
  assert.equal(lineMatchesBall('Arjun Rao nudges a single into the leg side.', legal), true);
  assert.equal(lineMatchesBall('Neel Kulkarni strays down the leg side, signaled as a wide.', legal), false);
  assert.equal(lineMatchesBall('Wicket! Arjun Rao is bowled.', legal), false);
  assert.equal(lineMatchesBall('Six! Arjun Rao launches it over the ropes.', legal), false);
  assert.equal(lineMatchesBall('Arjun Rao is bowled, big wicket.', { ...legal, is_wicket: true }), true);
});
