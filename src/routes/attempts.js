const router = require('express').Router();
const { z } = require('zod');
const { Exam, Attempt, Subject } = require('../models');
const { wrap, auth, allow, validate, HttpError } = require('../middleware');
const { buildPaper, publicAttempt, finalize, GRACE_MS } = require('../services/exam');
const { isCorrect } = require('../services/grading');
const { rank } = require('../services/analytics');
const { id } = require('./auth');

router.use(auth);
const expired = a => Date.now() > a.expiresAt.getTime() + GRACE_MS;

async function mine(req) {
  const a = await Attempt.findOne({ _id: req.params.id, student: req.user._id });
  if (!a) throw new HttpError(404, 'Attempt not found');
  return a;
}
async function running(req) {
  const a = await mine(req);
  if (a.status !== 'in-progress') throw new HttpError(409, 'This examination has already been submitted');
  if (expired(a)) { await finalize(a._id); throw new HttpError(409, 'Time is over. Your answers were submitted automatically'); }
  return a;
}

router.post('/', allow('student'), validate(z.object({ exam: id })), wrap(async (req, res) => {
  const exam = await Exam.findOne({ _id: req.body.exam, enabled: true, category: { $in: req.user.categories } });
  if (!exam) throw new HttpError(404, 'Examination not available');
  const now = new Date();
  let a = await Attempt.findOne({ exam: exam._id, student: req.user._id, status: 'in-progress' });
  if (a && (expired(a) || !exam.allowResume)) { await finalize(a._id); a = null; if (!exam.allowResume) throw new HttpError(409, 'Resuming is not permitted; the earlier attempt was submitted'); }
  if (!a) {
    if (exam.startsAt && now < exam.startsAt) throw new HttpError(409, 'This examination has not started yet');
    if (exam.endsAt && now > exam.endsAt) throw new HttpError(409, 'This examination has closed');
    if (exam.maxAttempts && await Attempt.countDocuments({ exam: exam._id, student: req.user._id }) >= exam.maxAttempts) throw new HttpError(409, 'No attempts left');
    let expiresAt = new Date(now.getTime() + exam.durationMin * 60000);
    if (exam.endsAt && exam.endsAt < expiresAt) expiresAt = exam.endsAt;
    a = await Attempt.create({ exam: exam._id, student: req.user._id, startedAt: now, expiresAt, items: await buildPaper(exam, req.user._id) });
  }
  res.status(201).json(publicAttempt(a.toObject(), exam));
}));

router.get('/history', allow('student'), wrap(async (req, res) => {
  const list = await Attempt.find({ student: req.user._id, status: 'submitted' }).sort({ submittedAt: -1 }).select('-items').populate('exam', 'title mode').lean();
  res.json(list);
}));

router.get('/:id', wrap(async (req, res) => {
  let a = await Attempt.findById(req.params.id);
  if (!a) throw new HttpError(404, 'Attempt not found');
  const exam = await Exam.findById(a.exam);
  const isOwner = String(a.student) === String(req.user._id);
  const isStaff = req.user.role === 'admin' || (req.user.role === 'teacher' && String(exam.createdBy) === String(req.user._id));
  if (!isOwner && !isStaff) throw new HttpError(404, 'Attempt not found');
  if (a.status === 'in-progress') {
    if (!expired(a)) {
      if (!isOwner) throw new HttpError(409, 'Attempt still in progress');
      if (!exam.allowResume) { /* the running page keeps its own copy; a reload ends the attempt */ a = await finalize(a._id); }
      else return res.json(publicAttempt(a.toObject(), exam));
    } else a = await finalize(a._id);
  }
  // Mock papers: hold back the answer key while the exam window is still open to other students.
  const reveal = isStaff || exam.mode === 'practice' || !exam.endsAt || exam.endsAt < new Date();
  const names = Object.fromEntries((await Subject.find().select('name').lean()).map(s => [String(s._id), s.name]));
  const subjects = {};
  for (const i of a.items) {
    const s = subjects[i.snapshot.subject] ||= { subject: names[i.snapshot.subject] || 'Subject', total: 0, correct: 0, incorrect: 0, unattempted: 0, marks: 0 };
    s.total++; s[i.outcome]++; s.marks = Math.round((s.marks + i.awarded) * 100) / 100;
  }
  const others = await Attempt.find({ exam: exam._id, status: 'submitted' }).select('student exam result').lean();
  const ranking = rank(others);
  const scores = others.map(o => o.result?.percentage ?? 0);
  const result = a.toObject();
  res.json({
    _id: a._id, status: a.status, submittedAt: a.submittedAt, result: a.result, answersHidden: !reveal,
    exam: { _id: exam._id, title: exam.title, mode: exam.mode }, subjects: Object.values(subjects),
    comparison: { participants: ranking.length, rank: ranking.find(r => r.student === String(a.student))?.rank,
      average: scores.length ? Math.round(scores.reduce((x, y) => x + y, 0) / scores.length * 100) / 100 : 0, highest: Math.max(0, ...scores) },
    items: result.items.map(i => {
      const { correct, explanation, tolerance, ...safe } = i.snapshot;
      return { ...safe, response: i.response, outcome: i.outcome, awarded: i.awarded, bookmarked: i.bookmarked, ...(reveal ? { correct, explanation } : {}) };
    }),
  });
}));

router.patch('/:id/answer', allow('student'), validate(z.object({
  index: z.number().int().min(0), response: z.array(z.string().max(500)).max(8).optional(), marked: z.boolean().optional(),
  bookmarked: z.boolean().optional(), seconds: z.number().min(0).max(36000).optional(),
})), wrap(async (req, res) => {
  const a = await running(req);
  const { index, ...patch } = req.body;
  const item = a.items[index];
  if (!item) throw new HttpError(400, 'Question not found in this attempt');
  if (item.checked) delete patch.response; // answer is locked once feedback has been shown
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`items.${index}.${k}`, v]));
  const r = await Attempt.updateOne({ _id: a._id, status: 'in-progress', [`items.${index}.checked`]: item.checked }, { $set: set });
  if (!r.matchedCount) throw new HttpError(409, 'The attempt changed, please reload');
  res.json({ saved: true });
}));

router.post('/:id/check', allow('student'), validate(z.object({ index: z.number().int().min(0), response: z.array(z.string().max(500)).min(1).max(8) })), wrap(async (req, res) => {
  const a = await running(req);
  const exam = await Exam.findById(a.exam);
  if (exam.mode !== 'practice' || !exam.instantFeedback) throw new HttpError(403, 'Feedback is not available during this examination');
  const item = a.items[req.body.index];
  if (!item) throw new HttpError(400, 'Question not found in this attempt');
  if (!item.checked) { item.response = req.body.response; item.checked = true; await a.save(); }
  const s = item.snapshot;
  res.json({ correct: s.correct, explanation: s.explanation, isCorrect: isCorrect(s, item.response) });
}));

router.post('/:id/submit', allow('student'), wrap(async (req, res) => {
  const a = await mine(req);
  const done = a.status === 'submitted' ? a : await finalize(a._id);
  res.json({ _id: done._id, status: done.status });
}));
module.exports = router;
