const router = require('express').Router();
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const { z } = require('zod');
const { Question, Subject, Chapter, Topic, Attempt, QTYPES, DIFFICULTIES, STATUSES } = require('../models');
const { wrap, auth, allow, permit, validate, audit, uploader, HttpError } = require('../middleware');
const { checkPlacement } = require('../services/scope');
const { norm } = require('../services/grading');
const { notify, notifyRole } = require('../services/notify');
const { id } = require('./auth');

router.use(auth, allow('admin', 'teacher'), permit('manageQuestions'));
const optional = s => z.preprocess(v => v === '' || v === null ? undefined : v, s.optional());
const schema = z.object({
  title: z.string().trim().min(3).max(2000), description: z.string().max(5000).optional(), imageUrl: z.string().regex(/^(\/uploads\/[\w.-]+)?$/).optional(),
  subject: id, chapter: optional(id), topic: optional(id), type: z.enum(QTYPES),
  options: z.array(z.object({ key: z.string().min(1).max(4), text: z.string().trim().min(1).max(1000) })).max(8).default([]),
  correct: z.array(z.string().trim().min(1).max(500)).min(1, 'give the correct answer'), tolerance: z.number().min(0).default(0),
  explanation: z.string().max(5000).optional(), difficulty: z.enum(DIFFICULTIES), marks: z.number().min(0.25).max(100),
  negativeMarks: z.number().min(0).max(100).default(0), examYear: optional(z.number().int().min(1990).max(2200)), submit: z.boolean().optional(),
});

function checkAnswer(q) {
  const choice = ['mcq', 'multi', 'image', 'diagram'].includes(q.type);
  if (q.type === 'truefalse') q.options = [{ key: 'T', text: 'True' }, { key: 'F', text: 'False' }];
  if (choice || q.type === 'truefalse') {
    if (choice && q.options.length < 4) throw new HttpError(400, 'Choice questions need at least four options');
    const keys = q.options.map(o => o.key);
    if (new Set(keys).size !== keys.length) throw new HttpError(400, 'Option keys must be unique');
    if (!q.correct.every(c => keys.includes(c))) throw new HttpError(400, 'Correct answer must be one of the option keys');
    if (q.type !== 'multi' && q.correct.length !== 1) throw new HttpError(400, 'Exactly one correct answer is allowed');
  } else q.options = [];
  if (q.type === 'numerical' && !q.correct.every(c => Number.isFinite(Number(c)))) throw new HttpError(400, 'Numerical answers must be numbers');
  if (['image', 'diagram'].includes(q.type) && !q.imageUrl) throw new HttpError(400, 'Upload an image for this question type');
}
const hashOf = q => crypto.createHash('sha256').update([q.subject, q.type, norm(q.title), norm(q.description), q.imageUrl || '', ...q.options.map(o => norm(o.text)).sort()].join('|')).digest('hex');

async function prepare(user, data) {
  const { submit, ...q } = data;
  const subject = await checkPlacement(user, q);
  checkAnswer(q);
  q.category = subject.category;
  q.hash = hashOf(q);
  // admin questions are approved directly; every teacher change must be re-approved
  q.status = user.role === 'admin' ? 'approved' : submit ? 'pending' : 'draft';
  q.chapter ||= null; q.topic ||= null; q.reviewNote = '';
  return q;
}
async function save(req, data, existing) {
  const q = await prepare(req.user, data);
  if (await Question.exists({ hash: q.hash, ...(existing ? { _id: { $ne: existing._id } } : {}) })) throw new HttpError(409, 'This question already exists in the bank');
  const doc = existing ? Object.assign(existing, q) : new Question({ ...q, createdBy: req.user._id });
  await doc.save();
  return doc;
}
const announce = count => notifyRole({ role: 'admin' }, 'approval', `${count} question(s) waiting for approval`, '/manage/questions');

function filterFor(req) {
  const f = {};
  for (const k of ['category', 'subject', 'chapter', 'topic', 'difficulty', 'type', 'status', 'examYear']) if (req.query[k]) f[k] = req.query[k];
  if (req.query.search) f.title = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  if (req.user.role === 'teacher') f.createdBy = req.user._id;
  else if (req.query.createdBy) f.createdBy = req.query.createdBy;
  return f;
}
const own = async req => {
  const q = await Question.findById(req.params.id);
  if (!q || (req.user.role === 'teacher' && String(q.createdBy) !== String(req.user._id))) throw new HttpError(404, 'Question not found');
  return q;
};

router.get('/', wrap(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1), size = Math.min(500, Number(req.query.size) || 25), filter = filterFor(req);
  const [items, total] = await Promise.all([
    Question.find(filter).sort({ createdAt: -1 }).skip((page - 1) * size).limit(size).populate('subject chapter topic createdBy', 'name').lean(),
    Question.countDocuments(filter)]);
  res.json({ items, total, page, size });
}));
router.post('/', validate(schema), wrap(async (req, res) => {
  const doc = await save(req, req.body);
  await audit(req, 'create', 'Question', doc._id); if (doc.status === 'pending') await announce(1);
  res.status(201).json(doc);
}));
router.put('/:id', validate(schema), wrap(async (req, res) => {
  const existing = await own(req);
  if (req.user.role === 'teacher') await checkPlacement(req.user, existing);
  const doc = await save(req, req.body, existing);
  await audit(req, 'update', 'Question', doc._id); if (doc.status === 'pending') await announce(1);
  res.json(doc);
}));
router.delete('/:id', wrap(async (req, res) => {
  const q = await own(req);
  await q.deleteOne(); // past attempts keep their own snapshot
  await audit(req, 'delete', 'Question', q._id); res.json({ ok: true });
}));
router.post('/:id/submit', wrap(async (req, res) => {
  const q = await own(req);
  if (!['draft', 'rejected'].includes(q.status)) throw new HttpError(409, 'Only draft or rejected questions can be submitted');
  q.status = 'pending'; await q.save(); await announce(1); res.json(q);
}));
router.post('/:id/review', allow('admin'), validate(z.object({ status: z.enum(['approved', 'rejected']), note: z.string().max(500).optional() })), wrap(async (req, res) => {
  const q = await own(req);
  q.status = req.body.status; q.reviewNote = req.body.note || ''; await q.save();
  await notify([q.createdBy], 'review', `Question ${q.status}: ${q.title.slice(0, 60)}${q.reviewNote ? ' - ' + q.reviewNote : ''}`, '/manage/questions');
  await audit(req, q.status, 'Question', q._id); res.json(q);
}));
router.get('/stats/accuracy', wrap(async (req, res) => {
  const questions = await Question.find(filterFor(req)).select('title difficulty').lean();
  const stats = new Map(questions.map(q => [String(q._id), { _id: q._id, title: q.title, difficulty: q.difficulty, shown: 0, correct: 0, incorrect: 0 }]));
  for await (const a of Attempt.find({ status: 'submitted', 'items.question': { $in: questions.map(q => q._id) } }).select('items.question items.outcome').lean().cursor())
    for (const i of a.items) { const s = stats.get(String(i.question)); if (!s) continue; s.shown++; if (i.outcome !== 'unattempted') s[i.outcome]++; }
  res.json([...stats.values()].filter(s => s.shown).map(s => ({ ...s, accuracy: s.correct + s.incorrect ? Math.round(s.correct / (s.correct + s.incorrect) * 100) : 0 })).sort((a, b) => b.shown - a.shown));
}));

router.post('/image', uploader('public', ['.png', '.jpg', '.jpeg', '.webp'], 5), (req, res, next) =>
  req.file ? res.json({ url: `/uploads/${path.basename(req.file.path)}` }) : next(new HttpError(400, 'Choose an image')));

const COLUMNS = ['title', 'description', 'category', 'subject', 'chapter', 'topic', 'type', 'optionA', 'optionB', 'optionC', 'optionD', 'optionE', 'correct', 'explanation', 'difficulty', 'marks', 'negativeMarks', 'examYear'];
const safeCell = v => typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; // spreadsheet formula injection
async function send(res, rows, format) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('questions');
  ws.columns = COLUMNS.map(c => ({ header: c, key: c, width: 20 }));
  rows.forEach(r => ws.addRow(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safeCell(v)]))));
  const type = format === 'csv' ? 'csv' : 'xlsx';
  res.attachment(`questions.${type}`); await wb[type].write(res); res.end();
}
router.get('/export', wrap(async (req, res) => {
  const list = await Question.find(filterFor(req)).populate('category subject chapter topic', 'name').lean();
  await send(res, list.map(q => ({
    ...q, category: q.category?.name, subject: q.subject?.name, chapter: q.chapter?.name, topic: q.topic?.name, correct: q.correct.join('|'),
    ...Object.fromEntries(q.options.map(o => [`option${o.key}`, o.text])),
  })), req.query.format);
}));
router.get('/template', wrap(async (req, res) => send(res, [{
  title: 'What is 2 + 2?', category: 'CMAT Preparation', subject: 'Quantitative Ability', type: 'mcq',
  optionA: '3', optionB: '4', optionC: '5', optionD: '6', correct: 'B', explanation: '2 + 2 = 4', difficulty: 'easy', marks: 1, negativeMarks: 0.25,
}], req.query.format)));

router.post('/import', uploader('tmp', ['.csv', '.xlsx'], 5), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose a CSV or XLSX file');
  try {
    const wb = new ExcelJS.Workbook();
    const ws = req.file.path.endsWith('.csv') ? await wb.csv.readFile(req.file.path, { map: v => v }) : (await wb.xlsx.readFile(req.file.path)).worksheets[0];
    if (!ws || ws.rowCount > 2001) throw new HttpError(400, 'File is empty or has more than 2000 rows');
    // tolerant headers: "Subject", " subject ", "Option A", "negative_marks" and a leading BOM all work
    const key = t => t.replace(/^\uFEFF/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const canon = Object.fromEntries(COLUMNS.map(c => [key(c), c]));
    const header = []; ws.getRow(1).eachCell((c, n) => header[n] = canon[key(c.text)] || c.text.trim());
    const missing = ['title', 'subject', 'correct'].filter(c => !header.includes(c));
    if (missing.length) throw new HttpError(400, `Missing column(s): ${missing.join(', ')}. Found: ${header.filter(Boolean).join(', ')}`);
    const subjects = await Subject.find().populate('category', 'name').lean();
    const errors = []; let imported = 0;
    for (let n = 2; n <= ws.rowCount; n++) {
      const r = {}; ws.getRow(n).eachCell((c, i) => r[header[i]] = c.text.trim());
      if (!r.title) continue;
      try {
        const subject = subjects.find(s => norm(s.name) === norm(r.subject) && (!r.category || norm(s.category.name) === norm(r.category)));
        if (!subject) throw new Error(`unknown subject "${r.subject}"`);
        const mayCreate = req.user.role === 'admin'; // admins can create missing chapters/topics from the file
        let chapter = r.chapter && await Chapter.findOne({ subject: subject._id, name: r.chapter });
        if (r.chapter && !chapter) { if (!mayCreate) throw new Error(`unknown chapter "${r.chapter}"`); chapter = await Chapter.create({ subject: subject._id, name: r.chapter }); }
        let topic = r.topic && chapter && await Topic.findOne({ chapter: chapter._id, name: r.topic });
        if (r.topic && chapter && !topic) { if (!mayCreate) throw new Error(`unknown topic "${r.topic}"`); topic = await Topic.create({ chapter: chapter._id, name: r.topic }); }
        const parsed = schema.safeParse({
          title: r.title, description: r.description, subject: String(subject._id), chapter: chapter ? String(chapter._id) : undefined, topic: topic ? String(topic._id) : undefined,
          type: (r.type || 'mcq').toLowerCase(), options: ['A', 'B', 'C', 'D', 'E'].filter(k => r[`option${k}`]).map(k => ({ key: k, text: r[`option${k}`] })),
          correct: String(r.correct || '').split('|').map(s => s.trim()).filter(Boolean), explanation: r.explanation,
          difficulty: (r.difficulty || 'medium').toLowerCase(), marks: Number(r.marks || 1), negativeMarks: Number(r.negativeMarks || 0),
          examYear: r.examYear ? Number(r.examYear) : undefined, submit: true,
        });
        if (!parsed.success) throw new Error(parsed.error.issues.map(i => `${i.path[0]}: ${i.message}`).join(', '));
        await save(req, parsed.data); imported++;
      } catch (e) { errors.push(`Row ${n}: ${e.message}`); }
    }
    if (imported && req.user.role === 'teacher') await announce(imported);
    await audit(req, `import ${imported}`, 'Question');
    res.json({ imported, errors });
  } finally { fs.unlink(req.file.path, () => {}); }
}));
module.exports = router;
