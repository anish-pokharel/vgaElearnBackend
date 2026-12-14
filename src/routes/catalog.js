const router = require('express').Router();
const { z } = require('zod');
const M = require('../models');
const { wrap, auth, allow, validate, audit, HttpError } = require('../middleware');
const { id } = require('./auth');

const name = z.string().trim().min(1).max(120);
const levels = {
  categories: { model: M.Category, schema: z.object({ name, description: z.string().max(500).optional(), active: z.boolean().optional() }), children: [['Subject', 'category'], ['Exam', 'category']] },
  subjects: { model: M.Subject, schema: z.object({ category: id, name, discipline: z.string().max(80).optional() }), children: [['Chapter', 'subject'], ['Question', 'subject'], ['Material', 'subject']] },
  chapters: { model: M.Chapter, schema: z.object({ subject: id, name }), children: [['Topic', 'chapter'], ['Question', 'chapter'], ['Material', 'chapter']] },
  topics: { model: M.Topic, schema: z.object({ chapter: id, name, subtopics: z.array(name).optional() }), children: [['Question', 'topic'], ['Material', 'topic']] },
};

// Public read: the registration page needs categories and subjects.
router.get('/', wrap(async (req, res) => {
  const [categories, subjects, chapters, topics] = await Promise.all(
    [M.Category, M.Subject, M.Chapter, M.Topic].map(m => m.find().sort({ name: 1 }).lean()));
  res.json({ categories, subjects, chapters, topics });
}));

router.use(auth, allow('admin'));
const level = req => { const l = Object.hasOwn(levels, req.params.level) && levels[req.params.level]; if (!l) throw new HttpError(404, 'Not found'); return l; };
router.post('/:level', (req, res, next) => validate(level(req).schema)(req, res, next), wrap(async (req, res) => {
  const doc = await level(req).model.create(req.body);
  await audit(req, 'create', req.params.level, doc._id); res.status(201).json(doc);
}));
router.put('/:level/:id', (req, res, next) => validate(level(req).schema.partial())(req, res, next), wrap(async (req, res) => {
  const { category, subject, chapter, ...data } = req.body; // parents are fixed after creation
  const doc = await level(req).model.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true });
  if (!doc) throw new HttpError(404, 'Not found');
  await audit(req, 'update', req.params.level, doc._id); res.json(doc);
}));
router.delete('/:level/:id', wrap(async (req, res) => {
  const l = level(req);
  for (const [child, field] of l.children)
    if (await M[child].exists({ [field]: req.params.id })) throw new HttpError(409, `Cannot delete: it still has ${child.toLowerCase()} records`);
  await l.model.findByIdAndDelete(req.params.id);
  await audit(req, 'delete', req.params.level, req.params.id); res.json({ ok: true });
}));
module.exports = router;
