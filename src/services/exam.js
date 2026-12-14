const { Question, Attempt, TopicLevel, Exam } = require('../models');
const { pickForLevel, shuffle, updateLevel } = require('./adaptive');
const { grade } = require('./grading');
const { notify } = require('./notify');
const { HttpError } = require('../middleware');

const GRACE_MS = 5000; // network allowance after the deadline

const snapshot = (q, shuffled) => ({
  title: q.title, description: q.description, imageUrl: q.imageUrl, type: q.type,
  options: shuffled && q.type !== 'truefalse' ? shuffle(q.options.map(o => ({ key: o.key, text: o.text }))) : q.options.map(o => ({ key: o.key, text: o.text })),
  correct: [...q.correct], tolerance: q.tolerance, explanation: q.explanation, difficulty: q.difficulty,
  marks: q.marks, negativeMarks: q.negativeMarks, subject: String(q.subject), chapter: q.chapter && String(q.chapter), topic: q.topic && String(q.topic),
});

async function buildPaper(exam, studentId) {
  let chosen = [];
  if (exam.questions.length) {
    chosen = await Question.find({ _id: { $in: exam.questions }, status: 'approved' }).lean();
  } else {
    const used = new Set();
    for (const d of exam.distribution) {
      const filter = { status: 'approved', category: exam.category, subject: d.subject };
      if (d.chapter) filter.chapter = d.chapter;
      if (d.topic) filter.topic = d.topic;
      const pool = (await Question.find(filter).lean()).filter(q => !used.has(String(q._id)));
      let picked;
      if (exam.adaptive) {
        // draw per topic so each topic follows the student's own level for it
        const levels = await TopicLevel.find({ student: studentId, subject: d.subject }).lean();
        const levelOf = t => levels.find(l => String(l.topic || '') === String(t || ''))?.level || 1;
        const groups = new Map();
        for (const q of pool) { const k = String(q.topic || ''); (groups.get(k) || groups.set(k, []).get(k)).push(q); }
        const queues = shuffle([...groups]).map(([t, qs]) => pickForLevel(qs, levelOf(t), d.count));
        picked = [];
        for (let i = 0; picked.length < d.count && queues.some(x => x.length > i); i++)
          for (const queue of queues) if (queue[i] && picked.length < d.count) picked.push(queue[i]);
      } else picked = shuffle(pool).slice(0, d.count);
      picked.forEach(q => used.add(String(q._id)));
      chosen.push(...picked);
    }
  }
  if (!chosen.length) throw new HttpError(409, 'No approved questions are available for this examination yet');
  if (exam.shuffle) chosen = shuffle(chosen);
  return chosen.map(q => ({ question: q._id, snapshot: snapshot(q, exam.shuffle), response: [], marked: false, bookmarked: false, seconds: 0, checked: false }));
}

/** What a student may see while the attempt is running: never correct answers or explanations. */
function publicAttempt(a, exam) {
  return {
    _id: a._id, status: a.status, startedAt: a.startedAt, expiresAt: a.expiresAt,
    remainingSeconds: Math.max(0, Math.floor((a.expiresAt - Date.now()) / 1000)),
    exam: { _id: exam._id, title: exam.title, mode: exam.mode, instantFeedback: exam.mode === 'practice' && exam.instantFeedback, negativeEnabled: exam.negativeEnabled },
    items: a.items.map(i => {
      const { correct, explanation, tolerance, ...safe } = i.snapshot;
      return {
        question: i.question, ...safe, response: i.response, marked: i.marked, bookmarked: i.bookmarked, seconds: i.seconds, checked: i.checked,
        ...(i.checked ? { correct, explanation } : {}),
      };
    }),
  };
}

async function recordLevels(studentId, items) {
  const groups = new Map();
  for (const i of items) {
    if (i.outcome === 'unattempted') continue;
    const s = i.snapshot, key = `${s.subject}|${s.topic || ''}`;
    (groups.get(key) || groups.set(key, { subject: s.subject, topic: s.topic || null, answers: [] }).get(key)).answers.push(i.outcome === 'correct');
  }
  for (const g of groups.values()) {
    const filter = { student: studentId, subject: g.subject, topic: g.topic };
    const current = await TopicLevel.findOne(filter).lean();
    const next = updateLevel(current || { level: 1, window: [] }, g.answers);
    await TopicLevel.updateOne(filter, { $set: next }, { upsert: true });
  }
}

/** Idempotent: only the request that flips status to submitted grades the attempt. */
async function finalize(attemptId) {
  const a = await Attempt.findOneAndUpdate({ _id: attemptId, status: 'in-progress' }, { status: 'submitted', submittedAt: new Date() }, { new: true });
  if (!a) return Attempt.findById(attemptId);
  const exam = await Exam.findById(a.exam);
  const graded = grade(a.items.map(i => i.toObject()), exam);
  a.items.forEach((item, n) => Object.assign(item, graded.items[n]));
  const end = Math.min(a.submittedAt.getTime(), a.expiresAt.getTime());
  a.result = { ...graded.summary, timeSeconds: Math.round((end - a.startedAt.getTime()) / 1000) };
  await a.save();
  await recordLevels(a.student, a.items.map(i => i.toObject()));
  await notify([a.student], 'result', `Result published: ${exam.title} (${a.result.percentage}%)`, `/result/${a._id}`);
  await notify([exam.createdBy], 'participation', `A student completed "${exam.title}" with ${a.result.percentage}%`, `/manage/results/${exam._id}`);
  return a;
}

async function sweepExpired() {
  const due = await Attempt.find({ status: 'in-progress', expiresAt: { $lt: new Date(Date.now() - GRACE_MS) } }).select('_id').limit(100);
  for (const a of due) await finalize(a._id).catch(e => console.error('sweep', e.message));
}

module.exports = { buildPaper, publicAttempt, finalize, sweepExpired, GRACE_MS };
