// const mongoose = require("mongoose");
// const config = require("./config");
// const app = require("./app");
// const { sweepExpired } = require("./services/exam");
// const { sendReminders } = require("./services/reminders");

// (async () => {
//   await mongoose.connect(config.mongo, { serverSelectionTimeoutMS: 10000 });
//   await require("./models").Attempt.init();
//   const seeder = require("./seed");
//   if (process.env.SEED_ON_START === "true") await seeder.seed();
//   else await seeder.seedStructure(); // default categories and subjects always exist; safe to repeat
//   app.listen(config.port, () =>
//     console.log(`PrepNepal running on http://localhost:${config.port}`),
//   );
//   setInterval(
//     () => sweepExpired().catch((e) => console.error(e.message)),
//     30000,
//   );
//   setInterval(
//     () => sendReminders().catch((e) => console.error(e.message)),
//     3600000,
//   );
// })().catch((e) => {
//   console.error("Startup failed:", e.message);
//   process.exit(1);
// });




const mongoose = require('mongoose');
const config = require('./config');
const app = require('./app');
const { sweepExpired } = require('./services/exam');
const { sendReminders } = require('./services/reminders');

async function startServer() {
  try {
    // Connect MongoDB
    await mongoose.connect(config.mongo, {
      serverSelectionTimeoutMS: 10000
    });

    console.log('MongoDB connected successfully');

    // Initialize Attempt indexes
    await require('./models').Attempt.init();

    // Seed database
    const seeder = require('./seed');

    if (process.env.SEED_ON_START === 'true') {
      await seeder.seed();
    } else {
      await seeder.seedStructure();
    }

    // Start Express server
    const PORT = process.env.PORT || config.port || 4000;

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`PrepNepal server running on port ${PORT}`);
    });

    // Background jobs
    setInterval(() => {
      sweepExpired().catch(err =>
        console.error('Expired exam sweep error:', err)
      );
    }, 30000);

    setInterval(() => {
      sendReminders().catch(err =>
        console.error('Reminder error:', err)
      );
    }, 3600000);

  } catch (error) {
    console.error('Startup failed:', error);
    process.exit(1);
  }
}

startServer();
