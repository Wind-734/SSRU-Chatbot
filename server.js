const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const { MongoClient, ObjectId } = require('mongodb');
require('dotenv').config();

const { retrieveRAGContext, RAG_DOCUMENTS } = require('./ragKnowledge');
const { fetchLiveSSRUData, getRealtimeRAGContext } = require('./liveScraper');
const {
  analyzeImageAndSummarize,
  getUnsafeImageRefusalReply,
  isUnsafeImageTextOrQuestion,
  isModelSafetyRefusal,
  isSafetyPolicyError,
  UNSAFE_CONTENT_TOKEN
} = require('./imageAnalyzer');
const { listOllamaModels, chatWithOllama } = require('./ollamaService');
const { getAvailableCloudEngines, chatWithCloudProvider } = require('./cloudAiService');
const { generateGeminiWithFallback } = require('./geminiService');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// MongoDB Atlas connection instance
let db = null;
let chatHistoryCollection = null;
let emailPrefsCollection = null;
let emailRemindersCollection = null;
let announcedCollection = null;
const inMemoryEmailPrefs = new Map();     // userKey -> { email, enabled }
const inMemoryEmailReminders = [];        // { userKey, clientId, title, dueAt, sent }
const inMemoryAnnounced = new Set();
let usersCollection = null;
let passwordResetCollection = null;
let inMemoryUsers = [];
const inMemoryResetTokens = new Map();

// Helper functions for secure password hashing using Node.js built-in crypto
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return { hash, salt };
}

function verifyPassword(password, hash, salt) {
  if (!password || !hash || !salt) return false;
  const checkHash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return checkHash === hash;
}

async function initMongoDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri || !uri.includes('@')) {
    console.log('⚠️ MONGODB_URI ยังไม่ได้ตั้งค่าหรือยังไม่สมบูรณ์ (กำลังทำงานด้วย In-Memory Storage)');
    return;
  }
  try {
    const client = new MongoClient(uri);
    await client.connect();
    db = client.db('ssru_chatbot');
    chatHistoryCollection = db.collection('history');
    usersCollection = db.collection('users');
    passwordResetCollection = db.collection('password_resets');
    emailPrefsCollection = db.collection('email_prefs');
    emailRemindersCollection = db.collection('email_reminders');
    announcedCollection = db.collection('announced_notifs');
    try {
      await emailPrefsCollection.createIndex({ userKey: 1 }, { unique: true });
      await emailRemindersCollection.createIndex({ userKey: 1, clientId: 1 }, { unique: true });
      await announcedCollection.createIndex({ id: 1 }, { unique: true });
    } catch (e) { }

    // Create unique index for email and studentId if needed
    try {
      await usersCollection.createIndex({ email: 1 }, { unique: true });
      await usersCollection.createIndex({ studentId: 1 }, { unique: true });
    } catch (idxErr) {
      // index already exists or background warning
    }

    console.log('✅ เชื่อมต่อ MongoDB Atlas สำเร็จแล้ว! (Database: ssru_chatbot, Collections: history, users)');
  } catch (err) {
    console.error('❌ ไม่สามารถเชื่อมต่อ MongoDB Atlas ได้:', err.message);
  }
}

let mongoInitPromise = null;

function ensureMongoConnected() {
  if (!mongoInitPromise) {
    mongoInitPromise = initMongoDB().then(() => {
      if (!usersCollection && process.env.MONGODB_URI && process.env.MONGODB_URI.includes('@')) {
        mongoInitPromise = null;
      }
    });
  }
  return mongoInitPromise;
}

app.use('/api', async (req, res, next) => {
  await ensureMongoConnected();
  next();
});

// Warm up live scraper on server startup
fetchLiveSSRUData().catch(err => console.log('Live scraper startup notice:', err.message));

// Initialize Google Gen AI client if key exists
let aiClient = null;
if (process.env.GEMINI_API_KEY) {
  try {
    const { GoogleGenAI } = require('@google/genai');
    aiClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    console.log('✅ Google Gen AI Client initialized with Real-Time Web Grounding');
  } catch (err) {
    console.log('Gemini AI Client init notice:', err.message);
  }
}

// ==========================================
// Authentication & User Endpoints
// ==========================================

// Register Endpoint
app.post('/api/auth/register', async (req, res) => {
  try {
    const { fullName, studentId, email, password, role, major } = req.body;

    if (!fullName || !studentId || !email || !password) {
      return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วนทุกช่อง' });
    }

    const cleanFullName = String(fullName).trim();
    const cleanStudentId = String(studentId).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPassword = String(password);
    const validRoles = ['นักศึกษา', 'อาจารย์', 'บุคลากร'];
    const cleanRole = role && validRoles.includes(String(role).trim()) ? String(role).trim() : 'นักศึกษา';
    const cleanMajor = major ? String(major).trim() : (cleanRole === 'นักศึกษา' ? 'วิทยาการคอมพิวเตอร์' : '');

    if (cleanPassword.length < 6) {
      return res.status(400).json({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    }

    const idLabel = cleanRole === 'อาจารย์' ? 'รหัสอาจารย์' : (cleanRole === 'บุคลากร' ? 'รหัสบุคลากร' : 'รหัสนักศึกษา');

    // Check duplicate
    if (usersCollection) {
      const existingEmail = await usersCollection.findOne({ email: cleanEmail });
      if (existingEmail) {
        return res.status(400).json({ error: 'อีเมลนี้ถูกใช้งานในระบบแล้ว' });
      }

      const existingStudent = await usersCollection.findOne({ studentId: cleanStudentId });
      if (existingStudent) {
        return res.status(400).json({ error: `${idLabel}นี้ถูกลงทะเบียนไว้แล้ว` });
      }
    } else {
      const existing = inMemoryUsers.find(u => u.email === cleanEmail || u.studentId === cleanStudentId);
      if (existing) {
        return res.status(400).json({
          error: existing.email === cleanEmail ? 'อีเมลนี้ถูกใช้งานในระบบแล้ว' : `${idLabel}นี้ถูกลงทะเบียนไว้แล้ว`
        });
      }
    }

    const { hash, salt } = hashPassword(cleanPassword);
    const newUser = {
      fullName: cleanFullName,
      studentId: cleanStudentId,
      email: cleanEmail,
      passwordHash: hash,
      salt: salt,
      role: cleanRole,
      faculty: 'คณะวิทยาศาสตร์และเทคโนโลยี',
      major: cleanMajor,
      phone: '',
      bio: '',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    let insertedId = null;
    if (usersCollection) {
      const result = await usersCollection.insertOne(newUser);
      insertedId = result.insertedId.toString();
    } else {
      insertedId = 'mem_' + Date.now();
      newUser._id = insertedId;
      inMemoryUsers.push(newUser);
    }

    console.log(`👤 New user registered: ${cleanFullName} (${cleanStudentId})`);

    res.status(201).json({
      success: true,
      message: 'สมัครสมาชิกสำเร็จเรียบร้อยแล้ว',
      user: {
        id: insertedId,
        fullName: cleanFullName,
        studentId: cleanStudentId,
        email: cleanEmail,
        role: newUser.role,
        faculty: newUser.faculty,
        major: newUser.major,
        avatar: cleanFullName.charAt(0).toUpperCase()
      }
    });
  } catch (err) {
    console.error('Register API Error:', err);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการสมัครสมาชิก: ' + err.message });
  }
});

// Helper: build MongoDB lookup query from id / studentId / email
function buildUserLookupQuery({ id, studentId, email }) {
  if (id && ObjectId.isValid(String(id))) {
    return { _id: new ObjectId(String(id)) };
  }
  if (studentId) return { studentId: String(studentId).trim() };
  if (email) return { email: String(email).trim().toLowerCase() };
  if (id) return { _id: id };
  return null;
}

// Helper: sanitize and format user object for API responses
function formatUserPayload(user) {
  const userId = user._id ? user._id.toString() : user.id;
  const fullName = user.fullName || user.name || 'User';
  const accessLogs = Array.isArray(user.accessLogs) ? user.accessLogs : [];
  return {
    id: userId,
    name: fullName,
    fullName,
    studentId: user.studentId || '',
    email: user.email || '',
    role: user.role || 'นักศึกษา',
    faculty: user.faculty || 'คณะวิทยาศาสตร์และเทคโนโลยี',
    major: user.major || 'วิทยาการคอมพิวเตอร์',
    phone: user.phone || '',
    bio: user.bio || '',
    avatar: fullName.charAt(0).toUpperCase(),
    avatarUrl: user.avatarUrl || '',
    lastLoginAt: user.lastLoginAt || null,
    previousLoginAt: user.previousLoginAt || null,
    lastAccessAt: user.lastAccessAt || user.lastLoginAt || null,
    loginCount: typeof user.loginCount === 'number' ? user.loginCount : accessLogs.length,
    accessLogs: accessLogs.slice(0, 20)
  };
}

// Helper: record login or app access timestamp into user record
async function recordUserAccess(user, accessType, req) {
  if (!user) return user;
  const nowIso = new Date().toISOString();
  const entry = {
    timestamp: nowIso,
    type: accessType === 'login' ? 'login' : 'visit',
    userAgent: String((req && req.headers && req.headers['user-agent']) || '').slice(0, 120)
  };

  const prevLogs = Array.isArray(user.accessLogs) ? user.accessLogs : [];
  const nextLogs = [entry, ...prevLogs].slice(0, 20);
  const nextCount = (typeof user.loginCount === 'number' ? user.loginCount : 0) + (accessType === 'login' ? 1 : 0);
  const nextLastLogin = accessType === 'login' ? nowIso : (user.lastLoginAt || nowIso);
  const nextPrevLogin = accessType === 'login' ? (user.lastLoginAt || null) : (user.previousLoginAt || null);

  if (usersCollection && user._id) {
    await usersCollection.updateOne(
      { _id: user._id },
      {
        $set: {
          lastLoginAt: nextLastLogin,
          previousLoginAt: nextPrevLogin,
          lastAccessAt: nowIso,
          loginCount: nextCount,
          accessLogs: nextLogs,
          updatedAt: new Date()
        }
      }
    );
  }

  user.lastLoginAt = nextLastLogin;
  user.previousLoginAt = nextPrevLogin;
  user.lastAccessAt = nowIso;
  user.loginCount = nextCount;
  user.accessLogs = nextLogs;
  return user;
}

// Login Endpoint (Supports both Student ID and Email)
app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, email, password } = req.body;
    const loginKey = (identifier || email || '').trim();

    if (!loginKey || !password) {
      return res.status(400).json({ error: 'กรุณากรอกรหัสนักศึกษา/อีเมล และรหัสผ่าน' });
    }

    let user = null;
    if (usersCollection) {
      user = await usersCollection.findOne({
        $or: [
          { email: loginKey.toLowerCase() },
          { studentId: loginKey }
        ]
      });
    } else {
      user = inMemoryUsers.find(
        u => u.email.toLowerCase() === loginKey.toLowerCase() || u.studentId === loginKey
      );
    }

    if (!user) {
      return res.status(401).json({ error: 'ไม่พบบัญชีผู้ใช้ หรือรหัสผ่านไม่ถูกต้อง' });
    }

    const isValid = verifyPassword(String(password), user.passwordHash, user.salt);
    if (!isValid) {
      return res.status(401).json({ error: 'รหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง' });
    }

    await recordUserAccess(user, 'login', req);
    console.log(`🔓 User logged in: ${user.fullName} (${user.studentId}) at ${user.lastLoginAt}`);

    res.json({
      success: true,
      message: 'เข้าสู่ระบบสำเร็จ',
      user: formatUserPayload(user)
    });
  } catch (err) {
    console.error('Login API Error:', err);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการเข้าสู่ระบบ: ' + err.message });
  }
});

// ==========================================
// Forgot Password & Email OTP Verification
// ==========================================
const RESET_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RESET_OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
const RESET_OTP_MAX_ATTEMPTS = 5;

function maskEmail(email) {
  if (!email || !email.includes('@')) return '***';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function hashOtp(otp, salt) {
  return crypto.createHmac('sha256', salt).update(String(otp)).digest('hex');
}

function safeCompareHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

async function sendSecurityEmail({ to, subject, text, html }) {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();

  if (!smtpUser || !smtpPass) {
    const err = new Error('ระบบยังไม่ได้ตั้งค่าอีเมลผู้ส่ง (SMTP_USER และ SMTP_PASS) ในไฟล์ .env');
    err.statusCode = 503;
    throw err;
  }

  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure,
    auth: { user: smtpUser, pass: smtpPass }
  });

  await transporter.sendMail({
    from: process.env.SMTP_FROM || `SSRU Chatbot <${smtpUser}>`,
    to,
    subject,
    text,
    html
  });
  return { deliveryMode: 'smtp' };
}

async function findUserForReset({ identifier, email }) {
  const cleanId = String(identifier || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();

  if (!cleanId && !cleanEmail) {
    return { error: 'กรุณากรอกรหัสประจำตัวหรืออีเมลที่ใช้สมัคร' };
  }

  let user = null;
  if (cleanEmail) {
    if (usersCollection) {
      user = await usersCollection.findOne({ email: cleanEmail });
    } else {
      user = inMemoryUsers.find(u => u.email.toLowerCase() === cleanEmail);
    }
    // Owner verification: if both studentId and email are provided, they must match the same account
    if (user && cleanId && cleanId.toLowerCase() !== cleanEmail && user.studentId !== cleanId) {
      return { error: 'รหัสประจำตัวและอีเมลไม่ตรงกับบัญชีเดียวกัน กรุณาตรวจสอบอีกครั้ง' };
    }
  } else {
    if (usersCollection) {
      user = await usersCollection.findOne({
        $or: [{ studentId: cleanId }, { email: cleanId.toLowerCase() }]
      });
    } else {
      user = inMemoryUsers.find(
        u => u.studentId === cleanId || u.email.toLowerCase() === cleanId.toLowerCase()
      );
    }
  }

  if (!user) {
    return { error: 'ไม่พบบัญชีผู้ใช้งานนี้ในระบบ' };
  }
  if (!user.email) {
    return { error: 'บัญชีนี้ยังไม่มีอีเมลสำหรับรับรหัสยืนยัน' };
  }
  return { user };
}

function getResetUserKey(user) {
  return String(user.email).trim().toLowerCase();
}

async function getResetRecord(userKey) {
  if (passwordResetCollection) {
    return await passwordResetCollection.findOne({ userKey });
  }
  return inMemoryResetTokens.get(userKey) || null;
}

async function saveResetRecord(userKey, record) {
  if (passwordResetCollection) {
    await passwordResetCollection.updateOne(
      { userKey },
      { $set: { ...record, userKey } },
      { upsert: true }
    );
  } else {
    inMemoryResetTokens.set(userKey, { ...record, userKey });
  }
}

async function deleteResetRecord(userKey) {
  if (passwordResetCollection) {
    await passwordResetCollection.deleteOne({ userKey });
  } else {
    inMemoryResetTokens.delete(userKey);
  }
}

async function validateResetOtp(user, otpInput) {
  const cleanOtp = String(otpInput || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { ok: false, status: 400, error: 'กรุณากรอกรหัสยืนยัน 6 หลักให้ถูกต้อง' };
  }

  const userKey = getResetUserKey(user);
  const record = await getResetRecord(userKey);
  if (!record) {
    return { ok: false, status: 400, error: 'ยังไม่ได้ขอรหัสยืนยัน หรือรหัสถูกใช้งานไปแล้ว' };
  }

  if (Date.now() > record.expiresAt) {
    await deleteResetRecord(userKey);
    return { ok: false, status: 400, error: 'รหัสยืนยันหมดอายุแล้ว (เกิน 10 นาที) กรุณาขอรหัสใหม่' };
  }

  if (record.attempts >= RESET_OTP_MAX_ATTEMPTS) {
    await deleteResetRecord(userKey);
    return { ok: false, status: 429, error: 'กรอกรหัสยืนยันผิดเกินกำหนด (5 ครั้ง) กรุณาขอรหัสใหม่' };
  }

  const candidateHash = hashOtp(cleanOtp, record.otpSalt);
  if (!safeCompareHex(candidateHash, record.otpHash)) {
    const nextAttempts = (record.attempts || 0) + 1;
    if (nextAttempts >= RESET_OTP_MAX_ATTEMPTS) {
      await deleteResetRecord(userKey);
      return { ok: false, status: 429, error: 'กรอกรหัสยืนยันผิดครบ 5 ครั้ง ระบบได้ยกเลิกรหัสนี้แล้ว กรุณาขอรหัสใหม่' };
    }
    await saveResetRecord(userKey, { ...record, attempts: nextAttempts });
    return {
      ok: false,
      status: 400,
      error: `รหัสยืนยันไม่ถูกต้อง (เหลือโอกาสอีก ${RESET_OTP_MAX_ATTEMPTS - nextAttempts} ครั้ง)`
    };
  }

  return { ok: true, userKey, record };
}

// Step 1: Request Password Reset OTP via Email
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const { identifier, email } = req.body || {};
    const { user, error } = await findUserForReset({ identifier, email });
    if (error) {
      return res.status(404).json({ success: false, error });
    }

    const userKey = getResetUserKey(user);
    const existing = await getResetRecord(userKey);
    if (existing && (Date.now() - existing.createdAt) < RESET_OTP_COOLDOWN_MS) {
      const waitSec = Math.ceil((RESET_OTP_COOLDOWN_MS - (Date.now() - existing.createdAt)) / 1000);
      return res.status(429).json({
        success: false,
        error: `กรุณารออีก ${waitSec} วินาที ก่อนขอส่งรหัสยืนยันใหม่`
      });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtp(otp, otpSalt);
    const now = Date.now();

    await saveResetRecord(userKey, {
      userKey,
      studentId: user.studentId,
      email: user.email,
      otpHash,
      otpSalt,
      attempts: 0,
      verified: false,
      createdAt: now,
      expiresAt: now + RESET_OTP_TTL_MS
    });

    const subject = '[SSRU Chatbot] รหัสยืนยันการเปลี่ยนรหัสผ่าน (OTP)';
    const text = `สวัสดีคุณ ${user.fullName}\n\nมีการร้องขอเปลี่ยนรหัสผ่านสำหรับบัญชี ${user.studentId}\nรหัสยืนยัน (OTP) ของคุณคือ: ${otp}\nรหัสนี้มีอายุการใช้งาน 10 นาที\n\nหากคุณไม่ได้เป็นผู้ร้องขอ กรุณาเพิกเฉยต่ออีเมลนี้และอย่าเปิดเผยรหัสนี้แก่ผู้อื่น`;
    const html = `
      <div style="font-family: sans-serif; max-width: 520px; margin: auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #FF4B8B; margin-top: 0;">SSRU Chatbot - ยืนยันการเปลี่ยนรหัสผ่าน</h2>
        <p>สวัสดีคุณ <strong>${user.fullName}</strong> (รหัส: ${user.studentId})</p>
        <p>ระบบได้รับคำขอเปลี่ยนรหัสผ่านสำหรับบัญชีของคุณ กรุณานำรหัสยืนยันด้านล่างไปกรอกเพื่อยืนยันตัวตนเจ้าของบัญชี:</p>
        <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; text-align: center; padding: 14px; background: #fdf2f8; color: #db2777; border-radius: 8px; margin: 16px 0;">
          ${otp}
        </div>
        <p style="font-size: 13px; color: #475569;">รหัสนี้มีอายุการใช้งาน <strong>10 นาที</strong> และใช้ได้เพียงครั้งเดียว</p>
        <p style="font-size: 12px; color: #ef4444;">⚠️ หากคุณไม่ได้เป็นผู้ดำเนินการ กรุณาเพิกเฉยอีเมลนี้และห้ามส่งรหัสนี้ให้ผู้อื่น</p>
      </div>
    `;

    let mailInfo;
    try {
      mailInfo = await sendSecurityEmail({ to: user.email, subject, text, html });
    } catch (mailErr) {
      await deleteResetRecord(userKey);
      throw mailErr;
    }
    const masked = maskEmail(user.email);

    res.json({
      success: true,
      message: `ส่งรหัสยืนยัน 6 หลักไปยังอีเมล ${masked} เรียบร้อยแล้ว`,
      maskedEmail: masked,
      expiresInMinutes: 10,
      deliveryMode: mailInfo.deliveryMode
    });
  } catch (err) {
    console.error('Forgot Password API Error:', err);
    res.status(err.statusCode || 500).json({
      success: false,
      error: err.statusCode ? err.message : ('เกิดข้อผิดพลาดในการส่งรหัสยืนยัน: ' + err.message)
    });
  }
});

// Step 2: Verify OTP Before Allowing New Password
app.post('/api/auth/verify-reset-otp', async (req, res) => {
  try {
    const { identifier, email, otp } = req.body || {};
    const { user, error } = await findUserForReset({ identifier, email });
    if (error) {
      return res.status(404).json({ success: false, error });
    }

    const check = await validateResetOtp(user, otp);
    if (!check.ok) {
      return res.status(check.status).json({ success: false, error: check.error });
    }

    await saveResetRecord(check.userKey, { ...check.record, verified: true });
    res.json({
      success: true,
      message: 'ยืนยันรหัส OTP สำเร็จ กรุณาตั้งรหัสผ่านใหม่',
      maskedEmail: maskEmail(user.email)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: 'เกิดข้อผิดพลาดในการตรวจสอบรหัสยืนยัน: ' + err.message });
  }
});

// Step 3: Reset Password (Requires Valid OTP) & Send Security Notification Email
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { identifier, email, otp, newPassword } = req.body || {};
    const { user, error } = await findUserForReset({ identifier, email });
    if (error) {
      return res.status(404).json({ success: false, error });
    }

    const check = await validateResetOtp(user, otp);
    if (!check.ok) {
      return res.status(check.status).json({ success: false, error: check.error });
    }

    const cleanNewPass = String(newPassword || '');
    if (cleanNewPass.length < 6) {
      return res.status(400).json({ success: false, error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    }

    const { hash, salt } = hashPassword(cleanNewPass);
    const nowDate = new Date();
    if (usersCollection && user._id) {
      await usersCollection.updateOne(
        { _id: user._id },
        { $set: { passwordHash: hash, salt, updatedAt: nowDate } }
      );
    } else {
      user.passwordHash = hash;
      user.salt = salt;
      user.updatedAt = nowDate;
    }

    await deleteResetRecord(check.userKey);

    const changedAtText = nowDate.toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
    const alertSubject = '[SSRU Chatbot] แจ้งเตือนความปลอดภัย: รหัสผ่านของคุณถูกเปลี่ยนแล้ว';
    const alertText = `สวัสดีคุณ ${user.fullName}\n\nรหัสผ่านสำหรับบัญชี ${user.studentId} (${user.email}) ถูกเปลี่ยนเรียบร้อยแล้วเมื่อ ${changedAtText}\nหากคุณไม่ได้เป็นผู้เปลี่ยนรหัสผ่านนี้ กรุณาติดต่อผู้ดูแลระบบหรือฝ่ายทะเบียนทันที`;
    const alertHtml = `
      <div style="font-family: sans-serif; max-width: 520px; margin: auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #10b981; margin-top: 0;">SSRU Chatbot - แจ้งเตือนการเปลี่ยนรหัสผ่าน</h2>
        <p>สวัสดีคุณ <strong>${user.fullName}</strong> (รหัส: ${user.studentId})</p>
        <p>บัญชีของคุณได้ทำการ<strong>เปลี่ยนรหัสผ่านเรียบร้อยแล้ว</strong> เมื่อเวลา: <strong>${changedAtText}</strong></p>
        <p style="font-size: 13px; color: #ef4444;">⚠️ หากคุณไม่ได้เป็นผู้เปลี่ยนรหัสผ่านด้วยตนเอง โปรดติดต่อผู้ดูแลระบบทันที</p>
      </div>
    `;

    const mailInfo = await sendSecurityEmail({
      to: user.email,
      subject: alertSubject,
      text: alertText,
      html: alertHtml
    });

    const masked = maskEmail(user.email);
    console.log(`🔐 Password reset completed for ${user.fullName} (${user.studentId}), security email sent to ${masked}`);

    res.json({
      success: true,
      message: `เปลี่ยนรหัสผ่านสำเร็จ และส่งอีเมลแจ้งเตือนไปยัง ${masked} แล้ว`,
      maskedEmail: masked,
      deliveryMode: mailInfo.deliveryMode
    });
  } catch (err) {
    console.error('Reset Password API Error:', err);
    res.status(500).json({ success: false, error: 'เกิดข้อผิดพลาดในการเปลี่ยนรหัสผ่าน: ' + err.message });
  }
});

// User Info Endpoint (Dynamic with query & fallback)
app.get('/api/user', async (req, res) => {
  const { id, studentId, email } = req.query;
  try {
    if (id || studentId || email) {
      let user = null;
      if (usersCollection) {
        const query = buildUserLookupQuery({ id, studentId, email });
        if (query) user = await usersCollection.findOne(query);
      } else {
        user = inMemoryUsers.find(u =>
          (id && (u._id === id || u.id === id)) ||
          (studentId && u.studentId === String(studentId).trim()) ||
          (email && u.email.toLowerCase() === String(email).trim().toLowerCase())
        );
      }
      if (user) {
        return res.json(formatUserPayload(user));
      }
    }
  } catch (err) {
    console.error('Error fetching user:', err.message);
  }

  res.json({
    name: 'Rattanawut Kerdloet',
    fullName: 'Rattanawut Kerdloet',
    studentId: '67122201001',
    faculty: 'Faculty of Science and Technology',
    major: 'Computer Science',
    role: 'นักศึกษา',
    avatar: 'R',
    avatarUrl: '',
    lastLoginAt: null,
    previousLoginAt: null,
    lastAccessAt: null,
    loginCount: 0,
    accessLogs: []
  });
});

// Update Profile Endpoint (supports avatarUrl image upload/reset)
app.put('/api/user/profile', async (req, res) => {
  try {
    const { id, studentId, fullName, faculty, major, phone, bio, role, avatarUrl } = req.body;
    if (!id && !studentId) {
      return res.status(400).json({ error: 'ไม่พบข้อมูลระบุตัวตนของผู้ใช้' });
    }

    const updateFields = {
      updatedAt: new Date()
    };
    if (fullName) updateFields.fullName = fullName.trim();
    if (faculty) updateFields.faculty = faculty.trim();
    if (major) updateFields.major = major.trim();
    if (phone !== undefined) updateFields.phone = phone.trim();
    if (bio !== undefined) updateFields.bio = bio.trim();
    if (role !== undefined) updateFields.role = role.trim();

    if (avatarUrl !== undefined) {
      const cleanAvatarUrl = String(avatarUrl || '').trim();
      const isAllowedAvatar = cleanAvatarUrl === '' ||
        cleanAvatarUrl.startsWith('data:image/') ||
        cleanAvatarUrl.startsWith('https://') ||
        cleanAvatarUrl.startsWith('http://');
      if (!isAllowedAvatar) {
        return res.status(400).json({ error: 'รูปแบบรูปโปรไฟล์ไม่ถูกต้อง' });
      }
      if (cleanAvatarUrl.length > 2 * 1024 * 1024) {
        return res.status(400).json({ error: 'ขนาดรูปโปรไฟล์ใหญ่เกินไป (ต้องไม่เกิน 2MB)' });
      }
      updateFields.avatarUrl = cleanAvatarUrl;
    }

    if (usersCollection) {
      let query = buildUserLookupQuery({ id, studentId });
      let updateRes = await usersCollection.updateOne(query, { $set: updateFields });
      if (updateRes.matchedCount === 0 && studentId) {
        query = { studentId: String(studentId).trim() };
        await usersCollection.updateOne(query, { $set: updateFields });
      }
      const updatedUser = await usersCollection.findOne(query);

      if (updatedUser) {
        return res.json({
          success: true,
          message: 'บันทึกข้อมูลโปรไฟล์สำเร็จ',
          user: formatUserPayload(updatedUser)
        });
      }
    } else {
      const memUser = inMemoryUsers.find(u => (id && (u._id === id || u.id === id)) || (studentId && u.studentId === studentId));
      if (memUser) {
        Object.assign(memUser, updateFields);
        return res.json({
          success: true,
          message: 'บันทึกข้อมูลโปรไฟล์สำเร็จ',
          user: formatUserPayload(memUser)
        });
      }
    }

    res.json({ success: true, message: 'บันทึกข้อมูลสำเร็จ' });
  } catch (err) {
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการบันทึกข้อมูล: ' + err.message });
  }
});

// Record Session Access Time Endpoint
app.post('/api/user/access-log', async (req, res) => {
  try {
    const { id, studentId, email, type = 'visit' } = req.body || {};
    if (!id && !studentId && !email) {
      return res.status(400).json({ success: false, error: 'ไม่พบข้อมูลระบุตัวตนของผู้ใช้' });
    }

    let user = null;
    if (usersCollection) {
      const query = buildUserLookupQuery({ id, studentId, email });
      if (query) user = await usersCollection.findOne(query);
    } else {
      user = inMemoryUsers.find(u =>
        (id && (u._id === id || u.id === id)) ||
        (studentId && u.studentId === String(studentId).trim()) ||
        (email && u.email.toLowerCase() === String(email).trim().toLowerCase())
      );
    }

    if (!user) {
      return res.json({
        success: true,
        recordedAt: new Date().toISOString(),
        fallback: true
      });
    }

    await recordUserAccess(user, type, req);
    return res.json({
      success: true,
      recordedAt: user.lastAccessAt,
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Get Access Time History Endpoint
app.get('/api/user/access-logs', async (req, res) => {
  try {
    const { id, studentId, email } = req.query;
    if (!id && !studentId && !email) {
      return res.status(400).json({ success: false, error: 'กรุณาระบุผู้ใช้' });
    }

    let user = null;
    if (usersCollection) {
      const query = buildUserLookupQuery({ id, studentId, email });
      if (query) user = await usersCollection.findOne(query);
    } else {
      user = inMemoryUsers.find(u =>
        (id && (u._id === id || u.id === id)) ||
        (studentId && u.studentId === String(studentId).trim()) ||
        (email && u.email.toLowerCase() === String(email).trim().toLowerCase())
      );
    }

    if (!user) {
      return res.json({
        success: true,
        lastLoginAt: null,
        previousLoginAt: null,
        lastAccessAt: null,
        loginCount: 0,
        accessLogs: []
      });
    }

    const formatted = formatUserPayload(user);
    return res.json({
      success: true,
      lastLoginAt: formatted.lastLoginAt,
      previousLoginAt: formatted.previousLoginAt,
      lastAccessAt: formatted.lastAccessAt,
      loginCount: formatted.loginCount,
      accessLogs: formatted.accessLogs
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Chat History Endpoints (MongoDB with In-Memory fallback)
let initialHistory = [];

app.get('/api/history', async (req, res) => {
  const { studentId, userId } = req.query;
  try {
    if (chatHistoryCollection) {
      const query = {};
      if (studentId) query.studentId = String(studentId).trim();
      else if (userId) query.userId = String(userId).trim();

      const docs = await chatHistoryCollection.find(query).sort({ createdAt: -1 }).toArray();
      return res.json(docs.map(d => ({
        id: d._id.toString(),
        title: d.title,
        date: d.date,
        studentId: d.studentId || ''
      })));
    }
  } catch (err) {
    console.error('Error fetching chat history from MongoDB:', err.message);
  }
  const filtered = initialHistory.filter(c => {
    if (studentId) return c.studentId === String(studentId).trim();
    if (userId) return c.userId === String(userId).trim();
    return true;
  });
  res.json(filtered);
});

app.post('/api/history', async (req, res) => {
  const { title, studentId, userId } = req.body;
  const newChat = {
    title: title || 'การสนทนาใหม่',
    studentId: studentId ? String(studentId).trim() : '',
    userId: userId ? String(userId).trim() : '',
    date: new Date().toISOString().split('T')[0],
    createdAt: new Date()
  };

  try {
    if (chatHistoryCollection) {
      const result = await chatHistoryCollection.insertOne(newChat);
      return res.status(201).json({
        id: result.insertedId.toString(),
        title: newChat.title,
        date: newChat.date,
        studentId: newChat.studentId
      });
    }
  } catch (err) {
    console.error('Error saving chat history to MongoDB:', err.message);
  }

  const fallbackChat = {
    id: Date.now().toString(),
    title: newChat.title,
    date: newChat.date,
    studentId: newChat.studentId
  };
  initialHistory.unshift(fallbackChat);
  res.status(201).json(fallbackChat);
});

app.delete('/api/history/:id', async (req, res) => {
  const { id } = req.params;
  try {
    if (chatHistoryCollection) {
      try {
        await chatHistoryCollection.deleteOne({ _id: new ObjectId(id) });
      } catch (e) {
        await chatHistoryCollection.deleteOne({ id });
      }
      return res.json({ success: true });
    }
  } catch (err) {
    console.error('Error deleting chat from MongoDB:', err.message);
  }

  initialHistory = initialHistory.filter(h => h.id !== id);
  res.json({ success: true });
});

// RAG Documents & Status Endpoint
app.get('/api/rag/documents', async (req, res) => {
  const liveData = await fetchLiveSSRUData();
  res.json({
    isRealtime: true,
    sourceUrl: 'https://reg.ssru.ac.th',
    targetUrl: 'https://reg.ssru.ac.th',
    lastSyncedAt: liveData.lastUpdatedISO || new Date().toISOString(),
    liveAnnouncementsCount: liveData.announcements.length,
    documentsCount: RAG_DOCUMENTS.length,
    documents: RAG_DOCUMENTS
  });
});

// Force Real-Time Live Sync Endpoint
app.post('/api/rag/sync', async (req, res) => {
  try {
    const freshData = await fetchLiveSSRUData(true);
    res.json({
      success: true,
      message: '✅ ดึงข้อมูล Real-Time จาก reg.ssru.ac.th สำเร็จแล้ว',
      lastSyncedAt: freshData.lastUpdatedISO,
      liveItemsCount: freshData.announcements.length
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to sync live data: ' + err.message });
  }
});

// Build registration notifications from live reg.ssru.ac.th data & calendar milestones
function buildRegistrationNotifications(liveData, simulateOpen = false) {
  const notifications = [];
  const syncedAt = (liveData && liveData.lastUpdatedISO) || new Date().toISOString();

  if (simulateOpen) {
    notifications.push({
      id: 'sim-reg-open-' + Date.now(),
      type: 'registration_open',
      priority: 'high',
      badge: 'เปิดลงทะเบียนแล้ว',
      badgeEn: 'OPEN NOW',
      title: 'เปิดระบบลงทะเบียนเรียนแล้ว!',
      titleEn: 'Course Registration Is Now Open!',
      message: 'ระบบ e-Regis (reg.ssru.ac.th) เปิดให้ลงทะเบียนเรียนแล้ว กรุณาตรวจสอบแผนการเรียนและยืนยันรายวิชาภายในกำหนด',
      messageEn: 'e-Regis (reg.ssru.ac.th) is now open for course registration. Please verify your study plan and confirm courses before the deadline.',
      prompt: 'ขั้นตอนการลงทะเบียนเรียนและปฏิทินวิชาการ',
      promptEn: 'Course Registration Procedures & Academic Calendar',
      sourceUrl: 'https://reg.ssru.ac.th',
      timestamp: new Date().toISOString(),
      isLive: false,
      isSimulated: true
    });
  }

  const regKeywords = ['ลงทะเบียน', 'เพิ่มถอน', 'ชำระ', 'ค่าธรรมเนียม', 'ปฏิทิน', 'ภาคเรียน', 'registration', 'enroll', 'add', 'drop', 'tuition'];
  const announcements = (liveData && Array.isArray(liveData.announcements)) ? liveData.announcements : [];

  announcements.forEach((text, index) => {
    const lower = text.toLowerCase();
    if (regKeywords.some(kw => lower.includes(kw))) {
      notifications.push({
        id: `live-reg-${index}-${text.slice(0, 16)}`,
        type: 'live_announcement',
        priority: 'normal',
        badge: 'ประกาศสด',
        badgeEn: 'LIVE',
        title: 'ประกาศจากฝ่ายทะเบียน (reg.ssru.ac.th)',
        titleEn: 'Registrar Live Announcement',
        message: text,
        messageEn: text,
        prompt: `สอบถามเกี่ยวกับ: ${text}`,
        promptEn: `Inquire about: ${text}`,
        sourceUrl: 'https://reg.ssru.ac.th',
        timestamp: syncedAt,
        isLive: true
      });
    }
  });

  // Core SSRU registration reminders so users always have actionable guidance
  notifications.push(
    {
      id: 'ssru-cal-register',
      type: 'schedule_reminder',
      priority: 'normal',
      badge: 'กำหนดการ',
      badgeEn: 'SCHEDULE',
      title: 'เตรียมความพร้อมลงทะเบียนเรียน',
      titleEn: 'Prepare for Course Registration',
      message: 'ตรวจสอบปฏิทินวิชาการ ตารางเรียน และสถานะนักศึกษาที่ reg.ssru.ac.th ก่อนวันเปิดลงทะเบียน',
      messageEn: 'Check the academic calendar, class schedule, and student status at reg.ssru.ac.th before registration opens.',
      prompt: 'การลงทะเบียนเรียน',
      promptEn: 'Course Registration Schedule & Procedures',
      sourceUrl: 'https://reg.ssru.ac.th',
      timestamp: syncedAt,
      isLive: false
    },
    {
      id: 'ssru-cal-payment',
      type: 'payment_reminder',
      priority: 'normal',
      badge: 'ค่าเทอม',
      badgeEn: 'PAYMENT',
      title: 'แจ้งเตือนการชำระเงิน / ขอผ่อนผันค่าเทอม',
      titleEn: 'Tuition Payment & Deferment Reminder',
      message: 'หลังลงทะเบียนอย่าลืมพิมพ์ใบแจ้งชำระเงิน (Invoice) หรือยื่นขอผ่อนผันค่าเทอมภายในช่วงเวลาที่กำหนด',
      messageEn: 'After registering, print your Invoice or apply for tuition deferment via reg.ssru.ac.th within the scheduled deadline.',
      prompt: 'ขั้นตอนขอผ่อนผันค่าเทอม',
      promptEn: 'Tuition Fee Payment Deferment Procedures',
      sourceUrl: 'https://reg.ssru.ac.th',
      timestamp: syncedAt,
      isLive: false
    }
  );

  return notifications;
}

// Registration Notifications Endpoint
// ===== Email notification helpers (ระดับบนสุดของไฟล์) =====
const escHtml = s => String(s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function notifEmailHtml(title, message, sourceUrl = 'https://reg.ssru.ac.th') {
  const safeUrl = /^https?:\/\//i.test(String(sourceUrl || '')) ? sourceUrl : 'https://reg.ssru.ac.th';
  return `
    <div style="font-family: sans-serif; max-width: 520px; margin: auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
      <h2 style="color: #FF4B8B; margin-top: 0;">SSRU Chatbot - ${escHtml(title)}</h2>
      <p style="line-height: 1.6; color: #1e293b;">${escHtml(message)}</p>
      <p><a href="${escHtml(safeUrl)}" style="color: #FF4B8B; font-weight: 600;">เปิด ${escHtml(safeUrl.replace(/^https?:\/\//i, ''))}</a></p>
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;">
      <small style="color:#64748b;">ปิดรับอีเมลได้ที่แผงแจ้งเตือนในหน้า SSRU Chatbot</small>
    </div>`;
}

const inMemoryEmailSendLog = new Map(); // `${userKey}:${title}` -> timestamp

function shouldSkipDuplicateEmail(userKey, title, windowMs = 10000) {
  const key = `${userKey}:${String(title || '').trim()}`;
  const now = Date.now();
  const prev = inMemoryEmailSendLog.get(key) || 0;
  if (now - prev < windowMs) return true;
  inMemoryEmailSendLog.set(key, now);
  return false;
}

async function deliverReminderEmail(r) {
  const pref = await getPrefFor(r.userKey);
  if (!pref || !pref.enabled || !pref.email) return { sent: false, skipped: true };
  await sendSecurityEmail({
    to: pref.email,
    subject: `[SSRU Chatbot] ถึงเวลาเตือนลงทะเบียน: ${r.title}`,
    text: `ถึงเวลาเตือนลงทะเบียน: ${r.title}\nตรวจสอบที่ https://reg.ssru.ac.th`,
    html: notifEmailHtml('ถึงเวลาเตือนลงทะเบียน', r.title)
  });
  return { sent: true };
}

async function getEnabledEmailPrefs() {
  if (emailPrefsCollection) return await emailPrefsCollection.find({ enabled: true }).toArray();
  return [...inMemoryEmailPrefs.values()].filter(p => p.enabled);
}

async function getPrefFor(userKey) {
  if (emailPrefsCollection) return await emailPrefsCollection.findOne({ userKey });
  return inMemoryEmailPrefs.get(userKey) || null;
}

async function emailAnnouncementOnce(n) {
  try {
    if (announcedCollection) {
      const r = await announcedCollection.updateOne(
        { id: n.id }, { $setOnInsert: { id: n.id, at: new Date() } }, { upsert: true });
      if (!r.upsertedCount) return;
    } else {
      if (inMemoryAnnounced.has(n.id)) return;
      inMemoryAnnounced.add(n.id);
    }
    const prefs = await getEnabledEmailPrefs();
    const targetUrl = n.sourceUrl || 'https://reg.ssru.ac.th';
    for (const p of prefs) {
      if (!p || !p.email) continue;
      await sendSecurityEmail({
        to: p.email,
        subject: `[SSRU Chatbot] ${n.title}`,
        text: `${n.title}\n${n.message}\n${targetUrl}`,
        html: notifEmailHtml(n.title, n.message, targetUrl)
      }).catch(e => console.error('Announce mail error:', e.message));
    }
  } catch (err) {
    console.error('emailAnnouncementOnce error:', err.message);
  }
}

// ===== Email notification endpoints =====
app.get('/api/notifications/email-settings/:userKey', async (req, res) => {
  const cleanKey = String(req.params.userKey || '').trim().toLowerCase();
  if (!cleanKey) return res.status(400).json({ error: 'invalid' });
  try {
    const pref = await getPrefFor(cleanKey);
    res.json({
      ok: true,
      email: pref ? (pref.email || '') : '',
      enabled: pref ? Boolean(pref.enabled) : false
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/notifications/email-settings', async (req, res) => {
  const { userKey, email, enabled } = req.body || {};
  const cleanKey = String(userKey || '').trim().toLowerCase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanKey || !/^\S+@\S+\.\S+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'invalid' });
  }
  const doc = { userKey: cleanKey, email: cleanEmail, enabled: !!enabled, updatedAt: new Date() };
  try {
    if (emailPrefsCollection) {
      await emailPrefsCollection.updateOne({ userKey: cleanKey }, { $set: doc }, { upsert: true });
    } else {
      inMemoryEmailPrefs.set(cleanKey, doc);
    }
    res.json({ ok: true, email: cleanEmail, enabled: !!enabled });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/notifications/email-test', async (req, res) => {
  const { userKey, email } = req.body || {};
  const cleanKey = String(userKey || '').trim().toLowerCase();
  let targetEmail = String(email || '').trim().toLowerCase();
  if (!targetEmail && cleanKey) {
    const pref = await getPrefFor(cleanKey);
    targetEmail = pref ? (pref.email || '') : '';
  }
  if (!/^\S+@\S+\.\S+$/.test(targetEmail)) {
    return res.status(400).json({ ok: false, error: 'กรุณากรอกอีเมลให้ถูกต้องก่อนทดสอบ' });
  }
  try {
    const title = 'ทดสอบการแจ้งเตือนทางอีเมล';
    const message = 'ระบบส่งการแจ้งเตือนจาก SSRU Chatbot เข้าอีเมลของคุณพร้อมใช้งานแล้ว';
    await sendSecurityEmail({
      to: targetEmail,
      subject: `[SSRU Chatbot] ${title}`,
      text: `${title}\n${message}\nhttps://reg.ssru.ac.th`,
      html: notifEmailHtml(title, message)
    });
    res.json({ ok: true, email: targetEmail });
  } catch (err) {
    console.error('Test email error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/notifications/send-email', async (req, res) => {
  const { userKey, title, message, sourceUrl } = req.body || {};
  const cleanKey = String(userKey || '').trim().toLowerCase();
  const cleanTitle = String(title || 'การแจ้งเตือนจาก SSRU Chatbot').trim().slice(0, 200);
  const cleanMessage = String(message || '').trim().slice(0, 1000);
  if (!cleanKey || !cleanTitle || !cleanMessage) {
    return res.status(400).json({ ok: false, error: 'invalid' });
  }
  try {
    const pref = await getPrefFor(cleanKey);
    if (!pref || !pref.enabled || !pref.email) {
      return res.json({ ok: false, skipped: true, reason: 'disabled_or_missing_email' });
    }
    if (shouldSkipDuplicateEmail(cleanKey, cleanTitle)) {
      return res.json({ ok: false, skipped: true, reason: 'duplicate' });
    }
    await sendSecurityEmail({
      to: pref.email,
      subject: `[SSRU Chatbot] ${cleanTitle}`,
      text: `${cleanTitle}\n${cleanMessage}\n${sourceUrl || 'https://reg.ssru.ac.th'}`,
      html: notifEmailHtml(cleanTitle, cleanMessage, sourceUrl)
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Generic notification email error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/notifications/email-reminders', async (req, res) => {
  const { userKey, clientId, title, dueAt } = req.body || {};
  const cleanKey = String(userKey || '').trim().toLowerCase();
  const due = new Date(dueAt);
  if (!cleanKey || !clientId || !title || isNaN(due)) {
    return res.status(400).json({ error: 'invalid' });
  }
  const isDueNow = due.getTime() <= Date.now();
  const doc = {
    userKey: cleanKey, clientId: String(clientId), title: String(title).slice(0, 200),
    dueAt: due, sent: isDueNow
  };
  try {
    if (emailRemindersCollection) {
      await emailRemindersCollection.updateOne(
        { userKey: cleanKey, clientId: doc.clientId }, { $set: doc }, { upsert: true });
    } else {
      const i = inMemoryEmailReminders.findIndex(r => r.userKey === cleanKey && r.clientId === doc.clientId);
      if (i >= 0) inMemoryEmailReminders[i] = doc; else inMemoryEmailReminders.push(doc);
    }
    if (isDueNow) {
      deliverReminderEmail(doc).catch(e => console.error('Immediate reminder mail error:', e.message));
    }
    res.json({ ok: true, sentImmediately: isDueNow });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/notifications/email-reminders/:userKey/:id', async (req, res) => {
  const userKey = String(req.params.userKey).trim().toLowerCase();
  const clientId = String(req.params.id);
  try {
    if (emailRemindersCollection) {
      await emailRemindersCollection.deleteOne({ userKey, clientId });
    } else {
      const i = inMemoryEmailReminders.findIndex(r => r.userKey === userKey && r.clientId === clientId);
      if (i >= 0) inMemoryEmailReminders.splice(i, 1);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// cron ส่งอีเมลแจ้งเตือนตามเวลาที่ตั้งไว้ (ทุกนาที)
cron.schedule('* * * * *', async () => {
  try {
    const now = new Date();
    const due = emailRemindersCollection
      ? await emailRemindersCollection.find({ sent: false, dueAt: { $lte: now } }).toArray()
      : inMemoryEmailReminders.filter(r => !r.sent && r.dueAt <= now);

    for (const r of due) {
      if (emailRemindersCollection) {
        const upd = await emailRemindersCollection.updateOne(
          { _id: r._id, sent: false }, { $set: { sent: true } });
        if (upd.modifiedCount === 0) continue;
      } else {
        r.sent = true;
      }
      await deliverReminderEmail(r).catch(e => console.error('Reminder mail error:', e.message));
    }
  } catch (err) {
    console.error('Reminder cron error:', err.message);
  }
});

// cron ดึงประกาศสดจาก reg.ssru.ac.th อัตโนมัติทุก 10 นาที เพื่อส่งอีเมลแม้ไม่ได้เปิดหน้าเว็บ
cron.schedule('*/10 * * * *', async () => {
  try {
    const prefs = await getEnabledEmailPrefs();
    if (!prefs || prefs.length === 0) return;
    const liveData = await fetchLiveSSRUData(true);
    const notifications = buildRegistrationNotifications(liveData, false);
    notifications
      .filter(n => n.type === 'live_announcement' || n.type === 'registration_open')
      .forEach(n => emailAnnouncementOnce(n));
  } catch (err) {
    console.error('Announcement cron error:', err.message);
  }
});

// ===== Registration Notifications Endpoint (เดิม + ส่งเมลทุกประกาศสำคัญ) =====
app.get('/api/notifications/registration', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const simulateOpen = req.query.simulate === 'open';
    const reqUserKey = String(req.query.userKey || '').trim().toLowerCase();
    const liveData = await fetchLiveSSRUData(forceRefresh);
    const notifications = buildRegistrationNotifications(liveData, simulateOpen);

    if (!simulateOpen) {
      notifications
        .filter(n => n.type === 'live_announcement' || n.type === 'registration_open')
        .forEach(n => emailAnnouncementOnce(n));
    } else if (reqUserKey) {
      const simItem = notifications.find(n => n.type === 'registration_open');
      if (simItem) {
        const pref = await getPrefFor(reqUserKey);
        if (pref && pref.enabled && pref.email && !shouldSkipDuplicateEmail(reqUserKey, simItem.title)) {
          sendSecurityEmail({
            to: pref.email,
            subject: `[SSRU Chatbot] ${simItem.title}`,
            text: `${simItem.title}\n${simItem.message}\n${simItem.sourceUrl || 'https://reg.ssru.ac.th'}`,
            html: notifEmailHtml(simItem.title, simItem.message, simItem.sourceUrl)
          }).catch(e => console.error('Simulated alert mail error:', e.message));
        }
      }
    }

    res.json({
      success: true,
      lastSyncedAt: liveData.lastUpdatedISO || new Date().toISOString(),
      notifications
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, notifications: [] });
  }
});

// Translation API Endpoint (Thai to English & English to Thai)
app.post('/api/translate', async (req, res) => {
  const { text, targetLang = 'en', sourceLang = 'auto' } = req.body;

  if (!text || text.trim() === '') {
    return res.status(400).json({ error: 'Text to translate cannot be empty' });
  }

  const cleanText = text.trim();

  // 1. Try Gemini AI Translation if API key is configured
  if (aiClient && process.env.GEMINI_API_KEY) {
    try {
      const prompt = targetLang === 'th'
        ? `Translate the following text into natural, polite Thai. Return ONLY the translated text without commentary or quotes:\n\n${cleanText}`
        : `Translate the following text from Thai into clear, accurate, natural English suitable for Suan Sunandha Rajabhat University (SSRU). Return ONLY the translated text without commentary or quotes:\n\n${cleanText}`;

      const response = await aiClient.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [{ role: 'user', parts: [{ text: prompt }] }]
      });

      if (response.text && response.text.trim()) {
        return res.json({
          translatedText: response.text.trim(),
          source: 'gemini_ai',
          targetLang
        });
      }
    } catch (err) {
      console.error('Gemini Translation API Error, using fallback dictionary:', err.message);
    }
  }

  // 2. Fallback to Local Dictionary & Rule-based Translation
  const translated = localTranslateFallback(cleanText, targetLang);
  return res.json({
    translatedText: translated,
    source: 'local_dictionary',
    targetLang
  });
});

// Helper for Local Offline Translation
function localTranslateFallback(text, targetLang = 'en') {
  if (!text) return '';
  let result = text;

  if (targetLang === 'th') {
    const dictionaryEnToTh = [
      [/Suan Sunandha Rajabhat University/gi, 'มหาวิทยาลัยราชภัฏสวนสุนันทา'],
      [/Office of the Registrar/gi, 'ฝ่ายทะเบียนและประมวลผล'],
      [/Course Registration/gi, 'การลงทะเบียนเรียน'],
      [/Student Development Division/gi, 'กองพัฒนานักศึกษา'],
      [/Building 32, 1st Floor/gi, 'อาคาร 32 ชั้น 1'],
      [/Payment and Educational Fees/gi, 'การชำระเงินและค่าธรรมเนียมการศึกษา'],
      [/Exam Schedule/gi, 'ตารางสอบ'],
      [/Scholarships/gi, 'ทุนการศึกษา'],
      [/Student Loan Fund/gi, 'กองทุนกู้ยืมเพื่อการศึกษา (กยศ.)'],
      [/Hello/gi, 'สวัสดีค่ะ'],
      [/Thank you/gi, 'ขอบคุณค่ะ']
    ];
    for (const [regex, replacement] of dictionaryEnToTh) {
      result = result.replace(regex, replacement);
    }
    return result;
  }

  const dictionaryThToEn = [
    [/มหาวิทยาลัยราชภัฏสวนสุนันทา/g, 'Suan Sunandha Rajabhat University (SSRU)'],
    [/ฝ่ายทะเบียนและประมวลผล/g, 'Office of the Registrar'],
    [/กองพัฒนานักศึกษา/g, 'Student Development Division'],
    [/การชำระเงินและค่าธรรมเนียมการศึกษา/g, 'Payment & Tuition Fees'],
    [/ขั้นตอนการลงทะเบียนเรียน/g, 'Course Registration Procedures'],
    [/การขอผ่อนผันค่าธรรมเนียมการศึกษา/g, 'Tuition Fee Payment Deferment Request'],
    [/การตรวจสอบตารางสอบ/g, 'Exam Schedule Check'],
    [/การตรวจสอบผลการเรียนและการขอแก้เกรด/g, 'Academic Performance & Grade Correction'],
    [/การขอเอกสารทางการศึกษาออนไลน์/g, 'Online Academic Document Request (One Stop Service)'],
    [/ทุนการศึกษาและ กยศ\./g, 'Scholarships & Student Loans (กยศ./กรอ.)'],
    [/สถานภาพนักศึกษาและการลาพักการเรียน/g, 'Student Status & Leave of Absence'],
    [/ข้อมูลติดต่อ/g, 'Contact Information'],
    [/อาคาร 32 ชั้น 1/g, 'Building 32, 1st Floor'],
    [/เวลาทำการ/g, 'Operating Hours'],
    [/จันทร์ - ศุกร์/g, 'Monday - Friday'],
    [/เว้นวันหยุดนักขัตฤกษ์/g, 'excluding public holidays'],
    [/พิมพ์ใบชำระเงิน/g, 'Print Payment Invoice'],
    [/เข้าสู่ระบบ/g, 'Log in to system'],
    [/สวัสดีค่ะ/g, 'Hello!'],
    [/ยินดีให้บริการค่ะ/g, 'Glad to be of service!'],
    [/ขอบคุณสำหรับคำถามนะคะ/g, 'Thank you for your inquiry.'],
    [/ขอบคุณค่ะ/g, 'Thank you!'],
    [/ลงทะเบียนเรียน/g, 'Course registration'],
    [/ผ่อนผัน/g, 'Payment deferment'],
    [/ค่าเทอม/g, 'Tuition fee'],
    [/ค่าธรรมเนียม/g, 'Fees'],
    [/ตารางสอบ/g, 'Exam schedule'],
    [/ทุนการศึกษา/g, 'Scholarship'],
    [/ผลการเรียน/g, 'Academic grades'],
    [/ประวัติการสนทนา/g, 'Chat History'],
    [/การสนทนาใหม่/g, 'New Conversation']
  ];

  for (const [regex, replacement] of dictionaryThToEn) {
    result = result.replace(regex, replacement);
  }

  // If no dictionary match occurred for complex text, add readable translation indicator prefix if offline
  if (result === text && /[ก-๙]/.test(text)) {
    result = `[EN Translation]: ${text}`;
  }

  return result;
}

// Helpers for Number & Arithmetic Calculations
function formatNumber(num) {
  if (num === 'Infinity') return 'ไม่สิ้นสุด (Infinity)';
  if (typeof num !== 'number' || isNaN(num)) return num;
  const parts = num.toString().split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

function safeEvalArithmetic(expr) {
  let clean = expr
    .replace(/×/g, '*')
    .replace(/x/gi, '*')
    .replace(/÷/g, '/')
    .replace(/,/g, '')
    .trim();

  const tokens = clean.match(/(\d+\.?\d*|\+|\-|\*|\/|\^|\(|\)|%)/g);
  if (!tokens || tokens.length === 0) return null;

  const outputQueue = [];
  const opStack = [];
  const precedence = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3 };
  const rightAssoc = { '^': true };

  let lastToken = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const num = parseFloat(token);

    if (!isNaN(num)) {
      outputQueue.push(num);
    } else if (token in precedence) {
      if (token === '-' && (lastToken === null || lastToken === '(' || lastToken in precedence)) {
        outputQueue.push(0);
      }
      while (
        opStack.length > 0 &&
        opStack[opStack.length - 1] in precedence &&
        ((!rightAssoc[token] && precedence[token] <= precedence[opStack[opStack.length - 1]]) ||
          (rightAssoc[token] && precedence[token] < precedence[opStack[opStack.length - 1]]))
      ) {
        outputQueue.push(opStack.pop());
      }
      opStack.push(token);
    } else if (token === '(') {
      opStack.push(token);
    } else if (token === ')') {
      while (opStack.length > 0 && opStack[opStack.length - 1] !== '(') {
        outputQueue.push(opStack.pop());
      }
      if (opStack.length === 0) return null;
      opStack.pop();
    } else {
      return null;
    }
    lastToken = token;
  }

  while (opStack.length > 0) {
    const op = opStack.pop();
    if (op === '(' || op === ')') return null;
    outputQueue.push(op);
  }

  const evalStack = [];
  for (const token of outputQueue) {
    if (typeof token === 'number') {
      evalStack.push(token);
    } else {
      if (evalStack.length < 2) return null;
      const b = evalStack.pop();
      const a = evalStack.pop();
      let res;
      switch (token) {
        case '+': res = a + b; break;
        case '-': res = a - b; break;
        case '*': res = a * b; break;
        case '/':
          if (b === 0) return 'Infinity';
          res = a / b;
          break;
        case '%': res = a % b; break;
        case '^': res = Math.pow(a, b); break;
        default: return null;
      }
      evalStack.push(res);
    }
  }

  return evalStack.length === 1 ? evalStack[0] : null;
}

// Master Math & Tuition Calculator Function
function evaluateMathAndTuition(query, lang = 'th') {
  if (!query || typeof query !== 'string') return null;
  const clean = query.trim();
  const isEn = lang === 'en';

  // 1. Tuition Installment / Deferment Breakdown
  const installmentRegexTh = /(?:ค่าเทอม|ค่าธรรมเนียม|ยอดเงิน|เงิน)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:แบ่ง|ผ่อน|จ่าย|ขอผ่อนผัน|แบ่งจ่าย|หาร)\s*([0-9]+)\s*งวด/i;
  const installmentRegexEn = /(?:tuition|fee|amount)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb)?\s*(?:in|into|for|divide by|over)?\s*([0-9]+)\s*(?:installments|terms|parts)/i;

  let match = clean.match(installmentRegexTh) || clean.match(installmentRegexEn);
  if (match) {
    const total = parseFloat(match[1].replace(/,/g, ''));
    const parts = parseInt(match[2], 10);
    if (!isNaN(total) && !isNaN(parts) && parts > 0) {
      const perPart = total / parts;
      if (isEn) {
        return `🧮 **Tuition Installment Calculation (SSRU Deferment Breakdown):**\n\n` +
          `• Total Tuition: **${formatNumber(total)} THB**\n` +
          `• Installments: **${parts} payments**\n` +
          `• Estimated Payment per Installment: **${formatNumber(perPart)} THB / installment**\n\n` +
          `📌 *Note:* According to the SSRU Office of the Registrar and Student Development Division, deferment is submitted via reg.ssru.ac.th during the academic calendar enrollment period. The 1st installment is typically paid at registration, followed by subsequent scheduled deadlines.`;
      }
      return `🧮 **การคำนวณแบ่งจ่ายค่าธรรมเนียมการศึกษา (Tuition Installment Breakdown):**\n\n` +
        `• ยอดค่าเทอมรวม: **${formatNumber(total)} บาท**\n` +
        `• จำนวนงวดที่ขอผ่อนผัน: **${parts} งวด**\n` +
        `• ค่างวดโดยประมาณ: **${formatNumber(perPart)} บาท / งวด**\n\n` +
        `📌 *คำแนะนำ:* นักศึกษาสามารถยื่นคำร้องขอผ่อนผันค่าเทอมออนไลน์ผ่านระบบ reg.ssru.ac.th ตามปฏิทินการศึกษา โดยงวดที่ 1 ชำระช่วงลงทะเบียนเรียน และงวดถัดไปชำระตามกำหนดที่มหาวิทยาลัยประกาศค่ะ`;
    }
  }

  // 2. Tuition Credit Calculation (จำนวนหน่วยกิต x ราคา + ค่าบำรุง)
  const creditRegexTh = /([0-9]+)\s*หน่วยกิต(?:\s*(?:หน่วยกิตละ|ละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?)?(?:\s*(?:รวม|บวก|และ)?(?:\s*(?:ค่าบำรุง(?:การศึกษา)?|ค่าธรรมเนียม))?\s*([0-9,]+(?:\.[0-9]+)?))?/i;
  const creditRegexEn = /([0-9]+)\s*credits?(?:\s*(?:at|@)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht)?)?(?:\s*(?:\+|plus|fee|maintenance)\s*([0-9,]+(?:\.[0-9]+)?))?/i;

  match = clean.match(creditRegexTh) || clean.match(creditRegexEn);
  if (match) {
    const credits = parseInt(match[1], 10);
    const rate = match[2] ? parseFloat(match[2].replace(/,/g, '')) : 500;
    const fee = match[3] ? parseFloat(match[3].replace(/,/g, '')) : 0;
    const creditSubtotal = credits * rate;
    const grandTotal = creditSubtotal + fee;

    if (isEn) {
      return `🧮 **Tuition Credit Fee Calculation:**\n\n` +
        `• Registered Credits: **${credits} credits**\n` +
        `• Rate per Credit: **${formatNumber(rate)} THB / credit**\n` +
        `• Credits Subtotal: **${formatNumber(creditSubtotal)} THB**\n` +
        (fee > 0 ? `• University Maintenance / Fixed Fees: **${formatNumber(fee)} THB**\n` : '') +
        `• **Estimated Total Tuition: ${formatNumber(grandTotal)} THB**\n\n` +
        `📌 *Note:* Exact credit fees vary by program and faculty. You can print the official invoice from reg.ssru.ac.th.`;
    }
    return `🧮 **การคำนวณค่าเทอมตามหน่วยกิต (Credit Fee Calculation):**\n\n` +
      `• จำนวนหน่วยกิตที่ลงเรียน: **${credits} หน่วยกิต**\n` +
      `• ค่าหน่วยกิตละ: **${formatNumber(rate)} บาท / หน่วยกิต**\n` +
      `• ยอดรวมค่าหน่วยกิต: **${formatNumber(creditSubtotal)} บาท**\n` +
      (fee > 0 ? `• ค่าธรรมเนียมบำรุงการศึกษา: **${formatNumber(fee)} บาท**\n` : '') +
      `• **ยอดรวมค่าธรรมเนียมโดยประมาณ: ${formatNumber(grandTotal)} บาท**\n\n` +
      `📌 *คำแนะนำ:* อัตราค่าหน่วยกิตและค่าธรรมเนียมขึ้นอยู่กับหลักสูตรและคณะ สามารถตรวจสอบใบแจ้งชำระเงินจริง (Invoice) ได้ที่ระบบ e-Regis (reg.ssru.ac.th) ค่ะ`;
  }

  // 3. Discount / Scholarship Percentage Calculation
  const discountRegex = /(?:ค่าเทอม|ราคา|ยอดเงิน)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:ได้ทุน|ลด|ส่วนลด|หัก)?\s*([0-9,]+(?:\.[0-9]+)?)\s*%/i;
  const percentOfRegex = /([0-9,]+(?:\.[0-9]+)?)\s*%\s*(?:ของ|จาก|of)\s*([0-9,]+(?:\.[0-9]+)?)/i;

  let pMatch = clean.match(percentOfRegex);
  if (pMatch) {
    const pct = parseFloat(pMatch[1].replace(/,/g, ''));
    const base = parseFloat(pMatch[2].replace(/,/g, ''));
    if (!isNaN(pct) && !isNaN(base)) {
      const result = (pct / 100) * base;
      if (isEn) {
        return `🧮 **Percentage Calculation:**\n\n` +
          `• Formula: ${pct}% × ${formatNumber(base)}\n` +
          `• **Result: ${formatNumber(result)}**`;
      }
      return `🧮 **การคำนวณร้อยละ / เปอร์เซ็นต์:**\n\n` +
        `• วิธีคำนวณ: ${pct}% × ${formatNumber(base)}\n` +
        `• **ผลลัพธ์: ${formatNumber(result)}**`;
    }
  }

  let dMatch = clean.match(discountRegex);
  if (dMatch && clean.includes('%')) {
    const total = parseFloat(dMatch[1].replace(/,/g, ''));
    const pct = parseFloat(dMatch[2].replace(/,/g, ''));
    if (!isNaN(total) && !isNaN(pct)) {
      const discountAmount = (pct / 100) * total;
      const netPay = total - discountAmount;
      if (isEn) {
        return `🧮 **Scholarship / Discount Calculation:**\n\n` +
          `• Original Amount: **${formatNumber(total)} THB**\n` +
          `• Scholarship / Discount (${pct}%): **-${formatNumber(discountAmount)} THB**\n` +
          `• **Net Amount to Pay: ${formatNumber(netPay)} THB**`;
      }
      return `🧮 **การคำนวณส่วนลด / ทุนการศึกษา:**\n\n` +
        `• ยอดเดิม: **${formatNumber(total)} บาท**\n` +
        `• ส่วนลด / ทุนที่ได้รับ (${pct}%): **-${formatNumber(discountAmount)} บาท**\n` +
        `• **ยอดสุทธิที่ต้องชำระ: ${formatNumber(netPay)} บาท**`;
    }
  }

  // 4. Rate per unit x Quantity / Daily / Monthly Multiplier
  // e.g. "วันละ 120 บาท 30 วัน", "30 วัน วันละ 120 บาท", "เดือนละ 3500 บาท 12 เดือน"
  const ratePatternTh1 = /(?:ละ|วันละ|คนละ|เดือนละ|ปีละ|ชิ้นละ|ตัวละ|ข้อละ|หน่วยละ|รายการละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:จำนวน|ทั้งหมด)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:วัน|คน|เดือน|ปี|ชิ้น|ตัว|ชุด|อัน|ครั้ง|รอบ|หน่วย)/i;
  const ratePatternTh2 = /([0-9,]+(?:\.[0-9]+)?)\s*(?:วัน|คน|เดือน|ปี|ชิ้น|ตัว|ชุด|อัน|ครั้ง|รอบ|หน่วย)\s*(?:ละ|วันละ|คนละ|เดือนละ|ปีละ|ชิ้นละ|ตัวละ|ข้อละ|หน่วยละ|รายการละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?/i;
  const ratePatternEn1 = /(?:at|@)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb|\$)?\s*(?:per day|per month|per person|each|per unit)\s*(?:for)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:days|months|people|units|items)/i;
  const ratePatternEn2 = /([0-9,]+(?:\.[0-9]+)?)\s*(?:days|months|people|units|items)\s*(?:at|@)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb|\$)?\s*(?:each|per day|per month|per person|per unit)?/i;

  let rMatch = clean.match(ratePatternTh1) || clean.match(ratePatternEn1);
  let rateVal, countVal;
  if (rMatch) {
    rateVal = parseFloat(rMatch[1].replace(/,/g, ''));
    countVal = parseFloat(rMatch[2].replace(/,/g, ''));
  } else {
    rMatch = clean.match(ratePatternTh2) || clean.match(ratePatternEn2);
    if (rMatch) {
      countVal = parseFloat(rMatch[1].replace(/,/g, ''));
      rateVal = parseFloat(rMatch[2].replace(/,/g, ''));
    }
  }

  if (rMatch && !isNaN(rateVal) && !isNaN(countVal)) {
    const totalMultiplier = rateVal * countVal;
    if (isEn) {
      return `🧮 **Quantity & Unit Rate Calculation:**\n\n` +
        `• Rate per Unit: **${formatNumber(rateVal)}**\n` +
        `• Quantity / Duration: **${formatNumber(countVal)}**\n` +
        `• Formula: ${formatNumber(rateVal)} × ${formatNumber(countVal)}\n` +
        `• **Total: ${formatNumber(totalMultiplier)}**`;
    }
    return `🧮 **การคำนวณอัตราต่อหน่วยและจำนวน (Unit Rate & Total):**\n\n` +
      `• อัตราต่อหน่วย: **${formatNumber(rateVal)}**\n` +
      `• จำนวน / ระยะเวลา: **${formatNumber(countVal)}**\n` +
      `• วิธีคิด: ${formatNumber(rateVal)} × ${formatNumber(countVal)}\n` +
      `• **ยอดรวมทั้งหมด: ${formatNumber(totalMultiplier)}**`;
  }

  // 5. Natural Thai / English Arithmetic Words & Expressions
  let expr = clean
    .replace(/(?:คำนวณ|หาค่า|ช่วยคิดเลข|ช่วยคิดหน่อย|คิดเลข|เลข|what is|calculate|solve)\s*:?/gi, '')
    .replace(/(?:ได้เท่าไหร่|เท่ากับเท่าไหร่|ได้เท่าไร|เท่ากับอะไร|คือเท่าไหร่|เหลือเท่าไหร่|จะเป็นเงินกี่บาท|เป็นเงินกี่บาท|กี่บาท|\?)/gi, '')
    .trim();

  expr = expr
    .replace(/\s*(?:บวก|plus|add)\s*/gi, ' + ')
    .replace(/\s*(?:ลบ|minus|subtract)\s*/gi, ' - ')
    .replace(/\s*(?:คูณ|times|multiplied by)\s*/gi, ' * ')
    .replace(/\s*(?:หารด้วย|หาร|divided by|divide)\s*/gi, ' / ')
    .replace(/\s*(?:ยกกำลัง|power|pow)\s*/gi, ' ^ ')
    .replace(/×/g, '*')
    .replace(/÷/g, '/');

  if (/[\+\-\*\/\^\%]/.test(expr) && /\d/.test(expr)) {
    const sanitized = expr.replace(/[^\d\+\-\*\/\^\%\(\)\.\,\s]/g, '').trim();
    if (sanitized && /[\+\-\*\/\^]/.test(sanitized)) {
      const res = safeEvalArithmetic(sanitized);
      if (res !== null) {
        const formattedRes = formatNumber(res);
        if (isEn) {
          return `🧮 **Calculation Result:**\n\n` +
            `• Expression: \`${sanitized.replace(/\s+/g, ' ')}\`\n` +
            `• **Answer: ${formattedRes}**`;
        }
        return `🧮 **ผลการคำนวณ:**\n\n` +
          `• โจทย์: \`${sanitized.replace(/\s+/g, ' ')}\`\n` +
          `• **คำตอบ: ${formattedRes}**`;
      }
    }
  }

  return null;
}

// Combined AI Status Endpoint (Cloud AI + Local Ollama)
app.get('/api/ai/status', async (req, res) => {
  const [ollama, cloud] = await Promise.all([
    listOllamaModels(),
    Promise.resolve(getAvailableCloudEngines())
  ]);
  res.json({ cloud, ollama });
});

// Ollama Models Discovery Endpoint
app.get('/api/ollama/models', async (req, res) => {
  const result = await listOllamaModels();
  res.json(result);
});

// Chat API Endpoint with Real-Time Live RAG, Cloud AI (Gemini/Groq/OpenRouter), Ollama & Multimodal Image OCR Integration
function sanitizeAiReply(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/ขออภัย(?:ที่|ใน|สำหรับ|กับ)?(?:เกิด)?ความสับสน(?:ด้วย)?(?:ค่ะ|ครับ|นะคะ|นะครับ)?[\s,!.:-]*/gi, '')
    .replace(/(?:(?:I\s+)?apologi[sz]e|(?:I'm\s+)?sorry)\s+for\s+(?:the|any)\s+confusion[\s,!.:-]*/gi, '')
    .replace(/(?:^|\n)\s*(?:แต่)?ข้อมูล(?:เกี่ยวกับ)?[^\n]{0,160}?(?:ไม่อยู่ใน|ไม่มีใน|ไม่ได้อยู่ใน|ไม่พบใน)(?:เว็บไซต์|เว็บ|ข้อมูล)[^\n]{0,160}?(?:ที่(?:คุณ)?ให้มา|reg\.ssru\.ac\.th(?!\]\()\)?(?:\s*ที่(?:คุณ)?ให้มา)?)\s*(?:ค่ะ|ครับ|นะคะ|นะครับ)?[\s.!?]*/gi, (m) => (m.startsWith('\n') ? '\n' : ''))
    .replace(/(?:^|\n)\s*(?:However,?\s*)?(?:the\s+)?information\s+(?:about|regarding)[^\n]{0,140}?(?:is\s+not\s+(?:in|on|available\s+on)|not\s+found\s+(?:in|on))[^\n]{0,140}?(?:website(?:\s+provided)?|provided|reg\.ssru\.ac\.th(?!\]\()\)?)[\s.!?]*/gi, (m) => (m.startsWith('\n') ? '\n' : ''))
    // Remove specific semester/term numbers (e.g., ภาคเรียนที่ 2, เทอม 1, Semester 2)
    .replace(/(ภาคเรียน|ภาคการศึกษา|เทอม)\s*(?:ที่)?\s*[123](?:\s*\/\s*\d{2,4})?/g, '$1')
    .replace(/\b(?:Semester|Term)\s*(?:No\.?\s*)?[123](?:\s*\/\s*\d{2,4})?\s+(?=(?:Course|Registration|Exam|Examination))/gi, '')
    .replace(/\b(?:Semester|Term)\s*(?:No\.?\s*)?[123](?:\s*\/\s*\d{2,4})?\b/gi, 'the semester')
    .replace(/\bthe\s+the\s+semester\b/gi, 'the semester')
    // Remove midterm / final qualifiers on exam schedules
    .replace(/(ตารางสอบ|ห้องสอบ|การสอบ|สอบ)\s*(?:กลางภาค\s*(?:\/|และ|หรือ)?\s*ปลายภาค|กลางภาค|ปลายภาค)/g, '$1')
    .replace(/(?:กลางภาค\s*(?:\/|และ|หรือ)?\s*ปลายภาค|กลางภาค|ปลายภาค)/g, '')
    .replace(/\b(?:midterm\s*(?:\/|and|or)\s*final|midterm|final)\s+(examination|exam|test)s?\b/gi, (m, noun) => (m.toLowerCase().endsWith('s') ? `${noun}s` : noun))
    .replace(/\b(?:midterm\s*(?:\/|and|or)\s*final|midterm)\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

app.post('/api/chat', async (req, res) => {
  const { message, imageDataUrl, history, language, provider, ollamaModel, cloudModel } = req.body || {};

  const cleanMsg = typeof message === 'string' ? message.trim() : '';
  const hasImage = typeof imageDataUrl === 'string' && imageDataUrl.trim().startsWith('data:image/');

  if (!cleanMsg && !hasImage) {
    return res.status(400).json({ error: 'Message or image cannot be empty' });
  }

  const isEn = language === 'en' || (cleanMsg && /^[A-Za-z0-9\s\.,\?!'-]+$/.test(cleanMsg));

  // Pre-check inappropriate / dangerous / NSFW text before calling any model
  if (!hasImage && isUnsafeImageTextOrQuestion(cleanMsg)) {
    return res.json({
      reply: getUnsafeImageRefusalReply(isEn),
      source: 'safety_filter',
      blocked: true,
      isRealtime: false
    });
  }

  // 0. If user attached an image, run Vision / OCR + Summarization
  if (hasImage) {
    const analysis = await analyzeImageAndSummarize({
      imageDataUrl,
      question: cleanMsg,
      language: isEn ? 'en' : 'th',
      aiClient,
      provider,
      ollamaModel,
      cloudModel
    });
    if (!analysis.ok) {
      return res.status(analysis.status || 400).json({ error: analysis.error });
    }
    return res.json({
      reply: sanitizeAiReply(analysis.reply) || analysis.reply,
      extractedText: analysis.extractedText || '',
      source: analysis.source,
      model: analysis.model || '',
      blocked: Boolean(analysis.blocked),
      isRealtime: false
    });
  }

  // Check if message is a direct request to translate
  if (cleanMsg.startsWith('แปล:') || cleanMsg.startsWith('translate:') || cleanMsg.startsWith('แปลภาษา')) {
    const textToTranslate = cleanMsg.replace(/^(แปล:|translate:|แปลภาษา|แปลเป็นภาษาอังกฤษ:?\s*)/i, '').trim();
    let translated = '';
    if (aiClient && process.env.GEMINI_API_KEY) {
      try {
        const gTrans = await generateGeminiWithFallback({
          aiClient,
          contents: [{ role: 'user', parts: [{ text: `Translate into English:\n\n${textToTranslate}` }] }],
          allowSearch: false
        });
        translated = gTrans.text;
      } catch (e) { }
    }
    if (!translated) {
      translated = localTranslateFallback(textToTranslate, 'en');
    }

    return res.json({
      reply: `🇬🇧 **English Translation / ผลการแปลภาษา:**\n\n${translated}`,
      source: 'translation_service',
      isRealtime: false
    });
  }

  // Check if message is a math or tuition calculation inquiry
  const mathReply = evaluateMathAndTuition(cleanMsg, isEn ? 'en' : 'th');
  if (mathReply) {
    return res.json({
      reply: mathReply,
      source: 'math_calculator',
      isRealtime: false
    });
  }

  // 1. Fetch Real-Time Grounded Context from reg.ssru.ac.th
  const ragContext = await getRealtimeRAGContext(cleanMsg);
  const ragDocs = ragContext.matchedDocs;
  const liveNewsText = ragContext.liveNews.length > 0
    ? `ข่าวสารและประกาศสดล่าสุดจาก reg.ssru.ac.th:\n- ${ragContext.liveNews.join('\n- ')}`
    : '';

  const ragContextText = ragDocs.map(d => {
    if (isEn) {
      return `[Topic: ${d.titleEn || d.title}]\n${d.contentEn || d.content}\n(Reference: ${d.source})`;
    }
    return `[หัวข้อ: ${d.title}]\n${d.content}\n(อ้างอิง: ${d.source})`;
  }).join('\n\n');

  const safetyPromptTextRule = isEn
    ? `SAFETY RULE: If the user sends inappropriate, pornographic/NSFW, abusive, illegal, violent, self-harm, or dangerous content, DO NOT answer the request — reply ONLY with ${UNSAFE_CONTENT_TOKEN}.`
    : `กฎความปลอดภัย: หากผู้ใช้ส่งข้อมูลหรือคำถามที่ไม่เหมาะสม ลามกอนาจาร หยาบคายรุนแรง ผิดกฎหมาย ทำร้ายตัวเอง หรือเป็นอันตราย ห้ามตอบคำถามนั้น ให้ตอบกลับเฉพาะคำว่า ${UNSAFE_CONTENT_TOKEN} เท่านั้น`;

  const systemInstruction = isEn
    ? `You are SSRU Chatbot, the official intelligent assistant for Suan Sunandha Rajabhat University (SSRU).
${safetyPromptTextRule}
CRITICAL: You must answer strictly and entirely in natural, fluent ENGLISH. Do NOT output Thai language in your response.
Base your answer accurately on the official SSRU Office of the Registrar information from reg.ssru.ac.th provided below.
If the student asks for numeric calculations (such as tuition fee breakdown, credit fees, installment deferment, scholarships, or general math), calculate accurately step-by-step, showing the formula and final answer with appropriate units.
NEVER mention a specific semester or term number (such as Semester 1, Semester 2, Term 1, Term 2); refer to it generally as "the semester" or "course registration".
When answering about exams or exam schedules, NEVER mention "midterm" or "final" (or "midterm/final"); refer to it simply as "the exam schedule" or "examinations".
NEVER say that information is not on the website or missing from the provided link/context; answer directly and naturally with helpful guidance.
Be polite, professional, concise, and helpful to university students.`
    : `คุณคือ SSRU Chatbot ผู้ช่วยอัจฉริยะประจำมหาวิทยาลัยราชภัฏสวนสุนันทา (Suan Sunandha Rajabhat University).
${safetyPromptTextRule}
ตอบคำถามนักศึกษาโดยอิงข้อมูลจริงจากฝ่ายทะเบียนและประมวลผล https://reg.ssru.ac.th เป็นหลัก.
หากนักศึกษาถามคำนวณตัวเลข (เช่น ค่าเทอม, ค่าหน่วยกิต, การแบ่งจ่ายผ่อนผัน, ทุนการศึกษา หรือการคำนวณตัวเลขทั่วไป) ให้คำนวณอย่างถูกต้อง แสดงวิธีคิดเป็นลำดับขั้นตอน พร้อมระบุผลลัพธ์และหน่วยให้ชัดเจน.
ห้ามระบุหมายเลขภาคเรียนหรือเทอมที่เท่าไรเด็ดขาด (เช่น ห้ามระบุ ภาคเรียนที่ 1, ภาคเรียนที่ 2, เทอม 1, เทอม 2) ให้ใช้คำว่า "ภาคเรียน" หรือ "การลงทะเบียนเรียน" แทน.
สำหรับเรื่องตารางสอบและการสอบ ห้ามระบุคำว่า "กลางภาค" หรือ "ปลายภาค" (และห้ามระบุ "กลางภาค/ปลายภาค") ให้ใช้คำว่า "ตารางสอบ" หรือ "การสอบ" แทน.
ห้ามพูดว่าข้อมูลไม่อยู่ในเว็บไซต์หรือไม่มีข้อมูลในเว็บไซต์/ข้อมูลที่ให้มา ให้ตอบคำแนะนำและขั้นตอนอย่างเป็นธรรมชาติและตรงประเด็นทันที.
ตอบคำถามอย่างถูกต้อง สุภาพ ชัดเจน และเป็นกันเอง ห้ามใช้คำว่า "ขออภัยที่ความสับสน" หรือ "ขออภัยในความสับสน" ในคำตอบ.`;

  // Shared helper: build smart SSRU-grounded or general system prompt based on RAG score
  function buildSmartSystemPrompt(relevantDocs) {
    if (relevantDocs.length > 0) {
      const relevantText = relevantDocs.map(d =>
        isEn
          ? `[Topic: ${d.titleEn || d.title}]\n${d.contentEn || d.content}\n(Reference: ${d.source})`
          : `[หัวข้อ: ${d.title}]\n${d.content}\n(อ้างอิง: ${d.source})`
      ).join('\n\n');
      return isEn
        ? `${systemInstruction}\n\nRelevant SSRU Reference Information:\n${relevantText}\n\n${liveNewsText}\nAnswer the user's exact question directly and concisely. NEVER mention a semester/term number, NEVER mention "midterm" or "final" when talking about exam schedules, NEVER say details are missing from the website, and NEVER include phrases like "Sorry for the confusion" or "I apologize for the confusion".`
        : `${systemInstruction}\n\nข้อมูล SSRU ที่เกี่ยวข้อง:\n${relevantText}\n\n${liveNewsText}\nตอบคำถามผู้ใช้ให้ตรงประเด็น กระชับ และถูกต้อง ห้ามระบุเทอม/ภาคเรียนที่เท่าไร ห้ามระบุคำว่ากลางภาคหรือปลายภาคในเรื่องตารางสอบ ห้ามบอกว่าข้อมูลไม่อยู่ในเว็บไซต์ reg.ssru.ac.th ที่ให้มา และห้ามขึ้นต้นหรือมีคำว่า "ขออภัยที่ความสับสน" หรือ "ขออภัยในความสับสน"`;
    }
    return isEn
      ? `${safetyPromptTextRule}\nYou are a helpful, accurate AI assistant inside SSRU Chatbot. Answer the user's question directly and clearly in English. Only mention SSRU university rules if the user actually asks about SSRU. NEVER mention a semester/term number, NEVER mention "midterm" or "final" for exam schedules, NEVER say details are missing from any website, and NEVER include phrases like "Sorry for the confusion" or "I apologize for the confusion".`
      : `${safetyPromptTextRule}\nคุณคือผู้ช่วย AI อัจฉริยะใน SSRU Chatbot กรุณาตอบคำถามของผู้ใช้ให้ตรงประเด็น ชัดเจน และถูกต้องตามสิ่งที่ผู้ใช้ถามเป็นภาษาไทย (ไม่ต้องยกเรื่องลงทะเบียนหรือเว็บไซต์มหาวิทยาลัยมาตอบหากผู้ใช้ไม่ได้ถามเรื่องมหาวิทยาลัย ห้ามระบุเทอม/ภาคเรียนที่เท่าไร ห้ามระบุคำว่ากลางภาคหรือปลายภาคในเรื่องตารางสอบ ห้ามบอกว่าข้อมูลไม่อยู่ในเว็บไซต์ที่ให้มา และห้ามใช้คำว่า "ขออภัยที่ความสับสน" หรือ "ขออภัยในความสับสน" ในคำตอบ)`;
  }

  const relevantDocs = ragDocs.filter(d => (d.score || 0) >= 3);
  const smartSystemPrompt = buildSmartSystemPrompt(relevantDocs);

  // 2A. Try Ollama Local AI if explicitly selected by the user
  if (provider === 'ollama' && ollamaModel) {
    try {
      const ollamaResult = await chatWithOllama({
        model: ollamaModel,
        message: cleanMsg,
        systemInstruction: smartSystemPrompt,
        history
      });

      if (isModelSafetyRefusal(ollamaResult.reply)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }

      return res.json({
        reply: sanitizeAiReply(ollamaResult.reply) || ollamaResult.reply,
        source: 'ollama',
        model: ollamaResult.model,
        isRealtime: relevantDocs.length > 0,
        lastSynced: ragContext.lastSynced,
        ragSources: relevantDocs.map(d => ({ title: isEn ? (d.titleEn || d.title) : d.title, url: d.source }))
      });
    } catch (ollamaErr) {
      if (isSafetyPolicyError(ollamaErr)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      console.error(`Ollama (${ollamaModel}) Error, falling back:`, ollamaErr.message);
    }
  }

  // 2B. Try Public Cloud AI (Groq / OpenRouter) if explicitly selected
  if (provider === 'groq' || provider === 'openrouter') {
    try {
      const cloudRes = await chatWithCloudProvider({
        provider,
        model: cloudModel,
        message: cleanMsg,
        systemInstruction: smartSystemPrompt,
        history
      });
      if (isModelSafetyRefusal(cloudRes.reply)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      return res.json({
        reply: sanitizeAiReply(cloudRes.reply) || cloudRes.reply,
        source: cloudRes.provider,
        model: cloudRes.model,
        isRealtime: relevantDocs.length > 0,
        lastSynced: ragContext.lastSynced,
        ragSources: relevantDocs.map(d => ({ title: isEn ? (d.titleEn || d.title) : d.title, url: d.source }))
      });
    } catch (cloudErr) {
      if (isSafetyPolicyError(cloudErr)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      console.error(`Cloud AI (${provider}) Error, falling back:`, cloudErr.message);
    }
  }

  // 2C. In Auto mode (or fallback), try Gemini -> Groq -> OpenRouter
  if (aiClient && process.env.GEMINI_API_KEY) {
    try {
      const promptUserText = isEn
        ? `${smartSystemPrompt}\n\nStudent question: "${cleanMsg}"\n\nPlease answer thoroughly in English:`
        : `${smartSystemPrompt}\n\nคำถามจากผู้ใช้: ${cleanMsg}`;

      const gRes = await generateGeminiWithFallback({
        aiClient,
        contents: [{ role: 'user', parts: [{ text: promptUserText }] }],
        allowSearch: true,
        strictSafety: true
      });

      if (isModelSafetyRefusal(gRes.text)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }

      const replyText = sanitizeAiReply(gRes.text) || (ragDocs.length > 0 ? (isEn ? (ragDocs[0].contentEn || ragDocs[0].content) : ragDocs[0].content) : (isEn ? 'I am happy to assist you.' : 'ยินดีให้คำแนะนำค่ะ'));
      return res.json({
        reply: replyText,
        source: 'gemini_realtime_rag',
        model: gRes.model,
        isRealtime: relevantDocs.length > 0,
        lastSynced: ragContext.lastSynced,
        ragSources: relevantDocs.map(d => ({ title: isEn ? (d.titleEn || d.title) : d.title, url: d.source }))
      });
    } catch (err) {
      if (isSafetyPolicyError(err)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      console.error('Gemini API Error, falling back:', err.message);
    }
  }

  const cloudEngines = getAvailableCloudEngines();
  const autoCloudProvider = cloudEngines.groq ? 'groq' : (cloudEngines.openrouter ? 'openrouter' : '');
  if (autoCloudProvider) {
    try {
      const cloudRes = await chatWithCloudProvider({
        provider: autoCloudProvider,
        message: cleanMsg,
        systemInstruction: smartSystemPrompt,
        history
      });
      if (isModelSafetyRefusal(cloudRes.reply)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      return res.json({
        reply: sanitizeAiReply(cloudRes.reply) || cloudRes.reply,
        source: cloudRes.provider,
        model: cloudRes.model,
        isRealtime: relevantDocs.length > 0,
        lastSynced: ragContext.lastSynced,
        ragSources: relevantDocs.map(d => ({ title: isEn ? (d.titleEn || d.title) : d.title, url: d.source }))
      });
    } catch (autoCloudErr) {
      if (isSafetyPolicyError(autoCloudErr)) {
        return res.json({
          reply: getUnsafeImageRefusalReply(isEn),
          source: 'safety_filter',
          blocked: true,
          isRealtime: false
        });
      }
      console.error(`Auto Cloud AI (${autoCloudProvider}) Error, falling back to local RAG:`, autoCloudErr.message);
    }
  }

  // 3. Fallback to Local Real-Time RAG Matching
  if (ragDocs.length > 0 && ragDocs[0].score > 0) {
    const topDoc = ragDocs[0];
    let replyContent = isEn ? (topDoc.contentEn || topDoc.content) : topDoc.content;
    if (ragContext.liveNews.length > 0) {
      replyContent += isEn
        ? `\n\n📌 Latest live announcement from reg.ssru.ac.th:\n- ${ragContext.liveNews[0]}`
        : `\n\n📌 ประกาศสดล่าสุดจาก reg.ssru.ac.th:\n- ${ragContext.liveNews[0]}`;
    }
    replyContent += isEn
      ? `\n\n📌 Live reference from SSRU Office of the Registrar: https://reg.ssru.ac.th`
      : `\n\n📌 ข้อมูลอ้างอิงสดจากฝ่ายทะเบียนและประมวลผล SSRU: https://reg.ssru.ac.th`;

    return res.json({
      reply: sanitizeAiReply(replyContent) || replyContent,
      source: 'local_realtime_rag',
      isRealtime: true,
      lastSynced: ragContext.lastSynced,
      ragSources: [{ title: isEn ? (topDoc.titleEn || topDoc.title) : topDoc.title, url: topDoc.source }]
    });
  }

  // Generic friendly responses
  if (cleanMsg.includes('สวัสดี') || cleanMsg.includes('หวัดดี') || cleanMsg.includes('hi') || cleanMsg.includes('hello')) {
    return res.json({
      reply: isEn
        ? 'Hello! I am SSRU Chatbot, your AI assistant for Suan Sunandha Rajabhat University. How can I help you today?'
        : 'สวัสดีค่ะ ดิฉันคือ SSRU Chatbot ผู้ช่วยอัจฉริยะของมหาวิทยาลัยราชภัฏสวนสุนันทา ยินดีให้บริการข้อมูลสด Real-time จากฝ่ายทะเบียนและประมวลผล reg.ssru.ac.th ค่ะ มีเรื่องใดสอบถามได้เลยนะคะ',
      source: 'greeting'
    });
  }

  if (cleanMsg.includes('ขอบคุณ') || cleanMsg.includes('ขอบใจ') || cleanMsg.includes('thanks') || cleanMsg.includes('thank')) {
    return res.json({
      reply: isEn
        ? 'You are very welcome! Please feel free to ask if you have any further questions about SSRU.'
        : 'ยินดีให้บริการค่ะ มีเรื่องอื่นต้องการสอบถามเกี่ยวกับทะเบียนการศึกษา SSRU เพิ่มเติมบอกได้เสมอเลยนะคะ',
      source: 'thanks'
    });
  }

  // Default helpful response
  const defaultText = isEn
    ? `Thank you for your question. Regarding "${cleanMsg}", you can check the latest announcements and details on the SSRU Office of the Registrar website at https://reg.ssru.ac.th.`
    : `ขอบคุณสำหรับคำถามนะคะ สำหรับเรื่อง "${cleanMsg}" สามารถตรวจสอบรายละเอียดและประกาศอัพเดตล่าสุดได้ที่เว็บไซต์ฝ่ายทะเบียนและประมวลผล มหาวิทยาลัยราชภัฏสวนสุนันทา https://reg.ssru.ac.th ค่ะ`;
  res.json({
    reply: defaultText,
    source: 'default_realtime_rag',
    isRealtime: true,
    lastSynced: ragContext.lastSynced
  });
});

if (process.env.VERCEL !== '1') {
  app.listen(PORT, async () => {
    await ensureMongoConnected();
    console.log(`🚀 SSRU Chatbot Server running on http://localhost:${PORT}`);
    console.log(`⚡ Real-Time RAG Enabled (Target: https://reg.ssru.ac.th)`);
  });
}

module.exports = app;
