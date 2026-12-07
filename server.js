const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
require('dotenv').config();

const app = express();
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
app.set('trust proxy', 1);

// সার্ভার স্টার্টআপে যদি পূর্বের ক্র্যাশ হওয়া কোনো git lock ফাইল থাকে, তা স্বয়ংক্রিয়ভাবে মুছে ফেলা
try {
  ['index.lock', 'config.lock', 'HEAD.lock'].forEach(lf => {
    const p = path.join(__dirname, '.git', lf);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      console.log(`🧹 Cleaned up stale .git/${lf} on server startup`);
    }
  });
  // গিট ব্যবহারকারী কনফিগারেশন আগে থেকেই সেট করে রাখা
  const { exec: runStartupGit } = require('child_process');
  runStartupGit('git config user.name "ICT Easy Learning Admin" && git config user.email "admin@icteasylearning.com"', { cwd: __dirname }, () => {});
} catch (e) {}

// ==========================================
// 0. Security Helpers (JWT, Bcrypt, Rate Limit, Helmet)
// ==========================================
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET && IS_PRODUCTION) {
  console.warn('WARNING: JWT_SECRET is not set in .env! Existing tokens will invalidate on restart.');
}

const BCRYPT_ROUNDS = 10;

async function hashPassword(plainPassword) {
  return bcrypt.hash(String(plainPassword), BCRYPT_ROUNDS);
}

function isBcryptHash(value) {
  return typeof value === 'string' && /^\$2[aby]\$\d{2}\$/.test(value);
}

async function verifyPassword(plainPassword, storedPassword) {
  if (!storedPassword) return { match: false, needsUpgrade: false };
  const clean = String(plainPassword).trim();
  const normClean = normalizeBanglaDigitsServer(clean);

  if (isBcryptHash(storedPassword)) {
    const directMatch = await bcrypt.compare(clean, storedPassword);
    if (directMatch) return { match: true, needsUpgrade: false };
    if (normClean !== clean) {
      const normMatch = await bcrypt.compare(normClean, storedPassword);
      if (normMatch) return { match: true, needsUpgrade: false };
    }
    return { match: false, needsUpgrade: false };
  }

  // Legacy plain-text password fallback (auto-upgrades to bcrypt on login)
  const storedNorm = normalizeBanglaDigitsServer(storedPassword);
  const match = storedPassword === clean || storedNorm === normClean;
  return { match, needsUpgrade: match };
}

function signStudentToken(student) {
  const id = String(student._id || student.id || '');
  return jwt.sign(
    {
      id,
      emailOrNumber: student.emailOrNumber || '',
      role: 'student'
    },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function sanitizeUser(student) {
  const obj = student && student.toObject ? student.toObject() : { ...(student || {}) };
  delete obj.password;
  return obj;
}

function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      req.user = null;
    }
  }
  next();
}

const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();

function verifyAdminPassword(inputPassword) {
  if (!ADMIN_PASSWORD || typeof inputPassword !== 'string') return false;
  const cleanInput = inputPassword.trim();
  const normInput = typeof normalizeBanglaDigitsServer === 'function' ? normalizeBanglaDigitsServer(cleanInput) : cleanInput;
  const normAdmin = typeof normalizeBanglaDigitsServer === 'function' ? normalizeBanglaDigitsServer(ADMIN_PASSWORD) : ADMIN_PASSWORD;

  if (cleanInput === ADMIN_PASSWORD || normInput === normAdmin || cleanInput === normAdmin || normInput === ADMIN_PASSWORD) {
    return true;
  }
  return false;
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(401).json({ success: false, message: 'অ্যাডমিন অনুমোদন প্রয়োজন! অনুগ্রহ করে লগইন করুন।' });
  }
  next();
}

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'অতিরিক্ত রিকোয়েস্ট পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'অতিরিক্ত লগইন/রেজিস্ট্রেশন চেষ্টা করা হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।' }
});

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'অতিরিক্ত অ্যাডমিন লগইন চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।' }
});

// ==========================================
// à§§. CORS à¦•à¦¨à¦«à¦¿à¦—à¦¾à¦°à§‡à¦¶à¦¨ (GitHub Pages à¦à¦¬à¦‚ Localhost)
// ==========================================
// à¦«à§à¦°à¦¨à§à¦Ÿà¦à¦¨à§à¦¡ Origin: https://jahidolislamlablo-design.github.io
const allowedOrigins = [
  'https://hscict.onrender.com',
  'https://jahidolislamlablo-design.github.io',
  'http://localhost:3000',
  'http://localhost:5000',
  'http://localhost:5173',
  'http://localhost:8080',
  'http://127.0.0.1:5500',
  'http://127.0.0.1:5000',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173'
];

const corsOptions = {
  origin: function (origin, callback) {
    // Postman, cURL à¦¬à¦¾ à¦¬à§à¦°à¦¾à¦‰à¦œà¦¾à¦° à¦²à§‹à¦•à¦¾à¦² à¦«à¦¾à¦‡à¦² (file://) à¦¥à§‡à¦•à§‡ à¦†à¦¸à¦¾ à¦°à¦¿à¦•à§‹à§Ÿà§‡à¦¸à§à¦Ÿà§‡ origin à¦¥à¦¾à¦•à§‡ à¦¨à¦¾ à¦¬à¦¾ null à¦¹à§Ÿ
    if (!origin || origin === 'null') return callback(null, true);

    const isAllowed = allowedOrigins.includes(origin) || 
                      origin.startsWith('https://jahidolislamlablo-design.github.io') ||
                      origin.includes('onrender.com') ||
                      origin.includes('github.io');

    const extraOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const isCapacitor = origin === 'capacitor://localhost' || origin === 'https://localhost';
    if (isAllowed || isCapacitor || extraOrigins.includes(origin) || !IS_PRODUCTION) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS')); // à¦¡à§‡à¦­à§‡à¦²à¦ªà¦®à§‡à¦¨à§à¦Ÿ à¦¸à¦¹à¦œ à¦°à¦¾à¦–à¦¤à§‡ à¦¸à¦¬ à¦…à¦°à¦¿à¦œà¦¿à¦¨ à¦¸à¦®à¦°à§à¦¥à¦¿à¦¤
    }
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  credentials: true,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter);
app.use(optionalAuth);

// Chrome Private Network Access (PNA) à¦¹à§‡à¦¡à¦¾à¦°
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Private-Network', 'true');
  next();
});

// JSON Body Parser à¦®à¦¿à¦¡à¦²à¦“à§Ÿà§à¦¯à¦¾à¦°
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// à¦¸à§à¦Ÿà§à¦¯à¦¾à¦Ÿà¦¿à¦• à¦«à¦¾à¦‡à¦² à¦ªà¦°à¦¿à¦¬à§‡à¦¶à¦¨ (public à¦¡à¦¿à¦°à§‡à¦•à§à¦Ÿà¦°à¦¿ à¦à¦¬à¦‚ à¦°à§à¦Ÿ à¦«à§‹à¦²à§à¦¡à¦¾à¦°)
const noCacheStaticOptions = {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.json') || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
};
app.use(express.static(__dirname, noCacheStaticOptions));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/database', express.static(path.join(__dirname, 'database'), noCacheStaticOptions));

// ==========================================
// à§¨. MongoDB à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œ à¦•à¦¾à¦¨à§‡à¦•à¦¶à¦¨ (Mongoose)
// ==========================================
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/ict_easy_learning';

let isConnected = false;
mongoose.set('bufferCommands', false);

mongoose.connection.on('connected', async () => {
  isConnected = true;
  console.log('----------------------------------------------------');
  await seedInitialMcqsIfEmpty();
  await syncUddipokGroupsToDb();
  await seedInitialCqsIfEmpty();
  await seedInitialModelTestsIfEmpty();
  await seedInitialStudentsIfEmpty();
  console.log('✅ ICT Easy Learning Database Connected Successfully!');
  console.log(`📡 Database URI: ${MONGO_URI}`);
  console.log('----------------------------------------------------');
});

mongoose.connection.on('disconnected', () => {
  if (isConnected) {
    console.warn('âš ï¸ MongoDB Connection Lost / Disconnected!');
    isConnected = false;
  }
});

mongoose.connection.on('reconnected', () => {
  console.log('ðŸ”„ MongoDB Reconnected Successfully!');
});

mongoose.connect(MONGO_URI, {
  serverSelectionTimeoutMS: 5000
})
  .catch((err) => {
    console.error('----------------------------------------------------');
    console.error('âŒ MongoDB Connection Error:', err.message);
    console.error('ðŸ’¡ à¦¨à¦¿à¦°à§à¦¦à§‡à¦¶à¦¿à¦•à¦¾: à¦¨à¦¿à¦¶à§à¦šà¦¿à¦¤ à¦•à¦°à§à¦¨ à¦†à¦ªà¦¨à¦¾à¦° à¦•à¦®à§à¦ªà¦¿à¦‰à¦Ÿà¦¾à¦°à§‡ MongoDB Server à¦šà¦¾à¦²à§ à¦°à§Ÿà§‡à¦›à§‡à¥¤');
    console.error('   à¦¸à¦¾à¦°à§à¦­à¦¾à¦° à¦šà¦¾à¦²à§ à¦•à¦°à¦¤à§‡ à¦•à¦®à¦¾à¦¨à§à¦¡ à¦ªà§à¦°à¦®à§à¦ªà¦Ÿà§‡ "net start MongoDB" à¦²à¦¿à¦–à§à¦¨');
    console.error('   à¦…à¦¥à¦¬à¦¾ .env à¦«à¦¾à¦‡à¦²à§‡ MongoDB Atlas à¦•à§à¦²à¦¾à¦‰à¦¡ à¦‡à¦‰à¦†à¦°à¦†à¦‡ à¦¦à¦¿à¦¨à¥¤');
    console.error('----------------------------------------------------');
  });

// ==========================================
// à§©. Mongoose à¦®à¦¡à§‡à¦²à¦¸à¦®à§‚à¦¹ (MCQ, CQ, Note)
// ==========================================

// à§§. MCQ Schema & Model
const McqSchema = new mongoose.Schema({
  // à¦«à¦¿à¦²à§à¦Ÿà¦¾à¦°à¦¿à¦‚ à¦®à§‡à¦Ÿà¦¾à¦¡à§‡à¦Ÿà¦¾ (Metadata Options)
  categoryTypes: {
    type: [String],
    default: ['Chapter Practice']
  },
  categoryType: {
    type: String,
    default: 'Chapter Practice',
    trim: true
  },
  chapters: {
    type: [String],
    default: []
  },
  collegeNames: {
    type: [String],
    default: []
  },
  boardNames: {
    type: [String],
    default: []
  },
  examYears: {
    type: [String],
    default: []
  },
  testPaperNames: {
    type: [String],
    default: []
  },
  liveExamNos: {
    type: [String],
    default: []
  },
  modelTestNos: {
    type: [String],
    default: []
  },
  chapter: {
    type: String,
    required: [true, 'à¦šà§à¦¯à¦¾à¦ªà§à¦Ÿà¦¾à¦°à§‡à¦° à¦¨à¦¾à¦® à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  collegeName: {
    type: String,
    default: '',
    trim: true
  },
  boardName: {
    type: String,
    default: '',
    trim: true
  },
  examYear: {
    type: String,
    default: '',
    trim: true
  },
  testPaperName: {
    type: String,
    default: '',
    trim: true
  },
  modelTestNo: {
    type: String,
    default: '',
    trim: true
  },
  liveExamNo: {
    type: String,
    default: '',
    trim: true
  },
  serialNo: {
    type: Number,
    default: 0
  },
  uddipokGroup: {
    type: String,
    default: '',
    trim: true
  },
  uddipokOrder: {
    type: Number,
    default: 0
  },
  context_stem: {
    type: String,
    default: '',
    trim: true
  },
  context_image: {
    type: String,
    default: '',
    trim: true
  },
  image: {
    type: String,
    default: '',
    trim: true
  },

  // MCQ à¦®à§‚à¦² à¦«à¦¿à¦²à§à¦¡à¦¸à¦®à§‚à¦¹
  question: {
    type: String,
    required: [true, 'à¦ªà§à¦°à¦¶à§à¦¨ à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  options: {
    type: [String],
    required: [true, 'à¦…à¦ªà¦¶à¦¨ à¦¤à¦¾à¦²à¦¿à¦•à¦¾ à¦†à¦¬à¦¶à§à¦¯à¦•'],
    validate: [val => val && val.length >= 2, 'à¦•à¦®à¦ªà¦•à§à¦·à§‡ à¦¦à§à¦Ÿà¦¿ à¦…à¦ªà¦¶à¦¨ à¦¦à¦¿à¦¤à§‡ à¦¹à¦¬à§‡']
  },
  correctAnswer: {
    type: String,
    required: [true, 'à¦¸à¦ à¦¿à¦• à¦‰à¦¤à§à¦¤à¦° à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  explanation: {
    type: String,
    default: '',
    trim: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const Mcq = mongoose.model('Mcq', McqSchema);

// à§¨. CQ Schema & Model (à¦¸à§ƒà¦œà¦¨à¦¶à§€à¦² à¦ªà§à¦°à¦¶à§à¦¨)
const CqSchema = new mongoose.Schema({
  // à¦«à¦¿à¦²à§à¦Ÿà¦¾à¦°à¦¿à¦‚ à¦®à§‡à¦Ÿà¦¾à¦¡à§‡à¦Ÿà¦¾ (Metadata Options)
  categoryTypes: {
    type: [String],
    default: ['Board Question']
  },
  categoryType: {
    type: String,
    default: 'Board Question',
    trim: true
  },
  chapters: {
    type: [String],
    default: []
  },
  collegeNames: {
    type: [String],
    default: []
  },
  boardNames: {
    type: [String],
    default: []
  },
  examYears: {
    type: [String],
    default: []
  },
  testPaperNames: {
    type: [String],
    default: []
  },
  liveExamNos: {
    type: [String],
    default: []
  },
  modelTestNos: {
    type: [String],
    default: []
  },
  chapter: {
    type: String,
    required: [true, 'à¦šà§à¦¯à¦¾à¦ªà§à¦Ÿà¦¾à¦°à§‡à¦° à¦¨à¦¾à¦® à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  collegeName: {
    type: String,
    default: '',
    trim: true
  },
  boardName: {
    type: String,
    default: '',
    trim: true
  },
  examYear: {
    type: String,
    default: '',
    trim: true
  },
  testPaperName: {
    type: String,
    default: '',
    trim: true
  },
  modelTestNo: {
    type: String,
    default: '',
    trim: true
  },
  liveExamNo: {
    type: String,
    default: '',
    trim: true
  },
  serialNo: {
    type: Number,
    default: 0
  },
  image: {
    type: String,
    default: '',
    trim: true
  },

  // CQ à¦®à§‚à¦² à¦«à¦¿à¦²à§à¦¡à¦¸à¦®à§‚à¦¹
  stem: {
    type: String,
    required: [true, 'à¦‰à¦¦à§à¦¦à§€à¦ªà¦• (stem) à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  q_ka: {
    type: String,
    required: [true, 'à¦œà§à¦žà¦¾à¦¨à¦®à§‚à¦²à¦• à¦ªà§à¦°à¦¶à§à¦¨ (à¦•) à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  a_ka: {
    type: String,
    default: '',
    trim: true
  },
  q_kha: {
    type: String,
    required: [true, 'à¦…à¦¨à§à¦§à¦¾à¦¬à¦¨à¦®à§‚à¦²à¦• à¦ªà§à¦°à¦¶à§à¦¨ (à¦–) à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  a_kha: {
    type: String,
    default: '',
    trim: true
  },
  q_ga: {
    type: String,
    required: [true, 'à¦ªà§à¦°à§Ÿà§‹à¦—à¦®à§‚à¦²à¦• à¦ªà§à¦°à¦¶à§à¦¨ (à¦—) à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  a_ga: {
    type: String,
    default: '',
    trim: true
  },
  q_gha: {
    type: String,
    required: [true, 'à¦‰à¦šà§à¦šà¦¤à¦° à¦¦à¦•à§à¦·à¦¤à¦¾à¦®à§‚à¦²à¦• à¦ªà§à¦°à¦¶à§à¦¨ (à¦˜) à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  a_gha: {
    type: String,
    default: '',
    trim: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const Cq = mongoose.model('Cq', CqSchema);

// à§©. Notes Model (à¦²à§‡à¦•à¦šà¦¾à¦° à¦¨à§‹à¦Ÿ à¦“ à¦…à¦¨à§à¦¯à¦¾à¦¨à§à¦¯)
const NoteSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'à¦¨à§‹à¦Ÿà§‡à¦° à¦¶à¦¿à¦°à§‹à¦¨à¦¾à¦® à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  type: {
    type: String,
    default: 'Lecture Note',
    trim: true
  },
  category: {
    type: String,
    required: [true, 'à¦•à§à¦¯à¦¾à¦Ÿà¦¾à¦—à¦°à¦¿ à¦†à¦¬à¦¶à§à¦¯à¦•'],
    trim: true
  },
  content: {
    type: String,
    required: [true, 'à¦¨à§‹à¦Ÿà§‡à¦° à¦•à¦¨à§à¦Ÿà§‡à¦¨à§à¦Ÿ à¦†à¦¬à¦¶à§à¦¯à¦•']
  },
  pdfUrl: {
    type: String,
    default: '',
    trim: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const Note = mongoose.model('Note', NoteSchema);

// ৫. Student / Ranking Schema & Model
const StudentSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    default: 'জাহিদুল ইসলাম লাভলু'
  },
  emailOrNumber: {
    type: String,
    trim: true,
    default: ''
  },
  password: {
    type: String,
    default: ''
  },
  college: {
    type: String,
    default: 'সরকারি মুজিব কলেজ, সখিপুর, টাঙ্গাইল',
    trim: true
  },
  hscYear: {
    type: String,
    default: 'HSC 2026',
    trim: true
  },
  avatar: {
    type: String,
    default: '/assets/images/developer.jpg'
  },
  points: {
    type: Number,
    default: 0
  },
  testsCompleted: {
    type: Number,
    default: 0
  },
  isCurrentUser: {
    type: Boolean,
    default: false
  },
  studyStats: {
    todayDate: { type: String, default: '' },
    todaySeconds: { type: Number, default: 0 },
    todaySessions: { type: Number, default: 0 },
    yesterdayDate: { type: String, default: '' },
    yesterdaySeconds: { type: Number, default: 0 },
    yesterdaySessions: { type: Number, default: 0 },
    weekKey: { type: String, default: '' },
    weekSeconds: { type: Number, default: 0 },
    weekSessions: { type: Number, default: 0 },
    monthKey: { type: String, default: '' },
    monthSeconds: { type: Number, default: 0 },
    monthSessions: { type: Number, default: 0 },
    totalSeconds: { type: Number, default: 0 },
    totalSessions: { type: Number, default: 0 },
    lastActiveAt: { type: String, default: '' }
  }
}, { timestamps: true });

const Student = mongoose.model('Student', StudentSchema);

// ==========================================
// PDF Upload Configuration (Multer)
// ==========================================

// ------------------------------------------
// ছবি আপলোড কনফিগারেশন (Multer Image Storage)
// ------------------------------------------
const imageUploadDir = path.join(__dirname, 'uploads', 'images');
if (!fs.existsSync(imageUploadDir)) {
  fs.mkdirSync(imageUploadDir, { recursive: true });
}

const imageStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, imageUploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname) || '.png';
    const base = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9.\-_]/g, '_') || 'image';
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, `${uniqueSuffix}-${base}${ext}`);
  }
});

const imageFileFilter = (req, file, cb) => {
  if (file && (file.mimetype.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(file.originalname))) {
    cb(null, true);
  } else {
    cb(new Error('শুধুমাত্র ছবি ফাইল (.png, .jpg, .jpeg, .webp, .svg) আপলোড করা অনুমোদিত!'), false);
  }
};

const uploadImage = multer({
  storage: imageStorage,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
  fileFilter: imageFileFilter
});

function syncImageFileToFrontend(filename) {
  const sourcePath = path.join(imageUploadDir, filename);
  if (!fs.existsSync(sourcePath)) return;

  const targetDirs = [
    'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/uploads/images'
  ];

  targetDirs.forEach(dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(sourcePath, path.join(dir, filename));
    } catch (e) {}
  });
}

// অটোমেটিক গিট সিঙ্ক (GitHub Pages আপডেট ও স্থায়ী ক্লাউড প্রিজার্ভেশন)
const { exec: execGit } = require('child_process');
let gitSyncTimer = null;
let isGitPushInProgress = false;
let queuedPush = null;

function getGitRemotePushUrl(customToken) {
  const token = (customToken || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (token) {
    return `https://${token}@github.com/jahidolislamlablo-design/ict.git`;
  }
  return 'origin';
}

function runGitPush({ commitMsg = 'Auto update ICT database & assets', filesToStage = 'database/', customToken } = {}, callback) {
  const repoDir = __dirname;
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    if (callback) callback(new Error('No .git directory found'));
    return;
  }

  // যদি ইতিমধ্যেই কোনো গিট পুশ চলতে থাকে, তবে নতুন টাস্কটি কিউ (Queue)-তে জমা রাখি
  if (isGitPushInProgress) {
    console.log('⏳ Git push is currently running. Queuing this push request...');
    queuedPush = { commitMsg, filesToStage, customToken, callback };
    return;
  }

  isGitPushInProgress = true;

  // ক্র্যাশ হওয়া বা আটকে থাকা .git/index.lock, config.lock ইত্যাদি স্বয়ংক্রিয়ভাবে ক্লিন করা
  const clearGitLocks = () => {
    ['index.lock', 'config.lock', 'HEAD.lock'].forEach(lf => {
      try {
        const p = path.join(repoDir, '.git', lf);
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
          console.log(`🧹 Cleaned stale .git/${lf}`);
        }
      } catch (e) {}
    });
  };

  clearGitLocks();

  const finish = (err, res) => {
    isGitPushInProgress = false;
    clearGitLocks();

    if (callback) callback(err, res);

    // কিউতে পরবর্তী কোনো পুশ অপেক্ষা করলে তা চালু করা
    if (queuedPush) {
      const next = queuedPush;
      queuedPush = null;
      setTimeout(() => runGitPush(next, next.callback), 500);
    }
  };

  const escapedMsg = (commitMsg || 'Update ICT data').replace(/"/g, '\\"');
  const remoteUrl = getGitRemotePushUrl(customToken);
  const stageCmd = `git add ${filesToStage}`;
  const execOpts = {
    cwd: repoDir,
    timeout: 30000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'ICT Easy Learning Admin',
      GIT_AUTHOR_EMAIL: 'admin@icteasylearning.com',
      GIT_COMMITTER_NAME: 'ICT Easy Learning Admin',
      GIT_COMMITTER_EMAIL: 'admin@icteasylearning.com'
    }
  };

  execGit(stageCmd, execOpts, (stErr) => {
    if (stErr) {
      clearGitLocks();
      console.warn('⚠️ Git add warning:', stErr.message);
      return finish(stErr);
    }

    execGit('git diff --cached --name-only', execOpts, (diffErr, diffStdout) => {
      const hasStaged = diffStdout && diffStdout.trim().length > 0;
      if (!hasStaged) {
        console.log('ℹ️ Git push: No new changes to commit (already up to date).');
        return finish(null, 'সব প্রশ্ন ও ফাইল ইতিমধ্যে GitHub-এ সম্পূর্ণ আপ-টু-ডেট আছে (কোনো পরিবর্তন নেই)');
      }

      const commitAndPushCmd = `git commit --no-gpg-sign -m "${escapedMsg}" && git -c http.version=HTTP/1.1 push ${remoteUrl} main`;
      execGit(commitAndPushCmd, execOpts, (error, pStdout, pStderr) => {
        if (error) {
          const errOutput = pStderr || error.message;
          if (errOutput && errOutput.includes('nothing to commit')) {
            return finish(null, 'সব প্রশ্ন ও ফাইল ইতিমধ্যে GitHub-এ সম্পূর্ণ আপ-টু-ডেট আছে');
          }
          console.warn('⚠️ Git push error notice:', errOutput);
          return finish(error, errOutput);
        }
        console.log('✅ Git push succeeded to main branch:', (pStdout || '').trim().split('\n').pop());
        return finish(null, pStdout);
      });
    });
  });
}

function triggerGitPushDebounced(commitMsg = 'Auto sync dashboard updates') {
  if (gitSyncTimer) clearTimeout(gitSyncTimer);
  gitSyncTimer = setTimeout(() => {
    runGitPush({ commitMsg, filesToStage: 'database/ uploads/' });
  }, 4000);
}

const pdfUploadDir = path.join(__dirname, 'uploads', 'pdfs');
if (!fs.existsSync(pdfUploadDir)) {
  fs.mkdirSync(pdfUploadDir, { recursive: true });
}

const pdfStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, pdfUploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname) || '.pdf';
    const base = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9.\-_]/g, '_') || 'document';
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, `${uniqueSuffix}-${base}${ext}`);
  }
});

const pdfFileFilter = (req, file, cb) => {
  const isPdfExt = file && file.originalname && file.originalname.toLowerCase().endsWith('.pdf');
  const isPdfMime = file && file.mimetype && (file.mimetype === 'application/pdf' || file.mimetype.includes('pdf'));
  if (isPdfExt || isPdfMime) {
    cb(null, true);
  } else {
    cb(new Error('শুধুমাত্র PDF ফাইল (.pdf) আপলোড করা অনুমোদিত!'), false);
  }
};

// ------------------------------------------
// চ্যাপ্টার এবং কলেজ ম্যাচিং হেল্পার ফাংশন
// ------------------------------------------
function buildChapterRegex(ch) {
  if (!ch) return null;
  const str = ch.trim();
  if (str === "3.1" || str.includes("১ম অংশ") || str.includes("সংখ্যা পদ্ধতি")) {
    return new RegExp("(3.*1|১ম অংশ|সংখ্যা পদ্ধতি|Number System)", "i");
  }
  if (str === "3.2" || str.includes("২য় অংশ") || str.includes("ডিজিটাল ডিভাইস") || str.includes("লজিক গেট")) {
    return new RegExp("(3.*2|২য় অংশ|ডিজিটাল ডিভাইস|লজিক গেট|Logic Gate)", "i");
  }
  if (str === "4" || str === "৪" || str.includes("4th") || str.includes("৪র্থ") || str.toLowerCase().includes("html") || str.includes("ওয়েব") || str.includes("ওয়েব")) {
    return new RegExp("(chapter\\s*4|অধ্যায়\\s*4|৪র্থ\\s*অধ্যায়|অধ্যায়\\s*৪|html|ওয়েব|ওয়েব)", "i");
  }
  if (str === "5" || str === "৫" || str.includes("5th") || str.includes("৫ম") || str.toLowerCase().includes("program") || str.includes("প্রোগ্রামিং")) {
    return new RegExp("(chapter\\s*5|অধ্যায়\\s*5|৫ম\\s*অধ্যায়|অধ্যায়\\s*৫|c program|প্রোগ্রামিং)", "i");
  }
  if (str === "6" || str === "৬" || str.includes("6th") || str.includes("৬ষ্ঠ") || str.toLowerCase().includes("dbms") || str.includes("ডাটাবেজ")) {
    return new RegExp("(chapter\\s*6|অধ্যায়\\s*6|৬ষ্ঠ\\s*অধ্যায়|অধ্যায়\\s*৬|dbms|ডাটাবেজ)", "i");
  }
  if (str === "1" || str === "১" || str.includes("1st") || str.includes("১ম") || str.includes("বিশ্ব ও বাংলাদেশ")) {
    return new RegExp("(chapter\\s*1|অধ্যায়\\s*1|১ম\\s*অধ্যায়|অধ্যায়\\s*১|বিশ্ব ও বাংলাদেশ)", "i");
  }
  if (str === "2" || str === "২" || str.includes("2nd") || str.includes("২য়") || str.includes("কমিউনিকেশন")) {
    return new RegExp("(chapter\\s*2|অধ্যায়\\s*2|২য়\\s*অধ্যায়|অধ্যায়\\s*২|কমিউনিকেশন)", "i");
  }
  if (/^\d+$/.test(str)) {
    const num = parseInt(str, 10);
    const banglaDigits = {"1":"১","2":"২","3":"৩","4":"৪","5":"৫","6":"৬"};
    const bDigit = banglaDigits[str] || str;
    return new RegExp("(chapter\\s*" + str + "|অধ্যায়\\s*" + str + "|" + bDigit + ".*অধ্যায়|অধ্যায়\\s*" + bDigit + ")", "i");
  }
  const escaped = str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "i");
}


function buildBoardRegex(boardStr) {
  if (!boardStr) return null;
  const str = boardStr.trim().toLowerCase();
  if (str === 'all' || str.includes('সকল') || str.includes('all')) return null;

  if (str.includes('dhaka') || str.includes('ঢা')) {
    return new RegExp('(dhaka|ঢাকা)', 'i');
  }
  if (str.includes('rajshahi') || str.includes('রা')) {
    return new RegExp('(rajshahi|রাজশাহী)', 'i');
  }
  if (str.includes('chattogram') || str.includes('chittagong') || str.includes('ctg') || str.includes('চ')) {
    return new RegExp('(chattogram|chittagong|ctg|চট্টগ্রাম|চট্ট)', 'i');
  }
  if (str.includes('comilla') || str.includes('cumilla') || str.includes('কু')) {
    return new RegExp('(comilla|cumilla|কুমিল্লা)', 'i');
  }
  if (str.includes('jashore') || str.includes('jessore') || str.includes('য')) {
    return new RegExp('(jashore|jessore|যশোর)', 'i');
  }
  if (str.includes('barishal') || str.includes('বরিশাল') || (str.includes('ব') && !str.includes('বো'))) {
    return new RegExp('(barishal|বরিশাল)', 'i');
  }
  if (str.includes('sylhet') || str.includes('সি')) {
    return new RegExp('(sylhet|সিলেট)', 'i');
  }
  if (str.includes('dinajpur') || str.includes('দি')) {
    return new RegExp('(dinajpur|দিনাজপুর)', 'i');
  }
  if (str.includes('mymensingh') || str.includes('ময়মনসিংহ') || str.includes('ম.') || str.includes('ম ')) {
    return new RegExp('(mymensingh|ময়মনসিংহ)', 'i');
  }
  if (str.includes('madrasah') || str.includes('madrasa') || str.includes('মা')) {
    return new RegExp('(madrasah|madrasa|মাদ্রাসা)', 'i');
  }
  if (str.includes('technical') || str.includes('কারিগরি')) {
    return new RegExp('(technical|কারিগরি)', 'i');
  }
  const escaped = str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, 'i');
}

function buildCollegeRegex(col) {
  if (!col) return null;
  const str = col.trim().toLowerCase();
  if (str === 'ndc' || str.includes('নটর ডেম') || str.includes('notre dame')) {
    return new RegExp('(notre\\s*dame|নটর\\s*ডেম|ndc)', 'i');
  }
  if (str === 'vnsc' || str.includes('ভিকারুননিসা') || str.includes('viqarunnisa')) {
    return new RegExp('(viqarunnisa|ভিকারুননিসা|vnsc)', 'i');
  }
  if (str === 'rajuk' || str.includes('রাজউক')) {
    return new RegExp('(rajuk|রাজউক)', 'i');
  }
  if (str === 'drmc' || str.includes('রেসিডেনসিয়াল') || str.includes('residential')) {
    return new RegExp('(residential|রেসিডেনসিয়াল|drmc)', 'i');
  }
  if (str === 'dc' || str === 'dhaka college' || str.includes('ঢাকা কলেজ')) {
    return new RegExp('(dhaka\\s*college|ঢাকা\\s*কলেজ)', 'i');
  }
  if (str === 'city' || str.includes('সিটি কলেজ') || str.includes('city college')) {
    return new RegExp('(city\\s*college|সিটি\\s*কলেজ)', 'i');
  }
  if (str.includes('চট্টগ্রাম') || str.includes('chattogram') || str.includes('chittagong')) {
    return new RegExp('(chattogram|chittagong|চট্টগ্রাম)', 'i');
  }
  if (str.includes('রাজশাহী') || str.includes('rajshahi')) {
    return new RegExp('(rajshahi|রাজশাহী)', 'i');
  }
  if (str.includes('ক্যান্টনমেন্ট') || str.includes('cantonment')) {
    return new RegExp('(cantonment|ক্যান্টনমেন্ট)', 'i');
  }
  const escaped = str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, 'i');
}

function readJsonDatabase(filename) {
  const fp = path.join(__dirname, 'database', filename);
  if (!fs.existsSync(fp)) return [];
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch (e) {
    return [];
  }
}

function writeJsonDatabase(filename, data) {
  const destDirs = [
    path.join(__dirname, 'database')
  ];
  if (process.platform === 'win32') {
    const winAlt = 'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database';
    if (fs.existsSync(winAlt)) destDirs.push(winAlt);
  }
  const jsonStr = JSON.stringify(data, null, 2);
  destDirs.forEach(dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, filename), jsonStr, 'utf8');
    } catch (e) {}
  });
}

function filterItemsList(items, query, type = 'mcq') {
  let result = Array.isArray(items) ? [...items] : [];
  const {
    chapter,
    categoryType,
    boardName,
    collegeName,
    examYear,
    testPaperName,
    modelTestNo,
    liveExamNo,
    examIdentifier
  } = query || {};

  if (examIdentifier && examIdentifier.trim()) {
    const idStr = examIdentifier.trim();
    const numMatch = idStr.match(/\d+/);
    const num = numMatch ? numMatch[0] : idStr;
    const paddedNum = num.length === 1 ? '0' + num : num;
    const r1 = new RegExp(paddedNum, 'i');
    const r2 = new RegExp(idStr, 'i');
    result = result.filter(item => {
      const l = item.liveExamNo || '';
      const m = item.modelTestNo || '';
      const lm = (item.liveExamNos || []).join(' ');
      const mm = (item.modelTestNos || []).join(' ');
      return r1.test(l) || r1.test(m) || r1.test(lm) || r1.test(mm) ||
             r2.test(l) || r2.test(m) || r2.test(lm) || r2.test(mm);
    });
  } else if (modelTestNo && modelTestNo.trim()) {
    const numMatch = modelTestNo.match(/\d+/);
    const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : modelTestNo.trim();
    const r = new RegExp(numStr, 'i');
    result = result.filter(item => r.test(item.modelTestNo || '') || r.test(item.liveExamNo || '') || (item.modelTestNos || []).some(x => r.test(x)));
  } else if (liveExamNo && liveExamNo.trim()) {
    const numMatch = liveExamNo.match(/\d+/);
    const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : liveExamNo.trim();
    const r = new RegExp(numStr, 'i');
    result = result.filter(item => r.test(item.liveExamNo || '') || r.test(item.modelTestNo || '') || (item.liveExamNos || []).some(x => r.test(x)));
  }

  if (categoryType && categoryType.trim() && !examIdentifier && !modelTestNo && !liveExamNo) {
    const cat = categoryType.trim().toLowerCase();
    result = result.filter(item => {
      if (item.categoryType && item.categoryType.toLowerCase() === cat) return true;
      if (Array.isArray(item.categoryTypes) && item.categoryTypes.some(c => c && c.toLowerCase() === cat)) return true;
      return false;
    });
  }

  if (chapter && chapter.trim()) {
    const chRegex = buildChapterRegex(chapter);
    if (chRegex) {
      result = result.filter(item => {
        if (item.chapter && chRegex.test(item.chapter)) return true;
        if (Array.isArray(item.chapters) && item.chapters.some(c => chRegex.test(c))) return true;
        return false;
      });
    }
  }

  if (boardName && boardName.trim() && boardName.toLowerCase() !== 'all') {
    const bRegex = buildBoardRegex(boardName);
    if (bRegex) {
      result = result.filter(item => {
        if (item.boardName && bRegex.test(item.boardName)) return true;
        if (Array.isArray(item.boardNames) && item.boardNames.some(b => bRegex.test(b))) return true;
        return false;
      });
    }
  }

  if (collegeName && collegeName.trim()) {
    const colRegex = buildCollegeRegex(collegeName);
    if (colRegex) {
      result = result.filter(item => {
        if (item.collegeName && colRegex.test(item.collegeName)) return true;
        if (Array.isArray(item.collegeNames) && item.collegeNames.some(c => colRegex.test(c))) return true;
        return false;
      });
    }
  }

  if (examYear && examYear.trim()) {
    const yr = examYear.trim();
    result = result.filter(item => {
      if (String(item.examYear || '').includes(yr)) return true;
      if (Array.isArray(item.examYears) && item.examYears.some(y => String(y).includes(yr))) return true;
      return false;
    });
  }

  if (testPaperName && testPaperName.trim()) {
    const tpRegex = new RegExp(testPaperName.trim(), 'i');
    result = result.filter(item => {
      if (item.testPaperName && tpRegex.test(item.testPaperName)) return true;
      if (Array.isArray(item.testPaperNames) && item.testPaperNames.some(t => tpRegex.test(t))) return true;
      return false;
    });
  }

  const sorted = result.sort((a, b) => {
    const sa = (a.serialNo !== undefined && a.serialNo !== null && a.serialNo > 0) ? a.serialNo : 999999;
    const sb = (b.serialNo !== undefined && b.serialNo !== null && b.serialNo > 0) ? b.serialNo : 999999;
    if (sa !== sb) return sa - sb;
    if (type === 'cq') {
      return (new Date(b.createdAt || 0)) - (new Date(a.createdAt || 0));
    }
    return (new Date(a.createdAt || 0)) - (new Date(b.createdAt || 0));
  });
  return type === 'mcq' ? ensureUddipokGroupsAdjacent(sorted) : sorted;
}

function ensureUddipokGroupsAdjacent(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const groupMap = new Map();
  for (const item of items) {
    const gid = item && item.uddipokGroup ? String(item.uddipokGroup).trim() : '';
    if (!gid) continue;
    if (!groupMap.has(gid)) groupMap.set(gid, []);
    groupMap.get(gid).push(item);
  }
  for (const arr of groupMap.values()) {
    arr.sort((a, b) => {
      const oa = Number(a.uddipokOrder) || 0;
      const ob = Number(b.uddipokOrder) || 0;
      if (oa !== ob) return oa - ob;
      const sa = (Number(a.serialNo) > 0) ? Number(a.serialNo) : 999999;
      const sb = (Number(b.serialNo) > 0) ? Number(b.serialNo) : 999999;
      return sa - sb;
    });
  }
  const seenGroups = new Set();
  const seenIds = new Set();
  const out = [];
  for (const item of items) {
    if (!item) continue;
    const idStr = item._id ? String(item._id) : '';
    if (idStr && seenIds.has(idStr)) continue;
    const gid = item.uddipokGroup ? String(item.uddipokGroup).trim() : '';
    if (gid && groupMap.has(gid)) {
      if (seenGroups.has(gid)) continue;
      seenGroups.add(gid);
      for (const member of groupMap.get(gid)) {
        const mId = member._id ? String(member._id) : '';
        if (!mId || !seenIds.has(mId)) {
          out.push(member);
          if (mId) seenIds.add(mId);
        }
      }
    } else {
      out.push(item);
      if (idStr) seenIds.add(idStr);
    }
  }
  return out;
}

function expandWithMissingGroupMembers(filteredItems, fullPool) {
  if (!Array.isArray(filteredItems) || filteredItems.length === 0) return [];
  if (!Array.isArray(fullPool) || fullPool.length === 0) return ensureUddipokGroupsAdjacent(filteredItems);
  const existingIds = new Set(filteredItems.map(m => String(m._id)));
  const groupIds = new Set(filteredItems.map(m => (m.uddipokGroup || '').trim()).filter(Boolean));
  if (groupIds.size === 0) return filteredItems;

  const combined = [...filteredItems];
  for (const candidate of fullPool) {
    const gid = (candidate.uddipokGroup || '').trim();
    if (gid && groupIds.has(gid) && !existingIds.has(String(candidate._id))) {
      combined.push(candidate);
      existingIds.add(String(candidate._id));
    }
  }
  return ensureUddipokGroupsAdjacent(combined);
}

function pickGroupedQuestions(candidates, targetCount = 25, alreadyAssigned = [], fullPool = null) {
  const pool = Array.isArray(fullPool) && fullPool.length > 0 ? fullPool : candidates;
  const completedExisting = expandWithMissingGroupMembers(alreadyAssigned, pool);
  const existingIds = new Set(completedExisting.map(m => String(m._id)));
  const existingGroups = new Set(completedExisting.map(m => (m.uddipokGroup || '').trim()).filter(Boolean));

  const needed = Math.max(0, targetCount - completedExisting.length);
  if (needed === 0) return ensureUddipokGroupsAdjacent(completedExisting);

  // Build lookup of full groups from pool so a group is never split across chapters/categories
  const groupMembersMap = new Map();
  for (const m of pool) {
    const gid = (m.uddipokGroup || '').trim();
    if (!gid) continue;
    if (!groupMembersMap.has(gid)) groupMembersMap.set(gid, []);
    groupMembersMap.get(gid).push(m);
  }
  for (const arr of groupMembersMap.values()) {
    arr.sort((a, b) => (Number(a.uddipokOrder) || 0) - (Number(b.uddipokOrder) || 0) || (Number(a.serialNo) || 0) - (Number(b.serialNo) || 0));
  }

  const units = [];
  const addedUnitGroups = new Set();
  for (const m of candidates) {
    if (existingIds.has(String(m._id))) continue;
    const gid = (m.uddipokGroup || '').trim();
    if (gid) {
      if (existingGroups.has(gid) || addedUnitGroups.has(gid)) continue;
      addedUnitGroups.add(gid);
      const members = (groupMembersMap.get(gid) || [m]).filter(x => !existingIds.has(String(x._id)));
      if (members.length > 0) units.push(members);
    } else {
      units.push([m]);
    }
  }

  // Fisher-Yates shuffle on units
  for (let i = units.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [units[i], units[j]] = [units[j], units[i]];
  }

  const picked = [];
  for (const unit of units) {
    if (picked.length >= needed) break;
    if (picked.length + unit.length <= needed) {
      picked.push(...unit);
    }
  }

  return ensureUddipokGroupsAdjacent([...completedExisting, ...picked]);
}

function getJsonDistinctChapters(filename) {
  const list = readJsonDatabase(filename);
  const chSet = new Set();
  list.forEach(i => {
    if (i.chapter && i.chapter.trim()) chSet.add(i.chapter.trim());
    if (Array.isArray(i.chapters)) i.chapters.forEach(c => { if (c && c.trim()) chSet.add(c.trim()); });
  });
  return Array.from(chSet).filter(Boolean);
}

const uploadPdf = multer({
  storage: pdfStorage,
  fileFilter: pdfFileFilter,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

// ------------------------------------------
// ৪. PDF Suggestion & Handnote Model
// ------------------------------------------
const PdfSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'পিডিএফ-এর শিরোনাম আবশ্যক'],
    trim: true
  },
  category: {
    type: String,
    required: [true, 'ক্যাটাগরি আবশ্যক'],
    trim: true,
    default: 'suggestion' // suggestion, handnote, cheatsheet, board, testpaper
  },
  chapter: {
    type: String,
    default: 'সকল অধ্যায়',
    trim: true
  },
  description: {
    type: String,
    default: '',
    trim: true
  },
  pdfUrl: {
    type: String,
    required: [true, 'পিডিএফ ফাইল বা লিংক আবশ্যক'],
    trim: true
  },
  originalFileName: {
    type: String,
    default: ''
  },
  fileSize: {
    type: String,
    default: '১.০ MB'
  },
  pagesCount: {
    type: String,
    default: '১০ পৃষ্ঠা'
  },
  downloadsCount: {
    type: Number,
    default: 0
  },
  serialNo: {
    type: Number,
    default: 0
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const Pdf = mongoose.model('Pdf', PdfSchema);

// ------------------------------------------
// ৪.১ Model Test & Live Exam Model (মডেল টেস্ট ও লাইভ এক্সাম)
// ------------------------------------------
const ModelTestSchema = new mongoose.Schema({
  serialNo: {
    type: Number,
    default: 0
  },
  examNo: {
    type: String,
    required: [true, 'এক্সাম নম্বর আবশ্যক'],
    trim: true
  },
  title: {
    type: String,
    default: '',
    trim: true
  },
  date: {
    type: String,
    default: '',
    trim: true
  },
  chapters: {
    type: String,
    default: 'সকল অধ্যায়',
    trim: true
  },
  category: {
    type: String,
    default: 'full', // 'full', 'chapter', 'live'
    trim: true
  },
  totalQuestions: {
    type: Number,
    default: 25
  },
  duration: {
    type: Number,
    default: 25 // in minutes
  },
  totalMarks: {
    type: Number,
    default: 25
  },
  participants: {
    type: Number,
    default: 547
  },
  startTime: {
    type: String,
    default: '',
    trim: true
  },
  endTime: {
    type: String,
    default: '',
    trim: true
  },
  isLive: {
    type: Boolean,
    default: false
  },
  buttonText: {
    type: String,
    default: 'Start Previous Live Exam',
    trim: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const ModelTest = mongoose.model('ModelTest', ModelTestSchema);

// ------------------------------------------
// ৪.২ Exam Result Model (শিক্ষার্থীদের পরীক্ষার ফলাফল)
// ------------------------------------------
const ExamResultSchema = new mongoose.Schema({
  studentId: { type: String, default: '', index: true },
  studentName: { type: String, default: '', trim: true },
  emailOrNumber: { type: String, default: '', trim: true, index: true },
  college: { type: String, default: '', trim: true },
  examId: { type: String, default: '', index: true },
  examTitle: { type: String, default: 'মডেল টেস্ট', trim: true },
  category: { type: String, default: 'model_test', trim: true },
  score: { type: Number, default: 0 },
  totalMarks: { type: Number, default: 25 },
  wrongCount: { type: Number, default: 0 },
  skippedCount: { type: Number, default: 0 },
  scorePercentage: { type: Number, default: 0 },
  submittedAt: { type: Date, default: Date.now }
}, { timestamps: true });

const ExamResult = mongoose.model('ExamResult', ExamResultSchema);

const examResultsJsonPath = path.join(__dirname, 'database', 'exam_results.json');
function readExamResultsFile() {
  try {
    if (fs.existsSync(examResultsJsonPath)) {
      return JSON.parse(fs.readFileSync(examResultsJsonPath, 'utf8'));
    }
  } catch (e) {}
  return [];
}
function writeExamResultsFile(data) {
  try {
    fs.writeFileSync(examResultsJsonPath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {}
}

// ------------------------------------------
// ৪.৩ Trash Model & Helpers (ট্র্যাশ ক্যান / রিসাইকেল বিন)
// ------------------------------------------
const TrashSchema = new mongoose.Schema({
  itemType: {
    type: String, // 'mcq', 'cq', 'pdf', 'modelTest'
    required: true
  },
  originalId: {
    type: String,
    required: true
  },
  title: {
    type: String,
    default: ''
  },
  details: {
    type: String,
    default: ''
  },
  data: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  },
  deletedAt: {
    type: Date,
    default: Date.now
  }
});

const Trash = mongoose.model('Trash', TrashSchema);

const trashJsonPath = path.join(__dirname, 'database', 'trash.json');

function readTrashFile() {
  if (fs.existsSync(trashJsonPath)) {
    try {
      return JSON.parse(fs.readFileSync(trashJsonPath, 'utf8'));
    } catch(e) { return []; }
  }
  return [];
}

function writeTrashFile(list) {
  try {
    const destDirs = [
      path.join(__dirname, 'database'),
      'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
    ];
    destDirs.forEach(dir => {
      try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'trash.json'), JSON.stringify(list, null, 2), 'utf8');
      } catch(e) {}
    });
  } catch(e) {}
}

async function moveToTrash(itemType, originalId, title, details, data) {
  const cleanData = data && typeof data.toObject === 'function' ? data.toObject() : (data ? JSON.parse(JSON.stringify(data)) : {});
  const trashItem = {
    _id: 'trash_' + Date.now() + '_' + Math.round(Math.random() * 1000),
    itemType,
    originalId: String(originalId || (cleanData && cleanData._id) || Date.now()),
    title: title || '',
    details: details || '',
    data: cleanData,
    deletedAt: new Date().toISOString()
  };

  if (isConnected) {
    try {
      const doc = new Trash({
        itemType,
        originalId: trashItem.originalId,
        title: trashItem.title,
        details: trashItem.details,
        data: trashItem.data,
        deletedAt: new Date()
      });
      await doc.save();
      trashItem._id = doc._id;
    } catch(e) {
      console.warn('Mongo Trash save error:', e.message);
    }
  }

  const list = readTrashFile();
  list.unshift(trashItem);
  writeTrashFile(list);
  return trashItem;
}

// অটো গিট পুশ হেল্পার (GitHub Pages এ অটোমেটিক সিঙ্ক করার জন্য)
function autoPushToGitHub(commitMsg = 'Update ICT learning data & PDFs') {
  runGitPush({ commitMsg, filesToStage: 'database/' });
}

// ফাইল সিঙ্ক হেল্পার: আপলোড করা PDF ফাইল ফ্রন্টএন্ড ও গিটহাব পেজেস ডিরেক্টরিতে কপি করা
function syncPdfFileToFrontend(filename) {
  const sourcePath = path.join(__dirname, 'uploads', 'pdfs', filename);
  if (!fs.existsSync(sourcePath)) return;

  const targetDirs = [
    'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/uploads/pdfs'
  ];

  targetDirs.forEach(dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(sourcePath, path.join(dir, filename));
    } catch (e) {}
  });
}

function removePdfFileFromFrontend(filename) {
  const targetFiles = [
    path.join(__dirname, 'uploads', 'pdfs', filename),
    path.join('C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/uploads/pdfs', filename)
  ];
  targetFiles.forEach(f => {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch (e) {}
  });
}

// হেল্পার: ডাটাবেজের সমস্ত তথ্য JSON এ সিঙ্ক রাখা (GitHub Pages ও অফলাইন ব্যবহারের জন্য)
async function syncDatabaseJson(type = 'all') {
  try {
    const destDirs = [
      path.join(__dirname, 'database'),
      'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
    ];

    if (type === 'all' || type === 'mcqs') {
      const allMcqs = await Mcq.find({}).sort({ serialNo: 1, createdAt: -1 });
      const jsonStr = JSON.stringify(allMcqs, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'mcqs.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
      try {
        const hash = crypto.createHash('sha256').update(jsonStr).digest('hex');
        await mongoose.connection.collection('system_meta').updateOne(
          { _id: 'mcqs_json_sync' },
          { $set: { hash, count: allMcqs.length, syncedAt: new Date() } },
          { upsert: true }
        );
      } catch (e) {}
    }

    if (type === 'all' || type === 'cqs') {
      const allCqs = await Cq.find({}).sort({ serialNo: 1, createdAt: -1 });
      const jsonStr = JSON.stringify(allCqs, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'cqs.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
    }

    if (type === 'all' || type === 'pdfs') {
      const allPdfs = await Pdf.find({}).sort({ serialNo: 1, createdAt: -1 });
      const jsonStr = JSON.stringify(allPdfs, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'pdfs.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
    }

    if (type === 'all' || type === 'students') {
      const allStudents = await Student.find({}).sort({ points: -1, updatedAt: -1 });
      const jsonStr = JSON.stringify(allStudents, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'students.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
      try {
        const hash = crypto.createHash('sha256').update(jsonStr).digest('hex');
        await mongoose.connection.collection('system_meta').updateOne(
          { _id: 'students_json_sync' },
          { $set: { hash, count: allStudents.length, syncedAt: new Date() } },
          { upsert: true }
        );
      } catch (e) {}
    }

    if (type === 'all' || type === 'modelTests' || type === 'model_tests') {
      const allModelTests = await ModelTest.find({}).sort({ serialNo: 1, createdAt: 1 });
      const jsonStr = JSON.stringify(allModelTests, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'model_tests.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
    }

    if (type === 'all' || type === 'examResults' || type === 'results') {
      const allResults = await ExamResult.find({}).sort({ submittedAt: -1 });
      const jsonStr = JSON.stringify(allResults, null, 2);
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'exam_results.json'), jsonStr, 'utf8');
        } catch (e) {}
      });
    }
    console.log(`✅ [Database Sync] ${type} JSON সিঙ্ক সম্পন্ন হয়েছে!`);
  } catch (err) {
    console.warn('syncDatabaseJson warning:', err.message);
  }
}


// প্রাথমিক MCQ সিডিং ও পরিবর্তিত database/mcqs.json সিঙ্ক (হ্যাশ ভিত্তিক)
async function seedInitialMcqsIfEmpty() {
  try {
    if (!isConnected) return;
    const jsonPath = path.join(__dirname, 'database', 'mcqs.json');
    if (!fs.existsSync(jsonPath)) return;

    const raw = fs.readFileSync(jsonPath, 'utf8');
    const currentHash = crypto.createHash('sha256').update(raw).digest('hex');
    const metaCol = mongoose.connection.collection('system_meta');
    const metaDoc = await metaCol.findOne({ _id: 'mcqs_json_sync' });
    const count = await Mcq.countDocuments();

    if (count > 0) {
      return;
    }

    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return;

    if (count === 0) {
      const toInsert = list.map(item => {
        const copy = { ...item };
        if (copy._id && mongoose.Types.ObjectId.isValid(copy._id)) {
          copy._id = new mongoose.Types.ObjectId(copy._id);
        } else {
          delete copy._id;
        }
        return copy;
      });
      const chunkSize = 500;
      for (let i = 0; i < toInsert.length; i += chunkSize) {
        await Mcq.insertMany(toInsert.slice(i, i + chunkSize), { ordered: false });
      }
      console.log(`✅ [MCQ Seed] ${toInsert.length}টি MCQ সফলভাবে MongoDB ডাটাবেজে যুক্ত করা হয়েছে!`);
    } else {
      // mcqs.json আপডেট হলে লাইভ MongoDB-তে existing _id আপডেট, নতুন _id যুক্ত এবং বাদ দেওয়া _id মুছে ফেলবে
      const validOids = [];
      const ops = list.map(item => {
        const copy = { ...item };
        let oid;
        if (copy._id && mongoose.Types.ObjectId.isValid(copy._id)) {
          oid = new mongoose.Types.ObjectId(copy._id);
        } else {
          oid = new mongoose.Types.ObjectId();
        }
        validOids.push(oid);
        delete copy._id;
        delete copy.__v;
        if (copy.createdAt) copy.createdAt = new Date(copy.createdAt);
        copy.uddipokGroup = copy.uddipokGroup || '';
        copy.uddipokOrder = copy.uddipokOrder || 0;
        copy.context_stem = copy.context_stem || '';
        copy.context_image = copy.context_image || '';
        return {
          updateOne: {
            filter: { _id: oid },
            update: { $set: copy },
            upsert: true
          }
        };
      });
      const chunkSize = 500;
      for (let i = 0; i < ops.length; i += chunkSize) {
        await Mcq.collection.bulkWrite(ops.slice(i, i + chunkSize), { ordered: false });
      }
      if (validOids.length > 0) {
        await Mcq.collection.deleteMany({ _id: { $nin: validOids } });
      }
      console.log(`✅ [MCQ Sync] database/mcqs.json থেকে ${list.length}টি MCQ MongoDB-তে সিঙ্ক করা হয়েছে!`);
    }

    await metaCol.updateOne(
      { _id: 'mcqs_json_sync' },
      { $set: { hash: currentHash, count: list.length, syncSchema: 2, syncedAt: new Date() } },
      { upsert: true }
    );
  } catch (err) {
    console.warn('seedInitialMcqsIfEmpty warning:', err.message);
  }
}

async function syncUddipokGroupsToDb() {
  try {
    if (!isConnected) return;
    const alreadyGrouped = await Mcq.countDocuments({ uddipokGroup: { $exists: true, $ne: '' } });
    if (alreadyGrouped > 0) return;

    const jsonPath = path.join(__dirname, 'database', 'mcqs.json');
    if (!fs.existsSync(jsonPath)) return;
    const list = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(list)) return;

    const ops = [];
    for (const item of list) {
      if (item && item._id && mongoose.Types.ObjectId.isValid(item._id) && (item.uddipokGroup || item.context_stem || item.context_image)) {
        ops.push({
          updateOne: {
            filter: { _id: new mongoose.Types.ObjectId(item._id) },
            update: {
              $set: {
                uddipokGroup: item.uddipokGroup || '',
                uddipokOrder: item.uddipokOrder || 0,
                context_stem: item.context_stem || '',
                context_image: item.context_image || ''
              }
            }
          }
        });
      }
    }
    if (ops.length > 0) {
      await Mcq.bulkWrite(ops, { ordered: false });
      console.log(`✅ [Uddipok Sync] ${ops.length}টি প্রশ্নের উদ্দীপক গ্রুপ MongoDB-তে সিঙ্ক হয়েছে!`);
    }
  } catch (err) {
    console.warn('syncUddipokGroupsToDb warning:', err.message);
  }
}

// প্রাথমিক CQ সিডিং (যদি ডাটাবেজে CQ না থাকে)
async function seedInitialCqsIfEmpty() {
  try {
    if (!isConnected) return;
    const count = await Cq.countDocuments();
    if (count === 0) {
      const jsonPath = path.join(__dirname, 'database', 'cqs.json');
      if (fs.existsSync(jsonPath)) {
        const raw = fs.readFileSync(jsonPath, 'utf8');
        const list = JSON.parse(raw);
        if (Array.isArray(list) && list.length > 0) {
          const toInsert = list.map(item => {
            const copy = { ...item };
            if (copy._id && mongoose.Types.ObjectId.isValid(copy._id)) {
              copy._id = new mongoose.Types.ObjectId(copy._id);
            } else {
              delete copy._id;
            }
            return copy;
          });
          const chunkSize = 500;
          for (let i = 0; i < toInsert.length; i += chunkSize) {
            await Cq.insertMany(toInsert.slice(i, i + chunkSize), { ordered: false });
          }
          console.log(`✅ [CQ Seed] ${toInsert.length}টি CQ সফলভাবে MongoDB ডাটাবেজে যুক্ত করা হয়েছে!`);
        }
      }
    }
  } catch (err) {
    console.warn('seedInitialCqsIfEmpty warning:', err.message);
  }
}

// প্রাথমিক মডেল টেস্ট সিডিং (যদি ডাটাবেজে মডেল টেস্ট না থাকে)
async function seedInitialModelTestsIfEmpty() {
  try {
    if (!isConnected) return;
    const count = await ModelTest.countDocuments();
    if (count === 0) {
      const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
      if (fs.existsSync(jsonPath)) {
        const raw = fs.readFileSync(jsonPath, 'utf8');
        const list = JSON.parse(raw);
        if (Array.isArray(list) && list.length > 0) {
          const toInsert = list.map(item => {
            const copy = { ...item };
            delete copy._id;
            return copy;
          });
          await ModelTest.insertMany(toInsert);
          console.log(`✅ [Model Test Seed] ${toInsert.length}টি মডেল টেস্ট সফলভাবে MongoDB ডাটাবেজে যুক্ত করা হয়েছে!`);
          await syncDatabaseJson('modelTests');
        }
      }
    }
  } catch (err) {
    console.warn('seedInitialModelTestsIfEmpty warning:', err.message);
  }
}

// প্রাথমিক শিক্ষার্থী ও ফলাফল সিডিং (হ্যাশ ভিত্তিক — missing শিক্ষার্থীরা সবসময় সিঙ্ক হবে)
async function seedInitialStudentsIfEmpty() {
  try {
    if (!isConnected) return;
    const jsonPath = path.join(__dirname, 'database', 'students.json');
    if (!fs.existsSync(jsonPath)) return;

    const raw = fs.readFileSync(jsonPath, 'utf8');
    const currentHash = crypto.createHash('sha256').update(raw).digest('hex');
    const metaCol = mongoose.connection.collection('system_meta');
    const metaDoc = await metaCol.findOne({ _id: 'students_json_sync' });
    const count = await Student.countDocuments();

    if (count > 0 && metaDoc && metaDoc.hash === currentHash) {
      return;
    }

    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return;

    const deletedSet = getDeletedUsersSet();
    let syncedCount = 0;

    for (const s of list) {
      const rawContact = s.emailOrNumber || s.email || '';
      const normContact = normalizePhoneOrEmail(rawContact);
      if (normContact && deletedSet.has(normContact.toLowerCase())) continue;
      if (s._id && deletedSet.has(String(s._id).toLowerCase())) continue;

      let existing = null;
      if (normContact) {
        existing = await Student.findOne({
          $or: [
            { emailOrNumber: rawContact },
            { emailOrNumber: normContact }
          ]
        });
      } else if (s.name) {
        existing = await Student.findOne({ name: s.name });
      }

      if (!existing) {
        const doc = {
          name: s.name,
          emailOrNumber: normContact || rawContact || '',
          password: s.password || '',
          college: s.college || '',
          hscYear: s.hscYear || 'HSC 2026',
          avatar: s.avatar || '',
          points: Number(s.points) || 25,
          testsCompleted: Number(s.testsCompleted) || 0,
          isCurrentUser: false,
          createdAt: s.createdAt ? new Date(s.createdAt) : new Date(),
          updatedAt: new Date()
        };
        if (s._id && mongoose.Types.ObjectId.isValid(s._id)) {
          const idTaken = await Student.exists({ _id: new mongoose.Types.ObjectId(s._id) });
          if (!idTaken) doc._id = new mongoose.Types.ObjectId(s._id);
        }
        await Student.create(doc);
        syncedCount++;
      }
    }

    await metaCol.updateOne(
      { _id: 'students_json_sync' },
      { $set: { hash: currentHash, count: list.length, syncedAt: new Date() } },
      { upsert: true }
    );
    if (syncedCount > 0) {
      console.log(`✅ [Student Seed] ${syncedCount} জন নতুন শিক্ষার্থী MongoDB ডাটাবেজে যুক্ত করা হয়েছে!`);
    }
  } catch (err) {
    console.warn('seedInitialStudentsIfEmpty warning:', err.message);
  }
}

async function syncPdfsJson() {
  return syncDatabaseJson('pdfs');
}


// ------------------------------------------
// ক. হেলথ ও MCQ রাউটস
// ------------------------------------------

// ==========================================
// কাস্টম মেটাডেটা অপশন হ্যান্ডলার (অধ্যায়, বোর্ড, সাল, কলেজ, মডেল টেস্ট)
// ==========================================
function readCustomOptionsFile() {
  const filePath = path.join(__dirname, 'database', 'custom_options.json');
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (e) {}
  return { chapters: [], boards: [], years: [], colleges: [], modelTests: [] };
}

function writeCustomOptionsFile(data) {
  const destDirs = [
    path.join(__dirname, 'database'),
    'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
  ];
  const jsonStr = JSON.stringify(data, null, 2);
  destDirs.forEach(dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'custom_options.json'), jsonStr, 'utf8');
    } catch (e) {}
  });
}

// কাস্টম অপশন ফেচ API
app.get('/api/custom-options', async (req, res) => {
  try {
    const custom = readCustomOptionsFile();
    const chaptersSet = new Set(custom.chapters || []);
    const boardsSet = new Set(custom.boards || []);
    const yearsSet = new Set(custom.years || []);
    const collegesSet = new Set(custom.colleges || []);
    const modelTestsSet = new Set(custom.modelTests || []);

    try {
      if (isConnected) {
        const mcqChapters = await Mcq.distinct('chapter');
        const cqChapters = await Cq.distinct('chapter');
        const pdfChapters = await Pdf.distinct('chapter');
        [...mcqChapters, ...cqChapters, ...pdfChapters].forEach(c => { if (c && c.trim()) chaptersSet.add(c.trim()); });

        const mcqBoards = await Mcq.distinct('boardName');
        const cqBoards = await Cq.distinct('boardName');
        [...mcqBoards, ...cqBoards].forEach(b => { if (b && b.trim()) boardsSet.add(b.trim()); });

        const mcqYears = await Mcq.distinct('examYear');
        const cqYears = await Cq.distinct('examYear');
        [...mcqYears, ...cqYears].forEach(y => { if (y && y.trim()) yearsSet.add(y.trim()); });

        const mcqColleges = await Mcq.distinct('collegeName');
        const cqColleges = await Cq.distinct('collegeName');
        [...mcqColleges, ...cqColleges].forEach(c => { if (c && c.trim()) collegesSet.add(c.trim()); });

        const mcqModel = await Mcq.distinct('modelTestNo');
        const cqModel = await Cq.distinct('modelTestNo');
        [...mcqModel, ...cqModel].forEach(m => { if (m && m.trim()) modelTestsSet.add(m.trim()); });
      } else {
        ['mcqs.json', 'cqs.json', 'pdfs.json'].forEach(f => {
          const fp = path.join(__dirname, 'database', f);
          if (fs.existsSync(fp)) {
            try {
              const list = JSON.parse(fs.readFileSync(fp, 'utf8'));
              list.forEach(item => {
                if (item.chapter && item.chapter.trim()) chaptersSet.add(item.chapter.trim());
                if (item.boardName && item.boardName.trim()) boardsSet.add(item.boardName.trim());
                if (item.examYear && item.examYear.trim()) yearsSet.add(item.examYear.trim());
                if (item.collegeName && item.collegeName.trim()) collegesSet.add(item.collegeName.trim());
                if (item.modelTestNo && item.modelTestNo.trim()) modelTestsSet.add(item.modelTestNo.trim());
              });
            } catch(e) {}
          }
        });
      }
    } catch (e) {
      console.warn('Metadata distinct scan warning:', e.message);
    }

    res.status(200).json({
      success: true,
      data: {
        chapters: Array.from(chaptersSet),
        boards: Array.from(boardsSet),
        years: Array.from(yearsSet),
        colleges: Array.from(collegesSet),
        modelTests: Array.from(modelTestsSet)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// নতুন কাস্টম অপশন যুক্ত করার API
app.post('/api/custom-options', requireAdmin, (req, res) => {
  try {
    const { type, val } = req.body;
    if (!type || !val || !val.trim()) {
      return res.status(400).json({ success: false, message: 'Type এবং val প্রদান আবশ্যক' });
    }
    const cleanVal = val.trim();
    const data = readCustomOptionsFile();
    const map = {
      chapter: 'chapters',
      board: 'boards',
      year: 'years',
      college: 'colleges',
      modelTest: 'modelTests'
    };
    const key = map[type] || (type + 's');
    if (!Array.isArray(data[key])) data[key] = [];
    if (!data[key].includes(cleanVal)) {
      data[key].push(cleanVal);
      writeCustomOptionsFile(data);
    }
    res.status(200).json({ success: true, option: { type, val: cleanVal } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// কাস্টম অপশন ডিলিট করার API
app.delete('/api/custom-options', requireAdmin, (req, res) => {
  try {
    const { type, val } = req.body || {};
    if (!type || !val) {
      return res.status(400).json({ success: false, message: 'type এবং val আবশ্যক' });
    }
    const cleanVal = val.trim();
    const data = readCustomOptionsFile();
    const map = {
      chapter: 'chapters',
      board: 'boards',
      year: 'years',
      college: 'colleges',
      modelTest: 'modelTests'
    };
    const key = map[type] || (type + 's');
    if (Array.isArray(data[key])) {
      data[key] = data[key].filter(item => item.trim().toLowerCase() !== cleanVal.toLowerCase());
      writeCustomOptionsFile(data);
    }
    res.json({ success: true, message: `"${cleanVal}" অপশনটি সফলভাবে মুছে ফেলা হয়েছে` });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// হেলথ চেক API (মোবাইল কানেকশন সহজ করতে লোকাল নেটওয়ার্ক IP সহ)
app.post('/api/admin/login', adminLimiter, (req, res) => {
  if (!ADMIN_PASSWORD) {
    return res.status(503).json({ success: false, message: 'সার্ভারে ADMIN_PASSWORD সেট করা হয়নি।' });
  }
  const { password } = req.body || {};
  if (!verifyAdminPassword(password)) {
    return res.status(401).json({ success: false, message: 'ভুল অ্যাডমিন পাসওয়ার্ড!' });
  }
  const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '7d' });
  return res.json({ success: true, token });
});

app.get('/api/admin/verify', (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(401).json({ success: false, message: 'অননুমোদিত' });
  }
  return res.json({ success: true });
});

app.get('/api/health', (req, res) => {
  const os = require('os');
  const interfaces = os.networkInterfaces();
  const wifiIps = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        wifiIps.push(iface.address);
      }
    }
  }
  const hasToken = !!(process.env.GITHUB_TOKEN || process.env.GH_TOKEN);
  res.status(200).json({
    success: true,
    status: 'online',
    port: PORT,
    databaseConnected: isConnected,
    dbType: isConnected ? 'MongoDB Atlas' : 'Local JSON File',
    hasGitHubToken: hasToken,
    storagePersistence: isConnected 
      ? 'Permanent (Cloud MongoDB)' 
      : (hasToken ? 'Permanent (GitHub Auto-Sync)' : 'Ephemeral (Requires MongoDB or GitHub Token)'),
    wifiIps,
    suggestedMobileUrl: wifiIps.length > 0 ? `http://${wifiIps[0]}:${PORT}/login.html` : `http://localhost:${PORT}/login.html`,
    timestamp: new Date()
  });
});

// ১. সকল MCQ ফেচ করা (ফিল্টারিং সুবিধাসহ)
app.get('/api/mcqs', async (req, res) => {
  try {
    const { 
      chapter, 
      categoryType, 
      boardName, 
      collegeName, 
      examYear, 
      testPaperName, 
      modelTestNo,
      liveExamNo,
      examIdentifier
    } = req.query;

    let filter = {};

    if (examIdentifier && examIdentifier.trim()) {
      const idStr = examIdentifier.trim();
      const numMatch = idStr.match(/\d+/);
      const num = numMatch ? numMatch[0] : idStr;
      const paddedNum = num.length === 1 ? '0' + num : num;
      
      filter.$or = [
        { liveExamNo: { $regex: new RegExp(paddedNum, 'i') } },
        { modelTestNo: { $regex: new RegExp(paddedNum, 'i') } },
        { liveExamNo: { $regex: new RegExp(idStr, 'i') } },
        { modelTestNo: { $regex: new RegExp(idStr, 'i') } }
      ];
    } else {
      if (modelTestNo && modelTestNo.trim()) {
        const numMatch = modelTestNo.match(/\d+/);
        const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : modelTestNo.trim();
        filter.$or = [
          { modelTestNo: { $regex: new RegExp(numStr, 'i') } },
          { liveExamNo: { $regex: new RegExp(numStr, 'i') } }
        ];
      } else if (liveExamNo && liveExamNo.trim()) {
        const numMatch = liveExamNo.match(/\d+/);
        const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : liveExamNo.trim();
        filter.$or = [
          { liveExamNo: { $regex: new RegExp(numStr, 'i') } },
          { modelTestNo: { $regex: new RegExp(numStr, 'i') } }
        ];
      }
    }

    if (chapter && chapter.trim()) {
      filter.chapter = { $regex: buildChapterRegex(chapter) };
    }

    // Only filter by categoryType if no specific exam was queried
    if (!filter.$or && categoryType && categoryType.trim()) {
      const cat = categoryType.trim();
      filter.$or = [
        { categoryTypes: { $in: [cat] } },
        { categoryType: cat }
      ];
    }

    if (boardName && boardName.trim() && boardName.toLowerCase() !== 'all') {
      const bRegex = buildBoardRegex(boardName);
      if (bRegex) filter.boardName = { $regex: bRegex };
    }
    if (collegeName && collegeName.trim()) filter.collegeName = { $regex: buildCollegeRegex(collegeName) };
    if (examYear && examYear.trim()) filter.examYear = examYear.trim();
    if (testPaperName && testPaperName.trim()) filter.testPaperName = { $regex: new RegExp(testPaperName.trim(), 'i') };

    let sortedMcqs = null;
    if (isConnected) {
      try {
        const mcqs = await Mcq.find(filter);
        let merged = mcqs;
        const hasFilter = Object.keys(filter).length > 0;
        if (hasFilter && mcqs.length > 0) {
          const groupIds = [...new Set(mcqs.map(m => (m.uddipokGroup || '').trim()).filter(Boolean))];
          if (groupIds.length > 0) {
            const partners = await Mcq.find({ uddipokGroup: { $in: groupIds } });
            const existingIds = new Set(mcqs.map(m => String(m._id)));
            merged = [...mcqs];
            for (const p of partners) {
              if (!existingIds.has(String(p._id))) {
                merged.push(p);
                existingIds.add(String(p._id));
              }
            }
          }
        }
        const sorted = merged.sort((a, b) => {
          const sa = (a.serialNo !== undefined && a.serialNo !== null && a.serialNo > 0) ? a.serialNo : 999999;
          const sb = (b.serialNo !== undefined && b.serialNo !== null && b.serialNo > 0) ? b.serialNo : 999999;
          if (sa !== sb) return sa - sb;
          return (new Date(a.createdAt || 0)) - (new Date(b.createdAt || 0));
        });
        sortedMcqs = ensureUddipokGroupsAdjacent(sorted);
      } catch (e) {
        sortedMcqs = null;
      }
    }

    if (!sortedMcqs) {
      const allMcqsJson = readJsonDatabase('mcqs.json');
      const filteredJson = filterItemsList(allMcqsJson, req.query, 'mcq');
      const hasQueryFilter = Object.keys(req.query || {}).some(k => req.query[k] && String(req.query[k]).trim() !== '');
      sortedMcqs = hasQueryFilter ? expandWithMissingGroupMembers(filteredJson, allMcqsJson) : ensureUddipokGroupsAdjacent(filteredJson);
    }

    res.status(200).json({
      success: true,
      count: sortedMcqs.length,
      filtersApplied: filter,
      data: sortedMcqs
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'MCQ ফেচ করার সময় সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ২. ডাটাবেজে থাকা MCQ চ্যাপ্টারের তালিকা
app.get('/api/mcqs/chapters', async (req, res) => {
  try {
    let chapters = null;
    if (isConnected) {
      try {
        chapters = await Mcq.distinct('chapter');
      } catch (e) {
        chapters = null;
      }
    }
    if (!chapters || chapters.length === 0) {
      chapters = getJsonDistinctChapters('mcqs.json');
    }
    res.status(200).json({
      success: true,
      count: chapters.length,
      data: chapters
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'MCQ চ্যাপ্টারের তালিকা আনা সম্ভব হয়নি',
      error: error.message
    });
  }
});

// ৩. নির্দিষ্ট MCQ আইডি দিয়ে ফেচ করা
app.get('/api/mcqs/:id', async (req, res) => {
  try {
    let mcq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        mcq = await Mcq.findById(req.params.id);
      } catch (e) {
        mcq = null;
      }
    }
    if (!mcq) {
      const list = readJsonDatabase('mcqs.json');
      mcq = list.find(m => String(m._id) === String(req.params.id));
    }
    if (!mcq) {
      return res.status(404).json({ success: false, message: 'MCQ প্রশ্নটি পাওয়া যায়নি' });
    }
    res.status(200).json({ success: true, data: mcq });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ৪. নতুন MCQ সংরক্ষণ করা (POST /api/mcqs)
app.post('/api/mcqs', requireAdmin, async (req, res) => {
  try {
    const {
      categoryTypes,
      categoryType,
      chapters,
      chapter,
      serialNo,
      image,
      collegeNames,
      collegeName,
      boardNames,
      boardName,
      examYears,
      examYear,
      testPaperNames,
      testPaperName,
      modelTestNos,
      modelTestNo,
      liveExamNos,
      liveExamNo,
      question,
      options,
      correctAnswer,
      explanation,
      uddipokGroup,
      uddipokOrder,
      context_stem,
      context_image
    } = req.body;

    const finalChapters = Array.isArray(chapters) && chapters.length > 0 ? chapters.map(c => String(c).trim()) : (chapter ? [String(chapter).trim()] : []);
    const finalColleges = Array.isArray(collegeNames) && collegeNames.length > 0 ? collegeNames.map(c => String(c).trim()) : (collegeName ? [String(collegeName).trim()] : []);
    const finalBoards = Array.isArray(boardNames) && boardNames.length > 0 ? boardNames.map(b => String(b).trim()) : (boardName ? [String(boardName).trim()] : []);
    const finalYears = Array.isArray(examYears) && examYears.length > 0 ? examYears.map(y => String(y).trim()) : (examYear ? [String(examYear).trim()] : []);
    const finalModels = Array.isArray(modelTestNos) && modelTestNos.length > 0 ? modelTestNos.map(m => String(m).trim()) : (modelTestNo ? [String(modelTestNo).trim()] : []);
    const finalTestPapers = Array.isArray(testPaperNames) && testPaperNames.length > 0 ? testPaperNames.map(t => String(t).trim()) : (testPaperName ? [String(testPaperName).trim()] : []);
    const finalLiveExams = Array.isArray(liveExamNos) && liveExamNos.length > 0 ? liveExamNos.map(l => String(l).trim()) : (liveExamNo ? [String(liveExamNo).trim()] : []);

    let finalCategoryTypes = categoryTypes;
    if (!finalCategoryTypes || !Array.isArray(finalCategoryTypes) || finalCategoryTypes.length === 0) {
      finalCategoryTypes = categoryType ? [categoryType] : ['Chapter Practice'];
    }

    const primaryChapter = (finalChapters && finalChapters.length > 0) ? finalChapters[0] : (chapter ? chapter.trim() : '');
    if (!primaryChapter || !question || !options || !correctAnswer) {
      return res.status(400).json({
        success: false,
        message: 'অনুগ্রহ করে chapter, question, options এবং correctAnswer ফিল্ডগুলো পূরণ করুন'
      });
    }

    const newMcq = new Mcq({
      categoryTypes: finalCategoryTypes,
      categoryType: finalCategoryTypes[0] || 'Chapter Practice',
      chapters: finalChapters,
      chapter: finalChapters[0] || (chapter ? chapter.trim() : ''),
      collegeNames: finalColleges,
      collegeName: finalColleges.join(', ') || (collegeName ? collegeName.trim() : ''),
      boardNames: finalBoards,
      boardName: finalBoards.join(', ') || (boardName ? boardName.trim() : ''),
      examYears: finalYears,
      examYear: finalYears.join(', ') || (examYear ? String(examYear).trim() : ''),
      testPaperNames: finalTestPapers,
      testPaperName: finalTestPapers.join(', ') || (testPaperName ? testPaperName.trim() : ''),
      modelTestNos: finalModels,
      modelTestNo: finalModels.join(', ') || (modelTestNo ? modelTestNo.trim() : ''),
      liveExamNos: finalLiveExams,
      liveExamNo: finalLiveExams.join(', ') || (liveExamNo ? liveExamNo.trim() : ''),
      serialNo: (serialNo !== undefined && serialNo !== '') ? (parseInt(serialNo, 10) || 0) : 0,
      uddipokGroup: uddipokGroup ? String(uddipokGroup).trim() : '',
      uddipokOrder: (uddipokOrder !== undefined && uddipokOrder !== '') ? (parseInt(uddipokOrder, 10) || 0) : 0,
      context_stem: context_stem ? String(context_stem).trim() : '',
      context_image: context_image ? String(context_image).trim() : '',
      image: image ? image.trim() : '',
      question: question.trim(),
      options: Array.isArray(options) ? options.map(o => String(o).trim()) : [],
      correctAnswer: String(correctAnswer).trim(),
      explanation: explanation ? String(explanation).trim() : ''
    });

    let savedMcq = null;
    if (isConnected) {
      try {
        savedMcq = await newMcq.save();
      } catch (e) {
        savedMcq = null;
      }
    }
    if (!savedMcq) {
      const list = readJsonDatabase('mcqs.json');
      const mcqObj = newMcq.toObject ? newMcq.toObject() : newMcq;
      if (!mcqObj._id) mcqObj._id = new mongoose.Types.ObjectId().toString();
      list.unshift(mcqObj);
      writeJsonDatabase('mcqs.json', list);
      savedMcq = mcqObj;
    } else {
      await syncDatabaseJson('mcqs');
    }
    autoPushToGitHub('Add new MCQ: ' + (savedMcq.question ? savedMcq.question.slice(0, 30) : 'item'));
    res.status(201).json({
      success: true,
      message: '✅ MCQ সফলভাবে সংরক্ষিত হয়েছে!',
      data: savedMcq
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'MCQ সংরক্ষণ করতে সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ৫. MCQ আপডেট করা (PUT /api/mcqs/:id)
app.put('/api/mcqs/:id', requireAdmin, async (req, res) => {
  try {
    const {
      serialNo,
      image,
      categoryTypes,
      categoryType,
      chapters,
      chapter,
      collegeNames,
      collegeName,
      boardNames,
      boardName,
      examYears,
      examYear,
      testPaperNames,
      testPaperName,
      modelTestNos,
      modelTestNo,
      liveExamNos,
      liveExamNo,
      question,
      options,
      correctAnswer,
      explanation,
      uddipokGroup,
      uddipokOrder,
      context_stem,
      context_image
    } = req.body;

    let updateData = {};

    if (chapters && Array.isArray(chapters)) {
      updateData.chapters = chapters.map(c => String(c).trim());
      updateData.chapter = updateData.chapters[0] || '';
    }
    if (collegeNames && Array.isArray(collegeNames)) {
      updateData.collegeNames = collegeNames.map(c => String(c).trim());
      updateData.collegeName = updateData.collegeNames.join(', ');
    }
    if (boardNames && Array.isArray(boardNames)) {
      updateData.boardNames = boardNames.map(b => String(b).trim());
      updateData.boardName = updateData.boardNames.join(', ');
    }
    if (examYears && Array.isArray(examYears)) {
      updateData.examYears = examYears.map(y => String(y).trim());
      updateData.examYear = updateData.examYears.join(', ');
    }
    if (modelTestNos && Array.isArray(modelTestNos)) {
      updateData.modelTestNos = modelTestNos.map(m => String(m).trim());
      updateData.modelTestNo = updateData.modelTestNos.join(', ');
    }
    if (testPaperNames && Array.isArray(testPaperNames)) {
      updateData.testPaperNames = testPaperNames.map(t => String(t).trim());
      updateData.testPaperName = updateData.testPaperNames.join(', ');
    }
    if (liveExamNos && Array.isArray(liveExamNos)) {
      updateData.liveExamNos = liveExamNos.map(l => String(l).trim());
      updateData.liveExamNo = updateData.liveExamNos.join(', ');
    }

    if (categoryTypes && Array.isArray(categoryTypes) && categoryTypes.length > 0) {
      updateData.categoryTypes = categoryTypes;
      updateData.categoryType = categoryTypes[0];
    } else if (categoryType) {
      updateData.categoryTypes = [categoryType];
      updateData.categoryType = categoryType;
    }

    if (chapter) updateData.chapter = chapter.trim();
    if (collegeName !== undefined) updateData.collegeName = collegeName.trim();
    if (boardName !== undefined) updateData.boardName = boardName.trim();
    if (examYear !== undefined) updateData.examYear = String(examYear).trim();
    if (testPaperName !== undefined) updateData.testPaperName = testPaperName.trim();
    if (modelTestNo !== undefined) updateData.modelTestNo = modelTestNo.trim();
    if (liveExamNo !== undefined) updateData.liveExamNo = liveExamNo.trim();
    if (serialNo !== undefined && serialNo !== '') updateData.serialNo = parseInt(serialNo, 10) || 0;
    if (image !== undefined) updateData.image = image.trim();
    if (question) updateData.question = question.trim();
    if (options && Array.isArray(options)) updateData.options = options.map(o => String(o).trim());
    if (correctAnswer) updateData.correctAnswer = String(correctAnswer).trim();
    if (explanation !== undefined) updateData.explanation = String(explanation).trim();
    if (req.body.uddipokGroup !== undefined) updateData.uddipokGroup = String(req.body.uddipokGroup).trim();
    if (req.body.uddipokOrder !== undefined && req.body.uddipokOrder !== '') updateData.uddipokOrder = parseInt(req.body.uddipokOrder, 10) || 0;
    if (req.body.context_stem !== undefined) updateData.context_stem = String(req.body.context_stem).trim();
    if (req.body.context_image !== undefined) updateData.context_image = String(req.body.context_image).trim();

    let updatedMcq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        updatedMcq = await Mcq.findByIdAndUpdate(req.params.id, updateData, { returnDocument: 'after', runValidators: true });
      } catch (e) {
        updatedMcq = null;
      }
    }
    const list = readJsonDatabase('mcqs.json');
    const idx = list.findIndex(m => String(m._id) === String(req.params.id));
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...updateData, updatedAt: new Date().toISOString() };
      writeJsonDatabase('mcqs.json', list);
      if (!updatedMcq) updatedMcq = list[idx];
    }
    if (!updatedMcq) {
      return res.status(404).json({ success: false, message: 'MCQ প্রশ্নটি পাওয়া যায়নি' });
    }

    if (isConnected) await syncDatabaseJson('mcqs');
    autoPushToGitHub('Update MCQ: ' + (updatedMcq.question ? updatedMcq.question.slice(0, 30) : req.params.id));

    res.status(200).json({
      success: true,
      message: '✅ MCQ সফলভাবে আপডেট করা হয়েছে!',
      data: updatedMcq
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'MCQ আপডেট করা সম্ভব হয়নি',
      error: error.message
    });
  }
});

// ৬. MCQ ডিলিট করা (DELETE /api/mcqs/:id)
app.delete('/api/mcqs/:id', requireAdmin, async (req, res) => {
  try {
    let deletedMcq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        deletedMcq = await Mcq.findById(req.params.id);
        if (deletedMcq) await Mcq.findByIdAndDelete(req.params.id);
      } catch (e) {}
    }
    const list = readJsonDatabase('mcqs.json');
    const idx = list.findIndex(m => String(m._id) === String(req.params.id));
    if (idx !== -1) {
      if (!deletedMcq) deletedMcq = list[idx];
      list.splice(idx, 1);
      writeJsonDatabase('mcqs.json', list);
    }
    if (!deletedMcq) {
      return res.status(404).json({ success: false, message: 'MCQ প্রশ্নটি পাওয়া যায়নি' });
    }
    await moveToTrash('mcq', deletedMcq._id || req.params.id, deletedMcq.question, deletedMcq.chapter, deletedMcq);
    if (isConnected) await syncDatabaseJson('mcqs');
    autoPushToGitHub('Delete MCQ: ' + req.params.id);
    res.status(200).json({ success: true, message: 'MCQ প্রশ্নটি ট্র্যাশে পাঠানো হয়েছে (প্রয়োজনে রিস্টোর করা যাবে)' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------
// খ. CQ রাউটস
// ------------------------------------------

// ১. সকল CQ ফেচ করা
app.get('/api/cqs', async (req, res) => {
  try {
    const { 
      chapter, 
      categoryType, 
      boardName, 
      collegeName, 
      examYear, 
      testPaperName, 
      modelTestNo,
      liveExamNo,
      examIdentifier
    } = req.query;

    let filter = {};

    if (examIdentifier && examIdentifier.trim()) {
      const idStr = examIdentifier.trim();
      const numMatch = idStr.match(/\d+/);
      const num = numMatch ? numMatch[0] : idStr;
      const paddedNum = num.length === 1 ? '0' + num : num;
      
      filter.$or = [
        { liveExamNo: { $regex: new RegExp(paddedNum, 'i') } },
        { modelTestNo: { $regex: new RegExp(paddedNum, 'i') } },
        { liveExamNo: { $regex: new RegExp(idStr, 'i') } },
        { modelTestNo: { $regex: new RegExp(idStr, 'i') } }
      ];
    } else {
      if (modelTestNo && modelTestNo.trim()) {
        const numMatch = modelTestNo.match(/\d+/);
        const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : modelTestNo.trim();
        filter.$or = [
          { modelTestNo: { $regex: new RegExp(numStr, 'i') } },
          { liveExamNo: { $regex: new RegExp(numStr, 'i') } }
        ];
      } else if (liveExamNo && liveExamNo.trim()) {
        const numMatch = liveExamNo.match(/\d+/);
        const numStr = numMatch ? (numMatch[0].length === 1 ? '0' + numMatch[0] : numMatch[0]) : liveExamNo.trim();
        filter.$or = [
          { liveExamNo: { $regex: new RegExp(numStr, 'i') } },
          { modelTestNo: { $regex: new RegExp(numStr, 'i') } }
        ];
      }
    }

    if (chapter && chapter.trim()) {
      filter.chapter = { $regex: buildChapterRegex(chapter) };
    }

    if (!filter.$or && categoryType && categoryType.trim()) {
      const cat = categoryType.trim();
      filter.$or = [
        { categoryTypes: { $in: [cat] } },
        { categoryType: cat }
      ];
    }

    if (boardName && boardName.trim() && boardName.toLowerCase() !== 'all') {
      const bRegex = buildBoardRegex(boardName);
      if (bRegex) filter.boardName = { $regex: bRegex };
    }
    if (collegeName && collegeName.trim()) filter.collegeName = { $regex: buildCollegeRegex(collegeName) };
    if (examYear && examYear.trim()) filter.examYear = examYear.trim();
    if (testPaperName && testPaperName.trim()) filter.testPaperName = { $regex: new RegExp(testPaperName.trim(), 'i') };

    let sortedCqs = null;
    if (isConnected) {
      try {
        const cqs = await Cq.find(filter);
        sortedCqs = cqs.sort((a, b) => {
          const sa = (a.serialNo !== undefined && a.serialNo !== null && a.serialNo > 0) ? a.serialNo : 999999;
          const sb = (b.serialNo !== undefined && b.serialNo !== null && b.serialNo > 0) ? b.serialNo : 999999;
          if (sa !== sb) return sa - sb;
          return (new Date(b.createdAt || 0)) - (new Date(a.createdAt || 0));
        });
      } catch (e) {
        sortedCqs = null;
      }
    }
    if (!sortedCqs) {
      const allCqsJson = readJsonDatabase('cqs.json');
      sortedCqs = filterItemsList(allCqsJson, req.query, 'cq');
    }

    res.status(200).json({
      success: true,
      count: sortedCqs.length,
      filtersApplied: filter,
      data: sortedCqs
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'CQ ফেচ করার সময় সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ২. ডাটাবেজে থাকা CQ চ্যাপ্টারের তালিকা
app.get('/api/cqs/chapters', async (req, res) => {
  try {
    let chapters = null;
    if (isConnected) {
      try {
        chapters = await Cq.distinct('chapter');
      } catch (e) {
        chapters = null;
      }
    }
    if (!chapters || chapters.length === 0) {
      chapters = getJsonDistinctChapters('cqs.json');
    }
    res.status(200).json({
      success: true,
      count: chapters.length,
      data: chapters
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'CQ à¦šà§à¦¯à¦¾à¦ªà§à¦Ÿà¦¾à¦°à§‡à¦° à¦¤à¦¾à¦²à¦¿à¦•à¦¾ à¦†à¦¨à¦¾ à¦¸à¦®à§à¦­à¦¬ à¦¹à§Ÿà¦¨à¦¿',
      error: error.message
    });
  }
});

// à§©. à¦¨à¦¿à¦°à§à¦¦à¦¿à¦·à§à¦Ÿ CQ à¦†à¦‡à¦¡à¦¿ à¦¦à¦¿à§Ÿà§‡ à¦«à§‡à¦š à¦•à¦°à¦¾
app.get('/api/cqs/:id', async (req, res) => {
  try {
    let cq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        cq = await Cq.findById(req.params.id);
      } catch (e) {
        cq = null;
      }
    }
    if (!cq) {
      const list = readJsonDatabase('cqs.json');
      cq = list.find(c => String(c._id) === String(req.params.id));
    }
    if (!cq) {
      return res.status(404).json({ success: false, message: 'CQ à¦ªà§à¦°à¦¶à§à¦¨à¦Ÿà¦¿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿' });
    }
    res.status(200).json({ success: true, data: cq });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// à§ª. à¦¨à¦¤à§à¦¨ CQ à¦¸à¦‚à¦°à¦•à§à¦·à¦£ à¦•à¦°à¦¾ (POST /api/cqs)
app.post('/api/cqs', requireAdmin, async (req, res) => {
  try {
    const {
      serialNo,
      image,
      categoryTypes,
      categoryType,
      chapters,
      chapter,
      collegeNames,
      collegeName,
      boardNames,
      boardName,
      examYears,
      examYear,
      testPaperNames,
      testPaperName,
      modelTestNos,
      modelTestNo,
      liveExamNos,
      liveExamNo,
      stem,
      q_ka,
      a_ka,
      q_kha,
      a_kha,
      q_ga,
      a_ga,
      q_gha,
      a_gha
    } = req.body;

    const finalChapters = Array.isArray(chapters) && chapters.length > 0 ? chapters.map(c => String(c).trim()) : (chapter ? [String(chapter).trim()] : []);
    const finalColleges = Array.isArray(collegeNames) && collegeNames.length > 0 ? collegeNames.map(c => String(c).trim()) : (collegeName ? [String(collegeName).trim()] : []);
    const finalBoards = Array.isArray(boardNames) && boardNames.length > 0 ? boardNames.map(b => String(b).trim()) : (boardName ? [String(boardName).trim()] : []);
    const finalYears = Array.isArray(examYears) && examYears.length > 0 ? examYears.map(y => String(y).trim()) : (examYear ? [String(examYear).trim()] : []);
    const finalModels = Array.isArray(modelTestNos) && modelTestNos.length > 0 ? modelTestNos.map(m => String(m).trim()) : (modelTestNo ? [String(modelTestNo).trim()] : []);
    const finalTestPapers = Array.isArray(testPaperNames) && testPaperNames.length > 0 ? testPaperNames.map(t => String(t).trim()) : (testPaperName ? [String(testPaperName).trim()] : []);
    const finalLiveExams = Array.isArray(liveExamNos) && liveExamNos.length > 0 ? liveExamNos.map(l => String(l).trim()) : (liveExamNo ? [String(liveExamNo).trim()] : []);

    let finalCategoryTypes = categoryTypes;
    if (!finalCategoryTypes || !Array.isArray(finalCategoryTypes) || finalCategoryTypes.length === 0) {
      finalCategoryTypes = categoryType ? [categoryType] : ['Board Question'];
    }

    // à¦†à¦¬à¦¶à§à¦¯à¦• à¦«à¦¿à¦²à§à¦¡ à¦¯à¦¾à¦šà¦¾à¦‡à¦•à¦°à¦£
    const primaryChapter = (finalChapters && finalChapters.length > 0) ? finalChapters[0] : (chapter ? chapter.trim() : "");
    if (!primaryChapter || !stem || !q_ka || !q_kha || !q_ga || !q_gha) {
      return res.status(400).json({
        success: false,
        message: 'à¦…à¦¨à§à¦—à§à¦°à¦¹ à¦•à¦°à§‡ chapter, stem (à¦‰à¦¦à§à¦¦à§€à¦ªà¦•) à¦à¦¬à¦‚ à¦ªà§à¦°à¦¶à§à¦¨ à¦•, à¦–, à¦—, à¦˜ à¦«à¦¿à¦²à§à¦¡à¦—à§à¦²à§‹ à¦ªà§‚à¦°à¦£ à¦•à¦°à§à¦¨'
      });
    }

    const newCq = new Cq({
      categoryTypes: finalCategoryTypes,
      categoryType: finalCategoryTypes[0] || 'Board Question',
      chapters: finalChapters,
      chapter: finalChapters[0] || (chapter ? chapter.trim() : ''),
      collegeNames: finalColleges,
      collegeName: finalColleges.join(', ') || (collegeName ? collegeName.trim() : ''),
      boardNames: finalBoards,
      boardName: finalBoards.join(', ') || (boardName ? boardName.trim() : ''),
      examYears: finalYears,
      examYear: finalYears.join(', ') || (examYear ? String(examYear).trim() : ''),
      testPaperNames: finalTestPapers,
      testPaperName: finalTestPapers.join(', ') || (testPaperName ? testPaperName.trim() : ''),
      modelTestNos: finalModels,
      modelTestNo: finalModels.join(', ') || (modelTestNo ? modelTestNo.trim() : ''),
      liveExamNos: finalLiveExams,
      liveExamNo: finalLiveExams.join(', ') || (liveExamNo ? liveExamNo.trim() : ''),
      serialNo: (serialNo !== undefined && serialNo !== '') ? (parseInt(serialNo, 10) || 0) : 0,
      image: image ? image.trim() : '',
      stem: stem.trim(),
      q_ka: q_ka.trim(),
      a_ka: a_ka ? a_ka.trim() : '',
      q_kha: q_kha.trim(),
      a_kha: a_kha ? a_kha.trim() : '',
      q_ga: q_ga.trim(),
      a_ga: a_ga ? a_ga.trim() : '',
      q_gha: q_gha.trim(),
      a_gha: a_gha ? a_gha.trim() : ''
    });

    let savedCq = null;
    if (isConnected) {
      try {
        savedCq = await newCq.save();
      } catch (e) {
        savedCq = null;
      }
    }
    if (!savedCq) {
      const list = readJsonDatabase('cqs.json');
      const cqObj = newCq.toObject ? newCq.toObject() : newCq;
      if (!cqObj._id) cqObj._id = new mongoose.Types.ObjectId().toString();
      list.unshift(cqObj);
      writeJsonDatabase('cqs.json', list);
      savedCq = cqObj;
    } else {
      await syncDatabaseJson('cqs');
    }
    autoPushToGitHub('Add new CQ');
    res.status(201).json({
      success: true,
      message: 'âœ… à¦¸à§ƒà¦œà¦¨à¦¶à§€à¦² à¦ªà§à¦°à¦¶à§à¦¨ (CQ) à¦¸à¦«à¦²à¦­à¦¾à¦¬à§‡ à¦¸à¦‚à¦°à¦•à§à¦·à¦¿à¦¤ à¦¹à§Ÿà§‡à¦›à§‡!',
      data: savedCq
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'CQ à¦¸à¦‚à¦°à¦•à§à¦·à¦£ à¦•à¦°à¦¤à§‡ à¦¸à¦®à¦¸à§à¦¯à¦¾ à¦¹à§Ÿà§‡à¦›à§‡',
      error: error.message
    });
  }
});


// à§«. CQ à¦†à¦ªà¦¡à§‡à¦Ÿ à¦•à¦°à¦¾ (PUT /api/cqs/:id)
app.put('/api/cqs/:id', requireAdmin, async (req, res) => {
  try {
    const {
      serialNo,
      image,
      categoryTypes,
      categoryType,
      chapters,
      chapter,
      collegeNames,
      collegeName,
      boardNames,
      boardName,
      examYears,
      examYear,
      testPaperNames,
      testPaperName,
      modelTestNos,
      modelTestNo,
      liveExamNos,
      liveExamNo,
      stem,
      q_ka,
      a_ka,
      q_kha,
      a_kha,
      q_ga,
      a_ga,
      q_gha,
      a_gha
    } = req.body;

    let updateData = {};

    if (chapters && Array.isArray(chapters)) {
      updateData.chapters = chapters.map(c => String(c).trim());
      updateData.chapter = updateData.chapters[0] || '';
    }
    if (collegeNames && Array.isArray(collegeNames)) {
      updateData.collegeNames = collegeNames.map(c => String(c).trim());
      updateData.collegeName = updateData.collegeNames.join(', ');
    }
    if (boardNames && Array.isArray(boardNames)) {
      updateData.boardNames = boardNames.map(b => String(b).trim());
      updateData.boardName = updateData.boardNames.join(', ');
    }
    if (examYears && Array.isArray(examYears)) {
      updateData.examYears = examYears.map(y => String(y).trim());
      updateData.examYear = updateData.examYears.join(', ');
    }
    if (modelTestNos && Array.isArray(modelTestNos)) {
      updateData.modelTestNos = modelTestNos.map(m => String(m).trim());
      updateData.modelTestNo = updateData.modelTestNos.join(', ');
    }
    if (testPaperNames && Array.isArray(testPaperNames)) {
      updateData.testPaperNames = testPaperNames.map(t => String(t).trim());
      updateData.testPaperName = updateData.testPaperNames.join(', ');
    }
    if (liveExamNos && Array.isArray(liveExamNos)) {
      updateData.liveExamNos = liveExamNos.map(l => String(l).trim());
      updateData.liveExamNo = updateData.liveExamNos.join(', ');
    }
    if (modelTestNos && Array.isArray(modelTestNos)) {
      updateData.modelTestNos = modelTestNos.map(m => String(m).trim());
      updateData.modelTestNo = updateData.modelTestNos[0] || '';
    }

    if (categoryTypes && Array.isArray(categoryTypes) && categoryTypes.length > 0) {
      updateData.categoryTypes = categoryTypes;
      updateData.categoryType = categoryTypes[0];
    } else if (categoryType) {
      updateData.categoryTypes = [categoryType];
      updateData.categoryType = categoryType;
    }

    if (chapter) updateData.chapter = chapter.trim();
    if (collegeName !== undefined) updateData.collegeName = collegeName.trim();
    if (boardName !== undefined) updateData.boardName = boardName.trim();
    if (examYear !== undefined) updateData.examYear = String(examYear).trim();
    if (testPaperName !== undefined) updateData.testPaperName = testPaperName.trim();
    if (modelTestNo !== undefined) updateData.modelTestNo = modelTestNo.trim();
    if (liveExamNo !== undefined) updateData.liveExamNo = liveExamNo.trim();
    if (serialNo !== undefined && serialNo !== '') updateData.serialNo = parseInt(serialNo, 10) || 0;
    if (image !== undefined) updateData.image = image.trim();
    if (stem) updateData.stem = stem.trim();
    if (q_ka) updateData.q_ka = q_ka.trim();
    if (a_ka !== undefined) updateData.a_ka = a_ka.trim();
    if (q_kha) updateData.q_kha = q_kha.trim();
    if (a_kha !== undefined) updateData.a_kha = a_kha.trim();
    if (q_ga) updateData.q_ga = q_ga.trim();
    if (a_ga !== undefined) updateData.a_ga = a_ga.trim();
    if (q_gha) updateData.q_gha = q_gha.trim();
    if (a_gha !== undefined) updateData.a_gha = a_gha.trim();

        let updatedCq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        updatedCq = await Cq.findByIdAndUpdate(req.params.id, updateData, { returnDocument: 'after', runValidators: true });
      } catch (e) {}
    }
    const list = readJsonDatabase('cqs.json');
    const idx = list.findIndex(c => String(c._id) === String(req.params.id));
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...updateData, updatedAt: new Date().toISOString() };
      writeJsonDatabase('cqs.json', list);
      if (!updatedCq) updatedCq = list[idx];
    }
    if (!updatedCq) {
      return res.status(404).json({ success: false, message: 'CQ প্রশ্নটি পাওয়া যায়নি' });
    }
    if (isConnected) await syncDatabaseJson('cqs');
    autoPushToGitHub('Update CQ: ' + req.params.id);

    res.status(200).json({
      success: true,
      message: 'âœ… CQ à¦¸à¦«à¦²à¦­à¦¾à¦¬à§‡ à¦†à¦ªà¦¡à§‡à¦Ÿ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡!',
      data: updatedCq
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'CQ à¦†à¦ªà¦¡à§‡à¦Ÿ à¦•à¦°à¦¾ à¦¸à¦®à§à¦­à¦¬ à¦¹à§Ÿà¦¨à¦¿',
      error: error.message
    });
  }
});

// à§¬. CQ à¦¡à¦¿à¦²à¦¿à¦Ÿ à¦•à¦°à¦¾ (DELETE /api/cqs/:id)
app.delete('/api/cqs/:id', requireAdmin, async (req, res) => {
  try {
    let deletedCq = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        deletedCq = await Cq.findById(req.params.id);
        if (deletedCq) await Cq.findByIdAndDelete(req.params.id);
      } catch (e) {}
    }
    const list = readJsonDatabase('cqs.json');
    const idx = list.findIndex(c => String(c._id) === String(req.params.id));
    if (idx !== -1) {
      if (!deletedCq) deletedCq = list[idx];
      list.splice(idx, 1);
      writeJsonDatabase('cqs.json', list);
    }
    if (!deletedCq) {
      return res.status(404).json({ success: false, message: 'CQ প্রশ্নটি পাওয়া যায়নি' });
    }
    await moveToTrash('cq', deletedCq._id || req.params.id, deletedCq.stem || deletedCq.q_ka, deletedCq.chapter, deletedCq);
    if (isConnected) await syncDatabaseJson('cqs');
    autoPushToGitHub('Delete CQ: ' + req.params.id);
    res.status(200).json({ success: true, message: 'CQ প্রশ্নটি ট্র্যাশে পাঠানো হয়েছে (প্রয়োজনে রিস্টোর করা যাবে)' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});
// ------------------------------------------
// à¦—. Notes à¦°à¦¾à¦‰à¦Ÿà¦¸
// ------------------------------------------

// à§§. à¦¸à¦•à¦² à¦¨à§‹à¦Ÿà¦¸ à¦«à§‡à¦š à¦•à¦°à¦¾
app.get('/api/notes', async (req, res) => {
  try {
    const { category, type } = req.query;
    let filter = {};

    if (category) filter.category = { $regex: new RegExp(category.trim(), 'i') };
    if (type) filter.type = { $regex: new RegExp(type.trim(), 'i') };

    const notes = await Note.find(filter).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: notes.length,
      data: notes
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'à¦¨à§‹à¦Ÿà¦¸ à¦«à§‡à¦š à¦•à¦°à¦¾à¦° à¦¸à¦®à§Ÿ à¦¤à§à¦°à§à¦Ÿà¦¿ à¦¹à§Ÿà§‡à¦›à§‡',
      error: error.message
    });
  }
});

// à§¨. à¦¨à¦¿à¦°à§à¦¦à¦¿à¦·à§à¦Ÿ à¦¨à§‹à¦Ÿ à¦«à§‡à¦š à¦•à¦°à¦¾
app.get('/api/notes/:id', async (req, res) => {
  try {
    const note = await Note.findById(req.params.id);
    if (!note) {
      return res.status(404).json({ success: false, message: 'à¦¨à§‹à¦Ÿà¦Ÿà¦¿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿' });
    }
    res.status(200).json({ success: true, data: note });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// à§©. à¦¨à¦¤à§à¦¨ à¦¨à§‹à¦Ÿ à¦¸à§‡à¦­ à¦•à¦°à¦¾ (POST)
app.post('/api/notes', requireAdmin, async (req, res) => {
  try {
    const { title, type, category, content, pdfUrl } = req.body;

    if (!title || !category || !content) {
      return res.status(400).json({
        success: false,
        message: 'à¦…à¦¨à§à¦—à§à¦°à¦¹ à¦•à¦°à§‡ title, category à¦à¦¬à¦‚ content à¦ªà§à¦°à¦¦à¦¾à¦¨ à¦•à¦°à§à¦¨'
      });
    }

    const newNote = new Note({
      title: title.trim(),
      type: type ? type.trim() : 'Lecture Note',
      category: category.trim(),
      content: content.trim(),
      pdfUrl: pdfUrl ? pdfUrl.trim() : ''
    });

    const savedNote = await newNote.save();
    res.status(201).json({
      success: true,
      message: 'à¦¨à§‹à¦Ÿ à¦¸à¦«à¦²à¦­à¦¾à¦¬à§‡ à¦¸à¦‚à¦°à¦•à§à¦·à¦£ à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡!',
      data: savedNote
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'à¦¨à§‹à¦Ÿ à¦¸à§‡à¦­ à¦•à¦°à¦¤à§‡ à¦¸à¦®à¦¸à§à¦¯à¦¾ à¦¹à§Ÿà§‡à¦›à§‡',
      error: error.message
    });
  }
});

// à§ª. à¦¨à§‹à¦Ÿ à¦¡à¦¿à¦²à¦¿à¦Ÿ à¦•à¦°à¦¾
app.delete('/api/notes/:id', requireAdmin, async (req, res) => {
  try {
    const deletedNote = await Note.findByIdAndDelete(req.params.id);
    if (!deletedNote) {
      return res.status(404).json({ success: false, message: 'à¦¨à§‹à¦Ÿà¦Ÿà¦¿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿' });
    }
    res.status(200).json({ success: true, message: 'à¦¨à§‹à¦Ÿà¦Ÿà¦¿ à¦¸à¦«à¦²à¦­à¦¾à¦¬à§‡ à¦®à§à¦›à§‡ à¦«à§‡à¦²à¦¾ à¦¹à§Ÿà§‡à¦›à§‡' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------
// à¦˜. à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œ à¦¸à¦¿à¦¡à¦¿à¦‚ à¦à¦¨à§à¦¡à¦ªà§Ÿà§‡à¦¨à§à¦Ÿ (POST /api/seed)
// ------------------------------------------
app.post('/api/seed', requireAdmin, async (req, res) => {
  try {
    const sampleMcqs = [
      {
        categoryType: 'Board Question',
        chapter: 'Chapter 3: Number System & Logic Gate',
        boardName: 'Dhaka Board',
        examYear: '2024',
        collegeName: '',
        testPaperName: 'Royal Test Paper',
        modelTestNo: '',
        question: 'à¦¬à¦¾à¦‡à¦¨à¦¾à¦°à¦¿ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦ªà¦¦à§à¦§à¦¤à¦¿ (1101)â‚‚ à¦à¦° à¦¦à¦¶à¦®à¦¿à¦•à§‡ à¦®à¦¾à¦¨ à¦•à¦¤?',
        options: ['11', '12', '13', '15'],
        correctAnswer: '13',
        explanation: '1Ã—2Â³ + 1Ã—2Â² + 0Ã—2Â¹ + 1Ã—2â° = 8 + 4 + 0 + 1 = 13'
      },
      {
        categoryType: 'College Test Paper',
        chapter: 'Chapter 3: Number System & Logic Gate',
        boardName: '',
        examYear: '2025',
        collegeName: 'Notre Dame College',
        testPaperName: 'Lecture Test Paper',
        modelTestNo: 'Model Test 01',
        question: 'à¦•à§‹à¦¨ à¦²à¦œà¦¿à¦• à¦—à§‡à¦‡à¦Ÿà¦Ÿà¦¿ à¦‡à¦¨à¦­à¦¾à¦°à§à¦Ÿà¦¾à¦° (Inverter) à¦¹à¦¿à¦¸à§‡à¦¬à§‡ à¦•à¦¾à¦œ à¦•à¦°à§‡?',
        options: ['AND Gate', 'OR Gate', 'NOT Gate', 'NAND Gate'],
        correctAnswer: 'NOT Gate',
        explanation: 'NOT à¦—à§‡à¦‡à¦Ÿà§‡ à¦à¦•à¦Ÿà¦¿ à¦‡à¦¨à¦ªà§à¦Ÿ à¦¥à¦¾à¦•à§‡ à¦à¦¬à¦‚ à¦à¦Ÿà¦¿ à¦‡à¦¨à¦ªà§à¦Ÿà¦•à§‡ à¦‰à¦²à§à¦Ÿà§‡ à¦¦à§‡à§Ÿà¥¤'
      },
      {
        categoryType: 'Chapter Practice',
        chapter: 'Chapter 4: Web Design & HTML',
        boardName: 'All Boards',
        examYear: '2024',
        collegeName: '',
        testPaperName: '',
        modelTestNo: '',
        question: 'HTML-à¦ à¦¹à¦¾à¦‡à¦ªà¦¾à¦°à¦²à¦¿à¦‚à¦• à¦¤à§ˆà¦°à¦¿ à¦•à¦°à¦¾à¦° à¦œà¦¨à§à¦¯ à¦•à§‹à¦¨ à¦Ÿà§à¦¯à¦¾à¦— à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à¦¾ à¦¹à§Ÿ?',
        options: ['<link>', '<a>', '<href>', '<hyperlink>'],
        correctAnswer: '<a>',
        explanation: '<a> (Anchor) à¦Ÿà§à¦¯à¦¾à¦—à§‡à¦° à¦¸à¦¾à¦¹à¦¾à¦¯à§à¦¯à§‡ à¦“à§Ÿà§‡à¦¬à¦ªà§‡à¦œà§‡ à¦²à¦¿à¦™à§à¦• à¦¯à§à¦•à§à¦¤ à¦•à¦°à¦¾ à¦¹à§Ÿà¥¤'
      },
      {
        categoryType: 'Model Test',
        chapter: 'Chapter 5: Programming Language',
        boardName: '',
        examYear: '2026',
        collegeName: 'Dhaka College',
        testPaperName: 'Panjeree Test Paper',
        modelTestNo: 'Model Test 02',
        question: 'C à¦­à¦¾à¦·à¦¾à§Ÿ à¦¹à§‡à¦¡à¦¾à¦° à¦«à¦¾à¦‡à¦² à¦¯à§à¦•à§à¦¤ à¦•à¦°à¦¾à¦° à¦¸à¦ à¦¿à¦• à¦¸à¦¿à¦¨à¦Ÿà§à¦¯à¦¾à¦•à§à¦¸ à¦•à§‹à¦¨à¦Ÿà¦¿?',
        options: ['#include <stdio.h>', '#import <stdio.h>', 'using namespace std;', 'import stdio.h;'],
        correctAnswer: '#include <stdio.h>',
        explanation: 'C à¦²à§à¦¯à¦¾à¦™à§à¦—à§à§Ÿà§‡à¦œà§‡ à¦ªà§à¦°à¦¿à¦ªà§à¦°à¦¸à§‡à¦¸à¦° à¦¡à¦¿à¦°à§‡à¦•à§à¦Ÿà¦¿à¦­ #include à¦¦à¦¿à§Ÿà§‡ à¦¹à§‡à¦¡à¦¾à¦° à¦«à¦¾à¦‡à¦² à¦¯à§à¦•à§à¦¤ à¦•à¦°à¦¾ à¦¹à§Ÿà¥¤'
      }
    ];

    const sampleCqs = [
      {
        categoryType: 'Board Question',
        chapter: 'Chapter 3: Number System & Logic Gate',
        boardName: 'Dhaka Board',
        examYear: '2024',
        collegeName: '',
        testPaperName: 'Royal Test Paper',
        modelTestNo: '',
        stem: 'à¦†à¦‡à¦¸à¦¿à¦Ÿà¦¿ à¦•à§à¦²à¦¾à¦¸à§‡ à¦¶à¦¿à¦•à§à¦·à¦• à¦…à§Ÿà¦¨ à¦“ à¦¸à§à¦®à¦¨à¦¾ à¦¦à§à¦œà¦¨ à¦¶à¦¿à¦•à§à¦·à¦¾à¦°à§à¦¥à§€à¦•à§‡ à¦¦à§à¦Ÿà¦¿ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦²à¦¿à¦–à¦¤à§‡ à¦¬à¦²à¦²à§‡à¦¨à¥¤ à¦…à§Ÿà¦¨ à¦²à¦¿à¦–à¦² (37)â‚ˆ à¦à¦¬à¦‚ à¦¸à§à¦®à¦¨à¦¾ à¦²à¦¿à¦–à¦² (2B)â‚â‚†à¥¤ à¦à¦°à¦ªà¦° à¦¶à¦¿à¦•à§à¦·à¦• à¦¬à¦²à¦²à§‡à¦¨, "à¦¤à§‹à¦®à¦°à¦¾ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦¦à§à¦Ÿà¦¿à¦•à§‡ à§¨-à¦à¦° à¦ªà¦°à¦¿à¦ªà§‚à¦°à¦• à¦ªà¦¦à§à¦§à¦¤à¦¿à¦¤à§‡ à¦¯à§‹à¦— à¦•à¦°à§‡ à¦¦à§‡à¦–à¦¾à¦“à¥¤"',
        q_ka: 'à¦¬à¦¾à¦‡à¦¨à¦¾à¦°à¦¿ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦ªà¦¦à§à¦§à¦¤à¦¿ à¦•à¦¾à¦•à§‡ à¦¬à¦²à§‡?',
        a_ka: 'à¦¯à§‡ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦ªà¦¦à§à¦§à¦¤à¦¿à¦¤à§‡ à¦¹à¦¿à¦¸à¦¾à¦¬-à¦¨à¦¿à¦•à¦¾à¦¶à§‡à¦° à¦œà¦¨à§à¦¯ à¦•à§‡à¦¬à¦² à¦¦à§à¦Ÿà¦¿ à¦…à¦‚à¦• à¦¬à¦¾ à¦ªà§à¦°à¦¤à§€à¦• (à§¦ à¦à¦¬à¦‚ à§§) à¦¬à§à¦¯à¦¬à¦¹à§ƒà¦¤ à¦¹à§Ÿ, à¦¤à¦¾à¦•à§‡ à¦¬à¦¾à¦‡à¦¨à¦¾à¦°à¦¿ à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦ªà¦¦à§à¦§à¦¤à¦¿ à¦¬à¦²à§‡à¥¤',
        q_kha: 'à§§ + à§§ = à§§ à¦à¦¬à¦‚ à§§ + à§§ = à§§à§¦ à¦¬à§à¦¯à¦¾à¦–à§à¦¯à¦¾ à¦•à¦°à§‹à¥¤',
        a_kha: 'à¦ªà§à¦°à¦¥à¦®à¦Ÿà¦¿ à¦¬à§à¦²à¦¿à§Ÿà¦¾à¦¨ à¦…à§à¦¯à¦¾à¦²à¦œà§‡à¦¬à¦°à¦¾à¦° à¦¯à§Œà¦•à§à¦¤à¦¿à¦• à¦¯à§‹à¦— (Logical OR operation), à¦¯à§‡à¦–à¦¾à¦¨à§‡ à¦¦à§à¦Ÿà¦¿ à¦šà¦²à¦•à§‡à¦° à¦®à¦¾à¦¨ à¦¸à¦¤à§à¦¯ (à§§) à¦¹à¦²à§‡ à¦¤à¦¾à¦¦à§‡à¦° à¦«à¦²à¦¾à¦«à¦²à¦“ à¦¸à¦¤à§à¦¯ (à§§) à¦¹à§Ÿà¥¤ à¦¦à§à¦¬à¦¿à¦¤à§€à§Ÿà¦Ÿà¦¿ à¦¸à¦¾à¦§à¦¾à¦°à¦£ à¦¬à¦¾à¦‡à¦¨à¦¾à¦°à¦¿ à¦¯à§‹à¦—, à¦¯à§‡à¦–à¦¾à¦¨à§‡ à§§ à¦“ à§§ à¦¯à§‹à¦— à¦•à¦°à¦²à§‡ à¦¯à§‹à¦—à¦«à¦² à§¦ à¦à¦¬à¦‚ à¦•à§à¦¯à¦¾à¦°à¦¿ à§§ à¦¥à¦¾à¦•à§‡, à¦…à¦°à§à¦¥à¦¾à§Ž (à§§à§¦)â‚‚ à¦¹à§Ÿà¥¤',
        q_ga: 'à¦…à§Ÿà¦¨ à¦“ à¦¸à§à¦®à¦¨à¦¾à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾à¦° à¦®à¦§à§à¦¯à§‡ à¦¦à¦¶à¦®à¦¿à¦• à¦®à¦¾à¦¨à§‡à¦° à¦ªà¦¾à¦°à§à¦¥à¦•à§à¦¯ à¦¨à¦¿à¦°à§à¦£à§Ÿ à¦•à¦°à§‹à¥¤',
        a_ga: 'à¦…à§Ÿà¦¨à§‡à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾ (37)â‚ˆ = 3Ã—8Â¹ + 7Ã—8â° = 24 + 7 = 31à¥¤ à¦¸à§à¦®à¦¨à¦¾à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾ (2B)â‚â‚† = 2Ã—16Â¹ + 11Ã—16â° = 32 + 11 = 43à¥¤ à¦¸à§à¦¤à¦°à¦¾à¦‚ à¦¦à¦¶à¦®à¦¿à¦•à§‡à¦° à¦ªà¦¾à¦°à§à¦¥à¦•à§à¦¯ = 43 - 31 = 12à¥¤',
        q_gha: 'à§¨-à¦à¦° à¦ªà¦°à¦¿à¦ªà§‚à¦°à¦• à¦ªà¦¦à§à¦§à¦¤à¦¿ à¦¬à§à¦¯à¦¬à¦¹à¦¾à¦° à¦•à¦°à§‡ à¦¸à§à¦®à¦¨à¦¾à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦¹à¦¤à§‡ à¦…à§Ÿà¦¨à§‡à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦¬à¦¿à§Ÿà§‹à¦— à¦¸à¦®à§à¦­à¦¬ à¦•à¦¿ à¦¨à¦¾â€”à¦—à¦¾à¦£à¦¿à¦¤à¦¿à¦•à¦­à¦¾à¦¬à§‡ à¦¬à¦¿à¦¶à§à¦²à§‡à¦·à¦£ à¦•à¦°à§‹à¥¤',
        a_gha: 'à¦¹à§à¦¯à¦¾à¦, à§¨-à¦à¦° à¦ªà¦°à¦¿à¦ªà§‚à¦°à¦• à¦ªà¦¦à§à¦§à¦¤à¦¿à¦¤à§‡ à¦¯à§‹à¦—à§‡à¦° à¦®à¦¾à¦§à§à¦¯à¦®à§‡à¦‡ à¦¬à¦¿à§Ÿà§‹à¦— à¦•à¦°à¦¾ à¦¯à¦¾à§Ÿà¥¤ à¦…à§Ÿà¦¨à§‡à¦° à¦®à¦¾à¦¨ à§©à§§ à¦à¦° à§®-à¦¬à¦¿à¦Ÿ à§¨-à¦à¦° à¦ªà¦°à¦¿à¦ªà§‚à¦°à¦• à¦®à¦¾à¦¨ à¦¨à¦¿à§Ÿà§‡ à¦¸à§à¦®à¦¨à¦¾à¦° à¦®à¦¾à¦¨ à§ªà§© à¦à¦° à¦¸à¦¾à¦¥à§‡ à¦¯à§‹à¦— à¦•à¦°à¦²à§‡ à¦«à¦²à¦¾à¦«à¦² (+à§§à§¨) à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¥¤'
      },
      {
        categoryType: 'College Test Paper',
        chapter: 'Chapter 5: Programming Language',
        boardName: '',
        examYear: '2025',
        collegeName: 'Notre Dame College',
        testPaperName: 'Made Easy',
        modelTestNo: 'Model Test 01',
        stem: 'à¦à¦•à¦Ÿà¦¿ à¦Ÿà§‡à¦¸à§à¦Ÿ à¦ªà§à¦°à§‹à¦—à§à¦°à¦¾à¦®à§‡ à§§ à¦¥à§‡à¦•à§‡ à§§à§¦à§¦ à¦ªà¦°à§à¦¯à¦¨à§à¦¤ à¦¬à¦¿à¦œà§‹à§œ à¦¸à¦‚à¦–à§à¦¯à¦¾à¦—à§à¦²à§‹à¦° à¦¯à§‹à¦—à¦«à¦² à¦¨à¦¿à¦°à§à¦£à§Ÿà§‡à¦° à¦œà¦¨à§à¦¯ à¦à¦•à¦Ÿà¦¿ à¦…à§à¦¯à¦¾à¦²à¦—à¦°à¦¿à¦¦à¦® à¦“ à¦¸à¦¿ à¦ªà§à¦°à§‹à¦—à§à¦°à¦¾à¦® à¦¤à§ˆà¦°à¦¿ à¦•à¦°à¦¾ à¦¹à¦²à§‹à¥¤',
        q_ka: 'à¦•à§€-à¦“à§Ÿà¦¾à¦°à§à¦¡ (Keyword) à¦•à§€?',
        a_ka: 'à¦ªà§à¦°à§‹à¦—à§à¦°à¦¾à¦®à¦¿à¦‚ à¦­à¦¾à¦·à¦¾à§Ÿ à¦ªà§‚à¦°à§à¦¬à§‡ à¦¥à§‡à¦•à§‡ à¦¸à¦‚à¦°à¦•à§à¦·à¦¿à¦¤ à¦“ à¦¨à¦¿à¦°à§à¦¦à¦¿à¦·à§à¦Ÿ à¦…à¦°à§à¦¥à¦ªà§‚à¦°à§à¦£ à¦¶à¦¬à§à¦¦à¦¸à¦®à§‚à¦¹à¦•à§‡ à¦•à§€-à¦“à§Ÿà¦¾à¦°à§à¦¡ à¦¬à¦²à¦¾ à¦¹à§Ÿ (à¦¯à§‡à¦®à¦¨: int, float, if, for)à¥¤',
        q_kha: 'à¦•à¦®à§à¦ªà¦¾à¦‡à¦²à¦¾à¦° à¦“ à¦‡à¦¨à§à¦Ÿà¦¾à¦°à¦ªà§à¦°à§‡à¦Ÿà¦¾à¦°à§‡à¦° à¦®à¦§à§à¦¯à§‡ à¦¦à§à¦Ÿà¦¿ à¦ªà¦¾à¦°à§à¦¥à¦•à§à¦¯ à¦²à§‡à¦–à§‹à¥¤',
        a_kha: 'à§§. à¦•à¦®à§à¦ªà¦¾à¦‡à¦²à¦¾à¦° à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ à¦¸à§‹à¦°à§à¦¸ à¦•à§‹à¦¡à¦•à§‡ à¦à¦•à¦¸à¦¾à¦¥à§‡ à¦…à¦¨à§à¦¬à¦¾à¦¦ à¦•à¦°à§‡, à¦ªà¦•à§à¦·à¦¾à¦¨à§à¦¤à¦°à§‡ à¦‡à¦¨à§à¦Ÿà¦¾à¦°à¦ªà§à¦°à§‡à¦Ÿà¦¾à¦° à¦²à¦¾à¦‡à¦¨ à¦¬à¦¾à¦‡ à¦²à¦¾à¦‡à¦¨ à¦…à¦¨à§à¦¬à¦¾à¦¦ à¦•à¦°à§‡à¥¤ à§¨. à¦•à¦®à§à¦ªà¦¾à¦‡à¦²à¦¾à¦°à§‡ à¦ªà§à¦°à§‹à¦—à§à¦°à¦¾à¦® à¦¸à¦®à§à¦ªà¦¾à¦¦à¦¨à§‡ à¦¸à¦®à§Ÿ à¦•à¦® à¦²à¦¾à¦—à§‡, à¦‡à¦¨à§à¦Ÿà¦¾à¦°à¦ªà§à¦°à§‡à¦Ÿà¦¾à¦°à§‡ à¦¤à§à¦²à¦¨à¦¾à¦®à§‚à¦²à¦• à¦¬à§‡à¦¶à¦¿ à¦¸à¦®à§Ÿ à¦²à¦¾à¦—à§‡à¥¤',
        q_ga: 'à¦‰à¦¦à§à¦¦à§€à¦ªà¦•à§‡à¦° à¦¸à¦®à¦¸à§à¦¯à¦¾à¦Ÿà¦¿à¦° à¦œà¦¨à§à¦¯ à¦à¦•à¦Ÿà¦¿ à¦«à§à¦²à§‹à¦šà¦¾à¦°à§à¦Ÿ à¦…à¦™à§à¦•à¦¨ à¦•à¦°à§‹à¥¤',
        a_ga: 'à¦¸à§à¦Ÿà¦¾à¦°à§à¦Ÿ -> à¦¸à¦¾à¦® = à§¦, à¦†à¦‡ = à§§ -> à¦•à¦¨à§à¦¡à¦¿à¦¶à¦¨ à¦†à¦‡ <= à§§à§¦à§¦ -> à¦¸à¦¾à¦® = à¦¸à¦¾à¦® + à¦†à¦‡ -> à¦†à¦‡ = à¦†à¦‡ + à§¨ -> à¦ªà§à¦°à¦¿à¦¨à§à¦Ÿ à¦¸à¦¾à¦® -> à¦¸à§à¦Ÿà¦ªà¥¤',
        q_gha: 'à¦‰à¦¦à§à¦¦à§€à¦ªà¦•à§‡à¦° à¦¸à¦®à¦¸à§à¦¯à¦¾à¦Ÿà¦¿ for à¦²à§à¦ª à¦“ while à¦²à§à¦ª à¦‰à¦­à§Ÿà§‡à¦° à¦®à¦¾à¦§à§à¦¯à¦®à§‡à¦‡ à¦¸à¦®à¦¾à¦§à¦¾à¦¨ à¦¸à¦®à§à¦­à¦¬â€”à¦¸à¦¿ à¦•à§‹à¦¡ à¦²à¦¿à¦–à§‡ à¦¬à¦¿à¦¶à§à¦²à§‡à¦·à¦£ à¦•à¦°à§‹à¥¤',
        a_gha: 'for(int i=1; i<=100; i+=2) sum+=i; à¦à¦¬à¦‚ i=1; while(i<=100){ sum+=i; i+=2; } à¦‰à¦­à§Ÿ à¦•à¦¾à¦ à¦¾à¦®à§‹à¦¤à§‡à¦‡ à¦¶à¦°à§à¦¤ à¦“ à¦¬à§ƒà¦¦à§à¦§à¦¿à¦° à¦¬à¦¿à¦¨à§à¦¯à¦¾à¦¸ à¦…à¦¨à§à¦¯à¦¾à§Ÿà§€ à¦¸à¦®à¦®à¦¾à¦¨à§‡à¦° à¦†à¦‰à¦Ÿà¦ªà§à¦Ÿ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¥¤'
      }
    ];

    const sampleNotes = [
      {
        title: 'HSC ICT à§¨à§¦à§¨à§ª à¦¢à¦¾à¦•à¦¾ à¦¬à§‹à¦°à§à¦¡ - à§©à§Ÿ à¦…à¦§à§à¦¯à¦¾à§Ÿ à¦¸à§ƒà¦œà¦¨à¦¶à§€à¦² à¦¸à¦®à¦¾à¦§à¦¾à¦¨',
        type: 'Board Question',
        category: 'à¦¬à§‹à¦°à§à¦¡ à¦•à§‹à¦¶à§à¦šà§‡à¦¨',
        content: 'à¦¢à¦¾à¦•à¦¾ à¦¬à§‹à¦°à§à¦¡ à§¨à§¦à§¨à§ª à¦à¦° à¦¸à¦‚à¦–à§à¦¯à¦¾ à¦ªà¦¦à§à¦§à¦¤à¦¿ à¦“ à¦¡à¦¿à¦œà¦¿à¦Ÿà¦¾à¦² à¦¡à¦¿à¦­à¦¾à¦‡à¦¸ à¦…à¦‚à¦¶à§‡à¦° à¦¸à¦®à§à¦ªà§‚à¦°à§à¦£ à¦ªà§à¦°à¦¶à§à¦¨ à¦¸à¦®à¦¾à¦§à¦¾à¦¨à¥¤',
        pdfUrl: 'https://example.com/hsc-ict-dhaka-2024.pdf'
      }
    ];

    await Mcq.deleteMany({});
    await Cq.deleteMany({});
    await Note.deleteMany({});

    await Mcq.insertMany(sampleMcqs);
    await Cq.insertMany(sampleCqs);
    await Note.insertMany(sampleNotes);

    res.status(201).json({
      success: true,
      message: 'âœ… à¦¡à¦¾à¦Ÿà¦¾à¦¬à§‡à¦œà§‡ à¦¸à¦«à¦²à¦­à¦¾à¦¬à§‡ à¦ªà§à¦°à¦¾à¦¥à¦®à¦¿à¦• à¦¸à§à¦¯à¦¾à¦®à§à¦ªà¦² à¦¡à¦¾à¦Ÿà¦¾ (MCQs, CQs à¦à¦¬à¦‚ Notes) à¦¯à§‹à¦— à¦•à¦°à¦¾ à¦¹à§Ÿà§‡à¦›à§‡!'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'à¦¡à¦¾à¦Ÿà¦¾ à¦¸à¦¿à¦¡ à¦•à¦°à¦¾à¦° à¦¸à¦®à§Ÿ à¦à¦°à¦° à¦¹à§Ÿà§‡à¦›à§‡',
      error: error.message
    });
  }
});

// ==========================================
// à§«. à§ªMD à¦“ à¦à¦°à¦° à¦¹à§à¦¯à¦¾à¦¨à§à¦¡à¦²à¦¿à¦‚ à¦®à¦¿à¦¡à¦²à¦“à§Ÿà§à¦¯à¦¾à¦°
// ==========================================
// ঙ. PDF Management API Routes
// ==========================================

// ১. সকল PDF ফেচ করা (ফিল্টার ও সার্চ সহ)
app.get('/api/pdfs', async (req, res) => {
  try {
    const { category, chapter, search } = req.query;
    let filter = {};

    if (category && category !== 'all') {
      filter.category = category.trim();
    }

    if (chapter && chapter !== 'all') {
      filter.chapter = { $regex: new RegExp(chapter.trim(), 'i') };
    }

    if (search) {
      const q = search.trim();
      filter.$or = [
        { title: { $regex: new RegExp(q, 'i') } },
        { description: { $regex: new RegExp(q, 'i') } },
        { chapter: { $regex: new RegExp(q, 'i') } }
      ];
    }

    let pdfs = null;
    if (isConnected) {
      try {
        pdfs = await Pdf.find(filter).sort({ serialNo: 1, createdAt: -1 });
      } catch (e) {
        pdfs = null;
      }
    }
    if (!pdfs) {
      let list = readJsonDatabase('pdfs.json');
      if (category && category !== 'all') list = list.filter(p => p.category === category.trim());
      if (chapter && chapter !== 'all') {
        const reg = new RegExp(chapter.trim(), 'i');
        list = list.filter(p => reg.test(p.chapter || ''));
      }
      if (search) {
        const q = new RegExp(search.trim(), 'i');
        list = list.filter(p => q.test(p.title || '') || q.test(p.description || '') || q.test(p.chapter || ''));
      }
      pdfs = list.sort((a, b) => {
        const sa = (a.serialNo !== undefined && a.serialNo !== null) ? a.serialNo : 999999;
        const sb = (b.serialNo !== undefined && b.serialNo !== null) ? b.serialNo : 999999;
        if (sa !== sb) return sa - sb;
        return (new Date(b.createdAt || 0)) - (new Date(a.createdAt || 0));
      });
    }

    res.status(200).json({
      success: true,
      count: pdfs.length,
      data: pdfs
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'পিডিএফ তালিকা লোড করতে সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ২. নির্দিষ্ট একটি PDF ফেচ করা
app.get('/api/pdfs/:id', async (req, res) => {
  try {
    const pdf = await Pdf.findById(req.params.id);
    if (!pdf) {
      return res.status(404).json({ success: false, message: 'পিডিএফ পাওয়া যায়নি' });
    }
    res.status(200).json({ success: true, data: pdf });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ৩. নতুন PDF আপলোড করা (ফাইল আপলোড সহ)

// ------------------------------------------
// ইমেজ আপলোড এন্ডপয়েন্ট (MCQ & CQ Diagram Image)
// ------------------------------------------
app.post('/api/upload-image', requireAdmin, (req, res) => {
  uploadImage.single('image')(req, res, function (err) {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'ছবি আপলোড ব্যর্থ হয়েছে' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'কোনো ছবি নির্বাচন করা হয়নি' });
    }
    const imageUrl = '/uploads/images/' + req.file.filename;
    syncImageFileToFrontend(req.file.filename);
    triggerGitPushDebounced('Upload image: ' + req.file.filename);
    res.status(200).json({
      success: true,
      message: 'ছবি সফলভাবে আপলোড হয়েছে',
      imageUrl: imageUrl,
      filename: req.file.filename
    });
  });
});

// ------------------------------------------
// লাইভ গিটহাব সিঙ্ক এন্ডপয়েন্ট (Git Push to GitHub Pages)
// ------------------------------------------
app.post('/api/git-sync', requireAdmin, (req, res) => {
  const commitMsg = (req.body && req.body.message) || 'Sync latest updates to GitHub Pages';
  const customToken = req.body && req.body.githubToken;
  runGitPush({
    commitMsg,
    filesToStage: 'database/ uploads/ assets/ pages/',
    customToken
  }, (error, output) => {
    if (error) {
      return res.status(500).json({
        success: false,
        message: 'গিটহাব সিঙ্ক ব্যর্থ হয়েছে: ' + (error.message || 'Authentication error'),
        details: output
      });
    }
    res.status(200).json({
      success: true,
      message: '✅ সফলভাবে গিটহাবে পুশ ও স্থায়ীভাবে সংরক্ষণ করা হয়েছে!',
      output: output || 'Updated'
    });
  });
});

// ডাটাবেজ ব্যাকআপ ডাউনলোড এন্ডপয়েন্ট (GET /api/admin/export/:file)
app.get('/api/debug-git', requireAdmin, (req, res) => {
  const repoDir = __dirname;
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  const remoteUrl = token ? `https://${token}@github.com/jahidolislamlablo-design/ict.git` : 'origin';
  const cmd = `git add database/ && git diff --cached --name-only && git push --dry-run ${remoteUrl} main`;
  execGit(cmd, { cwd: repoDir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
    res.json({
      success: !err,
      err: err ? err.message : null,
      stdout,
      stderr,
      cwd: repoDir,
      tokenLength: token.length
    });
  });
});

app.get('/api/admin/export/:file', requireAdmin, (req, res) => {
  const allowed = ['mcqs.json', 'cqs.json', 'students.json', 'model_tests.json', 'exam_results.json', 'trash.json'];
  const file = req.params.file.endsWith('.json') ? req.params.file : `${req.params.file}.json`;
  if (!allowed.includes(file)) {
    return res.status(400).json({ success: false, message: 'অননুমোদিত ফাইল রিকোয়েস্ট' });
  }
  const filePath = path.join(__dirname, 'database', file);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'ফাইলটি পাওয়া যায়নি' });
  }
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  res.setHeader('Content-Type', 'application/json');
  res.download(filePath, file);
});

// ------------------------------------------
// পিডিএফ আপডেট / এডিট এন্ডপয়েন্ট (PUT /api/pdfs/:id)
// ------------------------------------------
app.put('/api/pdfs/:id', requireAdmin, (req, res) => {
  uploadPdf.single('pdfFile')(req, res, async function (err) {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'ফাইল আপলোড ব্যর্থ হয়েছে' });
    }
    try {
      const { id } = req.params;
      const { title, category, chapter, description, pagesCount, directPdfUrl, serialNo } = req.body;

      const pdf = await Pdf.findById(id);
      if (!pdf) {
        return res.status(404).json({ success: false, message: 'পিডিএফ খুঁজে পাওয়া যায়নি' });
      }

      if (title) pdf.title = title.trim();
      if (category) pdf.category = category.trim();
      if (chapter !== undefined) pdf.chapter = chapter.trim();
      if (description !== undefined) pdf.description = description.trim();
      if (pagesCount !== undefined) pdf.pagesCount = pagesCount.trim();
      if (serialNo !== undefined && serialNo !== '') pdf.serialNo = parseInt(serialNo, 10) || 0;

      if (req.file) {
        if (pdf.pdfUrl && pdf.pdfUrl.startsWith('/uploads/pdfs/')) {
          removePdfFileFromFrontend(path.basename(pdf.pdfUrl));
        }
        pdf.pdfUrl = '/uploads/pdfs/' + req.file.filename;
        pdf.originalFileName = req.file.originalname;
        const sizeMb = (req.file.size / (1024 * 1024)).toFixed(1);
        pdf.fileSize = sizeMb > 0 ? `${sizeMb} MB` : `${Math.round(req.file.size / 1024)} KB`;
        syncPdfFileToFrontend(req.file.filename);
      } else if (directPdfUrl) {
        pdf.pdfUrl = directPdfUrl.trim();
      }

      await pdf.save();
      await syncDatabaseJson('pdfs');
      triggerGitPushDebounced('Update PDF: ' + pdf.title);

      res.status(200).json({
        success: true,
        message: 'পিডিএফ সফলভাবে আপডেট করা হয়েছে',
        data: pdf
      });
    } catch (e) {
      res.status(500).json({ success: false, message: 'পিডিএফ আপডেট ব্যর্থ হয়েছে', error: e.message });
    }
  });
});

app.post('/api/pdfs', requireAdmin, (req, res) => {
  uploadPdf.single('pdfFile')(req, res, async function (err) {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.message || 'ফাইল আপলোড করতে ব্যর্থ হয়েছে'
      });
    }

    try {
      const { title, category, chapter, description, pagesCount, directPdfUrl, serialNo } = req.body;

      if (!title) {
        return res.status(400).json({
          success: false,
          message: 'পিডিএফ-এর শিরোনাম (title) আবশ্যক'
        });
      }

      let pdfUrl = '';
      let originalFileName = '';
      let fileSize = '১.০ MB';

      if (req.file) {
        pdfUrl = '/uploads/pdfs/' + req.file.filename;
        originalFileName = req.file.originalname;
        const sizeMb = (req.file.size / (1024 * 1024)).toFixed(1);
        fileSize = sizeMb > 0 ? `${sizeMb} MB` : `${Math.round(req.file.size / 1024)} KB`;
        syncPdfFileToFrontend(req.file.filename);
      } else if (directPdfUrl) {
        pdfUrl = directPdfUrl.trim();
        originalFileName = title + '.pdf';
      } else {
        return res.status(400).json({
          success: false,
          message: 'একটি PDF ফাইল আপলোড করুন অথবা সরাসরি পিডিএফ লিংক প্রদান করুন'
        });
      }

      const newPdf = new Pdf({
        title: title.trim(),
        category: category ? category.trim() : 'suggestion',
        chapter: chapter ? chapter.trim() : 'সকল অধ্যায়',
        description: description ? description.trim() : '',
        pdfUrl,
        originalFileName,
        fileSize: req.body.fileSize || fileSize,
        pagesCount: pagesCount ? pagesCount.trim() : '১০ পৃষ্ঠা',
        downloadsCount: 0,
        serialNo: (serialNo !== undefined && serialNo !== '') ? (parseInt(serialNo, 10) || 0) : 0
      });

      const savedPdf = await newPdf.save();
      await syncPdfsJson();
      autoPushToGitHub(`Add PDF suggestion: ${title.trim()}`);

      res.status(201).json({
        success: true,
        message: 'পিডিএফ সফলভাবে আপলোড ও সংরক্ষণ করা হয়েছে!',
        data: savedPdf
      });
    } catch (dbError) {
      res.status(500).json({
        success: false,
        message: 'পিডিএফ ডাটাবেজে সংরক্ষণ করতে সমস্যা হয়েছে',
        error: dbError.message
      });
    }
  });
});

// ৪. পিডিএফ ডিলিট করা (ফাইল ও ডাটাবেজ রেকর্ড)
app.delete('/api/pdfs/:id', requireAdmin, async (req, res) => {
  try {
    let pdf = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(req.params.id)) {
      try {
        pdf = await Pdf.findById(req.params.id);
        if (pdf) await Pdf.findByIdAndDelete(req.params.id);
      } catch (e) {}
    }
    const list = readJsonDatabase('pdfs.json');
    const idx = list.findIndex(p => String(p._id) === String(req.params.id));
    if (idx !== -1) {
      if (!pdf) pdf = list[idx];
      list.splice(idx, 1);
      writeJsonDatabase('pdfs.json', list);
    }
    if (!pdf) {
      return res.status(404).json({ success: false, message: 'পিডিএফ পাওয়া যায়নি' });
    }

    await moveToTrash('pdf', pdf._id || req.params.id, pdf.title, pdf.chapter || pdf.category, pdf);
    if (isConnected) await syncPdfsJson();
    autoPushToGitHub(`Delete PDF to Trash: ${pdf.title || 'item'}`);

    res.status(200).json({
      success: true,
      message: 'পিডিএফ সফলভাবে ট্র্যাশে পাঠানো হয়েছে (প্রয়োজনে আবার রিস্টোর করতে পারবেন)'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ৫. ডাউনলোড কাউন্টার বৃদ্ধি
app.post('/api/pdfs/:id/download', async (req, res) => {
  try {
    const pdf = await Pdf.findByIdAndUpdate(
      req.params.id,
      { $inc: { downloadsCount: 1 } },
      { returnDocument: 'after' }
    );
    res.status(200).json({ success: true, downloadsCount: pdf ? pdf.downloadsCount : 0 });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});


// ৬. ম্যানুয়াল GitHub সিঙ্ক API
app.post('/api/sync-github', requireAdmin, async (req, res) => {
  const repoDir = __dirname;
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    return res.status(400).json({ success: false, message: 'Git repository পাওয়া যায়নি' });
  }

  await syncDatabaseJson('all');

  runGitPush({
    commitMsg: `Manual sync from Admin Dashboard [${new Date().toLocaleString()}]`,
    filesToStage: 'database/ uploads/'
  }, (pushErr, pushOut) => {
    if (pushErr) {
      return res.status(500).json({ success: false, message: 'Git push ত্রুটি: ' + pushErr.message, details: pushOut });
    }
    res.status(200).json({
      success: true,
      message: 'GitHub Pages-এ সফলভাবে ডেটা সিঙ্ক করা হয়েছে! ১ মিনিটের মধ্যে লাইভ আপডেট দেখতে পাবেন।',
      output: pushOut
    });
  });
});

// ==========================================

// ==========================================

// ==========================================
// ৪.২ Model Test & Live Exam APIs (মডেল টেস্ট ও লাইভ এক্সাম)
// ==========================================

// ১. সকল মডেল টেস্ট ও লাইভ এক্সাম ফেচ করা
app.get('/api/model-tests', async (req, res) => {
  try {
    let tests = [];
    if (isConnected) {
      tests = await ModelTest.find({}).sort({ serialNo: 1, createdAt: 1 });
      if (!tests || tests.length === 0) {
        const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
        if (fs.existsSync(jsonPath)) {
          tests = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        }
      }
    } else {
      const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
      if (fs.existsSync(jsonPath)) {
        tests = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      }
    }

    res.status(200).json({
      success: true,
      count: tests.length,
      data: tests
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'মডেল টেস্ট তালিকা ফেচ করার সময় সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ২. নির্দিষ্ট মডেল টেস্ট ফেচ করা
app.get('/api/model-tests/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let test = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(id)) {
      test = await ModelTest.findById(id);
    }
    if (!test) {
      const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
      if (fs.existsSync(jsonPath)) {
        const list = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        test = list.find(item => String(item._id) === String(id) || String(item.examNo) === String(id));
      }
    }
    if (!test) {
      return res.status(404).json({ success: false, message: 'মডেল টেস্ট পাওয়া যায়নি' });
    }
    res.status(200).json({ success: true, data: test });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ৩. নতুন মডেল টেস্ট / লাইভ এক্সাম তৈরি করা

// =========================================================================
// HELPER: SYNC 25 MCQS TO A MODEL TEST FROM SELECTED CHAPTERS
// =========================================================================
async function syncModelTestMCQs(examNo, selectedChapters = [], targetCount = 25) {
  try {
    const rawNum = parseInt(examNo, 10);
    if (isNaN(rawNum)) return { success: false, message: 'Invalid exam number' };
    const paddedNum = rawNum < 10 ? '0' + rawNum : '' + rawNum;
    const modelTestTag = 'Model Test ' + paddedNum;
    const liveExamTag = 'Live Exam ' + paddedNum;

    const jsonPath = path.join(__dirname, 'database', 'mcqs.json');
    if (!fs.existsSync(jsonPath)) return { success: false, message: 'mcqs.json not found' };
    let mcqs = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

    const matchChapter = (m, keys) => {
      if (!keys || keys.length === 0 || keys.includes('all')) return true;
      if (!m.chapter) return false;
      const c = m.chapter;
      return keys.some(k => {
        if (k === '1') return c.includes('Chapter 1') || c.includes('১ম') || c.includes('তথ্য ও যোগাযোগ');
        if (k === '2') return c.includes('Chapter 2') || c.includes('২য়') || c.includes('কমিউনিকেশন');
        if (k === '3.1') return c.includes('Chapter 3 (১ম') || c.includes('সংখ্যা পদ্ধতি');
        if (k === '3.2') return c.includes('Chapter 3 (২য়') || c.includes('ডিজিটাল ডিভাইস');
        if (k === '4') return c.includes('Chapter 4') || c.includes('৪র্থ') || c.includes('HTML') || c.includes('ওয়েব');
        if (k === '5') return c.includes('Chapter 5') || c.includes('৫ম') || c.includes('প্রোগ্রামিং');
        if (k === '6') return c.includes('Chapter 6') || c.includes('৬ষ্ঠ') || c.includes('ডেটাবেজ');
        return c.includes(k);
      });
    };

    let candidates = mcqs.filter(m => matchChapter(m, selectedChapters));
    if (candidates.length === 0) candidates = mcqs;

    // Preserve already assigned questions for this test (keeping uddipok groups intact)
    const alreadyAssigned = candidates.filter(m => 
      (m.modelTestNo && String(m.modelTestNo).includes(paddedNum)) ||
      (m.liveExamNo && String(m.liveExamNo).includes(paddedNum)) ||
      (Array.isArray(m.modelTestNos) && m.modelTestNos.some(t => String(t).includes(paddedNum)))
    );

    const isUsedInAnyTest = (m) => {
      if (m.modelTestNo && String(m.modelTestNo).trim() !== '') return true;
      if (m.liveExamNo && String(m.liveExamNo).trim() !== '') return true;
      if (Array.isArray(m.modelTestNos) && m.modelTestNos.some(t => t && String(t).trim() !== '')) return true;
      return false;
    };

    // Prioritize unused questions so MCQs don't repeat across model tests in the same chapter
    const unusedCandidates = candidates.filter(m => !isUsedInAnyTest(m));
    let finalSelected = pickGroupedQuestions(unusedCandidates, targetCount, alreadyAssigned, mcqs);

    // Fallback: if unused questions are fewer than targetCount, fill shortfall from used questions
    if (finalSelected.length < targetCount) {
      finalSelected = pickGroupedQuestions(candidates, targetCount, finalSelected, mcqs);
    }
    const selectedIds = new Set(finalSelected.map(m => String(m._id)));

    let updatedCount = 0;
    mcqs = mcqs.map(m => {
      if (selectedIds.has(String(m._id))) {
        updatedCount++;
        m.modelTestNo = modelTestTag;
        m.liveExamNo = liveExamTag;
        if (!Array.isArray(m.modelTestNos)) m.modelTestNos = [];
        if (!m.modelTestNos.includes(modelTestTag)) m.modelTestNos.push(modelTestTag);
        if (!m.modelTestNos.includes(liveExamTag)) m.modelTestNos.push(liveExamTag);
      } else {
        // Remove old modelTestTag / liveExamTag from MCQs no longer selected for this test
        if (m.modelTestNo === modelTestTag) m.modelTestNo = '';
        if (m.liveExamNo === liveExamTag) m.liveExamNo = '';
        if (Array.isArray(m.modelTestNos)) {
          m.modelTestNos = m.modelTestNos.filter(t => t !== modelTestTag && t !== liveExamTag);
        }
      }
      return m;
    });

    const destDirs = [
      path.join(__dirname, 'database'),
      'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
    ];
    destDirs.forEach(dir => {
      try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'mcqs.json'), JSON.stringify(mcqs, null, 2), 'utf8');
      } catch(e){}
    });

    if (isConnected && typeof Mcq !== 'undefined') {
      try {
        // First clear previous assignments for this model test / live exam (both padded '05' and unpadded '5')
        const tagRegex = new RegExp(`(Model Test|Live Exam)\\s*0?${rawNum}(?!\\d)`, 'i');
        await Mcq.updateMany({ modelTestNo: tagRegex }, { $set: { modelTestNo: '' } });
        await Mcq.updateMany({ liveExamNo: tagRegex }, { $set: { liveExamNo: '' } });
        await Mcq.updateMany(
          { modelTestNos: tagRegex },
          { $pull: { modelTestNos: tagRegex } }
        );

        for (const m of finalSelected) {
          await Mcq.findByIdAndUpdate(m._id, {
            modelTestNo: modelTestTag,
            liveExamNo: liveExamTag,
            $addToSet: { modelTestNos: { $each: [modelTestTag, liveExamTag] } }
          });
        }
      } catch(e){}
    }

    return { success: true, count: finalSelected.length, examNo: paddedNum, modelTestTag, liveExamTag };
  } catch(err) {
    console.error('syncModelTestMCQs error:', err);
    return { success: false, error: err.message };
  }
}


// ৫. মডেল টেস্টের জন্য অটোমেটিক ২৫টি MCQ সিংক করার এন্ডপয়েন্ট
app.post('/api/model-tests/sync-mcqs', requireAdmin, async (req, res) => {
  try {
    const { examNo, chapters, totalQuestions } = req.body;
    const result = await syncModelTestMCQs(examNo, chapters, totalQuestions || 25);
    res.json(result);
  } catch(err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ৫.১ একটি নির্দিষ্ট মডেল টেস্টের সব MCQ খালি করার এন্ডপয়েন্ট (JSON + MongoDB)
app.post('/api/model-tests/clear-mcqs', requireAdmin, async (req, res) => {
  try {
    const { examNo } = req.body;
    const rawNum = parseInt(examNo, 10);
    if (isNaN(rawNum)) {
      return res.status(400).json({ success: false, message: 'Invalid exam number' });
    }
    const paddedNum = rawNum < 10 ? '0' + rawNum : '' + rawNum;
    const modelTestTag = 'Model Test ' + paddedNum;
    const liveExamTag = 'Live Exam ' + paddedNum;

    let clearedJsonCount = 0;
    const jsonPath = path.join(__dirname, 'database', 'mcqs.json');
    if (fs.existsSync(jsonPath)) {
      let mcqs = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      mcqs = mcqs.map(m => {
        let changed = false;
        if (m.modelTestNo && String(m.modelTestNo).includes(paddedNum)) { m.modelTestNo = ''; changed = true; }
        if (m.liveExamNo && String(m.liveExamNo).includes(paddedNum)) { m.liveExamNo = ''; changed = true; }
        if (Array.isArray(m.modelTestNos) && m.modelTestNos.some(t => String(t).includes(paddedNum))) {
          m.modelTestNos = m.modelTestNos.filter(t => !String(t).includes(paddedNum));
          changed = true;
        }
        if (Array.isArray(m.liveExamNos) && m.liveExamNos.some(t => String(t).includes(paddedNum))) {
          m.liveExamNos = m.liveExamNos.filter(t => !String(t).includes(paddedNum));
          changed = true;
        }
        if (changed) clearedJsonCount++;
        return m;
      });
      fs.writeFileSync(jsonPath, JSON.stringify(mcqs, null, 2), 'utf8');
    }

    if (isConnected) {
      const regex = new RegExp(paddedNum);
      await Mcq.updateMany({ modelTestNo: regex }, { $set: { modelTestNo: '' } });
      await Mcq.updateMany({ liveExamNo: regex }, { $set: { liveExamNo: '' } });
      await Mcq.updateMany(
        { $or: [{ modelTestNos: modelTestTag }, { modelTestNos: liveExamTag }, { liveExamNos: modelTestTag }, { liveExamNos: liveExamTag }] },
        { $pull: { modelTestNos: { $in: [modelTestTag, liveExamTag] }, liveExamNos: { $in: [modelTestTag, liveExamTag] } } }
      );
    }

    res.json({ success: true, clearedCount: clearedJsonCount, message: `Model Test ${paddedNum}-এর সব প্রশ্ন খালি করা হয়েছে।` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/model-tests', requireAdmin, async (req, res) => {
  try {
    const {
      serialNo,
      examNo,
      title,
      date,
      chapters,
      category,
      totalQuestions,
      duration,
      totalMarks,
      participants,
      startTime,
      endTime,
      isLive,
      buttonText
    } = req.body;

    const testDoc = new ModelTest({
      serialNo: parseInt(serialNo, 10) || 1,
      examNo: examNo || '01',
      title: title || `Model Test ${examNo || '01'}`,
      date: date || '',
      chapters: chapters || 'সকল অধ্যায়',
      category: category || 'full',
      totalQuestions: parseInt(totalQuestions, 10) || 25,
      duration: parseInt(duration, 10) || 25,
      totalMarks: parseInt(totalMarks, 10) || 25,
      participants: parseInt(participants, 10) || 547,
      startTime: startTime || '',
      endTime: endTime || '',
      isLive: isLive === true || isLive === 'true',
      buttonText: buttonText || 'Start Live Exam'
    });

    let saved = null;
    if (isConnected) {
      saved = await testDoc.save();
      await syncDatabaseJson('modelTests');
    } else {
      const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
      let fileData = [];
      if (fs.existsSync(jsonPath)) {
        try { fileData = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch(e) { fileData = []; }
      }
      fileData = fileData.filter(item => String(item.examNo) !== String(testDoc.examNo));
      fileData.push(testDoc.toObject());
      fileData.sort((a, b) => (a.serialNo || 0) - (b.serialNo || 0));

      const destDirs = [
        path.join(__dirname, 'database'),
        'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
      ];
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'model_tests.json'), JSON.stringify(fileData, null, 2), 'utf8');
        } catch(e) {}
      });
    }

    if (req.body.autoSyncMCQ !== false && Array.isArray(req.body.selectedChapters) && req.body.selectedChapters.length > 0) {
      await syncModelTestMCQs(testDoc.examNo, req.body.selectedChapters, testDoc.totalQuestions || 25);
    }
    autoPushToGitHub(`Add/Update Live Exam: ${testDoc.title || testDoc.examNo}`);

    res.status(201).json({
      success: true,
      message: 'নতুন মডেল টেস্ট সফলভাবে সংরক্ষিত হয়েছে!',
      data: saved || testDoc
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'মডেল টেস্ট সংরক্ষণে সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ৪. মডেল টেস্ট / লাইভ এক্সাম আপডেট বা এডিট করা
app.put('/api/model-tests/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = { ...req.body };
    delete updateData._id;

    if (updateData.serialNo !== undefined) updateData.serialNo = parseInt(updateData.serialNo, 10) || 0;
    if (updateData.totalQuestions !== undefined) updateData.totalQuestions = parseInt(updateData.totalQuestions, 10) || 25;
    if (updateData.duration !== undefined) updateData.duration = parseInt(updateData.duration, 10) || 25;
    if (updateData.totalMarks !== undefined) updateData.totalMarks = parseInt(updateData.totalMarks, 10) || 25;
    if (updateData.participants !== undefined) updateData.participants = parseInt(updateData.participants, 10) || 0;
    if (updateData.isLive !== undefined) updateData.isLive = updateData.isLive === true || updateData.isLive === 'true';

    let updated = null;
    if (isConnected && mongoose.Types.ObjectId.isValid(id)) {
      updated = await ModelTest.findByIdAndUpdate(id, updateData, { new: true, runValidators: true });
    }
    if (isConnected && !updated && updateData.examNo) {
      updated = await ModelTest.findOneAndUpdate({ examNo: updateData.examNo }, updateData, { new: true });
    }

    if (isConnected) {
      await syncDatabaseJson('modelTests');
    } else {
      const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
      if (fs.existsSync(jsonPath)) {
        let fileData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const idx = fileData.findIndex(item => 
          String(item._id) === String(id) || 
          String(item.examNo) === String(updateData.examNo) ||
          (updateData.serialNo && item.serialNo === updateData.serialNo)
        );
        if (idx !== -1) {
          fileData[idx] = { ...fileData[idx], ...updateData };
          if (!updated) updated = fileData[idx];
        }
        const destDirs = [
          path.join(__dirname, 'database'),
          'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
        ];
        destDirs.forEach(dir => {
          try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'model_tests.json'), JSON.stringify(fileData, null, 2), 'utf8');
          } catch(e) {}
        });
      }
    }

    autoPushToGitHub(`Update Live Exam / Model Test: ${updateData.title || updateData.examNo || id}`);

    if (req.body.autoSyncMCQ !== false && Array.isArray(req.body.selectedChapters) && req.body.selectedChapters.length > 0) {
      const examNoForSync = (updated && updated.examNo) || updateData.examNo || id;
      const totalQForSync = (updated && updated.totalQuestions) || updateData.totalQuestions || 25;
      await syncModelTestMCQs(examNoForSync, req.body.selectedChapters, totalQForSync);
    }

    res.status(200).json({
      success: true,
      message: 'মডেল টেস্ট তথ্য সফলভাবে আপডেট হয়েছে!',
      data: updated
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'মডেল টেস্ট আপডেট করতে সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ৫. মডেল টেস্ট মুছে ফেলা
app.delete('/api/model-tests/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    let target = null;
    if (isConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        target = await ModelTest.findById(id);
        if (target) await ModelTest.findByIdAndDelete(id);
      } else {
        target = await ModelTest.findOne({ $or: [{ examNo: id }, { serialNo: parseInt(id, 10) || -1 }] });
        if (target) await ModelTest.findOneAndDelete({ $or: [{ examNo: id }, { serialNo: parseInt(id, 10) || -1 }] });
      }
    }

    const jsonPath = path.join(__dirname, 'database', 'model_tests.json');
    if (fs.existsSync(jsonPath)) {
      let fileData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (!target) {
        target = fileData.find(item => String(item._id) === String(id) || String(item.examNo) === String(id));
      }
      fileData = fileData.filter(item => String(item._id) !== String(id) && String(item.examNo) !== String(id));
      const destDirs = [
        path.join(__dirname, 'database'),
        'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database'
      ];
      destDirs.forEach(dir => {
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'model_tests.json'), JSON.stringify(fileData, null, 2), 'utf8');
        } catch(e) {}
      });
    }

    if (target) {
      await moveToTrash('modelTest', target._id || id, target.title || target.examNo, target.category, target);

      // Clean up matching modelTest from custom_options.json so old ones don't linger in filter
      try {
        const custom = readCustomOptionsFile();
        if (Array.isArray(custom.modelTests)) {
          const tTitle = (target.title || '').trim().toLowerCase();
          const tExam = (target.examNo || '').trim().toLowerCase();
          custom.modelTests = custom.modelTests.filter(m => {
            const mLow = m.trim().toLowerCase();
            return mLow !== tTitle && mLow !== tExam && mLow !== `model test ${tExam}` && mLow !== `model test 0${tExam}`;
          });
          writeCustomOptionsFile(custom);
        }
      } catch(e) {}

      // Clean up / untag any questions referencing this deleted model test
      try {
        const tExam = String(target.examNo || '').trim();
        const tTitle = String(target.title || '').trim().toLowerCase();
        const untag = (item) => {
          if (item.modelTestNo && (item.modelTestNo.toLowerCase().includes(tTitle) || (tExam && item.modelTestNo.includes(tExam)))) {
            delete item.modelTestNo;
          }
          if (item.liveExamNo && (item.liveExamNo.toLowerCase().includes(tTitle) || (tExam && item.liveExamNo.includes(tExam)))) {
            delete item.liveExamNo;
          }
          if (Array.isArray(item.modelTestNos)) {
            item.modelTestNos = item.modelTestNos.filter(n => !n.toLowerCase().includes(tTitle) && (!tExam || !n.includes(tExam)));
            if (item.modelTestNos.length === 0) delete item.modelTestNos;
          }
        };

        const mcqJson = path.join(__dirname, 'database', 'mcqs.json');
        if (fs.existsSync(mcqJson)) {
          let mcqs = JSON.parse(fs.readFileSync(mcqJson, 'utf8'));
          mcqs.forEach(untag);
          fs.writeFileSync(mcqJson, JSON.stringify(mcqs, null, 2), 'utf8');
        }
        const cqJson = path.join(__dirname, 'database', 'cqs.json');
        if (fs.existsSync(cqJson)) {
          let cqs = JSON.parse(fs.readFileSync(cqJson, 'utf8'));
          cqs.forEach(untag);
          fs.writeFileSync(cqJson, JSON.stringify(cqs, null, 2), 'utf8');
        }
      } catch(e) {}
    }

    if (isConnected) {
      await syncDatabaseJson('modelTests');
    }

    autoPushToGitHub(`Delete Live Exam / Model Test to Trash: ${id}`);

    res.status(200).json({
      success: true,
      message: 'মডেল টেস্ট সফলভাবে ট্র্যাশে পাঠানো হয়েছে (প্রয়োজনে রিস্টোর করা যাবে)'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'মডেল টেস্ট ডিলিট করতে সমস্যা হয়েছে',
      error: error.message
    });
  }
});

// ৭. Students Ranking & Profile APIs
// ==========================================

// ১. শিক্ষার্থীদের র‍্যাংকিং তালিকা (Students Ranking List)
app.get('/api/rankings', async (req, res) => {
  try {
    let students = [];
    if (mongoose.connection.readyState === 1) {
      try {
        students = await Student.find({}).sort({ points: -1, updatedAt: -1 }).lean();
      } catch(e) {}
    }

    // লোকাল students.json এর সাথে মার্জ করা যাতে কোনো শিক্ষার্থী বাদ না পড়ে
    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      try {
        const fileStudents = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
        fileStudents.forEach(fsItem => {
          const fsContact = String(fsItem.emailOrNumber || '').trim();
          const fsName = String(fsItem.name || '').trim().toLowerCase();
          const fsId = String(fsItem._id || '');
          const exists = students.some(s => 
            (fsId && String(s._id) === fsId) ||
            (fsContact && String(s.emailOrNumber || '').trim() === fsContact) ||
            (fsName && String(s.name || '').trim().toLowerCase() === fsName)
          );
          if (!exists) {
            students.push(fsItem);
          }
        });
      } catch(e) {}
    }

    students.sort((a, b) => (b.points || 0) - (a.points || 0));

    const ranked = students.map((s, idx) => {
      const safe = { ...s };
      delete safe.password; // পাসওয়ার্ড নিরাপত্তা নিশ্চিতকরণ
      return {
        ...safe,
        position: idx + 1
      };
    });

    let currentUser = null;
    // টোকেন বা হেডার চেক করি
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded && (decoded.id || decoded.emailOrNumber)) {
          currentUser = ranked.find(s => 
            (decoded.id && String(s._id) === String(decoded.id)) ||
            (decoded.emailOrNumber && s.emailOrNumber === decoded.emailOrNumber)
          );
        }
      } catch(e) {}
    }
    if (!currentUser) {
      currentUser = ranked.find(s => s.isCurrentUser) || ranked[0] || null;
    }

    res.json({
      success: true,
      data: ranked,
      currentUser
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ২. মডেল টেস্টে ২০ বা তার বেশি পেলে ১ পয়েন্ট যোগ (Award +1 Point if score >= 20)
app.post('/api/students/point', async (req, res) => {
  try {
    const { score, studentName, emailOrNumber, studentId, college, avatar } = req.body || {};
    const scoreNum = Number(score) || 0;
    
    if (scoreNum < 20) {
      return res.json({
        success: true,
        pointsAwarded: false,
        message: 'স্কোর ২০ বা তার বেশি হলে পয়েন্ট যোগ হয়।'
      });
    }

    const cleanName = studentName ? String(studentName).trim() : '';
    const cleanContact = emailOrNumber ? String(emailOrNumber).trim() : '';
    const normContact = cleanContact ? normalizePhoneOrEmail(cleanContact) : '';

    let student = null;
    if (mongoose.connection.readyState === 1) {
      if (studentId && mongoose.Types.ObjectId.isValid(studentId)) {
        student = await Student.findById(studentId);
      }
      if (!student && normContact) {
        student = await Student.findOne({
          $or: [{ emailOrNumber: cleanContact }, { emailOrNumber: normContact }]
        });
      }
      if (!student && cleanName) {
        student = await Student.findOne({ name: cleanName });
      }
      if (!student) {
        student = new Student({
          name: cleanName || 'শিক্ষার্থী',
          emailOrNumber: normContact || ('student_' + Date.now()),
          college: college || 'সরকারি মুজিব কলেজ, সখিপুর, টাঙ্গাইল',
          avatar: avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
          points: 26,
          testsCompleted: 1,
          isCurrentUser: false
        });
        await student.save();
      } else {
        student.points = (student.points || 0) + 1;
        student.testsCompleted = (student.testsCompleted || 0) + 1;
        if (college && (!student.college || student.college === 'এইচএসসি পরীক্ষার্থী')) {
          student.college = college;
        }
        await student.save();
      }
      await syncDatabaseJson('students');
    }

    // লোকাল students.json এও পয়েন্ট যোগ নিশ্চিত করা
    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8')); } catch(e) {}
      let s = list.find(item =>
        (studentId && String(item._id) === String(studentId)) ||
        (normContact && (item.emailOrNumber === cleanContact || item.emailOrNumber === normContact)) ||
        (cleanName && item.name && item.name.toLowerCase() === cleanName.toLowerCase())
      );
      if (s) {
        s.points = (s.points || 0) + 1;
        s.testsCompleted = (s.testsCompleted || 0) + 1;
        if (college && (!s.college || s.college === 'এইচএসসি পরীক্ষার্থী')) s.college = college;
      } else {
        s = {
          _id: student ? String(student._id) : ('user_' + Date.now()),
          name: cleanName || 'শিক্ষার্থী',
          emailOrNumber: normContact || ('student_' + Date.now()),
          password: '',
          college: college || 'এইচএসসি পরীক্ষার্থী',
          hscYear: 'HSC 2026',
          avatar: avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
          points: 26,
          testsCompleted: 1,
          isCurrentUser: false,
          createdAt: new Date().toISOString()
        };
        list.push(s);
      }
      fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      triggerGitPushDebounced('Auto push updated student profile: ' + (student ? student.name : 'student'));
      if (!student) student = s;
    }

    res.json({
      success: true,
      pointsAwarded: true,
      newPoints: student ? student.points : 26,
      message: 'অভিনন্দন! আপনার প্রোফাইলে ১ পয়েন্ট যোগ হয়েছে।'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ==========================================
// ২.১ শিক্ষার্থীদের পরীক্ষার ফলাফল ও নম্বর সংক্রান্ত APIs (Exam Results)
// ==========================================

// ফলাফল সংরক্ষণ (POST /api/results)
app.post('/api/results', async (req, res) => {
  try {
    const {
      studentId,
      studentName,
      emailOrNumber,
      college,
      examId,
      examTitle,
      category,
      score,
      totalMarks,
      total,
      wrongCount,
      skippedCount,
      scorePercentage
    } = req.body;

    const finalTotal = totalMarks || total || 25;
    const finalScore = Number(score) || 0;
    const finalPct = scorePercentage !== undefined ? Number(scorePercentage) : Math.round((finalScore / finalTotal) * 100);

    const resultDoc = {
      studentId: studentId || '',
      studentName: studentName || 'শিক্ষার্থী',
      emailOrNumber: emailOrNumber || '',
      college: college || '',
      examId: String(examId || '').trim(),
      examTitle: examTitle || 'মডেল টেস্ট',
      category: category || 'model_test',
      score: finalScore,
      totalMarks: finalTotal,
      wrongCount: Number(wrongCount) || 0,
      skippedCount: Number(skippedCount) || 0,
      scorePercentage: finalPct,
      submittedAt: new Date()
    };

    let savedResult = null;
    const cleanStudentName = studentName && studentName !== 'শিক্ষার্থী' ? String(studentName).trim() : '';
    const cleanContact = emailOrNumber ? String(emailOrNumber).trim() : '';
    const normContact = cleanContact ? normalizePhoneOrEmail(cleanContact) : '';

    if (isConnected) {
      savedResult = await ExamResult.create(resultDoc);
      // Update or create student testsCompleted and points
      if (cleanContact || studentId || cleanStudentName) {
        let student = null;
        if (studentId && mongoose.Types.ObjectId.isValid(studentId)) {
          student = await Student.findById(studentId);
        }
        if (!student && normContact) {
          student = await Student.findOne({
            $or: [{ emailOrNumber: cleanContact }, { emailOrNumber: normContact }]
          });
        }
        if (!student && cleanStudentName) {
          student = await Student.findOne({ name: cleanStudentName });
        }

        if (student) {
          student.testsCompleted = (student.testsCompleted || 0) + 1;
          if (finalScore >= 20) {
            student.points = (student.points || 0) + 1;
          }
          if (college && (!student.college || student.college === 'এইচএসসি পরীক্ষার্থী')) {
            student.college = college;
          }
          await student.save();
        } else if (cleanStudentName || cleanContact) {
          // নতুন স্টুডেন্ট তৈরি করি যাতে র‍্যাংকিং তালিকায় নাম চলে আসে
          student = new Student({
            name: cleanStudentName || 'শিক্ষার্থী',
            emailOrNumber: normContact || ('student_' + Date.now()),
            password: await hashPassword('12345'),
            college: college || 'এইচএসসি পরীক্ষার্থী',
            hscYear: 'HSC 2026',
            avatar: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
            points: 25 + (finalScore >= 20 ? 1 : 0),
            testsCompleted: 1,
            isCurrentUser: false
          });
          await student.save();
        }
        await syncDatabaseJson('students');
      }
      await syncDatabaseJson('examResults');
    }

    // Always ensure local file is updated
    const fileResults = readExamResultsFile();
    const localEntry = savedResult ? savedResult.toObject() : { _id: 'res_' + Date.now(), ...resultDoc };
    fileResults.unshift(localEntry);
    writeExamResultsFile(fileResults);

    // Also update or create student in database/students.json
    const studentsPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(studentsPath)) {
      try {
        let sList = JSON.parse(fs.readFileSync(studentsPath, 'utf8'));
        let s = sList.find(item =>
          (studentId && String(item._id) === String(studentId)) ||
          (normContact && (item.emailOrNumber === cleanContact || item.emailOrNumber === normContact)) ||
          (cleanStudentName && item.name && item.name.toLowerCase() === cleanStudentName.toLowerCase())
        );
        if (s) {
          s.testsCompleted = (s.testsCompleted || 0) + 1;
          if (finalScore >= 20) s.points = (s.points || 0) + 1;
          if (college && (!s.college || s.college === 'এইচএসসি পরীক্ষার্থী')) s.college = college;
        } else if (cleanStudentName || cleanContact) {
          s = {
            _id: 'user_' + Date.now(),
            name: cleanStudentName || 'শিক্ষার্থী',
            emailOrNumber: normContact || ('student_' + Date.now()),
            password: '',
            college: college || 'এইচএসসি পরীক্ষার্থী',
            hscYear: 'HSC 2026',
            avatar: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
            points: 25 + (finalScore >= 20 ? 1 : 0),
            testsCompleted: 1,
            isCurrentUser: false,
            createdAt: new Date().toISOString()
          };
          sList.push(s);
        }
        fs.writeFileSync(studentsPath, JSON.stringify(sList, null, 2), 'utf8');
        triggerGitPushDebounced('Update student exam results & rankings');
      } catch(e) {}
    }

    res.status(201).json({
      success: true,
      message: 'ফলাফল সফলভাবে সংরক্ষিত হয়েছে!',
      data: localEntry
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'ফলাফল সংরক্ষণ ব্যর্থ: ' + err.message });
  }
});

// ফলাফল ফেচ করা (GET /api/results)
app.get('/api/results', async (req, res) => {
  try {
    const { studentId, emailOrNumber, studentName, examId } = req.query;
    let results = [];
    if (isConnected) {
      const filter = {};
      if (studentId) filter.studentId = studentId;
      if (emailOrNumber) filter.emailOrNumber = emailOrNumber;
      if (studentName) filter.studentName = { $regex: new RegExp(studentName.trim(), 'i') };
      if (examId) filter.examId = examId;
      results = await ExamResult.find(filter).sort({ submittedAt: -1 }).lean();
    }
    if (!results || results.length === 0) {
      results = readExamResultsFile();
      if (studentId) results = results.filter(r => String(r.studentId) === String(studentId));
      if (emailOrNumber) results = results.filter(r => r.emailOrNumber === emailOrNumber);
      if (studentName) results = results.filter(r => r.studentName && r.studentName.toLowerCase().includes(studentName.toLowerCase()));
      if (examId) results = results.filter(r => String(r.examId) === String(examId));
    }
    res.json({ success: true, count: results.length, data: results });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// নির্দিষ্ট ইউজারের ফলাফল ফেচ করা (GET /api/results/user/:userKey)
app.get('/api/results/user/:userKey', async (req, res) => {
  try {
    const userKey = req.params.userKey;
    let results = [];
    if (isConnected) {
      results = await ExamResult.find({
        $or: [
          { studentId: userKey },
          { emailOrNumber: userKey },
          { studentName: { $regex: new RegExp(userKey.trim(), 'i') } }
        ]
      }).sort({ submittedAt: -1 }).lean();
    }
    if (!results || results.length === 0) {
      const fileData = readExamResultsFile();
      results = fileData.filter(r =>
        String(r.studentId) === String(userKey) ||
        r.emailOrNumber === userKey ||
        (r.studentName && r.studentName.toLowerCase().includes(userKey.toLowerCase()))
      );
    }
    res.json({ success: true, count: results.length, data: results });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// নির্দিষ্ট পরীক্ষার ফলাফল ডিলিট করা (DELETE /api/results/:id)
app.delete('/api/results/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, message: 'ফলাফল আইডি প্রদান করুন।' });
    }

    let deletedDoc = null;

    if (isConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        deletedDoc = await ExamResult.findByIdAndDelete(id);
      }
      if (!deletedDoc) {
        // String _id (e.g. "res_labuni_02") bypasses Mongoose ObjectId casting via raw collection
        const rawRes = await mongoose.connection.db.collection('examresults').findOneAndDelete({
          $or: [{ _id: id }, { examId: id }]
        });
        deletedDoc = rawRes && rawRes.value ? rawRes.value : rawRes;
      }
    }

    // Always update local file database/exam_results.json
    let fileResults = readExamResultsFile();
    const existingIndex = fileResults.findIndex(r => String(r._id) === id);
    if (existingIndex !== -1) {
      if (!deletedDoc) deletedDoc = fileResults[existingIndex];
      fileResults.splice(existingIndex, 1);
      writeExamResultsFile(fileResults);
    }

    if (!deletedDoc) {
      return res.status(404).json({ success: false, message: 'ফলাফল পাওয়া যায়নি।' });
    }

    // Decrement student testsCompleted & points if applicable
    const studentId = deletedDoc.studentId;
    const emailOrNumber = deletedDoc.emailOrNumber;
    const finalScore = Number(deletedDoc.score) || 0;

    if (isConnected && (studentId || emailOrNumber)) {
      const query = (studentId && mongoose.Types.ObjectId.isValid(studentId))
        ? { _id: studentId }
        : { emailOrNumber: emailOrNumber };
      const student = await Student.findOne(query);
      if (student) {
        student.testsCompleted = Math.max(0, (student.testsCompleted || 0) - 1);
        if (finalScore > 20) {
          student.points = Math.max(0, (student.points || 0) - 1);
        }
        await student.save();
        await syncDatabaseJson('students');
      }
      await syncDatabaseJson('examResults');
    }

    // Also update offline students.json
    const studentsPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(studentsPath) && (studentId || emailOrNumber)) {
      try {
        const sList = JSON.parse(fs.readFileSync(studentsPath, 'utf8'));
        const s = sList.find(item => (studentId && String(item._id) === String(studentId)) || (emailOrNumber && item.emailOrNumber === emailOrNumber));
        if (s) {
          s.testsCompleted = Math.max(0, (s.testsCompleted || 0) - 1);
          if (finalScore > 20) {
            s.points = Math.max(0, (s.points || 0) - 1);
          }
          fs.writeFileSync(studentsPath, JSON.stringify(sList, null, 2), 'utf8');
        }
      } catch(e) {}
    }

    res.json({
      success: true,
      message: 'মডেল টেস্ট ফলাফল সফলভাবে মুছে ফেলা হয়েছে!',
      data: deletedDoc
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'ফলাফল মুছতে ত্রুটি: ' + err.message });
  }
});

// নির্দিষ্ট ইউজারের সকল পরীক্ষার ফলাফল ডিলিট করা (DELETE /api/results/user/:userKey)
app.delete('/api/results/user/:userKey', async (req, res) => {
  try {
    const userKey = String(req.params.userKey || '').trim();
    if (!userKey) {
      return res.status(400).json({ success: false, message: 'ইউজার কি প্রদান করুন।' });
    }
    let deletedCount = 0;

    if (isConnected) {
      const filter = {
        $or: [
          { studentId: userKey },
          { emailOrNumber: userKey },
          { studentName: { $regex: new RegExp(userKey.trim(), 'i') } }
        ]
      };
      const result = await ExamResult.deleteMany(filter);
      deletedCount = result.deletedCount || 0;
      await syncDatabaseJson('examResults');
    }

    // Update local file database/exam_results.json
    let fileResults = readExamResultsFile();
    const beforeCount = fileResults.length;
    fileResults = fileResults.filter(r =>
      String(r.studentId) !== userKey &&
      r.emailOrNumber !== userKey &&
      !(r.studentName && r.studentName.toLowerCase() === userKey.toLowerCase())
    );
    deletedCount = Math.max(deletedCount, beforeCount - fileResults.length);
    writeExamResultsFile(fileResults);

    // Reset student's testsCompleted
    if (isConnected) {
      const student = await Student.findOne({
        $or: [
          { _id: mongoose.Types.ObjectId.isValid(userKey) ? userKey : null },
          { emailOrNumber: userKey }
        ]
      });
      if (student) {
        student.testsCompleted = 0;
        await student.save();
        await syncDatabaseJson('students');
      }
    }

    const studentsPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(studentsPath)) {
      try {
        const sList = JSON.parse(fs.readFileSync(studentsPath, 'utf8'));
        const s = sList.find(item => String(item._id) === userKey || item.emailOrNumber === userKey);
        if (s) {
          s.testsCompleted = 0;
          fs.writeFileSync(studentsPath, JSON.stringify(sList, null, 2), 'utf8');
        }
      } catch(e) {}
    }

    res.json({
      success: true,
      message: `মোট ${deletedCount}টি মডেল টেস্ট ফলাফল মুছে ফেলা হয়েছে!`,
      deletedCount
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'ফলাফল মুছতে ত্রুটি: ' + err.message });
  }
});

// ৩. প্রোফাইল তথ্য আনা (Get Profile)
app.get('/api/profile', async (req, res) => {
  try {
    let student = null;
    const queryEmail = (req.query.emailOrNumber || req.query.email || '').trim();

    if (mongoose.connection.readyState === 1) {
      if (queryEmail) {
        student = await Student.findOne({ emailOrNumber: queryEmail }).lean();
      }
      if (!student) {
        student = await Student.findOne({ isCurrentUser: true }).lean();
      }
    }
    if (!student) {
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      if (fs.existsSync(fallbackPath)) {
        const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
        if (queryEmail) {
          student = list.find(s => s.emailOrNumber === queryEmail);
        }
        if (!student) {
          student = list.find(s => s.isCurrentUser) || list[0];
        }
      }
    }
    if (student) {
      const safe = { ...student };
      delete safe.password;
      return res.json({ success: true, data: safe });
    }
    res.json({ success: true, data: null });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ৪. প্রোফাইল তথ্য আপডেট (Update Profile: Image, Name, College, HSC Year, Password)
app.post('/api/profile', async (req, res) => {
  try {
    const { name, college, avatar, hscYear, password, emailOrNumber } = req.body || {};
    let student = null;

    if (mongoose.connection.readyState === 1) {
      if (emailOrNumber && String(emailOrNumber).trim()) {
        student = await Student.findOne({ emailOrNumber: String(emailOrNumber).trim() });
      }
      if (!student) {
        student = await Student.findOne({ isCurrentUser: true });
      }
      if (!student) {
        student = await Student.findOne({});
      }
      if (!student) {
        student = new Student({
          name: (name && String(name).trim()) || 'জাহিদুল ইসলাম লাভলু',
          emailOrNumber: (emailOrNumber && String(emailOrNumber).trim()) || '',
          college: (college && String(college).trim()) || 'সরকারি মুজিব কলেজ, সখিপুর, টাঙ্গাইল',
          hscYear: (hscYear && String(hscYear).trim()) || 'HSC 2026',
          avatar: (avatar && String(avatar).trim()) || '/assets/images/developer.jpg',
          points: 25,
          testsCompleted: 0,
          isCurrentUser: true
        });
      }

      if (name && String(name).trim()) student.name = String(name).trim();
      if (college && String(college).trim()) student.college = String(college).trim();
      if (hscYear && String(hscYear).trim()) student.hscYear = String(hscYear).trim();
      if (avatar && String(avatar).trim()) student.avatar = String(avatar).trim();
      if (password && String(password).trim().length >= 4) student.password = await hashPassword(normalizeBanglaDigitsServer(String(password).trim()));
      student.isCurrentUser = true;

      await student.save();
      await syncDatabaseJson('students');
    } else {
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      let list = [];
      if (fs.existsSync(fallbackPath)) {
        list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      }
      if (emailOrNumber && String(emailOrNumber).trim()) {
        student = list.find(s => s.emailOrNumber === String(emailOrNumber).trim());
      }
      if (!student) {
        student = list.find(s => s.isCurrentUser) || list[0];
      }
      if (!student) {
        student = {
          _id: 'user_' + Date.now(),
          name: (name && String(name).trim()) || 'জাহিদুল ইসলাম লাভলু',
          emailOrNumber: (emailOrNumber && String(emailOrNumber).trim()) || '',
          college: (college && String(college).trim()) || 'সরকারি মুজিব কলেজ, সখিপুর, টাঙ্গাইল',
          hscYear: (hscYear && String(hscYear).trim()) || 'HSC 2026',
          avatar: (avatar && String(avatar).trim()) || '/assets/images/developer.jpg',
          points: 25,
          testsCompleted: 0,
          isCurrentUser: true
        };
        list.push(student);
      }

      if (name && String(name).trim()) student.name = String(name).trim();
      if (college && String(college).trim()) student.college = String(college).trim();
      if (hscYear && String(hscYear).trim()) student.hscYear = String(hscYear).trim();
      if (avatar && String(avatar).trim()) student.avatar = String(avatar).trim();
      if (password && String(password).trim().length >= 4) student.password = await hashPassword(normalizeBanglaDigitsServer(String(password).trim()));
      student.isCurrentUser = true;

      fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      triggerGitPushDebounced('Auto push updated student profile: ' + (student ? student.name : 'student'));
    }

    const safeUser = student.toObject ? student.toObject() : { ...student };
    delete safeUser.password;

    res.json({ success: true, message: 'প্রোফাইল তথ্য সফলভাবে আপডেট হয়েছে!', data: safeUser });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// হেল্পার: বাংলা ও ইংরেজি ডিজিট এবং ফোন নম্বর স্বাভাবিকীকরণ
function normalizeBanglaDigitsServer(str) {
  if (!str && str !== 0) return '';
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(str).replace(/[০-৯]/g, d => bn.indexOf(d)).trim();
}

function normalizePhoneOrEmail(str) {
  if (!str) return '';
  let s = normalizeBanglaDigitsServer(str).trim();
  if (s.includes('@')) {
    return s.toLowerCase();
  }
  s = s.replace(/[\s\-\(\)\+]/g, '');
  if (s.startsWith('880')) s = s.slice(2);
  return s;
}

// ৫. ইউজার রেজিস্ট্রেশন ও অথেনটিকেশন (User Registration)
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, emailOrNumber, college, hscYear, password, avatar } = req.body || {};

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'দয়া করে আপনার সম্পূর্ণ নাম লিখুন!' });
    }
    if (!emailOrNumber || !emailOrNumber.trim()) {
      return res.status(400).json({ success: false, message: 'দয়া করে ইমেইল অথবা মোবাইল নম্বর লিখুন!' });
    }
    if (!password || password.trim().length < 4) {
      return res.status(400).json({ success: false, message: 'পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে!' });
    }

    const cleanInput = emailOrNumber.trim();
    const normEmailOrNumber = normalizePhoneOrEmail(cleanInput);
    const cleanPass = normalizeBanglaDigitsServer(password.trim());
    const hashedPass = await hashPassword(cleanPass);
    const cleanName = name.trim();
    const cleanCollege = (college || 'এইচএসসি পরীক্ষার্থী').trim();
    const cleanHscYear = (hscYear || 'HSC 2026').trim();
    const cleanAvatar = avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80';

    if (mongoose.connection.readyState === 1) {
      // চেক করি এই emailOrNumber ইতিমধ্যে আছে কিনা (exact বা normalized)
      const existing = await Student.findOne({
        $or: [
          { emailOrNumber: cleanInput },
          { emailOrNumber: normEmailOrNumber }
        ]
      });
      if (existing) {
        return res.status(400).json({
          success: false,
          message: 'এই ইমেইল বা মোবাইল নম্বর দিয়ে ইতিপূর্বে একাউন্ট খোলা হয়েছে! অনুগ্রহ করে লগইন করুন অথবা পাসওয়ার্ড রিসেট করুন।'
        });
      }

      // পূর্বের সকল ইউজারের isCurrentUser false করে দেই
      await Student.updateMany({}, { isCurrentUser: false });

      // নতুন স্টুডেন্ট তৈরি
      const newStudent = new Student({
        name: cleanName,
        emailOrNumber: normEmailOrNumber,
        password: hashedPass,
        college: cleanCollege,
        hscYear: cleanHscYear,
        avatar: cleanAvatar,
        points: 25,
        testsCompleted: 0,
        isCurrentUser: true
      });
      await newStudent.save();
      removeDeletedUserEntry(normEmailOrNumber);
      await syncDatabaseJson('students');

      const token = signStudentToken(newStudent);
      return res.json({
        success: true,
        message: 'অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে!',
        token,
        user: {
          id: newStudent._id,
          name: newStudent.name,
          emailOrNumber: newStudent.emailOrNumber,
          college: newStudent.college,
          hscYear: newStudent.hscYear,
          avatar: newStudent.avatar,
          points: newStudent.points,
          testsCompleted: newStudent.testsCompleted,
          isCurrentUser: true
        }
      });
    } else {
      // Fallback to students.json
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      let list = [];
      if (fs.existsSync(fallbackPath)) {
        list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      }
      const existing = list.find(s => {
        const sNorm = normalizePhoneOrEmail(s.emailOrNumber || s.email || '');
        return sNorm === normEmailOrNumber || s.emailOrNumber === cleanInput;
      });
      if (existing) {
        return res.status(400).json({
          success: false,
          message: 'এই ইমেইল বা মোবাইল নম্বর দিয়ে ইতিপূর্বে একাউন্ট খোলা হয়েছে! অনুগ্রহ করে লগইন করুন।'
        });
      }
      list.forEach(s => s.isCurrentUser = false);
      const newStudent = {
        _id: 'user_' + Date.now(),
        name: cleanName,
        emailOrNumber: normEmailOrNumber,
        password: hashedPass,
        college: cleanCollege,
        hscYear: cleanHscYear,
        avatar: cleanAvatar,
        points: 25,
        testsCompleted: 0,
        isCurrentUser: true,
        createdAt: new Date().toISOString()
      };
      list.unshift(newStudent);
      fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      removeDeletedUserEntry(normEmailOrNumber);
      triggerGitPushDebounced('Auto push new student registration: ' + cleanName);

      const token = signStudentToken(newStudent);
      return res.json({
        success: true,
        message: 'অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে!',
        token,
        user: sanitizeUser(newStudent)
      });
    }
  } catch (err) {
    res.status(500).json({ success: false, message: 'রেজিস্ট্রেশন ব্যর্থ হয়েছে: ' + err.message });
  }
});

// ৫.১ শিক্ষার্থী অ্যাকাউন্ট ক্লাউড ও লোকাল স্টোরেজ থেকে স্বয়ংক্রিয় সিঙ্ক (Auto Sync Profile)
app.post('/api/auth/sync-profile', async (req, res) => {
  try {
    const { name, emailOrNumber, college, hscYear, avatar, points, testsCompleted, password } = req.body || {};
    if (!name || (!emailOrNumber && !name)) {
      return res.status(400).json({ success: false, message: 'শিক্ষার্থীর তথ্য অসম্পূর্ণ' });
    }

    const cleanInput = (emailOrNumber || '').trim();
    const normEmailOrNumber = cleanInput ? normalizePhoneOrEmail(cleanInput) : '';
    const cleanName = String(name).trim();
    const cleanCollege = (college || 'এইচএসসি পরীক্ষার্থী').trim();
    const cleanHscYear = (hscYear || 'HSC 2026').trim();
    const cleanAvatar = avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80';
    const numPoints = Number(points) || 25;
    const numTests = Number(testsCompleted) || 0;

    let student = null;
    if (mongoose.connection.readyState === 1) {
      if (normEmailOrNumber) {
        student = await Student.findOne({
          $or: [
            { emailOrNumber: cleanInput },
            { emailOrNumber: normEmailOrNumber }
          ]
        });
      }
      if (!student && cleanName) {
        student = await Student.findOne({ name: cleanName });
      }

      if (!student) {
        const initialStats = (req.body && req.body.studyStats && typeof req.body.studyStats === 'object')
          ? mergeStudyStats({}, req.body.studyStats)
          : undefined;
        const syncRawPass = password && String(password).trim().length >= 4
          ? normalizeBanglaDigitsServer(String(password).trim())
          : '12345';
        student = new Student({
          name: cleanName,
          emailOrNumber: normEmailOrNumber || ('student_' + Date.now()),
          password: await hashPassword(syncRawPass),
          college: cleanCollege,
          hscYear: cleanHscYear,
          avatar: cleanAvatar,
          points: numPoints,
          testsCompleted: numTests,
          isCurrentUser: false,
          ...(initialStats ? { studyStats: initialStats } : {})
        });
        await student.save();
      } else {
        if (cleanCollege && cleanCollege !== 'এইচএসসি পরীক্ষার্থী') student.college = cleanCollege;
        if (cleanHscYear) student.hscYear = cleanHscYear;
        if (cleanAvatar && !cleanAvatar.includes('placeholder')) student.avatar = cleanAvatar;
        if (numPoints > (student.points || 0)) student.points = numPoints;
        if (numTests > (student.testsCompleted || 0)) student.testsCompleted = numTests;
        if (req.body && req.body.studyStats && typeof req.body.studyStats === 'object') {
          student.studyStats = mergeStudyStats(student.studyStats, req.body.studyStats);
        }
        await student.save();
      }
      await syncDatabaseJson('students');
    }

    // লোকাল students.json এও সিঙ্ক নিশ্চিত করা
    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8')); } catch(e) {}
      let s = list.find(item => 
        (normEmailOrNumber && (item.emailOrNumber === cleanInput || item.emailOrNumber === normEmailOrNumber)) ||
        (cleanName && item.name && item.name.toLowerCase() === cleanName.toLowerCase())
      );
      if (!s) {
        s = {
          _id: student ? String(student._id) : ('user_' + Date.now()),
          name: cleanName,
          emailOrNumber: normEmailOrNumber || ('student_' + Date.now()),
          password: '',
          college: cleanCollege,
          hscYear: cleanHscYear,
          avatar: cleanAvatar,
          points: numPoints,
          testsCompleted: numTests,
          isCurrentUser: false,
          createdAt: new Date().toISOString()
        };
        list.push(s);
      } else {
        if (cleanCollege && cleanCollege !== 'এইচএসসি পরীক্ষার্থী') s.college = cleanCollege;
        if (cleanHscYear) s.hscYear = cleanHscYear;
        if (cleanAvatar) s.avatar = cleanAvatar;
        if (numPoints > (s.points || 0)) s.points = numPoints;
        if (numTests > (s.testsCompleted || 0)) s.testsCompleted = numTests;
        if (req.body && req.body.studyStats && typeof req.body.studyStats === 'object') {
          s.studyStats = mergeStudyStats(s.studyStats, req.body.studyStats);
        }
      }
      fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      triggerGitPushDebounced('Auto push updated student profile: ' + (student ? student.name : 'student'));
      if (!student) student = s;
    }

    return res.json({
      success: true,
      message: 'প্রোফাইল সফলভাবে সিঙ্ক হয়েছে!',
      user: sanitizeUser(student)
    });
  } catch(err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

function mergeStudyStats(existing = {}, incoming = {}) {
  const prev = existing && typeof existing === 'object' ? existing : {};
  const next = incoming && typeof incoming === 'object' ? incoming : {};
  const todayDate = String(next.todayDate || prev.todayDate || '');
  const sameToday = todayDate && prev.todayDate === todayDate;
  const weekKey = String(next.weekKey || prev.weekKey || '');
  const sameWeek = weekKey && prev.weekKey === weekKey;
  const monthKey = String(next.monthKey || prev.monthKey || '');
  const sameMonth = monthKey && prev.monthKey === monthKey;

  return {
    todayDate,
    todaySeconds: sameToday ? Math.max(Number(prev.todaySeconds) || 0, Number(next.todaySeconds) || 0) : (Number(next.todaySeconds) || 0),
    todaySessions: sameToday ? Math.max(Number(prev.todaySessions) || 0, Number(next.todaySessions) || 0) : (Number(next.todaySessions) || 0),
    yesterdayDate: String(next.yesterdayDate || prev.yesterdayDate || ''),
    yesterdaySeconds: Math.max(Number(next.yesterdaySeconds) || 0, (!sameToday && prev.todayDate === next.yesterdayDate ? (Number(prev.todaySeconds) || 0) : 0)),
    yesterdaySessions: Math.max(Number(next.yesterdaySessions) || 0, (!sameToday && prev.todayDate === next.yesterdayDate ? (Number(prev.todaySessions) || 0) : 0)),
    weekKey,
    weekSeconds: sameWeek ? Math.max(Number(prev.weekSeconds) || 0, Number(next.weekSeconds) || 0) : (Number(next.weekSeconds) || 0),
    weekSessions: sameWeek ? Math.max(Number(prev.weekSessions) || 0, Number(next.weekSessions) || 0) : (Number(next.weekSessions) || 0),
    monthKey,
    monthSeconds: sameMonth ? Math.max(Number(prev.monthSeconds) || 0, Number(next.monthSeconds) || 0) : (Number(next.monthSeconds) || 0),
    monthSessions: sameMonth ? Math.max(Number(prev.monthSessions) || 0, Number(next.monthSessions) || 0) : (Number(next.monthSessions) || 0),
    totalSeconds: Math.max(Number(prev.totalSeconds) || 0, Number(next.totalSeconds) || 0),
    totalSessions: Math.max(Number(prev.totalSessions) || 0, Number(next.totalSessions) || 0),
    lastActiveAt: String(next.lastActiveAt || new Date().toISOString())
  };
}

// ৫.২ শিক্ষার্থীর স্টাডি টাইম সংরক্ষণ (Reading Room & App Auto Study Timer)
app.post('/api/students/study-time', async (req, res) => {
  try {
    const { studentId, emailOrNumber, name, studyStats } = req.body || {};
    if (!studyStats || typeof studyStats !== 'object') {
      return res.status(400).json({ success: false, message: 'studyStats missing' });
    }

    const cleanInput = String(emailOrNumber || '').trim();
    const normContact = cleanInput ? normalizePhoneOrEmail(cleanInput) : '';
    const cleanName = String(name || '').trim();
    let mergedStats = mergeStudyStats({}, studyStats);

    if (mongoose.connection.readyState === 1) {
      let student = null;
      if (studentId && mongoose.Types.ObjectId.isValid(studentId)) {
        student = await Student.findById(studentId);
      }
      if (!student && (cleanInput || normContact)) {
        student = await Student.findOne({
          $or: [{ emailOrNumber: cleanInput }, { emailOrNumber: normContact }]
        });
      }
      if (!student && cleanName) {
        student = await Student.findOne({ name: cleanName });
      }
      if (student) {
        mergedStats = mergeStudyStats(student.studyStats, studyStats);
        student.studyStats = mergedStats;
        await student.save();
        await syncDatabaseJson('students');
      }
    }

    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8')); } catch (e) {}
      const idx = list.findIndex(item =>
        (studentId && String(item._id) === String(studentId)) ||
        (normContact && (item.emailOrNumber === cleanInput || item.emailOrNumber === normContact)) ||
        (cleanName && item.name && item.name.trim().toLowerCase() === cleanName.toLowerCase())
      );
      if (idx >= 0) {
        list[idx].studyStats = mergeStudyStats(list[idx].studyStats, mergedStats);
        list[idx].updatedAt = new Date().toISOString();
        fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      }
    }

    return res.json({ success: true, studyStats: mergedStats });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ৬. ইউজার লগইন যাচাইকরণ (User Login Verification)
app.post('/api/auth/login', async (req, res) => {
  try {
    const { emailOrNumber, password } = req.body || {};

    if (!emailOrNumber || !emailOrNumber.trim()) {
      return res.status(400).json({ success: false, message: 'দয়া করে ইমেইল অথবা মোবাইল নম্বর দিন!' });
    }
    if (!password || !password.trim()) {
      return res.status(400).json({ success: false, message: 'দয়া করে পাসওয়ার্ড দিন!' });
    }

    const cleanInput = emailOrNumber.trim();
    const normInput = normalizePhoneOrEmail(cleanInput);
    const cleanPass = password.trim();
    const normPass = normalizeBanglaDigitsServer(cleanPass);

    let student = null;
    if (mongoose.connection.readyState === 1) {
      student = await Student.findOne({
        $or: [
          { emailOrNumber: cleanInput },
          { emailOrNumber: normInput },
          { email: cleanInput },
          { email: normInput }
        ]
      });

      // If not found yet and it looks like a phone number, try suffix search
      if (!student && /^\d{10,11}$/.test(normInput)) {
        const last10 = normInput.slice(-10);
        student = await Student.findOne({
          emailOrNumber: { $regex: new RegExp(last10 + '$') }
        });
      }
    }
    if (!student) {
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      if (fs.existsSync(fallbackPath)) {
        const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
        student = list.find(s => {
          const sNorm = normalizePhoneOrEmail(s.emailOrNumber || s.email || '');
          if (sNorm && (sNorm === normInput || (normInput.length >= 10 && sNorm.endsWith(normInput.slice(-10))))) return true;
          return (s.emailOrNumber === cleanInput || s.email === cleanInput);
        });
      }
    }

    if (!student) {
      return res.status(400).json({
        success: false,
        message: 'এই ইমেইল বা নম্বর দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি! সঠিক তথ্য দিন অথবা নতুন একাউন্ট তৈরি করুন।'
      });
    }

    const passCheck = await verifyPassword(cleanPass, student.password || '');
    if (!passCheck.match) {
      return res.status(400).json({
        success: false,
        message: 'ভুল পাসওয়ার্ড! দয়া করে সঠিক পাসওয়ার্ড দিন অথবা পাসওয়ার্ড রিসেট করুন।'
      });
    }
    if (passCheck.needsUpgrade) {
      student.password = await hashPassword(normPass || cleanPass);
    }

    // Set isCurrentUser = true for this student and false for others
    if (mongoose.connection.readyState === 1) {
      await Student.updateMany({}, { isCurrentUser: false });
      student.isCurrentUser = true;
      await student.save();
      await syncDatabaseJson('students');
    } else {
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      if (fs.existsSync(fallbackPath)) {
        const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
        list.forEach(s => s.isCurrentUser = (s._id === student._id || s.emailOrNumber === student.emailOrNumber));
        fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      triggerGitPushDebounced('Auto push updated student profile: ' + (student ? student.name : 'student'));
      }
    }

    const token = signStudentToken(student);
    return res.json({
      success: true,
      message: 'সফলভাবে লগইন হয়েছে!',
      token,
      user: {
        id: student._id,
        name: student.name,
        emailOrNumber: student.emailOrNumber,
        college: student.college,
        hscYear: student.hscYear || 'HSC 2026',
        avatar: student.avatar,
        points: student.points || 0,
        testsCompleted: student.testsCompleted || 0,
        isCurrentUser: true
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'লগইন ত্রুটি: ' + err.message });
  }
});

// ৭. পাসওয়ার্ড রিসেট (Forgot / Reset Password)
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { emailOrNumber, newPassword } = req.body || {};

    if (!emailOrNumber || !emailOrNumber.trim()) {
      return res.status(400).json({ success: false, message: 'দয়া করে নিবন্ধিত ইমেইল বা মোবাইল নম্বর দিন!' });
    }
    if (!newPassword || newPassword.trim().length < 4) {
      return res.status(400).json({ success: false, message: 'নতুন পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে!' });
    }

    const cleanInput = emailOrNumber.trim();
    const normInput = normalizePhoneOrEmail(cleanInput);
    const cleanPass = normalizeBanglaDigitsServer(newPassword.trim());
    const hashedNewPass = await hashPassword(cleanPass);

    let student = null;
    if (mongoose.connection.readyState === 1) {
      student = await Student.findOne({
        $or: [
          { emailOrNumber: cleanInput },
          { emailOrNumber: normInput },
          { email: cleanInput },
          { email: normInput }
        ]
      });
      if (!student && /^\d{10,11}$/.test(normInput)) {
        const last10 = normInput.slice(-10);
        student = await Student.findOne({
          emailOrNumber: { $regex: new RegExp(last10 + '$') }
        });
      }
      if (student) {
        student.password = hashedNewPass;
        await student.save();
        await syncDatabaseJson('students');
      }
    }

    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      const found = list.find(s => {
        const sNorm = normalizePhoneOrEmail(s.emailOrNumber || s.email || '');
        if (sNorm && (sNorm === normInput || (normInput.length >= 10 && sNorm.endsWith(normInput.slice(-10))))) return true;
        return s.emailOrNumber === cleanInput || s.email === cleanInput;
      });
      if (found) {
        found.password = hashedNewPass;
        fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
      triggerGitPushDebounced('Auto push updated student profile: ' + (student ? student.name : 'student'));
        if (!student) student = found;
      }
    }

    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'এই ইমেইল বা নম্বর দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি!'
      });
    }

    return res.json({
      success: true,
      message: 'পাসওয়ার্ড সফলভাবে পরিবর্তন করা হয়েছে! এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'পাসওয়ার্ড রিসেট ব্যর্থ হয়েছে: ' + err.message });
  }
});

const DELETED_USERS_FILE = path.join(__dirname, 'database', 'deleted_users.json');

function readDeletedUsersList() {
  try {
    if (fs.existsSync(DELETED_USERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DELETED_USERS_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (e) {}
  return [];
}

function getDeletedUsersSet() {
  const list = readDeletedUsersList();
  const set = new Set();
  list.forEach(item => {
    if (!item) return;
    if (typeof item === 'string') {
      set.add(item.trim().toLowerCase());
      return;
    }
    if (item.id) set.add(String(item.id).trim().toLowerCase());
    if (item.contact) {
      const c = String(item.contact).trim();
      set.add(c.toLowerCase());
      const norm = normalizePhoneOrEmail(c);
      if (norm) set.add(norm.toLowerCase());
    }
  });
  return set;
}

function addDeletedUserEntry({ id, contact, name }) {
  try {
    const list = readDeletedUsersList();
    const norm = contact ? normalizePhoneOrEmail(String(contact).trim()) : '';
    const entry = {
      id: id ? String(id).trim() : '',
      contact: norm || (contact ? String(contact).trim() : ''),
      name: name ? String(name).trim() : '',
      deletedAt: new Date().toISOString()
    };
    if (!entry.id && !entry.contact && !entry.name) return;
    const exists = list.some(item =>
      item &&
      ((entry.contact && item.contact && item.contact.toLowerCase() === entry.contact.toLowerCase()) ||
       (entry.id && item.id && String(item.id) === entry.id))
    );
    if (!exists) {
      list.push(entry);
      fs.writeFileSync(DELETED_USERS_FILE, JSON.stringify(list, null, 2), 'utf8');
    }
  } catch (e) {}
}

function removeDeletedUserEntry(contact) {
  try {
    if (!contact) return;
    const norm = normalizePhoneOrEmail(String(contact).trim()).toLowerCase();
    const raw = String(contact).trim().toLowerCase();
    let list = readDeletedUsersList();
    const next = list.filter(item => {
      if (!item) return false;
      const ic = String(item.contact || '').trim().toLowerCase();
      return ic !== raw && ic !== norm;
    });
    if (next.length !== list.length) {
      fs.writeFileSync(DELETED_USERS_FILE, JSON.stringify(next, null, 2), 'utf8');
    }
  } catch (e) {}
}

// ৮. ইউজার ম্যানেজমেন্ট তালিকা (Registered Users List with Exam Results)
app.get('/api/users', requireAdmin, async (req, res) => {
  try {
    let users = [];
    if (mongoose.connection.readyState === 1) {
      users = await Student.find({})
        .select('-password')
        .sort({ createdAt: -1 })
        .lean();
    }
    // লোকাল students.json এর সাথে মার্জ করা যাতে ব্যাকেন্ড বা মঙ্গোডিবি উভয় উৎস থেকেই সব শিক্ষার্থী প্রদর্শিত হয়
    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
      list.forEach(({ password, ...u }) => {
        const uId = String(u._id || '');
        const uContact = String(u.emailOrNumber || '').trim().toLowerCase();
        const uName = String(u.name || '').trim().toLowerCase();
        const exists = users.some(existing => {
          const eId = String(existing._id || '');
          const eContact = String(existing.emailOrNumber || '').trim().toLowerCase();
          const eName = String(existing.name || '').trim().toLowerCase();
          return (uId && eId === uId) || (uContact && eContact === uContact) || (uName && eName === uName);
        });
        if (!exists) {
          users.push(u);
        }
      });
    }

    // পরীক্ষার ফলাফল নিয়ে প্রতিটি ইউজারের সাথে সংযুক্ত করা
    let allResults = [];
    if (mongoose.connection.readyState === 1) {
      allResults = await ExamResult.find({}).sort({ submittedAt: -1 }).lean();
    }
    if (!allResults || allResults.length === 0) {
      allResults = readExamResultsFile();
    }

    users = users.map(u => {
      const uId = String(u._id || '');
      const uContact = String(u.emailOrNumber || '').trim().toLowerCase();
      const uName = String(u.name || '').trim().toLowerCase();
      const uResults = allResults.filter(r => {
        const rStudentId = String(r.studentId || '');
        const rContact = String(r.emailOrNumber || '').trim().toLowerCase();
        const rName = String(r.studentName || '').trim().toLowerCase();
        return (uId && rStudentId === uId) ||
               (uContact && rContact === uContact) ||
               (uName && rName === uName);
      });

      return {
        ...u,
        testsCompleted: uResults.length > 0 ? uResults.length : (Number(u.testsCompleted) || 0),
        examResults: uResults
      };
    });

    res.json({ success: true, count: users.length, data: users, deletedContacts: Array.from(getDeletedUsersSet()) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ৯. ইউজার ডিলিট করা (Delete User by ID or emailOrNumber)
app.delete('/api/users/:id', requireAdmin, async (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const queryContact = String(req.query.contact || '').trim();
    const queryName = String(req.query.name || '').trim();
    const strippedId = rawId.replace(/^(cloud_|local_)/, '');
    const normId = normalizePhoneOrEmail(strippedId);
    const normQueryContact = queryContact ? normalizePhoneOrEmail(queryContact) : '';

    let studentName = queryName;
    let studentContact = normQueryContact || queryContact || (!rawId.startsWith('cloud_') && !rawId.startsWith('local_') ? '' : strippedId);

    const matchesStudentObj = (s) => {
      if (!s) return false;
      const sId = String(s._id || '');
      const sContact = String(s.emailOrNumber || '').trim();
      const sNorm = normalizePhoneOrEmail(sContact);
      const sName = String(s.name || '').trim();
      return (sId && (sId === rawId || sId === strippedId)) ||
             (sContact && (sContact === rawId || sContact === strippedId || (normId && sNorm === normId) || (queryContact && sContact === queryContact) || (normQueryContact && sNorm === normQueryContact))) ||
             (queryName && sName && sName.toLowerCase() === queryName.toLowerCase()) ||
             (!queryName && sName && sName === rawId);
    };

    const fallbackPath = path.join(__dirname, 'database', 'students.json');
    if (fs.existsSync(fallbackPath)) {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8')); } catch (e) {}
      const target = list.find(matchesStudentObj);
      if (target) {
        if (target.name) studentName = target.name;
        if (target.emailOrNumber) studentContact = target.emailOrNumber;
      }
      list = list.filter(s => !matchesStudentObj(s));
      fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
    }

    if (mongoose.connection.readyState === 1) {
      const orClauses = [];
      if (mongoose.Types.ObjectId.isValid(rawId)) orClauses.push({ _id: rawId });
      if (strippedId) orClauses.push({ emailOrNumber: strippedId }, { name: strippedId });
      if (normId) orClauses.push({ emailOrNumber: normId });
      if (queryContact) orClauses.push({ emailOrNumber: queryContact });
      if (normQueryContact) orClauses.push({ emailOrNumber: normQueryContact });
      if (queryName) orClauses.push({ name: queryName });

      if (orClauses.length > 0) {
        const mongoTarget = await Student.findOne({ $or: orClauses }).lean();
        if (mongoTarget) {
          if (mongoTarget.name && !studentName) studentName = mongoTarget.name;
          if (mongoTarget.emailOrNumber && !studentContact) studentContact = mongoTarget.emailOrNumber;
        }
        await Student.deleteMany({ $or: orClauses });
      }

      const resultClauses = [{ studentId: rawId }, { studentId: strippedId }];
      if (studentContact) resultClauses.push({ emailOrNumber: studentContact });
      if (queryContact) resultClauses.push({ emailOrNumber: queryContact });
      if (studentName) resultClauses.push({ studentName: studentName });
      await ExamResult.deleteMany({ $or: resultClauses });

      await syncDatabaseJson('students');
      await syncDatabaseJson('exam_results');
    }

    // ক্লাউড সিঙ্ক থেকে যেন পুনরায় যুক্ত না হয় সেজন্য ডিলিটেড তালিকায় সংরক্ষণ
    addDeletedUserEntry({
      id: rawId,
      contact: studentContact || normQueryContact || normId,
      name: studentName
    });

    // লোকাল exam_results.json থেকেও মুছে ফেলা
    const examPath = path.join(__dirname, 'database', 'exam_results.json');
    if (fs.existsSync(examPath)) {
      let exams = [];
      try { exams = JSON.parse(fs.readFileSync(examPath, 'utf8')); } catch (e) {}
      exams = exams.filter(e =>
        String(e.studentId) !== rawId &&
        String(e.studentId) !== strippedId &&
        (!studentContact || e.emailOrNumber !== studentContact) &&
        (!queryContact || e.emailOrNumber !== queryContact) &&
        (!studentName || e.studentName !== studentName)
      );
      fs.writeFileSync(examPath, JSON.stringify(exams, null, 2), 'utf8');
    }

    triggerGitPushDebounced('Delete student: ' + (studentName || studentContact || rawId));
    res.json({ success: true, message: 'ব্যবহারকারী ও তার সকল পরীক্ষার ফলাফল সফলভাবে ডিলিট করা হয়েছে।' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


// ==========================================
// ট্র্যাশ ক্যান (Trash Can) API রাউটস
// ==========================================

// ১. সকল ট্র্যাশ আইটেম ফেচ করা
app.get('/api/trash', requireAdmin, async (req, res) => {
  try {
    let items = [];
    if (isConnected) {
      items = await Trash.find().sort({ deletedAt: -1 }).lean();
    }
    if (!items || items.length === 0) {
      items = readTrashFile();
    }
    res.json({ success: true, count: items.length, data: items });
  } catch (err) {
    const list = readTrashFile();
    res.json({ success: true, count: list.length, data: list });
  }
});

// ২. ট্র্যাশ থেকে আইটেম পুনরুদ্ধার (Restore) করা
app.post('/api/trash/:id/restore', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    let item = null;
    if (isConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        item = await Trash.findById(id).lean();
      } else {
        item = await Trash.findOne({ $or: [{ _id: id }, { originalId: id }] }).lean();
      }
    }
    if (!item) {
      const list = readTrashFile();
      item = list.find(t => String(t._id) === String(id) || String(t.originalId) === String(id));
    }

    if (!item) {
      return res.status(404).json({ success: false, message: 'ট্র্যাশে আইটেমটি পাওয়া যায়নি!' });
    }

    const { itemType, data } = item;
    const cleanData = data ? { ...data } : {};
    delete cleanData._id;
    delete cleanData.__v;

    if (itemType === 'mcq') {
      if (isConnected) {
        await Mcq.create(cleanData);
        await syncDatabaseJson('mcqs');
      } else {
        const mcqsPath = path.join(__dirname, 'database', 'mcqs.json');
        let mcqs = fs.existsSync(mcqsPath) ? JSON.parse(fs.readFileSync(mcqsPath, 'utf8')) : [];
        mcqs.unshift(data);
        fs.writeFileSync(mcqsPath, JSON.stringify(mcqs, null, 2), 'utf8');
      }
    } else if (itemType === 'cq') {
      if (isConnected) {
        await Cq.create(cleanData);
        await syncDatabaseJson('cqs');
      } else {
        const cqsPath = path.join(__dirname, 'database', 'cqs.json');
        let cqs = fs.existsSync(cqsPath) ? JSON.parse(fs.readFileSync(cqsPath, 'utf8')) : [];
        cqs.unshift(data);
        fs.writeFileSync(cqsPath, JSON.stringify(cqs, null, 2), 'utf8');
      }
    } else if (itemType === 'pdf') {
      if (isConnected) {
        await Pdf.create(cleanData);
        await syncDatabaseJson('pdfs');
      } else {
        const pdfsPath = path.join(__dirname, 'database', 'pdfs.json');
        let pdfs = fs.existsSync(pdfsPath) ? JSON.parse(fs.readFileSync(pdfsPath, 'utf8')) : [];
        pdfs.unshift(data);
        fs.writeFileSync(pdfsPath, JSON.stringify(pdfs, null, 2), 'utf8');
      }
    } else if (itemType === 'modelTest') {
      if (isConnected) {
        await ModelTest.create(cleanData);
        await syncDatabaseJson('modelTests');
      } else {
        const mtPath = path.join(__dirname, 'database', 'model_tests.json');
        let mts = fs.existsSync(mtPath) ? JSON.parse(fs.readFileSync(mtPath, 'utf8')) : [];
        mts.unshift(data);
        fs.writeFileSync(mtPath, JSON.stringify(mts, null, 2), 'utf8');
      }
    }

    // ট্র্যাশ থেকে মুছে ফেলা
    if (isConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        await Trash.findByIdAndDelete(id);
      } else {
        await Trash.findOneAndDelete({ $or: [{ _id: id }, { originalId: id }] });
      }
    }
    const remaining = readTrashFile().filter(t => String(t._id) !== String(id) && String(t.originalId) !== String(id));
    writeTrashFile(remaining);

    autoPushToGitHub(`Restore ${itemType}: ${item.title || id}`);
    res.json({ success: true, message: 'আইটেমটি সফলভাবে পুনরুদ্ধার (Restore) করা হয়েছে!' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'পুনরুদ্ধার ব্যর্থ হয়েছে: ' + err.message });
  }
});

// ৩. ট্র্যাশ থেকে একটি আইটেম স্থায়ীভাবে মুছে ফেলা
app.delete('/api/trash/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    let item = null;
    if (isConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        item = await Trash.findByIdAndDelete(id);
      } else {
        item = await Trash.findOneAndDelete({ $or: [{ _id: id }, { originalId: id }] });
      }
    }
    const list = readTrashFile();
    const found = list.find(t => String(t._id) === String(id) || String(t.originalId) === String(id));
    const filtered = list.filter(t => String(t._id) !== String(id) && String(t.originalId) !== String(id));
    writeTrashFile(filtered);

    // যদি PDF ফাইল হয় তবে ডিস্ক থেকেও ডিলিট করি
    const target = item || found;
    if (target && target.itemType === 'pdf' && target.data && target.data.pdfUrl) {
      const url = target.data.pdfUrl;
      if (url.startsWith('/uploads/pdfs/')) {
        const filename = path.basename(url);
        const filepath = path.join(pdfUploadDir, filename);
        if (fs.existsSync(filepath)) {
          try { fs.unlinkSync(filepath); } catch(e) {}
        }
        removePdfFileFromFrontend(filename);
      }
    }

    res.json({ success: true, message: 'ট্র্যাশ থেকে স্থায়ীভাবে মুছে ফেলা হয়েছে।' });
  } catch(err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ৪. ট্র্যাশ সম্পূর্ণ খালি করা (Empty Trash)
app.delete('/api/trash', requireAdmin, async (req, res) => {
  try {
    if (isConnected) {
      await Trash.deleteMany({});
    }
    writeTrashFile([]);
    res.json({ success: true, message: 'ট্র্যাশ সফলভাবে সম্পূর্ণ খালি করা হয়েছে!' });
  } catch(err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `âŒ à¦•à¦¾à¦™à§à¦•à§à¦·à¦¿à¦¤ à¦°à¦¾à¦‰à¦Ÿ ${req.originalUrl} à¦–à§à¦à¦œà§‡ à¦ªà¦¾à¦“à§Ÿà¦¾ à¦¯à¦¾à§Ÿà¦¨à¦¿!`
  });
});

app.use((err, req, res, next) => {
  console.error('à¦¸à¦¾à¦°à§à¦­à¦¾à¦° à¦à¦°à¦°:', err.stack);
  res.status(500).json({
    success: false,
    message: 'à¦¸à¦¾à¦°à§à¦­à¦¾à¦°à§‡ à¦…à¦­à§à¦¯à¦¨à§à¦¤à¦°à§€à¦£ à¦•à§‹à¦¨à§‹ à¦¸à¦®à¦¸à§à¦¯à¦¾ à¦¹à§Ÿà§‡à¦›à§‡',
    error: err.message
  });
});

// ==========================================
// à§¬. à¦¸à¦¾à¦°à§à¦­à¦¾à¦° à¦²à¦¿à¦¸à§‡à¦¨à¦¿à¦‚
// ==========================================

// ==========================================
// ক্লাউড সিঙ্ক: GitHub Pages / মোবাইল থেকে নিবন্ধিত অ্যাকাউন্ট স্বয়ংক্রিয়ভাবে MongoDB-তে সিঙ্ক
// ==========================================
async function syncCloudAccountsToMongo() {
  try {
    const https = require('https');
    const url = 'https://ntfy.sh/ict_easy_learning_accounts_v1/json?poll=1&since=all';
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', async () => {
        try {
          const lines = data.trim().split('\n');
          for (const line of lines) {
            try {
              const ev = JSON.parse(line);
              if (ev.message) {
                const acc = typeof ev.message === 'string' ? JSON.parse(ev.message) : ev.message;
                if (acc && acc.emailOrNumber) {
                  const num = normalizePhoneOrEmail(String(acc.emailOrNumber).trim()) || String(acc.emailOrNumber).trim();
                  const deletedSet = getDeletedUsersSet();
                  if (deletedSet.has(num.toLowerCase()) || deletedSet.has(String(acc.emailOrNumber).trim().toLowerCase())) {
                    continue;
                  }
                  if (typeof Student !== 'undefined' && mongoose.connection.readyState === 1) {
                    const exists = await Student.findOne({ emailOrNumber: num });
                    if (!exists) {
                      await Student.create({
                        name: acc.name || 'শিক্ষার্থী',
                        emailOrNumber: num,
                        password: acc.password || '123456',
                        college: acc.college || 'এইচএসসি পরীক্ষার্থী',
                        hscYear: acc.hscYear || 'HSC 2026',
                        avatar: acc.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
                        points: acc.points || 25,
                        testsCompleted: acc.testsCompleted || 0,
                        isCurrentUser: false
                      });
                      console.log(`[Cloud Sync] নতুন অ্যাকাউন্ট MongoDB-তে যুক্ত হয়েছে: ${acc.name} (${num})`);
                    }
                  } else {
                    const fallbackPath = path.join(__dirname, 'database', 'students.json');
                    if (fs.existsSync(fallbackPath)) {
                      let list = [];
                      try { list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8')); } catch(e) {}
                      const exists = list.find(s => s.emailOrNumber === num || (acc.name && s.name && s.name.toLowerCase() === acc.name.toLowerCase()));
                      if (!exists) {
                        list.push({
                          _id: 'user_' + Date.now() + Math.floor(Math.random()*1000),
                          name: acc.name || 'শিক্ষার্থী',
                          emailOrNumber: num,
                          password: acc.password || '123456',
                          college: acc.college || 'এইচএসসি পরীক্ষার্থী',
                          hscYear: acc.hscYear || 'HSC 2026',
                          avatar: acc.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
                          points: acc.points || 25,
                          testsCompleted: acc.testsCompleted || 0,
                          isCurrentUser: false,
                          createdAt: new Date().toISOString()
                        });
                        fs.writeFileSync(fallbackPath, JSON.stringify(list, null, 2), 'utf8');
                        triggerGitPushDebounced('Auto push cloud student: ' + (acc.name || 'student'));
                        console.log(`[Cloud Sync] নতুন অ্যাকাউন্ট students.json-এ যুক্ত হয়েছে: ${acc.name} (${num})`);
                      }
                    }
                  }
                }
              }
            } catch(e) {}
          }
        } catch(e) {}
      });
    }).on('error', () => {});
  } catch(e) {}
}

// প্রতি ৩০ সেকেন্ড পরপর ক্লাউড অ্যাকাউন্ট সিঙ্ক
setInterval(syncCloudAccountsToMongo, 30000);
setTimeout(syncCloudAccountsToMongo, 3000);

app.get('/api/auth/me', async (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ success: false, message: 'অননুমোদিত অ্যাক্সেস (টোকেন নেই বা মেয়াদোত্তীর্ণ)' });
  }
  try {
    let student = null;
    if (mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(req.user.id)) {
      student = await Student.findById(req.user.id).select('-password').lean();
    }
    if (!student) {
      const fallbackPath = path.join(__dirname, 'database', 'students.json');
      if (fs.existsSync(fallbackPath)) {
        const list = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
        student = list.find(s => String(s._id) === String(req.user.id));
      }
    }
    if (!student) return res.status(404).json({ success: false, message: 'ব্যবহারকারী পাওয়া যায়নি' });
    return res.json({ success: true, user: sanitizeUser(student) });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'সার্ভার ত্রুটি' });
  }
});

app.use((err, req, res, next) => {
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({ success: false, message: 'CORS নীতিমালা অনুযায়ী অ্যাক্সেস অনুমোদিত নয়' });
  }
  console.error('Unhandled server error:', err ? err.message : err);
  return res.status(500).json({ success: false, message: IS_PRODUCTION ? 'সার্ভারে একটি ত্রুটি ঘটেছে' : (err && err.message) || 'Server error' });
});

const PORT = process.env.PORT || 5000;

if (require.main === module) {
  const os = require('os');
  app.listen(PORT, () => {
    console.log(`🚀 সার্ভার চালু হয়েছে: http://localhost:${PORT}`);
    console.log(`📋 অ্যাডমিন ড্যাশবোর্ড: http://localhost:${PORT}/admin.html`);
    console.log(`🌐 ফ্রন্টএন্ড Origin সাপোর্টেড: https://jahidolislamlablo-design.github.io`);

    const interfaces = os.networkInterfaces();
    const wifiIps = [];
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          wifiIps.push(iface.address);
        }
      }
    }
    if (wifiIps.length > 0) {
      console.log('📱 মোবাইল ফোন থেকে একই ওয়াইফাইয়ে ব্রাউজ ও একাউন্ট করতে:');
      wifiIps.forEach(ip => console.log(`   👉 http://${ip}:${PORT}/login.html`));
    }
  });
}

module.exports = { app, Mcq, Cq, Note, Pdf, ModelTest, Trash };
