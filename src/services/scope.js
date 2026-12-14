const { Subject, Chapter, Topic } = require('../models');
const { HttpError } = require('../middleware');

/** Teachers act only on assigned subjects; also verifies the subject/chapter/topic chain. */
async function checkPlacement(user, { subject, chapter, topic }) {
  const s = await Subject.findById(subject);
  if (!s) throw new HttpError(400, 'Subject not found');
  if (user.role === 'teacher' && !user.subjects.some(x => String(x) === String(s._id))) throw new HttpError(403, 'This subject is not assigned to you');
  if (chapter && !await Chapter.exists({ _id: chapter, subject: s._id })) throw new HttpError(400, 'Chapter does not belong to the subject');
  if (topic && (!chapter || !await Topic.exists({ _id: topic, chapter }))) throw new HttpError(400, 'Topic does not belong to the chapter');
  return s;
}
module.exports = { checkPlacement };
