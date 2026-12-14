// Idempotent seed: default categories and subjects, demo users and clearly-labelled demo questions. No fake results.
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const config = require('./config');
const M = require('./models');

const STRUCTURE = {
  'CMAT Preparation': ['Verbal Ability', 'Quantitative Ability', 'Logical Reasoning', 'General Awareness'],
  'Engineering Entrance': ['Physics', 'Chemistry', 'Mathematics', 'English'],
  'Engineering License': ['Engineering Mathematics', 'Engineering Mechanics', 'Engineering Drawing', 'Core Engineering Subjects', 'Professional Practice and Ethics',
    ...['Civil', 'Computer', 'Electrical', 'Electronics', 'Mechanical'].map(d => `${d} Engineering`)],
  'Loksewa Preparation': ['General Knowledge', 'General Mental Ability', 'Mathematics', 'English', 'Nepali', 'Computer Knowledge', 'Constitution and Governance', 'Public Management', 'Technical Subjects'],
};

const upsert = (model, filter, data = {}) => model.findOneAndUpdate(filter, { $setOnInsert: { ...filter, ...data } }, { upsert: true, new: true });

// [category, subject, chapter, topic, difficulty, question, correct, wrong, wrong, wrong]
const Q = [];
const add = (c, s, ch, t, rows) => rows.forEach(r => Q.push([c, s, ch, t, ...r]));
add('CMAT Preparation', 'Quantitative Ability', 'Arithmetic', 'Percentages', [
  ['easy', 'What is 10% of 250?', '25', '20', '30', '35'],
  ['easy', 'What is 50% of 84?', '42', '40', '44', '48'],
  ['easy', 'Express 3/4 as a percentage.', '75%', '34%', '70%', '80%'],
  ['easy', 'What is 20% of 400?', '80', '40', '60', '100'],
  ['easy', '15 is what percent of 60?', '25%', '15%', '20%', '30%'],
  ['medium', 'A price rises from Rs. 400 to Rs. 460. What is the percentage increase?', '15%', '12%', '13%', '60%'],
  ['medium', 'After a 20% discount an item costs Rs. 960. What was the marked price?', 'Rs. 1200', 'Rs. 1152', 'Rs. 1100', 'Rs. 1250'],
  ['medium', 'If 30% of a number is 45, what is the number?', '150', '135', '120', '165'],
  ['hard', 'A value rises 25% and then falls 20%. What is the net change?', 'No change', '5% rise', '5% fall', '4% rise'],
  ['hard', 'Two successive discounts of 10% and 20% equal a single discount of:', '28%', '30%', '25%', '32%'],
  ['advanced', 'A population grows 10% a year. After 3 years it is 13,310. What was it initially?', '10,000', '10,500', '9,500', '11,000'],
]);
add('Engineering Entrance', 'Physics', 'Mechanics', 'Kinematics', [
  ['easy', 'What is the SI unit of velocity?', 'm/s', 'm/s²', 'N', 'J'],
  ['easy', 'A car covers 100 m in 5 s. Its average speed is:', '20 m/s', '500 m/s', '25 m/s', '15 m/s'],
  ['easy', 'Acceleration is the rate of change of:', 'Velocity', 'Displacement', 'Momentum', 'Force'],
  ['medium', 'A body starts from rest with a = 2 m/s². Its speed after 6 s is:', '12 m/s', '8 m/s', '3 m/s', '36 m/s'],
  ['medium', 'A body starts from rest with a = 4 m/s². Distance covered in 3 s is:', '18 m', '12 m', '36 m', '24 m'],
  ['hard', 'A ball is thrown up at 20 m/s (g = 10 m/s²). Maximum height is:', '20 m', '10 m', '40 m', '2 m'],
]);
add('Loksewa Preparation', 'General Knowledge', 'Nepal', 'Geography', [
  ['easy', 'What is the capital of Nepal?', 'Kathmandu', 'Pokhara', 'Biratnagar', 'Lalitpur'],
  ['easy', 'Which is the highest mountain in the world?', 'Sagarmatha', 'Kanchenjunga', 'Lhotse', 'Makalu'],
  ['easy', 'How many provinces does Nepal have?', '7', '5', '6', '8'],
  ['medium', 'How many districts does Nepal have?', '77', '75', '72', '80'],
  ['medium', 'Which is the largest lake in Nepal by area?', 'Rara', 'Phewa', 'Tilicho', 'Begnas'],
  ['medium', 'In which year was the current Constitution of Nepal promulgated?', '2072 BS', '2063 BS', '2047 BS', '2074 BS'],
]);
add('Engineering License', 'Professional Practice and Ethics', 'Ethics', 'Professional conduct', [
  ['easy', 'An engineer\'s paramount responsibility is to:', 'Public safety and welfare', 'Maximising profit', 'Pleasing the client', 'Finishing early'],
  ['easy', 'When facing a conflict of interest an engineer should:', 'Disclose it', 'Hide it', 'Ignore it', 'Profit from it'],
  ['medium', 'Which body registers engineers in Nepal?', 'Nepal Engineering Council', 'Public Service Commission', 'Nepal Rastra Bank', 'Election Commission'],
]);

async function seedStructure() {
  const subjects = {};
  for (const [cname, list] of Object.entries(STRUCTURE)) {
    const category = await upsert(M.Category, { name: cname }, { active: true });
    for (const name of list) subjects[`${cname}|${name}`] = await upsert(M.Subject, { category: category._id, name });
  }
  return subjects;
}

async function seed() {
  const subjects = await seedStructure();
  if (process.env.SEED_DEMO === 'false') return;
  const people = [
    ['Demo Admin', 'admin@prepnepal.test', 'Admin@12345', 'admin'],
    ['Demo Teacher', 'teacher@prepnepal.test', 'Teacher@12345', 'teacher'],
    ['Demo Student', 'student@prepnepal.test', 'Student@12345', 'student'],
  ];
  const categories = await M.Category.find({ name: { $in: Object.keys(STRUCTURE) } });
  const users = {};
  for (const [name, email, password, role] of people)
    users[role] = await M.User.findOne({ email }) || await M.User.create({ name, email, role, passwordHash: await bcrypt.hash(password, 12),
      categories: categories.map(c => c._id), subjects: role === 'teacher' ? Object.values(subjects).map(s => s._id) : [] });
  const groups = new Map();
  for (const [c, s, chName, tName, difficulty, title, ...answers] of Q) {
    const subject = subjects[`${c}|${s}`];
    const chapter = await upsert(M.Chapter, { subject: subject._id, name: chName });
    const topic = await upsert(M.Topic, { chapter: chapter._id, name: tName });
    const keys = ['A', 'B', 'C', 'D'];
    await upsert(M.Question, { hash: crypto.createHash('sha256').update(`seed|${title}`).digest('hex') }, {
      title, category: subject.category, subject: subject._id, chapter: chapter._id, topic: topic._id, type: 'mcq',
      options: answers.map((text, i) => ({ key: keys[i], text })), correct: ['A'], explanation: `Correct answer: ${answers[0]}.`,
      difficulty, marks: 1, negativeMarks: 0.25, status: 'approved', createdBy: users.teacher._id });
    groups.set(String(subject._id), { subject, count: (groups.get(String(subject._id))?.count || 0) + 1 });
  }
  for (const { subject, count } of groups.values()) {
    const base = { category: subject.category, distribution: [{ subject: subject._id, count: Math.min(count, 10) }], createdBy: users.teacher._id };
    await upsert(M.Exam, { title: `${subject.name}: Adaptive Practice` }, { ...base, mode: 'practice', durationMin: 15, adaptive: true, instantFeedback: true });
    await upsert(M.Exam, { title: `${subject.name}: Mock Test` }, { ...base, mode: 'mock', durationMin: 10, maxAttempts: 3 });
  }
}
module.exports = { seed, seedStructure, STRUCTURE };

if (require.main === module) {
  mongoose.connect(config.mongo).then(seed).then(() => { console.log('Seed complete'); return mongoose.disconnect(); })
    .catch(e => { console.error(e); process.exit(1); });
}
