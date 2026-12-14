const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const { z } = require('zod');
const config = require('../config');
const { Material } = require('../models');
const { wrap, auth, allow, permit, validate, audit, uploader, HttpError } = require('../middleware');
const { checkPlacement } = require('../services/scope');
const { notifyRole } = require('../services/notify');
const { id } = require('./auth');

router.use(auth);
const optional = z.preprocess(v => v === '' ? undefined : v, id.optional());
const schema = z.object({ title: z.string().trim().min(2).max(200), kind: z.string().max(40).optional(), subject: id, chapter: optional, topic: optional, body: z.string().max(50000).optional() });
const visible = user => user.role === 'admin' ? {} : user.role === 'teacher' ? { subject: { $in: user.subjects } } : { category: { $in: user.categories } };

router.get('/', wrap(async (req, res) => {
  const f = {};
  for (const k of ['category', 'subject', 'chapter', 'kind']) if (req.query[k]) f[k] = req.query[k];
  res.json(await Material.find({ $and: [visible(req.user), f] }).sort({ createdAt: -1 }).populate('category subject chapter createdBy', 'name'));
}));
const FILES = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx', '.ppt', '.pptx', '.txt', '.xlsx'];
router.post('/', allow('admin', 'teacher'), permit('manageMaterials'), uploader('private', FILES, 20), validate(schema), wrap(async (req, res) => {
  try {
    const subject = await checkPlacement(req.user, req.body);
    if (!req.file && !req.body.body) throw new HttpError(400, 'Attach a file or write some notes');
    const doc = await Material.create({ ...req.body, category: subject.category, createdBy: req.user._id, file: req.file?.filename, originalName: req.file?.originalname });
    await notifyRole({ role: 'student', categories: subject.category }, 'material', `New study material: ${doc.title}`, '/prepare');
    await audit(req, 'create', 'Material', doc._id);
    res.status(201).json(doc);
  } catch (e) { if (req.file) fs.unlink(req.file.path, () => {}); throw e; }
}));
router.get('/:id/file', wrap(async (req, res) => {
  const m = await Material.findOne({ $and: [{ _id: req.params.id }, visible(req.user)] });
  if (!m?.file) throw new HttpError(404, 'File not found');
  res.download(path.join(config.uploadDir, 'private', path.basename(m.file)), m.originalName);
}));
router.delete('/:id', allow('admin', 'teacher'), permit('manageMaterials'), wrap(async (req, res) => {
  const m = await Material.findById(req.params.id);
  if (!m || (req.user.role === 'teacher' && String(m.createdBy) !== String(req.user._id))) throw new HttpError(404, 'Material not found');
  if (m.file) fs.unlink(path.join(config.uploadDir, 'private', path.basename(m.file)), () => {});
  await m.deleteOne(); await audit(req, 'delete', 'Material', m._id); res.json({ ok: true });
}));
module.exports = router;
