import express from 'express';
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { config } from './config.js';
import { db, getSetting, setSetting } from './db.js';
import { hashPassword, verifyPassword, newToken } from './security.js';
import { chat } from './assistant.js';
import { createConversation, listConversations, getMessages, deleteConversation } from './conversations.js';
import { listConnectors } from './connectors/index.js';
import { listApprovals, resolveApproval, createApproval } from './approval.js';
import { triageEmail, listDecisions, resolveDecision } from './email.js';
import { dailyReview } from './review.js';
import { reportData, generateDailyReport } from './reports.js';
import { listProjects, addProject, deleteProject, getProfile, setProfile, analyzeProjects, getProjectCommits, getProjectNeeds, getProjectStats } from './projects.js';
import { saveYouTubeUrl, getYouTubeUrl, analyzeYouTube } from './connectors/youtube.js';
import { ollamaUp, ollamaModels } from './ollama.js';
import { networkInterfaces } from 'node:os';
import QRCode from 'qrcode';
import {
  deviceGate, parseCookies, clientIp, isLoopback, isPrivateIp,
  listDevices, approveDevice, revokeDevice, renameDevice, forgetDevice, deviceStats,
  createInvite, clearInvite, redeemInvite, setDeviceCookie,
} from './devices.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = join(__dirname, '..', 'web');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '25mb' })); // room for attached photos (base64)

// ---- Security headers (locked-down Content Security Policy) ----
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
      "connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'"
  );
  next();
});

// ---- DEVICE GATE ----
// Everything under /api is refused unless the request comes from this PC or from
// a device you approved. Static files (the empty shell UI) stay open so an
// unapproved device can render the "waiting for approval" screen — no business
// data is in them. See server/devices.js for the full model.
app.use('/api', deviceGate);

// ---- Sessions (in-memory; a restart just means you log in again) ----
const sessions = new Map(); // sid -> lastSeenMs

function currentSid(req) {
  const sid = parseCookies(req).sid;
  if (!sid) return null;
  const last = sessions.get(sid);
  if (!last) return null;
  if (Date.now() - last > config.sessionTtlMs) {
    sessions.delete(sid);
    return null;
  }
  sessions.set(sid, Date.now());
  return sid;
}

function requireAuth(req, res, next) {
  if (!config.requirePin) return next();       // PC-only mode: no PIN needed
  if (currentSid(req)) return next();
  return res.status(401).json({ error: 'Please log in.' });
}

// ---- Login brute-force lockout (per IP) ----
const attempts = new Map();
function isLocked(ip) {
  const a = attempts.get(ip);
  if (!a) return false;
  if (Date.now() - a.first > config.lockoutMs) {
    attempts.delete(ip);
    return false;
  }
  return a.count >= config.maxLoginAttempts;
}
function recordFail(ip) {
  const a = attempts.get(ip) || { count: 0, first: Date.now() };
  a.count += 1;
  attempts.set(ip, a);
}

// ---- Auth routes ----
app.get('/api/status', (req, res) => {
  res.json({
    setup: Boolean(getSetting('password_hash')),
    authed: !config.requirePin || Boolean(currentSid(req)),
    requirePin: config.requirePin,
    model: config.ollamaModel,
    thisPc: isLoopback(clientIp(req)),
    devices: deviceStats(),
  });
});

// ---- Devices (the lock) ----
// Managing devices is deliberately PC-ONLY: approving a new device must require
// physically being at your computer. A paired phone can use the assistant but can
// never let another device in.
function requireLocal(req, res, next) {
  if (isLoopback(clientIp(req))) return next();
  return res.status(403).json({ error: 'Device approval can only be done from your PC.' });
}

app.get('/api/devices', requireLocal, (req, res) => res.json(listDevices()));

app.post('/api/devices/:id/approve', requireLocal, (req, res) => {
  const d = approveDevice(Number(req.params.id));
  if (!d) return res.status(404).json({ error: 'No such device.' });
  res.json({ ok: true });
});

app.post('/api/devices/:id/revoke', requireLocal, (req, res) => {
  revokeDevice(Number(req.params.id));
  res.json({ ok: true });
});

app.post('/api/devices/:id/forget', requireLocal, (req, res) => {
  forgetDevice(Number(req.params.id));
  res.json({ ok: true });
});

app.post('/api/devices/:id/rename', requireLocal, (req, res) => {
  renameDevice(Number(req.params.id), req.body?.name);
  res.json({ ok: true });
});

// Addresses this PC can be reached on. 100.x = Tailscale (works from anywhere),
// 192.168/10.x = your home WiFi (works at home, no internet needed).
function reachableAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (!isPrivateIp(a.address)) continue;
      const tailscale = /^100\./.test(a.address);
      out.push({ address: a.address, interface: name, kind: tailscale ? 'Tailscale (anywhere)' : 'Home WiFi (at home)' });
    }
  }
  // Tailscale first — it is the one that works away from home.
  return out.sort((a, b) => (b.kind.startsWith('Tailscale') ? 1 : 0) - (a.kind.startsWith('Tailscale') ? 1 : 0));
}

// Show a QR on THIS PC that a phone can scan to pair itself. The QR contains a
// one-time invite, so it is only ever generated for the PC — never published.
app.get('/api/devices/pair-qr', requireLocal, async (req, res) => {
  if (config.localhostOnly) {
    return res.status(400).json({
      error: 'The app is locked to this PC (HOST=127.0.0.1). Set HOST=0.0.0.0 in .env and restart, then your phone can reach it.',
      needsHostChange: true,
    });
  }
  const addresses = reachableAddresses();
  const asked = String(req.query.address || '').trim();
  // You can type an address yourself — auto-detection misses some adapters, and
  // Tailscale names (acer.tail1234.ts.net) never show up as a local interface.
  // Public IPs are refused: this app must never advertise itself on the internet.
  if (asked) {
    const looksIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(asked);
    const sane = /^[a-z0-9.\-]{1,253}$/i.test(asked);
    if (!sane || (looksIp && !isPrivateIp(asked))) {
      return res.status(400).json({ error: 'Use a private address (192.168.x, 10.x, 100.x) or a Tailscale name.' });
    }
  }
  const host = asked || addresses[0]?.address || '';
  if (!host) return res.status(400).json({ error: 'This PC has no network address to share yet.' });

  const { raw, expiresIn } = createInvite();
  const url = `http://${host}:${config.port}/pair?t=${raw}`;
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#edeae3', light: '#2b2a27' } });
  res.json({ qr, url, expiresIn, addresses, chosen: host });
});

app.post('/api/devices/pair-qr/cancel', requireLocal, (req, res) => {
  clearInvite();
  res.json({ ok: true });
});

// The phone lands here after scanning. Outside /api on purpose — an unpaired
// device must be able to reach it. The invite in the link is what authorises it.
app.get('/pair', (req, res) => {
  const ip = clientIp(req);
  if (!isPrivateIp(ip)) return res.status(403).send('Blocked: not on your network.');

  const secret = redeemInvite(req.query.t, ip, req.headers['user-agent'] || '');
  if (!secret) {
    return res
      .status(410)
      .send('<meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#2b2a27;color:#edeae3;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;padding:24px"><div><h2 style="font-weight:500">This invite is used or expired</h2><p style="color:#a8a29a">Show a fresh QR on your PC: Security → Add a device.</p></div></body>');
  }
  setDeviceCookie(res, secret);
  res.redirect('/');
});

app.post('/api/setup', (req, res) => {
  if (getSetting('password_hash')) return res.status(400).json({ error: 'Already set up.' });
  const { password } = req.body || {};
  if (!password || String(password).length < 4) {
    return res.status(400).json({ error: 'Choose a PIN/password of at least 4 characters.' });
  }
  setSetting('password_hash', hashPassword(String(password)));
  res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  const ip = req.socket.remoteAddress || 'local';
  if (isLocked(ip)) return res.status(429).json({ error: 'Too many attempts. Try again later.' });

  const stored = getSetting('password_hash');
  const { password } = req.body || {};
  if (!verifyPassword(String(password || ''), stored)) {
    recordFail(ip);
    return res.status(401).json({ error: 'Wrong PIN/password.' });
  }

  attempts.delete(ip);
  const sid = newToken();
  sessions.set(sid, Date.now());
  res.setHeader(
    'Set-Cookie',
    `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(config.sessionTtlMs / 1000)}`
  );
  res.json({ ok: true });
});

app.post('/api/logout', requireAuth, (req, res) => {
  sessions.delete(parseCookies(req).sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ---- App routes (all require auth) ----
// ---- Conversations (separate chat threads) ----
app.get('/api/conversations', requireAuth, (req, res) => res.json(listConversations()));
app.post('/api/conversations/:id/delete', requireAuth, (req, res) => {
  deleteConversation(req.params.id);
  res.json({ ok: true });
});

// Messages of one conversation.
app.get('/api/messages', requireAuth, (req, res) => {
  const conv = Number(req.query.conversation);
  if (!conv) return res.json([]);
  res.json(getMessages(conv));
});

app.post('/api/chat', requireAuth, async (req, res) => {
  const message = String(req.body?.message || '').trim();
  const images = Array.isArray(req.body?.images) ? req.body.images.slice(0, 4) : [];
  const model = req.body?.model ? String(req.body.model) : undefined;
  if (!message && !images.length) return res.status(400).json({ error: 'Empty message.' });

  // Use the given thread, or open a new one. Tell the client which via a header.
  let conversationId = Number(req.body?.conversation) || null;
  if (!conversationId) conversationId = createConversation();

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Conversation-Id', String(conversationId));
  try {
    await chat(message, { onToken: (t) => res.write(t), images, model, conversationId });
    res.end();
  } catch (e) {
    res.write(`\n[error talking to local AI: ${e.message}]`);
    res.end();
  }
});

// Models for the picker. Chat uses the one you pick; tasks always use the 7B.
app.get('/api/models', requireAuth, async (req, res) => {
  res.json({
    models: await ollamaModels(),
    chatDefault: config.ollamaModel,
    taskModel: config.ollamaTaskModel,
  });
});

// Browse folders on this PC so you can pick a project folder instead of typing it.
app.get('/api/browse', requireAuth, (req, res) => {
  const start = process.env.USERPROFILE || process.env.HOME || 'C:/';
  const target = req.query.path ? String(req.query.path) : start;
  try {
    const dirs = readdirSync(target, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      .map((e) => ({ name: e.name, path: join(target, e.name) }))
      .slice(0, 400);
    const up = dirname(target);
    res.json({ path: target, parent: up !== target ? up : null, dirs });
  } catch (e) {
    res.status(400).json({ error: `Cannot open that folder: ${e.message}` });
  }
});

app.get('/api/connectors', requireAuth, (req, res) => res.json(listConnectors()));

// ---- Projects + About-me profile ----
app.get('/api/projects', requireAuth, (req, res) => res.json(listProjects()));
app.post('/api/projects', requireAuth, (req, res) => {
  if (!req.body?.name) return res.status(400).json({ error: 'name is required' });
  res.json({ id: addProject(req.body) });
});
app.post('/api/projects/:id/delete', requireAuth, (req, res) => { deleteProject(req.params.id); res.json({ ok: true }); });
app.get('/api/profile', requireAuth, (req, res) => res.json({ profile: getProfile() }));
app.post('/api/profile', requireAuth, (req, res) => { setProfile(req.body?.profile); res.json({ ok: true }); });
app.post('/api/projects/analyze', requireAuth, async (req, res) => {
  try { res.json({ analysis: await analyzeProjects() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/projects/:id/commits', requireAuth, async (req, res) => {
  try { res.json({ commits: await getProjectCommits(req.params.id) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/projects/:id/needs', requireAuth, async (req, res) => {
  try { res.json({ needs: await getProjectNeeds(req.params.id) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/projects/:id/stats', requireAuth, (req, res) => {
  try { res.json(getProjectStats(req.params.id)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ---- Email assistant (read + suggest options; never sends on its own) ----
// Until Gmail is linked, you can feed a test email here to see the flow.
app.post('/api/email/triage', requireAuth, async (req, res) => {
  const { sender, subject, body } = req.body || {};
  if (!body && !subject) return res.status(400).json({ error: 'Provide at least a subject or body.' });
  try {
    const decision = await triageEmail({ sender, subject, body });
    res.json(decision);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/decisions', requireAuth, (req, res) => res.json(listDecisions()));

app.post('/api/decisions/:id', requireAuth, (req, res) => {
  const chosen = String(req.body?.chosen || '').trim();
  if (!chosen) return res.status(400).json({ error: 'Pick an option or write a reply.' });
  const id = Number(req.params.id);
  const dec = listDecisions().find((d) => d.id === id);
  resolveDecision(id, chosen);
  // If the choice is an actual reply (not "don't reply"), queue it as a gated action.
  // It is NEVER sent automatically — it waits in the approval gate for your OK.
  if (!/don'?t\s*reply|no\s*reply|ignore/i.test(chosen)) {
    createApproval(
      `Reply to ${dec?.sender || 'email'}`,
      `Send this reply to "${dec?.subject || 'email'}": ${chosen}`
    );
  }
  res.json({ ok: true, queued: !/don'?t\s*reply|no\s*reply|ignore/i.test(chosen) });
});

// ---- Daily money review (text, for chat) ----
app.get('/api/review', requireAuth, async (req, res) => {
  try {
    res.json({ review: await dailyReview() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- Reports dashboard (charts data + latest auto-summary) ----
app.get('/api/reports', requireAuth, (req, res) => res.json(reportData()));

// Manually trigger the daily report now (same one the 8 PM scheduler runs).
app.post('/api/reports/run', requireAuth, async (req, res) => {
  try { res.json(await generateDailyReport()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Log income / a payment (feeds the charts). source = which app, note = payer email.
app.post('/api/revenue', requireAuth, (req, res) => {
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount)) return res.status(400).json({ error: 'amount must be a number' });
  const source = String(req.body?.source || '').slice(0, 80);
  const note = String(req.body?.note || '').slice(0, 200);
  const ts = Number(req.body?.ts) || Date.now();
  db.prepare('INSERT INTO revenue (amount, source, note, ts) VALUES (?, ?, ?, ?)').run(amount, source, note, ts);
  res.json({ ok: true });
});
// Recent payments (for the Payments card list).
app.get('/api/revenue', requireAuth, (req, res) => {
  res.json(db.prepare('SELECT amount, source, note, ts FROM revenue ORDER BY id DESC LIMIT 20').all());
});

// A secret token so only YOUR projects can post payments (generated once).
function getPaymentToken() {
  let t = getSetting('payment_token');
  if (!t) { t = randomBytes(16).toString('hex'); setSetting('payment_token', t); }
  return t;
}

// AUTOMATIC payment webhook — your own apps POST here on a successful payment.
// No login (apps aren't browsers) but the secret token is required.
app.post('/api/hook/payment', (req, res) => {
  const token = req.body?.token || req.get('x-payment-token');
  if (token !== getPaymentToken()) return res.status(401).json({ error: 'invalid token' });
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount)) return res.status(400).json({ error: 'amount required' });
  const source = String(req.body?.app || req.body?.source || '').slice(0, 80);
  const note = req.body?.email ? `from ${String(req.body.email).slice(0, 120)}` : '';
  db.prepare('INSERT INTO revenue (amount, source, note, ts) VALUES (?, ?, ?, ?)').run(amount, source, note, Date.now());
  res.json({ ok: true });
});

// The connection details to paste into each project (auth-only, so the token stays private).
app.get('/api/payment-hook', requireAuth, (req, res) => {
  res.json({ url: `http://localhost:${config.port}/api/hook/payment`, token: getPaymentToken() });
});

// ---- YouTube: save channel URL + analyze on demand ----
app.get('/api/youtube', requireAuth, (req, res) => res.json({ url: getYouTubeUrl() }));
app.post('/api/youtube', requireAuth, (req, res) => {
  const url = String(req.body?.url || '').trim();
  if (!url) return res.status(400).json({ error: 'Paste your channel URL.' });
  saveYouTubeUrl(url);
  res.json({ ok: true });
});
app.post('/api/youtube/analyze', requireAuth, async (req, res) => {
  try { res.json({ analysis: await analyzeYouTube() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/approvals', requireAuth, (req, res) => res.json(listApprovals()));

app.post('/api/approvals/:id', requireAuth, (req, res) => {
  const decision = req.body?.decision;
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'decision must be approved or rejected' });
  }
  resolveApproval(Number(req.params.id), decision);
  res.json({ ok: true });
});

// ---- Static UI + SPA fallback ----
app.use(express.static(webDir));
app.use((req, res) => res.sendFile(join(webDir, 'index.html')));

app.listen(config.port, config.host, async () => {
  const up = await ollamaUp();
  const shown = config.host === '0.0.0.0' ? '<your-PC-LAN-IP>' : config.host;
  console.log('\n  ┌─ Private Business Assistant ─────────────────────────────');
  console.log(`  │  URL:      http://${shown}:${config.port}`);
  console.log(`  │  Local AI: ${up ? 'connected ✓' : 'NOT running ✗ (run: ollama serve)'}  model=${config.ollamaModel}`);
  console.log(`  │  Binding:  ${config.host}  ${config.localhostOnly ? '(this PC only)' : '(reachable on your home WiFi)'}`);
  const d = deviceStats();
  console.log(`  │  Lock:     device pairing — ${d.trusted} trusted${d.pending ? `, ${d.pending} waiting for approval` : ''}${config.requirePin ? ' + PIN' : ''}`);
  if (!config.localhostOnly) {
    console.log('  │  Note:     open to your network — only approved devices get in.');
  }
  console.log('  │  Report:   manual only (click "Generate report now")');
  console.log('  └──────────────────────────────────────────────────────────\n');
});
