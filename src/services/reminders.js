const { Exam, Notification, User } = require('../models');
const { notify } = require('./notify');
const { studentReport } = require('../routes/insights');

/** Exam reminders (next 24h) and a daily weak-topic nudge. Safe to run repeatedly. */
async function sendReminders() {
  const now = new Date();
  for (const e of await Exam.find({ enabled: true, startsAt: { $gt: now, $lt: new Date(+now + 86400000) } })) {
    const students = await User.find({ role: 'student', active: true, categories: e.category }).select('_id');
    for (const s of students) {
      const link = `/prepare?exam=${e._id}`;
      if (!await Notification.exists({ user: s._id, type: 'reminder', link })) await notify([s._id], 'reminder', `Reminder: "${e.title}" starts within 24 hours`, link);
    }
  }
  for (const s of await User.find({ role: 'student', active: true }).select('_id')) {
    if (await Notification.exists({ user: s._id, type: 'weak', createdAt: { $gt: new Date(+now - 86400000) } })) continue;
    const { weakTopics } = await studentReport(s._id);
    if (weakTopics.length) await notify([s._id], 'weak', `Practise these weak topics: ${weakTopics.slice(0, 3).map(w => w.name).join(', ')}`, '/analytics');
  }
}
module.exports = { sendReminders };
