const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('../config');
const { User, AuditLog } = require('../models');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const auth = wrap(async (req, res, next) => {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  let payload;
  try { payload = jwt.verify(token, config.secret, { algorithms: ['HS256'] }); }
  catch { throw new HttpError(401, 'Please sign in'); }
  const user = await User.findById(payload.sub);
  if (!user || !user.active || user.tokenVersion !== payload.v) throw new HttpError(401, 'Session is no longer valid');
  req.user = user;
  next();
});
const allow = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : next(new HttpError(403, 'You do not have access to this'));
const permit = key => (req, res, next) => req.user.role === 'admin' || req.user.permissions?.[key] ? next() : next(new HttpError(403, 'Permission not granted by administrator'));

const validate = (schema, source = 'body') => (req, res, next) => {
  const r = schema.safeParse(req[source]);
  if (!r.success) return next(new HttpError(400, r.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')));
  req[source] = r.data; next();
};

// NoSQL injection guard: reject operator-like keys, and non-string query values.
function hasOperator(v) {
  if (!v || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, x]) => k.startsWith('$') || k.includes('.') || k === '__proto__' || hasOperator(x));
}
const sanitize = (req, res, next) => {
  if (hasOperator(req.body) || Object.values(req.query).some(v => typeof v !== 'string')) return next(new HttpError(400, 'Invalid input'));
  next();
};

const audit = (req, action, entity, entityId) =>
  AuditLog.create({ user: req.user?._id, action, entity, entityId: entityId && String(entityId), ip: req.ip }).catch(e => console.error('audit', e.message));

function uploader(sub, extensions, mb = 10) {
  const dir = path.join(config.uploadDir, sub);
  return multer({
    storage: multer.diskStorage({
      destination: (r, f, cb) => { fs.mkdirSync(dir, { recursive: true }); cb(null, dir); },
      filename: (r, f, cb) => cb(null, crypto.randomUUID() + path.extname(f.originalname).toLowerCase()),
    }),
    limits: { fileSize: mb * 1024 * 1024, files: 1 },
    fileFilter: (r, f, cb) => extensions.includes(path.extname(f.originalname).toLowerCase())
      ? cb(null, true) : cb(new HttpError(400, `Allowed file types: ${extensions.join(', ')}`)),
  }).single('file');
}

const errorHandler = (err, req, res, next) => { // eslint-disable-line no-unused-vars
  let status = err.status || err.statusCode || 500, message = err.message;
  if (err.name === 'ValidationError' || err.name === 'CastError') status = 400;
  if (err.name === 'MulterError') status = 400;
  if (err.code === 11000) { status = 409; message = 'A record with the same details already exists'; }
  if (status >= 500) { console.error(err); message = 'Something went wrong on the server'; }
  res.status(status).json({ error: message });
};

module.exports = { HttpError, wrap, auth, allow, permit, validate, sanitize, audit, uploader, errorHandler };
