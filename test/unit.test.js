const test = require('node:test');
const assert = require('node:assert');
const { updateLevel, pickForLevel } = require('../src/services/adaptive');
const { grade, isCorrect } = require('../src/services/grading');
const { rank, summarize } = require('../src/services/analytics');

const ans = (right, total = 10) => Array.from({ length: total }, (_, i) => i < right);
test('80% or more raises the level', () => assert.equal(updateLevel({ level: 2 }, ans(8)).level, 3));
test('50-79% keeps the level', () => { assert.equal(updateLevel({ level: 2 }, ans(5)).level, 2); assert.equal(updateLevel({ level: 2 }, ans(7)).level, 2); });
test('below 50% lowers the level', () => assert.equal(updateLevel({ level: 3 }, ans(4)).level, 2));
test('one answer never moves a level', () => assert.equal(updateLevel({ level: 1 }, [true]).level, 1));
test('levels stay within 1..4', () => { assert.equal(updateLevel({ level: 4 }, ans(10)).level, 4); assert.equal(updateLevel({ level: 1 }, ans(0)).level, 1); });
test('selection follows the level and tops up when short', () => {
  const pool = ['easy', 'medium', 'hard', 'advanced'].flatMap(d => Array.from({ length: 5 }, (_, i) => ({ id: d + i, difficulty: d })));
  assert.ok(pickForLevel(pool, 1, 4).every(q => q.difficulty === 'easy'));
  assert.ok(pickForLevel(pool, 4, 6).every(q => ['hard', 'advanced'].includes(q.difficulty)));
  assert.equal(pickForLevel(pool, 1, 8).length, 8);
  assert.equal(new Set(pickForLevel(pool, 2, 20).map(q => q.id)).size, 20);
});
test('answer matching by type', () => {
  assert.equal(isCorrect({ type: 'multi', correct: ['A', 'C'] }, ['C', 'A']), true);
  assert.equal(isCorrect({ type: 'multi', correct: ['A', 'C'] }, ['A']), false);
  assert.equal(isCorrect({ type: 'numerical', correct: ['9.81'], tolerance: 0.01 }, ['9.8']), true);
  assert.equal(isCorrect({ type: 'fill', correct: ['Kathmandu'] }, ['  kathmandu ']), true);
  assert.equal(isCorrect({ type: 'mcq', correct: ['A'] }, []), null);
});
test('negative marking and scaled totals', () => {
  const item = (response) => ({ snapshot: { type: 'mcq', correct: ['A'], marks: 1, negativeMarks: 0.25 }, response, seconds: 10 });
  const r = grade([item(['A']), item(['B']), item([]), item(['A'])], { negativeEnabled: true, totalMarks: 8 }).summary;
  assert.deepEqual([r.totalMarks, r.obtainedMarks, r.correct, r.incorrect, r.unattempted, r.accuracy], [8, 3.5, 2, 1, 1, 66.67]);
});
test('ranking counts only the best attempt per exam', () => {
  const a = (student, exam, m) => ({ student, exam, result: { obtainedMarks: m, correct: m, incorrect: 0 } });
  const r = rank([a('x', 'e', 5), a('x', 'e', 6), a('y', 'e', 7)]);
  assert.deepEqual(r.map(x => [x.student, x.score]), [['y', 7], ['x', 6]]);
  assert.equal(summarize([]).accuracy, 0);
});
