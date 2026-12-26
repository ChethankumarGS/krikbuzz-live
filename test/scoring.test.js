import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INNINGS_PER_MATCH,
  OVERS_PER_INNINGS,
  applyBall,
  bucketForRuns,
  computeScoreboard,
  emptyScoreboard,
  formatOvers,
  isLegalBall,
  matchCycle,
  predictableOver,
  runRate,
  scorePrediction,
} from '../src/scoring.js';

test('buckets split at 5/6 and 10/11', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(24), '11+');
});

test('prediction scores 10 exact, 3 next door, 0 otherwise', () => {
  assert.equal(scorePrediction('6-10', 7), 10);
  assert.equal(scorePrediction('6-10', 12), 3);
  assert.equal(scorePrediction('6-10', 2), 3);
  assert.equal(scorePrediction('0-5', 18), 0);
  assert.equal(scorePrediction('11+', 0), 0);
});

test('overs count legal balls only', () => {
  assert.equal(isLegalBall({ extra: 'wd' }), false);
  assert.equal(isLegalBall({ extra: 'nb' }), false);
  assert.equal(isLegalBall({ extra: 'lb' }), true);
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(7), '1.1');
  assert.equal(formatOvers(36), '6.0');
});

test('run rate is runs per over', () => {
  assert.equal(runRate(0, 0), 0);
  assert.equal(runRate(60, 60), 6);
  assert.equal(runRate(45, 30), 9);
});

const ball = (seq, over, ballInOver, runs, extra = null, isWicket = false, batsman = 'Arjun Rao') => ({
  seq,
  innings: 1,
  over_no: over,
  ball_in_over: ballInOver,
  runs,
  extra,
  is_wicket: isWicket,
  batsman,
  bowler: 'Neel Kulkarni',
});

test('a folded scoreboard matches a rebuild from the same balls', () => {
  const balls = [
    ball(1, 1, 1, 1),
    ball(2, 1, 2, 4),
    ball(3, 1, 3, 1, 'wd'),
    ball(4, 1, 3, 6),
    ball(5, 1, 4, 0, null, true),
    ball(6, 1, 5, 2, 'lb'),
    ball(7, 1, 6, 1),
  ];
  const folded = balls.reduce((sb, b) => applyBall(sb, b), emptyScoreboard());
  const rebuilt = computeScoreboard([...balls].reverse()); // order must not matter
  assert.deepEqual(folded, rebuilt);

  assert.equal(rebuilt.runs, 15); // 1 + 4 + 1(wide) + 6 + 0 + 2 + 1
  assert.equal(rebuilt.wickets, 1);
  assert.equal(rebuilt.legal_balls, 6);
  assert.equal(rebuilt.overs, '1.0');
  assert.equal(rebuilt.run_rate, 15);
});

test('wides are not charged to the batter', () => {
  const sb = computeScoreboard([ball(1, 1, 1, 1, 'wd')]);
  assert.equal(sb.runs, 1);
  assert.equal(sb.batting[0].runs, 0);
  assert.equal(sb.legal_balls, 0);
});

test('a new innings starts a fresh scoreline but keeps the history', () => {
  const balls = [ball(1, 1, 1, 4), { ...ball(2, 1, 1, 6), innings: 2 }];
  const sb = computeScoreboard(balls);
  assert.equal(sb.innings, 2);
  assert.equal(sb.runs, 6);
  assert.equal(sb.innings_list.length, 2);
  assert.equal(sb.innings_list[0].runs, 4);
});

test('the predictable over is the one that has not started', () => {
  // First ball of an over is still to come: that over is open.
  assert.deepEqual(predictableOver({ innings: 3, over_no: 2, ball_in_over: 1 }), { innings: 3, over: 2 });
  // Mid-over: the next over is the open one.
  assert.deepEqual(predictableOver({ innings: 3, over_no: 2, ball_in_over: 4 }), { innings: 3, over: 3 });
  // Last over of an innings in progress: the next innings' first over is open.
  assert.deepEqual(predictableOver({ innings: 3, over_no: OVERS_PER_INNINGS, ball_in_over: 6 }), { innings: 4, over: 1 });
});

test('batting figures reset when a new match starts', () => {
  assert.equal(INNINGS_PER_MATCH, 2);
  assert.equal(matchCycle(1), 1);
  assert.equal(matchCycle(2), 1);
  assert.equal(matchCycle(3), 2);

  const b = (seq, innings, runs) => ({ seq, innings, over_no: 1, ball_in_over: seq, runs, extra: null, is_wicket: false, batsman: 'Arjun Rao', bowler: 'Neel Kulkarni' });
  // Innings 1 and 2 are one match: the batter's runs add up.
  let sb = [b(1, 1, 6), b(2, 2, 4)].reduce((acc, x) => applyBall(acc, x), emptyScoreboard());
  assert.equal(sb.batting[0].runs, 10);
  assert.equal(sb.innings_list.length, 2);
  // Innings 3 starts a new match: figures start again, history does not pile up.
  sb = applyBall(sb, b(3, 3, 2));
  assert.equal(sb.batting[0].runs, 2);
  assert.equal(sb.innings_list.length, 1);
  assert.equal(sb.innings, 3);
});
