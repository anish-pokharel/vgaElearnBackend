require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const secret = process.env.JWT_SECRET;
if (process.env.NODE_ENV === 'production' && (!secret || secret.length < 32))
  throw new Error('Set JWT_SECRET (32+ characters) in production');
module.exports = {
  port: Number(process.env.PORT || 4000),
  mongo: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/prepnepal',
  secret: secret || 'dev-only-secret-change-me',
  jwtExpires: process.env.JWT_EXPIRES || '8h',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:4200',
  uploadDir: path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads')),
  clientDir: path.resolve(process.env.CLIENT_DIR || path.join(__dirname, '..', '..', 'client', 'dist', 'client', 'browser')),
};
