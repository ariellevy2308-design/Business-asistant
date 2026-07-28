import { createHash, randomBytes, randomInt } from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { notify } from './notify.js';

// =============================================================================
// DEVICE LOCK — security without a login.
//
// The rule: a device gets in only if it holds a secret THIS app gave it, and it
// only gets that secret after you approve it from the PC. There is no password
// to guess, phish or reuse. An unknown device is refused even if it copies
// everything else about your phone.
//
// Layers, strongest first:
//   1. The PC running the server is inherently you (loopback = physically here).
//   2. Anything from outside a private network is refused outright.
//   3. The device must present a valid 256-bit secret it was given by you.
//   4. Optional device-kind filter (see allowedKind) — cosmetic, NOT security.
//
// What this does NOT protect against: someone sitting at your unlocked PC. Use
// a Windows password + BitLocker; that is the foundation this sits on.
// =============================================================================

const TOKEN_BYTES = 32;                    // 256-bit device secret
const DEVICE_TTL_DAYS = 365;
const MAX_PENDING = 5;                     // stops an attacker filling the table
const KNOCK_LIMIT = 20;                    // unknown-device attempts per IP...
const KNOCK_WINDOW_MS = 10 * 60 * 1000;    // ...per 10 minutes

export const DEVICE_COOKIE = 'did';

// ---- helpers ----------------------------------------------------------------

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Strip the IPv6-mapped-IPv4 prefix so 127.0.0.1 and ::ffff:127.0.0.1 compare equal.
export function clientIp(req) {
  const raw = req.socket?.remoteAddress || '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

// RFC1918 + link-local + unique-local IPv6. Anything else is "the internet".
export function isPrivateIp(ip) {
  if (isLoopback(ip)) return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;         // link-local
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;  // CGNAT — Tailscale lives here
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // IPv6 unique-local
  if (/^fe80:/i.test(ip)) return true;             // IPv6 link-local
  return false;
}

// Friendly label. Browsers do NOT report the model (no "15 Pro Max", no "Nitro V15"),
// so this is the most that can honestly be known about a device.
export function guessKind(ua = '') {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows NT/i.test(ua)) return 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown device';
}

// The device-kind filter you asked for. Kept because you wanted it, but be clear:
// a browser only says "iPhone" or "Windows", never which model — and that text is
// a header anyone can type. It stops a curious person, not an attacker. The real
// lock is the paired secret below. Off unless DEVICE_FILTER=true.
const ALLOWED_KINDS = ['iPhone', 'Windows PC'];
export function allowedKind(ua) {
  if (!config.deviceFilter) return true;
  return ALLOWED_KINDS.includes(guessKind(ua));
}

// A short human code so you can tell WHICH device you are approving.
const pairCode = () => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');

// ---- knock rate limiting ----------------------------------------------------

const knocks = new Map(); // ip -> { count, first }
function tooManyKnocks(ip) {
  const k = knocks.get(ip);
  if (!k) return false;
  if (Date.now() - k.first > KNOCK_WINDOW_MS) { knocks.delete(ip); return false; }
  return k.count >= KNOCK_LIMIT;
}
function recordKnock(ip) {
  const k = knocks.get(ip) || { count: 0, first: Date.now() };
  k.count += 1;
  knocks.set(ip, k);
}

// ---- registry ---------------------------------------------------------------

export function listDevices() {
  return db.prepare(
    `SELECT id, name, status, kind, ip, pair_code, created_at, approved_at, last_seen
     FROM devices ORDER BY (status = 'pending') DESC, COALESCE(last_seen, created_at) DESC`
  ).all();
}

export function approveDevice(id) {
  const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  if (!d) return null;
  db.prepare("UPDATE devices SET status = 'trusted', approved_at = ?, pair_code = NULL WHERE id = ?")
    .run(Date.now(), id);
  return d;
}

// Revoking is instant and permanent for that secret — if your phone is stolen,
// this is the button. The device would have to be approved again from scratch.
export function revokeDevice(id) {
  db.prepare("UPDATE devices SET status = 'revoked' WHERE id = ?").run(id);
}

export function renameDevice(id, name) {
  db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(String(name || '').slice(0, 60), id);
}

export function forgetDevice(id) {
  db.prepare('DELETE FROM devices WHERE id = ?').run(id);
}

function findByToken(raw) {
  if (!raw) return null;
  return db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(sha256(raw)) || null;
}

// Issue a brand-new PENDING device + its secret. The secret goes to the device
// immediately, but it is worthless until you approve the row from the PC.
function createPending(ip, ua) {
  const pendingCount = db.prepare("SELECT COUNT(*) AS n FROM devices WHERE status = 'pending'").get().n;
  if (pendingCount >= MAX_PENDING) return null;

  const raw = randomBytes(TOKEN_BYTES).toString('hex');
  const code = pairCode();
  const kind = guessKind(ua);
  const info = db.prepare(
    `INSERT INTO devices (name, token_hash, status, kind, user_agent, ip, pair_code, created_at, last_seen)
     VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
  ).run(kind, sha256(raw), kind, String(ua || '').slice(0, 300), ip, code, Date.now(), Date.now());

  notify('New device wants access', `A ${kind} at ${ip} is asking to open your assistant. Code ${code}. Approve it in Security if it is yours.`);
  return { raw, code, id: info.lastInsertRowid };
}

function setDeviceCookie(res, raw) {
  res.setHeader(
    'Set-Cookie',
    `${DEVICE_COOKIE}=${raw}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DEVICE_TTL_DAYS * 86400}`
  );
}

// ---- the gate ---------------------------------------------------------------
// Deny by default. Every branch that does not explicitly allow, refuses.

export function deviceGate(req, res, next) {
  const ip = clientIp(req);
  const ua = req.headers['user-agent'] || '';

  // 1. This PC. The server runs here, so loopback cannot be anyone else without
  //    physically sitting at your machine.
  if (isLoopback(ip)) return next();

  // 2. Off-network. Never answer the public internet, paired or not.
  if (!isPrivateIp(ip)) {
    return res.status(403).json({ locked: true, error: 'Blocked: this assistant only answers devices on your own network.' });
  }

  // 3. Known device?
  const existing = findByToken(parseCookies(req)[DEVICE_COOKIE]);

  if (existing?.status === 'trusted') {
    db.prepare('UPDATE devices SET last_seen = ?, ip = ? WHERE id = ?').run(Date.now(), ip, existing.id);
    return next();
  }
  if (existing?.status === 'revoked') {
    return res.status(403).json({ locked: true, revoked: true, error: 'This device was removed. Approve it again from your PC.' });
  }
  if (existing?.status === 'pending') {
    return res.status(403).json({ locked: true, pairing: true, code: existing.pair_code, error: 'Waiting for you to approve this device on your PC.' });
  }

  // 4. Brand-new device. Kind filter first (cheap, cosmetic), then rate limit.
  if (!allowedKind(ua)) {
    return res.status(403).json({ locked: true, error: 'Blocked: this kind of device is not allowed.' });
  }
  if (tooManyKnocks(ip)) {
    return res.status(429).json({ locked: true, error: 'Too many attempts. Try again later.' });
  }
  recordKnock(ip);

  const made = createPending(ip, ua);
  if (!made) {
    return res.status(429).json({ locked: true, error: 'Too many devices are already waiting. Clear them on your PC first.' });
  }
  setDeviceCookie(res, made.raw);
  return res.status(403).json({ locked: true, pairing: true, code: made.code, error: 'New device. Approve it on your PC to continue.' });
}

// ---- QR pairing ------------------------------------------------------------
// Instead of typing anything, your PC shows a QR code and the phone scans it.
// The QR carries a ONE-TIME invite that is single-use and expires in 5 minutes.
// Scanning it trusts that phone immediately — no code to compare, no login.
//
// Why the invite is safe to put on screen but NOT on a website: it IS the key.
// Anyone who can read it can pair. On your monitor, only you can see it. Published
// on a public page, anyone could. So invites are only ever issued to this PC.

const INVITE_TTL_MS = 5 * 60 * 1000;
let invite = null; // { hash, expires } — one live invite at a time

export function createInvite() {
  const raw = randomBytes(24).toString('base64url');
  invite = { hash: sha256(raw), expires: Date.now() + INVITE_TTL_MS };
  return { raw, expiresIn: Math.floor(INVITE_TTL_MS / 1000) };
}

export function clearInvite() {
  invite = null;
}

// Redeem an invite: burns it and returns a trusted device secret. Single use —
// a second scan of the same QR gets nothing.
export function redeemInvite(raw, ip, ua) {
  if (!invite) return null;
  if (Date.now() > invite.expires) { invite = null; return null; }
  if (sha256(String(raw || '')) !== invite.hash) return null;

  invite = null; // burn it, whatever happens next

  const secret = randomBytes(TOKEN_BYTES).toString('hex');
  const kind = guessKind(ua);
  db.prepare(
    `INSERT INTO devices (name, token_hash, status, kind, user_agent, ip, created_at, approved_at, last_seen)
     VALUES (?, ?, 'trusted', ?, ?, ?, ?, ?, ?)`
  ).run(kind, sha256(secret), kind, String(ua || '').slice(0, 300), ip, Date.now(), Date.now(), Date.now());

  notify('Device paired', `A ${kind} was paired by QR from ${ip}.`);
  return secret;
}

export { setDeviceCookie };

// Summary for the UI / boot banner.
export function deviceStats() {
  const row = db.prepare(
    `SELECT
       SUM(status = 'trusted') AS trusted,
       SUM(status = 'pending') AS pending
     FROM devices`
  ).get();
  return { trusted: row.trusted || 0, pending: row.pending || 0 };
}
