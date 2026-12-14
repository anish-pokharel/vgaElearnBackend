const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { sanitize, errorHandler } = require('./middleware');

const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:'], 'script-src-attr': ["'unsafe-inline'"], 'upgrade-insecure-requests': null } } }));
app.use('/api', cors({ origin: config.corsOrigin, exposedHeaders: ['Content-Disposition'] }));
app.use('/api', rateLimit({ windowMs: 60000, limit: Number(process.env.API_LIMIT || 600), message: { error: 'Too many requests' } }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', sanitize);
app.use('/uploads', express.static(path.join(config.uploadDir, 'public'), { fallthrough: false }));

app.get('/api/health', (req, res) => res.json({ ok: true, database: require('mongoose').connection.readyState === 1 }));
app.use('/api/auth', require('./routes/auth').router);
app.use('/api/admin', require('./routes/admin'));
app.use('/api/catalog', require('./routes/catalog'));
app.use('/api/questions', require('./routes/questions'));
app.use('/api/materials', require('./routes/materials'));
app.use('/api/exams', require('./routes/exams'));
app.use('/api/attempts', require('./routes/attempts'));
app.use('/api/insights', require('./routes/insights').router);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

if (fs.existsSync(config.clientDir)) {
  app.use(express.static(config.clientDir));
  app.get('*', (req, res) => res.sendFile(path.join(config.clientDir, 'index.html')));
}
app.use(errorHandler);
module.exports = app;
