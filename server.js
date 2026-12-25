'use strict';
/*
 * 타워 디펜스 시뮬레이터: 택티컬 웨이브 3D - 배포용 서버
 *  - 정적 파일(public/) 제공
 *  - /api/auth/*  : 회원가입 / 로그인 / 게스트 / 로그아웃
 *  - /api/ranking : 시즌 랭킹 저장·조회
 *
 * 세션 정책: 세션은 서버 메모리에만 보관되고, 클라이언트는 페이지를 불러올 때마다
 * /api/auth/logout 을 호출하므로 새로고침하면 항상 로그인 화면이 다시 표시됩니다.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const RANKINGS_FILE = path.join(DATA_DIR, 'rankings.json');
const MAX_BODY = 64 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

const _saveTimers = {};
function saveJsonSoon(file, obj) {
  clearTimeout(_saveTimers[file]);
  _saveTimers[file] = setTimeout(() => {
    try { fs.writeFileSync(file, JSON.stringify(obj)); } catch (e) { console.error('[save]', file, e.message); }
  }, 300);
}

// ---------------- 계정 저장소 ----------------
const users = loadJson(USERS_FILE, {}); // key: 소문자 사용자명

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// ---------------- 세션(메모리 전용) ----------------
const sessions = new Map();
const SESSION_TTL = 12 * 60 * 60 * 1000;

function createSession(session) {
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { ...session, createdAt: Date.now() });
  return sid;
}

function getSession(req) {
  const sid = parseCookies(req.headers.cookie || '').tds_sid;
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL) { sessions.delete(sid); return null; }
  return { sid, ...s };
}

function parseCookies(header) {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function publicSession(s) {
  return {
    userId: s.userId,
    username: s.username || null,
    displayName: s.displayName,
    isGuest: !!s.isGuest,
  };
}

function cookieHeader(value, clear = false) {
  // Max-Age 를 지정하지 않는 세션 쿠키입니다.
  return `tds_sid=${value}; Path=/; HttpOnly; SameSite=Lax` + (clear ? '; Max-Age=0' : '');
}

// ---------------- 랭킹 저장소 ----------------
const rankings = loadJson(RANKINGS_FILE, {}); // season -> { playerId: record }

function computeScore(r) {
  return r.wins * 1000 + r.bestWave * 25 + r.kills * 2 + r.battlePassXp;
}

function topRankings(season, limit = 50) {
  const bucket = rankings[season] || {};
  return Object.values(bucket)
    .map(r => ({ ...r, score: computeScore(r) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function toInt(v, max) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
}

// ---------------- HTTP 유틸 ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 Not Found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------------- API 핸들러 ----------------
async function handleAuth(req, res, action) {
  if (action === 'me') {
    // 새로고침 시 로그인 화면을 다시 보여주는 정책: 이전 세션은 재사용하지 않습니다.
    const s = getSession(req);
    return sendJson(res, 200, { authenticated: false, session: s ? publicSession(s) : null });
  }
  if (action === 'logout') {
    const s = getSession(req);
    if (s) sessions.delete(s.sid);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', true) });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: '허용되지 않은 요청입니다.' });

  let body;
  try { body = await readBody(req); } catch { return sendJson(res, 400, { error: '잘못된 요청입니다.' }); }

  if (action === 'guest') {
    const userId = 'guest_' + crypto.randomBytes(8).toString('hex');
    const session = { userId, username: null, displayName: '게스트', isGuest: true };
    const sid = createSession(session);
    return sendJson(res, 200, { session: publicSession(session) }, { 'Set-Cookie': cookieHeader(sid) });
  }

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const displayName = cleanText(body.displayName, 16) || username;

  if (action === 'register') {
    if (!/^[A-Za-z0-9_.\-\uAC00-\uD7A3]{2,24}$/.test(username)) {
      return sendJson(res, 400, { error: '사용자명은 2~24자의 한글·영문·숫자로 입력하세요.' });
    }
    if (password.length < 8 || password.length > 128) {
      return sendJson(res, 400, { error: '비밀번호는 8자 이상이어야 합니다.' });
    }
    const key = username.toLowerCase();
    if (users[key]) return sendJson(res, 409, { error: '이미 존재하는 사용자명입니다.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const userId = 'u_' + crypto.randomBytes(9).toString('hex');
    users[key] = { userId, username, displayName, salt, hash: hashPassword(password, salt), createdAt: new Date().toISOString() };
    saveJsonSoon(USERS_FILE, users);
    const session = { userId, username, displayName, isGuest: false };
    const sid = createSession(session);
    return sendJson(res, 200, { session: publicSession(session) }, { 'Set-Cookie': cookieHeader(sid) });
  }

  if (action === 'login') {
    if (!username || !password) return sendJson(res, 400, { error: '사용자명과 비밀번호를 입력하세요.' });
    const u = users[username.toLowerCase()];
    if (!u || !safeEqual(hashPassword(password, u.salt), u.hash)) {
      return sendJson(res, 401, { error: '사용자명 또는 비밀번호가 올바르지 않습니다.' });
    }
    const session = { userId: u.userId, username: u.username, displayName: u.displayName, isGuest: false };
    const sid = createSession(session);
    return sendJson(res, 200, { session: publicSession(session) }, { 'Set-Cookie': cookieHeader(sid) });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

async function handleRanking(req, res, url) {
  if (req.method === 'GET') {
    const season = cleanText(url.searchParams.get('season') || 'default', 32) || 'default';
    return sendJson(res, 200, { rankings: topRankings(season) });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: '허용되지 않은 요청입니다.' });

  let body;
  try { body = await readBody(req); } catch { return sendJson(res, 400, { error: '잘못된 요청입니다.' }); }

  const session = getSession(req);
  if (session && session.isGuest) return sendJson(res, 403, { error: '게스트는 랭킹에 등록되지 않습니다.' });

  const playerId = cleanText(body.playerId || (session && session.userId) || '', 64) || ('p_' + crypto.randomBytes(8).toString('hex'));
  const name = cleanText(body.name, 16) || '사령관';
  const season = cleanText(body.season, 32) || '2026-WINTER';

  rankings[season] = rankings[season] || {};
  const prev = rankings[season][playerId] || { wins: 0, bestWave: 0, kills: 0, battlePassXp: 0 };
  rankings[season][playerId] = {
    id: playerId,
    name,
    wins: Math.max(prev.wins, toInt(body.wins, 1e6)),
    bestWave: Math.max(prev.bestWave, toInt(body.bestWave, 1e4)),
    kills: Math.max(prev.kills, toInt(body.kills, 1e9)),
    battlePassXp: Math.max(prev.battlePassXp, toInt(body.battlePassXp, 1e7)),
    updatedAt: new Date().toISOString(),
  };
  saveJsonSoon(RANKINGS_FILE, rankings);
  return sendJson(res, 200, { rankings: topRankings(season) });
}

// ---------------- 서버 ----------------
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
  const { pathname } = url;

  try {
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true, uptime: process.uptime() });
    if (pathname.startsWith('/api/auth/')) return await handleAuth(req, res, pathname.slice('/api/auth/'.length));
    if (pathname === '/api/ranking') return await handleRanking(req, res, url);
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendJson(res, 500, { error: '서버 오류가 발생했습니다.' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`TDS 서버 실행 중: http://0.0.0.0:${PORT}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
