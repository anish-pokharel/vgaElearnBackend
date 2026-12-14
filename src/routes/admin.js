const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { User, Question, Exam, Attempt, Category, AuditLog } = require('../models');
const { wrap, auth, allow, validate, audit, HttpError } = require('../middleware');
const { id, password, publicUser } = require('./auth');
const { summarize } = require('../services/analytics');
const { notifyRole } = require('../services/notify');

router.use(auth, allow('admin'));
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fields = {
  name: z.string().trim().min(2).max(80), email: z.string().email(), phone: z.string().max(20).optional(),
  qualification: z.string().max(120).optional(), active: z.boolean().optional(),
  categories: z.array(id).optional(), subjects: z.array(id).optional(),
  permissions: z.object({ manageQuestions: z.boolean(), manageMaterials: z.boolean(), manageExams: z.boolean() }).optional(),
};

router.get('/users', wrap(async (req, res) => {
  const filter = {};
  if (req.query.role) filter.role = req.query.role;
  if (req.query.search) filter.$or = ['name', 'email'].map(f => ({ [f]: new RegExp(escape(req.query.search), 'i') }));
  res.json(await User.find(filter).sort({ createdAt: -1 }).limit(500).populate('categories subjects', 'name'));
}));
router.post('/users', validate(z.object({ ...fields, role: z.enum(['teacher', 'student', 'admin']), password })), wrap(async (req, res) => {
  const { password: pw, ...data } = req.body;
  const user = await User.create({ ...data, passwordHash: await bcrypt.hash(pw, 12) });
  if (user.role === 'teacher') await notifyRole({ role: 'admin' }, 'registration', `New teacher registered: ${user.name}`, '/admin/users');
  await audit(req, 'create', 'User', user._id);
  res.status(201).json(publicUser(user));
}));
router.put('/users/:id', validate(z.object({ ...fields, password: password.optional() }).partial()), wrap(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  if (String(user._id) === String(req.user._id) && req.body.active === false) throw new HttpError(400, 'You cannot deactivate yourself');
  const { password: pw, ...data } = req.body;
  Object.assign(user, data);
  if (pw) { user.passwordHash = await bcrypt.hash(pw, 12); user.tokenVersion++; }
  await user.save(); await audit(req, 'update', 'User', user._id);
  res.json(publicUser(user));
}));
// Delete: accounts with history are deactivated so results and authorship stay intact.
router.delete('/users/:id', wrap(async (req, res) => {
  if (req.params.id === String(req.user._id)) throw new HttpError(400, 'You cannot delete yourself');
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  const used = await Question.exists({ createdBy: user._id }) || await Attempt.exists({ student: user._id }) || await Exam.exists({ createdBy: user._id });
  if (used) { user.active = false; user.tokenVersion++; await user.save(); } else await user.deleteOne();
  await audit(req, used ? 'deactivate' : 'delete', 'User', user._id);
  res.json({ deactivated: !!used });
}));
router.get('/users/:id/activity', wrap(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  const [attempts, questions, logs] = await Promise.all([
    Attempt.find({ student: user._id, status: 'submitted' }).sort({ submittedAt: -1 }).populate('exam', 'title').lean(),
    Question.find({ createdBy: user._id }).sort({ updatedAt: -1 }).limit(50).select('title status updatedAt').lean(),
    AuditLog.find({ user: user._id }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  res.json({ user: publicUser(user), summary: summarize(attempts), questions, logs,
    attempts: attempts.map(a => ({ _id: a._id, exam: a.exam?.title, submittedAt: a.submittedAt, result: a.result })) });
}));
router.get('/audit', wrap(async (req, res) => res.json(await AuditLog.find().sort({ createdAt: -1 }).limit(300).populate('user', 'name role'))));

module.exports = router;
