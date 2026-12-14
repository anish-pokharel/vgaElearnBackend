const { round } = require('./grading');

/** Aggregate graded attempts (lean docs). */
function summarize(attempts) {
  const tally = () => ({ attempted: 0, correct: 0, incorrect: 0, seconds: 0 });
  const total = tally(), bySubject = {}, byChapter = {}, byTopic = {}, byDifficulty = {};
  let unattempted = 0;
  const add = (map, key, i) => { if (!key) return; const t = map[key] ||= tally(); t.attempted++; t[i.outcome]++; t.seconds += i.seconds || 0; };
  for (const a of attempts) for (const i of a.items) {
    if (i.outcome === 'unattempted') { unattempted++; continue; }
    total.attempted++; total[i.outcome]++; total.seconds += i.seconds || 0;
    add(bySubject, i.snapshot.subject, i); add(byChapter, i.snapshot.chapter, i);
    add(byTopic, i.snapshot.topic, i); add(byDifficulty, i.snapshot.difficulty, i);
  }
  const acc = t => ({ ...t, accuracy: t.attempted ? round(t.correct / t.attempted * 100) : 0 });
  const list = map => Object.entries(map).map(([id, t]) => ({ id, ...acc(t) }));
  const pct = attempts.map(a => a.result.percentage), marks = attempts.map(a => a.result.obtainedMarks);
  const avg = x => x.length ? round(x.reduce((s, v) => s + v, 0) / x.length) : 0;
  return {
    tests: attempts.length, ...acc(total), unattempted,
    averagePercentage: avg(pct), highestPercentage: pct.length ? Math.max(...pct) : 0,
    averageMarks: avg(marks), highestMarks: marks.length ? Math.max(...marks) : 0,
    secondsPerQuestion: total.attempted ? round(total.seconds / total.attempted) : 0,
    bySubject: list(bySubject), byChapter: list(byChapter), byTopic: list(byTopic), byDifficulty: list(byDifficulty),
  };
}

/** Ranking: sum of best score per exam, so repeating a practice test cannot inflate rank. */
function rank(attempts) {
  const best = new Map();
  for (const a of attempts) {
    const k = `${a.student}|${a.exam}`;
    if (!best.has(k) || a.result.obtainedMarks > best.get(k).result.obtainedMarks) best.set(k, a);
  }
  const users = new Map();
  for (const a of best.values()) {
    const u = users.get(String(a.student)) || { student: String(a.student), score: 0, correct: 0, answered: 0, seconds: 0 };
    u.score += a.result.obtainedMarks; u.correct += a.result.correct; u.answered += a.result.correct + a.result.incorrect; u.seconds += a.result.timeSeconds || 0;
    users.set(u.student, u);
  }
  return [...users.values()]
    .map(u => ({ student: u.student, score: round(u.score), accuracy: u.answered ? round(u.correct / u.answered * 100) : 0, seconds: u.seconds }))
    .sort((a, b) => b.score - a.score || b.accuracy - a.accuracy || a.seconds - b.seconds)
    .map((u, i) => ({ rank: i + 1, ...u }));
}
module.exports = { summarize, rank };
