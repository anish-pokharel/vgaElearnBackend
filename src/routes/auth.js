const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const config = require('../config');
const { User, Category, Subject } = require('../models');
const { wrap, auth, validate, uploader, audit, HttpError } = require('../middleware');
const { notifyRole } = require('../services/notify');

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_LIMIT || 30), message: { error: 'Too many attempts. Try again later.' } });
const id = z.string().regex(/^[a-f\d]{24}$/i, 'invalid id');
const password = z.string().min(8, 'at least 8 characters').max(72);
const sign = u => jwt.sign({ sub: String(u._id), v: u.tokenVersion }, config.secret, { expiresIn: config.jwtExpires });
const publicUser = u => { const o = u.toObject(); delete o.passwordHash; delete o.tokenVersion; return o; };

router.post('/register', limiter, validate(z.object({
  name: z.string().trim().min(2).max(80), email: z.string().email(), phone: z.string().regex(/^\+?\d{7,15}$/, 'digits only, 7 to 15'),
  password, qualification: z.string().max(120).optional(), categories: z.array(id).min(1, 'choose at least one'), subjects: z.array(id).default([]),
})), wrap(async (req, res) => {
  const { password: pw, ...data } = req.body;
  data.categories = (await Category.find({ _id: { $in: data.categories }, active: true })).map(c => c._id);
  data.subjects = (await Subject.find({ _id: { $in: data.subjects }, category: { $in: data.categories } })).map(s => s._id);
  const user = await User.create({ ...data, role: 'student', passwordHash: await bcrypt.hash(pw, 12) });
  await notifyRole({ role: 'admin' }, 'registration', `New student registered: ${user.name}`, '/admin/users');
  res.status(201).json({ token: sign(user), user: publicUser(user) });
}));

router.post('/login', limiter, validate(z.object({ email: z.string().email(), password: z.string().max(200) })), wrap(async (req, res) => {
  const user = await User.findOne({ email: req.body.email.toLowerCase() }).select('+passwordHash');
  if (!user || !user.active || !await bcrypt.compare(req.body.password, user.passwordHash)) throw new HttpError(401, 'Wrong email or password');
  req.user = user; await audit(req, 'login', 'User', user._id);
  res.json({ token: sign(user), user: publicUser(user) });
}));

router.get('/me', auth, (req, res) => res.json(publicUser(req.user)));

router.put('/me', auth, validate(z.object({
  name: z.string().trim().min(2).max(80).optional(), phone: z.string().max(20).optional(), qualification: z.string().max(120).optional(),
  categories: z.array(id).optional(), subjects: z.array(id).optional(), hideFromLeaderboard: z.boolean().optional(),
})), wrap(async (req, res) => {
  const data = { ...req.body };
  if (req.user.role !== 'student') { delete data.categories; delete data.subjects; } // teacher assignments are admin only
  Object.assign(req.user, data); await req.user.save();
  res.json(publicUser(req.user));
}));

router.put('/password', auth, validate(z.object({ current: z.string(), next: password })), wrap(async (req, res) => {
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!await bcrypt.compare(req.body.current, user.passwordHash)) throw new HttpError(400, 'Current password is wrong');
  user.passwordHash = await bcrypt.hash(req.body.next, 12); user.tokenVersion++; await user.save();
  res.json({ token: sign(user) });
}));

router.post('/avatar', auth, uploader('public', ['.png', '.jpg', '.jpeg', '.webp'], 2), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose an image');
  req.user.avatar = `/uploads/${path.basename(req.file.path)}`; await req.user.save();
  res.json(publicUser(req.user));
}));

module.exports = { router, publicUser, id, password };
