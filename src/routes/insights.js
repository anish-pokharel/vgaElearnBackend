const router = require('express').Router();
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { User, Category, Subject, Chapter, Topic, Question, Exam, Attempt, TopicLevel, Material, Notification, AuditLog } = require('../models');
const { wrap, auth, allow, HttpError } = require('../middleware');
const { summarize, rank } = require('../services/analytics');
const { LEVEL_NAMES } = require('../services/adaptive');
const { round } = require('../services/grading');

router.use(auth);
const nameMap = async model => Object.fromEntries((await model.find().select('name').lean()).map(x => [String(x._id), x.name]));
const named = (list, map) => list.map(x => ({ ...x, name: map[x.id] || 'Removed' }));

async function studentReport(studentId) {
  const attempts = await Attempt.find({ student: studentId, status: 'submitted' }).sort({ submittedAt: 1 }).populate('exam', 'title').lean();
  const s = summarize(attempts);
  const [subjects, chapters, topics, levels] = await Promise.all([nameMap(Subject), nameMap(Chapter), nameMap(Topic), TopicLevel.find({ student: studentId }).lean()]);
  const byLevel = {};
  for (const l of levels) (byLevel[String(l.subject)] ||= []).push(l);
  const subjectLevels = Object.entries(byLevel).map(([id, ls]) => {
    const level = Math.round(ls.reduce((a, b) => a + b.level, 0) / ls.length);
    return { id, name: subjects[id], level, label: LEVEL_NAMES[level - 1], topics: ls.map(l => ({ name: topics[String(l.topic)] || 'General', level: l.level, label: LEVEL_NAMES[l.level - 1] })) };
  });
  const overall = subjectLevels.length ? Math.round(subjectLevels.reduce((a, b) => a + b.level, 0) / subjectLevels.length) : 1;
  const weak = named(s.byTopic.filter(t => t.attempted >= 3 && t.accuracy < 50), topics).sort((a, b) => a.accuracy - b.accuracy);
  const materials = weak.length ? await Material.find({ topic: { $in: weak.map(w => w.id) } }).select('title topic').lean() : [];
  return {
    ...s, bySubject: named(s.bySubject, subjects), byChapter: named(s.byChapter, chapters), byTopic: named(s.byTopic, topics),
    level: LEVEL_NAMES[overall - 1], subjectLevels,
    weakTopics: weak.map(w => ({ ...w, materials: materials.filter(m => String(m.topic) === w.id) })),
    history: attempts.map(a => ({ _id: a._id, exam: a.exam?.title, at: a.submittedAt, ...a.result })),
  };
}

router.get('/me', allow('student'), wrap(async (req, res) => {
  const report = await studentReport(req.user._id);
  const done = new Set((await Attempt.find({ student: req.user._id }).distinct('exam')).map(String));
  const weakSubjects = new Set(report.bySubject.filter(s => s.accuracy < 60).map(s => s.id));
  const now = new Date();
  const exams = await Exam.find({ enabled: true, category: { $in: req.user.categories } }).populate('category', 'name').lean();
  const open = exams.filter(e => (!e.endsAt || e.endsAt > now));
  const score = e => (e.distribution.some(d => weakSubjects.has(String(d.subject))) ? 2 : 0) + (done.has(String(e._id)) ? 0 : 1);
  res.json({ ...report, available: open.length,
    categories: await Category.find({ _id: { $in: req.user.categories } }).select('name').lean(),
    recommended: open.sort((a, b) => score(b) - score(a)).slice(0, 5).map(e => ({ _id: e._id, title: e.title, mode: e.mode, category: e.category?.name })) });
}));

router.get('/students/:id', allow('admin'), wrap(async (req, res) => res.json(await studentReport(req.params.id))));

router.get('/dashboard', allow('admin', 'teacher'), wrap(async (req, res) => {
  const teacher = req.user.role === 'teacher' ? req.user._id : null;
  const mine = teacher ? { createdBy: teacher } : {};
  const examIds = teacher ? (await Exam.find(mine).select('_id').lean()).map(e => e._id) : null;
  const attemptFilter = examIds ? { exam: { $in: examIds } } : {};
  const [students, teachers, courses, questions, approved, pending, exams, attempts, submitted, activity] = await Promise.all([
    teacher ? Attempt.distinct('student', attemptFilter).then(x => x.length) : User.countDocuments({ role: 'student' }),
    User.countDocuments({ role: 'teacher' }), Category.countDocuments({ active: true }),
    Question.countDocuments(mine), Question.countDocuments({ ...mine, status: 'approved' }), Question.countDocuments({ ...mine, status: 'pending' }),
    Exam.countDocuments(mine), Attempt.countDocuments(attemptFilter),
    Attempt.find({ ...attemptFilter, status: 'submitted' }).sort({ submittedAt: -1 }).limit(2000).populate('exam', 'title').populate('student', 'name').lean(),
    AuditLog.find(teacher ? { user: teacher } : {}).sort({ createdAt: -1 }).limit(10).populate('user', 'name').lean(),
  ]);
  const perDay = {};
  for (const a of submitted) { const d = a.submittedAt.toISOString().slice(0, 10); (perDay[d] ||= []).push(a.result.percentage); }
  const avg = x => round(x.reduce((s, v) => s + v, 0) / (x.length || 1));
  res.json({
    stats: { students, ...(teacher ? {} : { teachers, courses }), questions, approved, pending, exams, attempts,
      averageScore: avg(submitted.map(a => a.result.percentage)), passRate: submitted.length ? round(submitted.filter(a => a.result.passed).length / submitted.length * 100) : 0 },
    trend: Object.entries(perDay).sort().slice(-30).map(([date, v]) => ({ date, average: avg(v), attempts: v.length })),
    recent: submitted.slice(0, 8).map(a => ({ student: a.student?.name, exam: a.exam?.title, percentage: a.result.percentage, at: a.submittedAt })),
    activity: activity.map(l => ({ user: l.user?.name, action: l.action, entity: l.entity, at: l.createdAt })),
  });
}));

async function reportRows(type) {
  const submitted = () => Attempt.find({ status: 'submitted' }).populate('student', 'name email').populate('exam', 'title').lean();
  if (type === 'students') {
    const all = await submitted(), groups = new Map();
    for (const a of all) if (a.student) (groups.get(a.student.email) || groups.set(a.student.email, []).get(a.student.email)).push(a);
    return [...groups.values()].map(g => { const s = summarize(g); return { Student: g[0].student.name, Email: g[0].student.email, Tests: s.tests, 'Average %': s.averagePercentage, 'Highest %': s.highestPercentage, 'Accuracy %': s.accuracy }; });
  }
  if (type === 'subjects') { const names = await nameMap(Subject); return summarize(await submitted()).bySubject.map(s => ({ Subject: names[s.id], Answered: s.attempted, Correct: s.correct, Incorrect: s.incorrect, 'Accuracy %': s.accuracy })); }
  if (type === 'teachers') return Promise.all((await User.find({ role: 'teacher' }).lean()).map(async t => ({
    Teacher: t.name, Questions: await Question.countDocuments({ createdBy: t._id }), Approved: await Question.countDocuments({ createdBy: t._id, status: 'approved' }),
    Pending: await Question.countDocuments({ createdBy: t._id, status: 'pending' }), Examinations: await Exam.countDocuments({ createdBy: t._id }), Materials: await Material.countDocuments({ createdBy: t._id }),
  })));
  if (type === 'participation') {
    const all = await submitted();
    return (await Exam.find().lean()).map(e => { const a = all.filter(x => String(x.exam?._id) === String(e._id)); return { Examination: e.title, Attempts: a.length, Students: new Set(a.map(x => String(x.student?._id))).size, 'Average %': summarize(a).averagePercentage, Passed: a.filter(x => x.result.passed).length }; });
  }
  if (type === 'questions') {
    const stats = {};
    for (const a of await submitted()) for (const i of a.items) if (i.outcome !== 'unattempted') { const s = stats[i.question] ||= { Question: i.snapshot.title, Answered: 0, Correct: 0 }; s.Answered++; if (i.outcome === 'correct') s.Correct++; }
    return Object.values(stats).map(s => ({ ...s, 'Accuracy %': round(s.Correct / s.Answered * 100) }));
  }
  throw new HttpError(404, 'Unknown report');
}
router.get('/reports/:type', allow('admin'), wrap(async (req, res) => {
  const rows = await reportRows(req.params.type), format = req.query.format, title = `${req.params.type} report`;
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('report');
    ws.columns = Object.keys(rows[0] || { Empty: 1 }).map(k => ({ header: k, key: k, width: 24 }));
    rows.forEach(r => ws.addRow(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v]))));
    res.attachment(`${req.params.type}.xlsx`); await wb.xlsx.write(res); return res.end();
  }
  if (format === 'pdf') {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    res.attachment(`${req.params.type}.pdf`); doc.pipe(res);
    doc.fontSize(16).text(title.toUpperCase()).fontSize(9).text(`Generated ${new Date().toISOString()}`).moveDown();
    if (!rows.length) doc.text('No data yet.');
    // one block per record keeps long text readable (default PDF fonts do not include Devanagari)
    for (const r of rows) doc.fontSize(10).text(Object.entries(r).map(([k, v]) => `${k}: ${v}`).join('   |   ')).moveDown(0.5);
    return doc.end();
  }
  res.json(rows);
}));

router.get('/leaderboard', wrap(async (req, res) => {
  const filter = { status: 'submitted' };
  const days = { daily: 1, weekly: 7, monthly: 30 }[req.query.period];
  if (days) filter.submittedAt = { $gte: new Date(Date.now() - days * 86400000) };
  if (req.query.exam) filter.exam = req.query.exam;
  let attempts = await Attempt.find(filter).select(req.query.subject ? 'student exam result items' : 'student exam result').lean();
  if (req.query.subject) attempts = attempts.flatMap(a => {
    const items = a.items.filter(i => i.snapshot.subject === req.query.subject);
    if (!items.length) return [];
    return [{ student: a.student, exam: a.exam, result: { obtainedMarks: items.reduce((s, i) => s + i.awarded, 0), correct: items.filter(i => i.outcome === 'correct').length,
      incorrect: items.filter(i => i.outcome === 'incorrect').length, timeSeconds: items.reduce((s, i) => s + i.seconds, 0) } }];
  });
  const ranking = rank(attempts);
  const top = ranking.slice(0, 50), me = ranking.find(r => r.student === String(req.user._id));
  if (me && me.rank > 50) top.push(me);
  const users = await User.find({ _id: { $in: top.map(t => t.student) } }).select('name avatar hideFromLeaderboard').lean();
  res.json(top.map(({ student, seconds, ...r }) => {
    const u = users.find(x => String(x._id) === student), self = student === String(req.user._id);
    const hidden = u?.hideFromLeaderboard && !self && req.user.role !== 'admin';
    return { ...r, self, name: hidden ? 'Anonymous student' : u?.name || 'Removed', avatar: hidden ? null : u?.avatar };
  }));
}));

router.get('/notifications', wrap(async (req, res) => {
  const [items, unread] = await Promise.all([Notification.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(50), Notification.countDocuments({ user: req.user._id, read: false })]);
  res.json({ items, unread });
}));
router.post('/notifications/read', wrap(async (req, res) => { await Notification.updateMany({ user: req.user._id }, { read: true }); res.json({ ok: true }); }));

module.exports = { router, studentReport };
