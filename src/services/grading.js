// Pure server-side grading (unit tested).
const round = n => Math.round(n * 100) / 100;
const norm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const TEXT = ['fill', 'short'];

function isCorrect(q, response) {
  const r = (response || []).filter(v => norm(v) !== '');
  if (!r.length) return null; // unattempted
  if (q.type === 'numerical') {
    const v = Number(r[0]);
    return Number.isFinite(v) && q.correct.some(c => Math.abs(v - Number(c)) <= (q.tolerance || 0) + 1e-9);
  }
  if (TEXT.includes(q.type)) return q.correct.some(c => norm(c) === norm(r[0]));
  const a = new Set(r), b = new Set(q.correct);
  return a.size === b.size && [...a].every(k => b.has(k));
}

function grade(items, { negativeEnabled = true, totalMarks, passPercentage = 40 } = {}) {
  const raw = items.reduce((s, i) => s + i.snapshot.marks, 0);
  const scale = totalMarks && raw ? totalMarks / raw : 1;
  let score = 0, correct = 0, incorrect = 0, unattempted = 0, time = 0;
  const graded = items.map(i => {
    const ok = isCorrect(i.snapshot, i.response);
    let awarded = 0, outcome;
    if (ok === null) { unattempted++; outcome = 'unattempted'; }
    else if (ok) { correct++; outcome = 'correct'; awarded = i.snapshot.marks * scale; }
    else { incorrect++; outcome = 'incorrect'; awarded = negativeEnabled ? -(i.snapshot.negativeMarks || 0) * scale : 0; }
    score += awarded; time += i.seconds || 0;
    return { outcome, awarded: round(awarded) };
  });
  const total = round(raw * scale);
  const percentage = total ? round(Math.max(0, score) / total * 100) : 0;
  const attempted = correct + incorrect;
  return {
    items: graded,
    summary: {
      totalMarks: total, obtainedMarks: round(score), percentage, correct, incorrect, unattempted,
      accuracy: attempted ? round(correct / attempted * 100) : 0, answerSeconds: time, passed: percentage >= passPercentage,
    },
  };
}
module.exports = { isCorrect, grade, round, norm };
