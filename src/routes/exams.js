const router = require('express').Router();
const { z } = require('zod');
const { Exam, Attempt, Question, Category, Subject } = require('../models');
const { wrap, auth, allow, permit, validate, audit, HttpError } = require('../middleware');
const { checkPlacement } = require('../services/scope');
const { notifyRole } = require('../services/notify');
const { rank } = require('../services/analytics');
const { id } = require('./auth');

router.use(auth);
const optional = s => z.preprocess(v => v === '' || v === null ? undefined : v, s.optional());
const schema = z.object({
  title: z.string().trim().min(3).max(200), category: id, mode: z.enum(['practice', 'mock']), kind: z.enum(['topic', 'chapter', 'subject', 'full', 'daily', 'weekly']),
  distribution: z.array(z.object({ subject: id, chapter: optional(id), topic: optional(id), count: z.number().int().min(1).max(300) })).max(30).default([]),
  questions: z.array(id).max(300).default([]), durationMin: z.number().int().min(1).max(600), totalMarks: optional(z.number().positive()),
  passPercentage: z.number().min(0).max(100), negativeEnabled: z.boolean(), adaptive: z.boolean(), instantFeedback: z.boolean(), shuffle: z.boolean(),
  allowResume: z.boolean(), maxAttempts: z.number().int().min(0).max(100), startsAt: optional(z.coerce.date()), endsAt: optional(z.coerce.date()), enabled: z.boolean(),
});

async function prepare(user, data) {
  if (!await Category.exists({ _id: data.category })) throw new HttpError(400, 'Category not found');
  if (data.startsAt && data.endsAt && data.endsAt <= data.startsAt) throw new HttpError(400, 'End time must be after start time');
  if (!data.questions.length && !data.distribution.length) throw new HttpError(400, 'Add a question distribution or select questions');
  for (const d of data.distribution) {
    const s = await checkPlacement(user, d);
    if (String(s.category) !== data.category) throw new HttpError(400, 'Subject is outside the chosen category');
  }
  if (data.questions.length) {
    const qs = await Question.find({ _id: { $in: data.questions }, status: 'approved', category: data.category }).select('subject');
    if (qs.length !== new Set(data.questions).size) throw new HttpError(400, 'Only approved questions from this category can be used');
    if (user.role === 'teacher' && qs.some(q => !user.subjects.some(s => String(s) === String(q.subject)))) throw new HttpError(403, 'Some questions are outside your subjects');
  }
  return { ...data, totalMarks: data.totalMarks ?? null, startsAt: data.startsAt ?? null, endsAt: data.endsAt ?? null };
}
const owned = async req => {
  const e = await Exam.findById(req.params.id);
  if (!e || (req.user.role === 'teacher' && String(e.createdBy) !== String(req.user._id))) throw new HttpError(404, 'Examination not found');
  return e;
};

router.get('/', wrap(async (req, res) => {
  const f = {};
  if (req.query.category) f.category = req.query.category;
  if (req.query.mode) f.mode = req.query.mode;
  const u = req.user;
  if (u.role === 'teacher') f.createdBy = u._id;
  if (u.role === 'student') { f.enabled = true; f.category = f.category && u.categories.some(c => String(c) === f.category) ? f.category : { $in: u.categories }; }
  const exams = await Exam.find(f).sort({ createdAt: -1 }).populate('category', 'name').lean();
  if (u.role !== 'student') return res.json(exams);
  const mine = await Attempt.find({ student: u._id }).select('exam status').lean();
  const now = new Date();
  res.json(exams.map(({ questions, ...e }) => {
    const a = mine.filter(x => String(x.exam) === String(e._id));
    return { ...e, questionCount: questions.length || e.distribution.reduce((s, d) => s + d.count, 0),
      attemptsUsed: a.filter(x => x.status === 'submitted').length, inProgress: a.find(x => x.status === 'in-progress')?._id,
      open: (!e.startsAt || e.startsAt <= now) && (!e.endsAt || e.endsAt >= now) };
  }));
}));
const staff = [allow('admin', 'teacher'), permit('manageExams')];
const announce = e => e.enabled && notifyRole({ role: 'student', categories: e.category }, 'exam',
  `New examination: ${e.title}${e.startsAt ? ' (starts ' + e.startsAt.toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu' }) + ' NPT)' : ''}`, '/prepare');
router.post('/', ...staff, validate(schema), wrap(async (req, res) => {
  const e = await Exam.create({ ...await prepare(req.user, req.body), createdBy: req.user._id });
  await announce(e); await audit(req, 'create', 'Exam', e._id); res.status(201).json(e);
}));
router.put('/:id', ...staff, validate(schema), wrap(async (req, res) => {
  const e = await owned(req);
  Object.assign(e, await prepare(req.user, req.body)); await e.save();
  await audit(req, 'update', 'Exam', e._id); res.json(e);
}));
router.delete('/:id', ...staff, wrap(async (req, res) => {
  const e = await owned(req);
  if (await Attempt.exists({ exam: e._id })) { e.enabled = false; await e.save(); return res.json({ disabled: true }); }
  await e.deleteOne(); await audit(req, 'delete', 'Exam', e._id); res.json({ disabled: false });
}));
router.get('/:id/results', allow('admin', 'teacher'), wrap(async (req, res) => {
  const e = await owned(req);
  const attempts = await Attempt.find({ exam: e._id, status: 'submitted' }).sort({ submittedAt: -1 }).populate('student', 'name email').lean();
  const ranking = rank(attempts.map(a => ({ ...a, student: a.student?._id })));
  res.json({ exam: e, attempts: attempts.map(a => ({ _id: a._id, student: a.student?.name, email: a.student?.email, submittedAt: a.submittedAt, result: a.result,
    rank: ranking.find(r => r.student === String(a.student?._id))?.rank })) });
}));
module.exports = router;
