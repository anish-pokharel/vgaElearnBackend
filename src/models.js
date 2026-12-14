const mongoose = require('mongoose');
const { Schema, model } = mongoose;
const ref = (name, extra = {}) => ({ type: Schema.Types.ObjectId, ref: name, ...extra });
const opts = { timestamps: true };

const ROLES = ['admin', 'teacher', 'student'];
const DIFFICULTIES = ['easy', 'medium', 'hard', 'advanced'];
const QTYPES = ['mcq', 'multi', 'truefalse', 'fill', 'numerical', 'short', 'image', 'diagram'];
const STATUSES = ['draft', 'pending', 'approved', 'rejected'];

const user = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: String,
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ROLES, required: true, index: true },
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 },
  avatar: String,
  qualification: String,
  categories: [ref('Category')],            // student enrolments / teacher assigned categories
  subjects: [ref('Subject')],               // preferred (student) / assigned (teacher)
  permissions: {
    manageQuestions: { type: Boolean, default: true },
    manageMaterials: { type: Boolean, default: true },
    manageExams: { type: Boolean, default: true },
  },
  hideFromLeaderboard: { type: Boolean, default: false },
}, opts);

const category = new Schema({ name: { type: String, required: true, unique: true, trim: true }, description: String, active: { type: Boolean, default: true } }, opts);
const subject = new Schema({ category: ref('Category', { required: true }), name: { type: String, required: true, trim: true }, discipline: String }, opts);
subject.index({ category: 1, name: 1, discipline: 1 }, { unique: true });
const chapter = new Schema({ subject: ref('Subject', { required: true }), name: { type: String, required: true, trim: true } }, opts);
chapter.index({ subject: 1, name: 1 }, { unique: true });
const topic = new Schema({ chapter: ref('Chapter', { required: true }), name: { type: String, required: true, trim: true }, subtopics: [String] }, opts);
topic.index({ chapter: 1, name: 1 }, { unique: true });

const question = new Schema({
  title: { type: String, required: true, trim: true },
  description: String,
  imageUrl: String,
  category: ref('Category', { required: true }),
  subject: ref('Subject', { required: true }),
  chapter: ref('Chapter'),
  topic: ref('Topic'),
  type: { type: String, enum: QTYPES, required: true },
  options: [{ _id: false, key: String, text: String }],
  correct: { type: [String], required: true },   // option keys, or accepted answers for text types
  tolerance: { type: Number, default: 0 },
  explanation: String,
  difficulty: { type: String, enum: DIFFICULTIES, default: 'medium' },
  marks: { type: Number, default: 1, min: 0.25 },
  negativeMarks: { type: Number, default: 0, min: 0 },
  examYear: Number,
  status: { type: String, enum: STATUSES, default: 'draft' },
  reviewNote: String,
  createdBy: ref('User', { required: true }),
  hash: { type: String, required: true, unique: true },
}, opts);
question.index({ subject: 1, status: 1, difficulty: 1 });
question.index({ createdBy: 1, status: 1 });

const material = new Schema({
  title: { type: String, required: true }, kind: String,
  category: ref('Category', { required: true }), subject: ref('Subject', { required: true }), chapter: ref('Chapter'), topic: ref('Topic'),
  body: String, file: String, originalName: String, createdBy: ref('User'),
}, opts);

const exam = new Schema({
  title: { type: String, required: true },
  category: ref('Category', { required: true }),
  mode: { type: String, enum: ['practice', 'mock'], default: 'practice' },
  kind: { type: String, enum: ['topic', 'chapter', 'subject', 'full', 'daily', 'weekly'], default: 'subject' },
  distribution: [{ _id: false, subject: ref('Subject'), chapter: ref('Chapter'), topic: ref('Topic'), count: Number }],
  questions: [ref('Question')],   // fixed paper; when empty, questions are drawn from distribution
  durationMin: { type: Number, default: 30, min: 1 },
  totalMarks: Number,             // optional: question marks are scaled to this total
  passPercentage: { type: Number, default: 40 },
  negativeEnabled: { type: Boolean, default: true },
  adaptive: { type: Boolean, default: false },
  instantFeedback: { type: Boolean, default: false },
  shuffle: { type: Boolean, default: true },
  allowResume: { type: Boolean, default: true },
  maxAttempts: { type: Number, default: 0 }, // 0 = unlimited
  startsAt: Date, endsAt: Date,
  enabled: { type: Boolean, default: true },
  createdBy: ref('User', { required: true }),
}, opts);

const attempt = new Schema({
  exam: ref('Exam', { required: true }), student: ref('User', { required: true }),
  status: { type: String, enum: ['in-progress', 'submitted'], default: 'in-progress' },
  startedAt: Date, expiresAt: Date, submittedAt: Date,
  items: [{
    _id: false, question: ref('Question'), snapshot: Schema.Types.Mixed, // frozen copy so later edits never change results
    response: [String], marked: Boolean, bookmarked: Boolean, seconds: { type: Number, default: 0 }, checked: Boolean,
    outcome: String, awarded: Number,
  }],
  result: Schema.Types.Mixed,
}, { ...opts, minimize: false });
attempt.index({ student: 1, exam: 1, status: 1 });
attempt.index({ exam: 1, status: 1 });
attempt.index({ submittedAt: -1 });
attempt.index({ student: 1, exam: 1 }, { unique: true, partialFilterExpression: { status: 'in-progress' } });

const topicLevel = new Schema({
  student: ref('User', { required: true }), subject: ref('Subject', { required: true }), topic: ref('Topic'),
  level: { type: Number, default: 1, min: 1, max: 4 }, window: [Boolean],
}, opts);
topicLevel.index({ student: 1, subject: 1, topic: 1 }, { unique: true });

const notification = new Schema({ user: ref('User', { required: true, index: true }), type: String, message: String, link: String, read: { type: Boolean, default: false } }, opts);
const audit = new Schema({ user: ref('User'), action: String, entity: String, entityId: String, ip: String }, opts);

module.exports = {
  ROLES, DIFFICULTIES, QTYPES, STATUSES,
  User: model('User', user), Category: model('Category', category), Subject: model('Subject', subject),
  Chapter: model('Chapter', chapter), Topic: model('Topic', topic), Question: model('Question', question),
  Material: model('Material', material), Exam: model('Exam', exam), Attempt: model('Attempt', attempt),
  TopicLevel: model('TopicLevel', topicLevel), Notification: model('Notification', notification), AuditLog: model('AuditLog', audit),
};
