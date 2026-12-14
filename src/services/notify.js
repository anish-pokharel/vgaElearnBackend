const { Notification, User } = require('../models');
async function notify(userIds, type, message, link) {
  if (!userIds.length) return;
  await Notification.insertMany(userIds.map(user => ({ user, type, message, link }))).catch(e => console.error('notify', e.message));
}
const notifyRole = async (filter, type, message, link) => notify((await User.find({ active: true, ...filter }).select('_id')).map(u => u._id), type, message, link);
module.exports = { notify, notifyRole };
