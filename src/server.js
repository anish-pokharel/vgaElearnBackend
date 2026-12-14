const mongoose = require('mongoose');
const config = require('./config');
const app = require('./app');
const { sweepExpired } = require('./services/exam');
const { sendReminders } = require('./services/reminders');

(async () => {
  await mongoose.connect(config.mongo, { serverSelectionTimeoutMS: 10000 });
  await require('./models').Attempt.init();
  const seeder = require('./seed');
  if (process.env.SEED_ON_START === 'true') await seeder.seed();
  else await seeder.seedStructure(); // default categories and subjects always exist; safe to repeat
  app.listen(config.port, () => console.log(`PrepNepal running on http://localhost:${config.port}`));
  setInterval(() => sweepExpired().catch(e => console.error(e.message)), 30000);
  setInterval(() => sendReminders().catch(e => console.error(e.message)), 3600000);
})().catch(e => { console.error('Startup failed:', e.message); process.exit(1); });
