'use strict';

const $ = (id) => document.getElementById(id);

// Every API call goes through here. If the device gate refuses us (server sets
// locked:true), we stop pretending the app works and show the lock screen.
let locked = false;
const api = async (url, opts) => {
  const res = await fetch(url, { credentials: 'same-origin', ...opts });
  if ((res.status === 403 || res.status === 429) && !locked) {
    try {
      const j = await res.clone().json();
      if (j?.locked) showPairing(j);
    } catch { /* not a gate response */ }
  }
  return res;
};
const usd = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n || 0);

// composer (one instance, moved between home & dock)
const composer = $('composer-tpl').content.firstElementChild.cloneNode(true);
const cInput = composer.querySelector('[data-input]');
const cSend = composer.querySelector('[data-send]');
const cPick = composer.querySelector('[data-pick]');
const cFile = composer.querySelector('[data-file]');
const cAttach = composer.querySelector('[data-attach]');

let attachments = [];
let hasConversation = false;
let currentConv = null;   // id of the open chat thread (null = brand-new chat)
const charts = {};

const VIEW_TITLES = { chat: 'Assistant', reports: 'Money & reports', emails: 'Emails', projects: 'Projects', sources: 'Data sources', security: 'Security' };
const impLevel = (n) => (n >= 8 ? 'high' : n >= 5 ? 'med' : 'low');
const impBadge = (n) => (n ? `<span class="imp imp-${impLevel(n)}">${n}/10</span>` : '');

// ---------------- boot ----------------
async function boot() {
  const s = await api('/api/status').then((r) => r.json()).catch(() => ({}));
  if (s.requirePin && !s.authed) {
    const pw = prompt('Enter your PIN:');
    if (pw) await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
  }
  if (s.devices?.pending) updatePendingDot(s.devices.pending);
  // makes it installable as a real app on iPhone and Windows
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  setupCharts();
  wire();
  placeComposer('home');
  await Promise.all([setupModels(), loadMessages(), loadApprovals()]);
  showView('chat');
}

// ---------------- model picker ----------------
let chatModel = null;
let taskModel = null;
const mBtn = composer.querySelector('[data-modelbtn]');
const mLabel = composer.querySelector('[data-modellabel]');
const mMenu = composer.querySelector('[data-modelmenu]');

function shortName(name) {
  const base = name.split('/').pop().split(':')[0];
  const tag = name.split(':')[1] || '';
  // If the base already shows the size (e.g. "...-7b-..."), keep it as-is.
  if (/\d+\s*b\b/i.test(base)) return base;
  // Otherwise append the size tag so 1b vs 4b is clear (e.g. "gemma3:4b").
  return tag ? `${base}:${tag}` : base;
}
function modelHint(name) {
  const m = name.toLowerCase();
  if (m.includes('1b')) return 'fastest';
  if (m.includes('3b') || m.includes('4b')) return 'fast';
  if (m.includes('7b') || m.includes('8b') || m.includes('13b')) return 'smartest';
  return '';
}
async function setupModels() {
  const data = await api('/api/models').then((r) => r.json()).catch(() => ({ models: [] }));
  taskModel = data.taskModel;
  const saved = localStorage.getItem('chatModel');
  chatModel = (saved && data.models.includes(saved)) ? saved : (data.chatDefault || data.models[0] || '');
  mLabel.textContent = shortName(chatModel || 'model');

  mMenu.innerHTML = '';
  for (const name of data.models) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'model-opt' + (name === chatModel ? ' active' : '');
    const hint = modelHint(name);
    b.innerHTML = `<span class="mo-name">${shortName(name)}</span>${hint ? `<span class="mo-hint">${hint}</span>` : ''}`;
    b.addEventListener('click', () => selectModel(name));
    mMenu.appendChild(b);
  }
  const foot = document.createElement('div');
  foot.className = 'mo-foot';
  foot.textContent = `Tasks (reports, emails) always use ${shortName(taskModel || '')}.`;
  mMenu.appendChild(foot);
}
function selectModel(name) {
  chatModel = name;
  localStorage.setItem('chatModel', name);
  mLabel.textContent = shortName(name);
  mMenu.querySelectorAll('.model-opt').forEach((o) => o.classList.toggle('active', o.querySelector('.mo-name')?.textContent === shortName(name)));
  mMenu.classList.add('hidden');
}

// ---------------- view router ----------------
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  $(`view-${name}`).classList.remove('hidden');
  $('view-title').textContent = VIEW_TITLES[name] || 'Assistant';
  $('btn-clear').classList.toggle('hidden', name !== 'chat');
  if (name === 'reports') loadReports();
  if (name === 'emails') loadEmails();
  if (name === 'sources') loadSources();
  if (name === 'projects') loadProjects();
  if (name === 'security') loadDevices();
  closeSidebar();
}

// ---------------- device lock ----------------
// Shown when this device has not been approved. Once you approve it on the PC,
// the poll below notices and the page reloads itself.
function showPairing(info) {
  if (locked) return;
  locked = true;
  const box = $('pairing');
  if (!box) return;
  if (info.revoked) {
    $('pairing-title').textContent = 'This device was removed';
    $('pairing-msg').textContent = 'Its access was cancelled from your PC. Approve it again in Security to use it.';
  } else if (!info.pairing) {
    $('pairing-title').textContent = 'Blocked';
    $('pairing-msg').textContent = info.error || 'This device is not allowed to open the assistant.';
  }
  if (info.code) $('pairing-code').textContent = info.code;
  box.classList.remove('hidden');
  setInterval(async () => {
    try {
      const r = await fetch('/api/status', { credentials: 'same-origin' });
      if (r.ok) location.reload();
    } catch { /* still locked */ }
  }, 3000);
}

// ---------------- security / devices ----------------
const ago = (ts) => {
  if (!ts) return 'never';
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
};

async function loadDevices() {
  const box = $('devices-list');
  const res = await api('/api/devices');
  if (!res.ok) {
    box.innerHTML = '<div class="empty">Devices can only be managed from your PC.</div>';
    return;
  }
  const devices = await res.json();
  box.innerHTML = '';
  if (!devices.length) {
    box.innerHTML = '<div class="empty">No other devices yet. Only this PC can open the assistant.</div>';
    updatePendingDot(0);
    return;
  }
  for (const d of devices) {
    const pending = d.status === 'pending';
    const card = document.createElement('div');
    card.className = 'card device' + (pending ? ' waiting' : '');
    const badge = pending
      ? '<span class="badge warn">waiting for you</span>'
      : d.status === 'trusted' ? '<span class="badge ok">trusted</span>' : '<span class="badge off">removed</span>';
    card.innerHTML = `
      <div class="dev-head"><span class="dev-name">${d.name || d.kind || 'Device'}</span>${badge}</div>
      <div class="dev-meta">${d.kind || 'unknown'} · ${d.ip || '?'} · last seen ${ago(d.last_seen)}</div>
      ${pending ? `<div class="dev-code">Code on that device: <b>${d.pair_code}</b></div>` : ''}
      <div class="dev-actions">
        ${pending ? `<button class="btn solid" data-approve="${d.id}">Approve</button>` : ''}
        ${d.status === 'trusted' ? `<button class="btn ghost" data-rename="${d.id}">Rename</button>` : ''}
        ${d.status !== 'revoked' ? `<button class="btn ghost danger" data-revoke="${d.id}">Remove</button>` : `<button class="btn ghost" data-forget="${d.id}">Delete</button>`}
      </div>`;
    box.appendChild(card);
  }
  box.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', () => devAction(b.dataset.approve, 'approve')));
  box.querySelectorAll('[data-revoke]').forEach((b) => b.addEventListener('click', () => {
    if (confirm('Remove this device? It will lose access immediately.')) devAction(b.dataset.revoke, 'revoke');
  }));
  box.querySelectorAll('[data-forget]').forEach((b) => b.addEventListener('click', () => devAction(b.dataset.forget, 'forget')));
  box.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', async () => {
    const name = prompt('Name this device (e.g. "My iPhone"):');
    if (name) await devAction(b.dataset.rename, 'rename', { name });
  }));
  updatePendingDot(devices.filter((d) => d.status === 'pending').length);
}

// ---------------- QR pairing ----------------
let qrTimer = null;

async function showPairQr() {
  const box = $('pair-qr-box'); const err = $('pair-qr-err');
  err.classList.add('hidden');
  const addr = $('pair-addr').value.trim();
  const res = await api('/api/devices/pair-qr' + (addr ? `?address=${encodeURIComponent(addr)}` : ''));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    err.textContent = data.error || 'Could not create an invite.';
    err.classList.remove('hidden');
    box.classList.add('hidden');
    return;
  }
  $('pair-qr-img').src = data.qr;
  $('pair-qr-url').textContent = data.url.replace(/\?t=.*/, '');
  const where = data.addresses?.find((a) => a.address === data.chosen);
  $('pair-qr-where').textContent = where ? where.kind : 'Custom address';
  $('pair-addr-hint').textContent = data.addresses?.length
    ? `Detected: ${data.addresses.map((a) => a.address).join(', ')}`
    : 'No address detected — type your PC\'s IP or Tailscale name.';
  box.classList.remove('hidden');

  clearInterval(qrTimer);
  let left = data.expiresIn;
  const tick = () => {
    const m = Math.floor(left / 60); const s = String(left % 60).padStart(2, '0');
    $('pair-qr-timer').textContent = left > 0 ? `Expires in ${m}:${s}` : 'Expired — show a new one.';
    if (left-- <= 0) { clearInterval(qrTimer); box.classList.add('hidden'); loadDevices(); }
  };
  tick();
  qrTimer = setInterval(tick, 1000);
}

async function cancelPairQr() {
  clearInterval(qrTimer);
  await api('/api/devices/pair-qr/cancel', { method: 'POST' });
  $('pair-qr-box').classList.add('hidden');
  loadDevices();
}

async function devAction(id, action, body) {
  await api(`/api/devices/${id}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  loadDevices();
}

function updatePendingDot(n) {
  const dot = $('dev-pending-dot');
  if (dot) dot.classList.toggle('hidden', !n);
}

// ---------------- composer placement ----------------
function placeComposer(where) { (where === 'dock' ? $('composer-dock') : $('composer-home')).appendChild(composer); autoGrow(); }
function enterConversation() {
  if (hasConversation) return;
  hasConversation = true;
  $('welcome').classList.add('hidden');
  $('conversation').classList.remove('hidden');
  placeComposer('dock'); cInput.focus();
}
function resetToWelcome() {
  hasConversation = false;
  $('conversation').classList.add('hidden'); $('conversation').innerHTML = '';
  $('welcome').classList.remove('hidden'); placeComposer('home'); cInput.focus();
}

// ---------------- chat ----------------
function addMsg(role, text, opts = {}) {
  const conv = $('conversation');
  const el = document.createElement('div');
  el.className = `msg ${role} ${opts.cls || ''}`.trim();
  if (opts.images && opts.images.length) {
    const wrap = document.createElement('div'); wrap.className = 'attached';
    opts.images.forEach((src) => { const im = document.createElement('img'); im.src = src; wrap.appendChild(im); });
    el.appendChild(wrap);
  }
  const body = document.createElement('div');
  if (opts.html) body.innerHTML = text; else body.textContent = text;
  el.appendChild(body); conv.appendChild(el); conv.scrollTop = conv.scrollHeight;
  return body;
}
// Open the most recent thread on startup (if there is one).
async function loadMessages() {
  const convs = await api('/api/conversations').then((r) => r.json()).catch(() => []);
  renderRecents(convs);
  if (convs.length) await openConversation(convs[0].id);
  else { currentConv = null; resetToWelcome(); }
}

// Load and show one chat thread.
async function openConversation(id) {
  currentConv = Number(id);
  const rows = await api(`/api/messages?conversation=${currentConv}`).then((r) => r.json()).catch(() => []);
  $('conversation').innerHTML = '';
  hasConversation = false;
  if (rows.length) {
    enterConversation();
    for (const m of rows) addMsg(m.role === 'assistant' ? 'assistant' : 'user', m.content);
  } else resetToWelcome();
  showView('chat');
  markActiveRecent();
}
function markActiveRecent() {
  document.querySelectorAll('#recents .r').forEach((el) =>
    el.classList.toggle('active', Number(el.dataset.id) === currentConv));
}
// List every chat thread — click to open, × to delete.
function renderRecents(convs) {
  const box = $('recents');
  if (!convs.length) { box.innerHTML = '<div class="empty">No recent chats</div>'; return; }
  box.innerHTML = '';
  for (const c of convs) {
    const el = document.createElement('div');
    el.className = 'r';
    el.dataset.id = c.id;
    el.innerHTML = `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.8 7.2L3 20l1.3-4.1A8.4 8.4 0 1 1 21 11.5Z"/></svg>
      <span class="r-title">${esc(c.title)}</span><button class="x" title="Delete this chat">×</button>`;
    el.addEventListener('click', () => { openConversation(c.id); closeSidebar(); });
    el.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); deleteChat(c.id); });
    box.appendChild(el);
  }
  markActiveRecent();
}

async function refreshRecents() {
  const convs = await api('/api/conversations').then((r) => r.json()).catch(() => []);
  renderRecents(convs);
}

// Start a NEW chat — the old one stays in Recents.
function newChat() {
  currentConv = null;
  clearAttachments();
  resetToWelcome();
  showView('chat');
  markActiveRecent();
}

// Delete one chat thread for good.
async function deleteChat(id) {
  await api(`/api/conversations/${id}/delete`, { method: 'POST' });
  if (Number(id) === currentConv) { currentConv = null; resetToWelcome(); }
  await refreshRecents();
  showToast('Chat deleted.');
}

// "Clear chat" button — deletes the thread you're looking at.
async function clearChat() {
  if (!currentConv) { resetToWelcome(); return; }
  if (!confirm('Delete this chat? The conversation will be erased.')) return;
  await deleteChat(currentConv);
}
async function sendMessage(text) {
  const imgs = attachments.slice();
  if (!text && !imgs.length) return;
  showView('chat'); enterConversation();
  addMsg('user', text || '(photo)', { images: imgs });
  clearAttachments();
  const bubble = addMsg('assistant', '…', { cls: 'thinking' });
  cSend.disabled = true;
  try {
    const res = await api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text, images: imgs, model: chatModel, conversation: currentConv }) });
    const newId = res.headers.get('X-Conversation-Id');
    if (newId) currentConv = Number(newId);   // remember which thread this is
    if (!res.ok) { bubble.textContent = '[error]'; bubble.parentElement.classList.remove('thinking'); return; }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let full = '';
    bubble.parentElement.classList.remove('thinking'); bubble.textContent = '';
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      full += dec.decode(value, { stream: true });
      bubble.textContent = full.replace(/<<ACTION:[^>]*>>/g, '').trim();
      $('conversation').scrollTop = $('conversation').scrollHeight; }
  } catch (e) { bubble.textContent = `[connection error: ${e.message}]`; bubble.parentElement.classList.remove('thinking'); }
  finally { cSend.disabled = false; loadApprovals(); refreshRecents(); }
}

// ---------------- photos ----------------
function renderAttachments() {
  cAttach.innerHTML = '';
  if (!attachments.length) { cAttach.classList.add('hidden'); return; }
  cAttach.classList.remove('hidden');
  attachments.forEach((src, i) => {
    const chip = document.createElement('div'); chip.className = 'attach-chip';
    const img = document.createElement('img'); img.src = src;
    const x = document.createElement('button'); x.className = 'x'; x.textContent = '×';
    x.addEventListener('click', () => { attachments.splice(i, 1); renderAttachments(); });
    chip.append(img, x); cAttach.appendChild(chip);
  });
}
function clearAttachments() { attachments = []; renderAttachments(); }
function handleFiles(files) {
  [...files].slice(0, 4 - attachments.length).forEach((f) => {
    if (!f || !f.type.startsWith('image/')) return;
    const r = new FileReader(); r.onload = () => { attachments.push(r.result); renderAttachments(); }; r.readAsDataURL(f);
  });
}

// ---------------- approvals (chat attention) ----------------
async function loadApprovals() {
  const all = await api('/api/approvals').then((r) => r.json()).catch(() => []);
  const pending = all.filter((a) => a.status === 'pending');
  const box = $('attention'); box.innerHTML = '';
  for (const a of pending) {
    const card = document.createElement('div'); card.className = 'card approval';
    card.innerHTML = `<div class="h">Needs your approval — ${a.action}</div><p>${a.detail}</p>
      <div class="row"><button class="yes">Approve</button><button class="no">Reject</button></div>`;
    card.querySelector('.yes').addEventListener('click', () => resolveApproval(a.id, 'approved'));
    card.querySelector('.no').addEventListener('click', () => resolveApproval(a.id, 'rejected'));
    box.appendChild(card);
  }
}
async function resolveApproval(id, decision) {
  await api(`/api/approvals/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) });
  loadApprovals();
  showToast(decision === 'approved'
    ? 'Approved and noted. (Actually carrying it out turns on once your accounts are linked.)'
    : 'Rejected — nothing will happen.');
}

let toastTimer;
function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.classList.add('hidden'), 200); }, 3500);
}

// ---------------- REPORTS + charts ----------------
function setupCharts() {
  if (!window.Chart) return;
  Chart.defaults.color = '#a8a29a';
  Chart.defaults.font.family = "-apple-system, 'Segoe UI', Roboto, sans-serif";
  Chart.defaults.borderColor = 'rgba(237,234,227,0.06)';
}
const CORAL = '#d97757', CORAL_FILL = 'rgba(217,119,87,0.18)';
function baseOpts(extra = {}) {
  return { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
    scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: (v) => '$' + v }, grid: { color: 'rgba(237,234,227,0.06)' } } }, ...extra };
}
function drawLine(id, data) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id), { type: 'line',
    data: { labels: data.map((d) => d.label), datasets: [{ data: data.map((d) => d.value), borderColor: CORAL, backgroundColor: CORAL_FILL, fill: true, tension: 0.35, pointRadius: 2, borderWidth: 2 }] },
    options: baseOpts() });
}
function drawBar(id, data) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id), { type: 'bar',
    data: { labels: data.map((d) => d.label), datasets: [{ data: data.map((d) => d.value), backgroundColor: CORAL, borderRadius: 6, maxBarThickness: 34 }] },
    options: baseOpts() });
}
function drawCustomers(id, custs) {
  if (charts[id]) charts[id].destroy();
  const el = $(id);
  if (!custs.length) { const c = el.getContext('2d'); c.clearRect(0, 0, el.width, el.height); c.fillStyle = '#a8a29a'; c.font = '14px sans-serif'; c.fillText('No customer ratings yet.', 10, 24); return; }
  charts[id] = new Chart(el, { type: 'bar',
    data: { labels: custs.map((c) => c.name || 'unnamed'), datasets: [{ data: custs.map((c) => c.score), backgroundColor: CORAL, borderRadius: 6, maxBarThickness: 30 }] },
    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, max: 10, grid: { color: 'rgba(237,234,227,0.06)' } }, y: { grid: { display: false } } } } });
}
async function loadReports() {
  const d = await api('/api/reports').then((r) => r.json()).catch(() => null);
  if (!d) return;
  $('kpi-day').textContent = usd(d.totals.day);
  $('kpi-week').textContent = usd(d.totals.week);
  $('kpi-month').textContent = usd(d.totals.month);
  const sum = $('rep-summary'), empty = $('rep-empty');
  if (d.latestSummary && d.latestSummary.summary) { sum.textContent = `Report · ${d.latestSummary.day}\n\n${d.latestSummary.summary}`; sum.classList.remove('hidden'); }
  else sum.classList.add('hidden');
  empty.classList.toggle('hidden', d.hasData);
  drawLine('c-daily', d.daily);
  drawBar('c-weekly', d.weekly);
  drawBar('c-monthly', d.monthly);
}
async function addIncome() {
  const amount = prompt('How much did you make? ($)', ''); if (amount === null || amount.trim() === '') return;
  const source = prompt('From what? (e.g. iPhone resale, web gig, YouTube)', '') || '';
  await api('/api/revenue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: parseFloat(amount), source }) });
  loadReports();
}
async function toggleConnectPay() {
  const box = $('pay-connect');
  if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
  const hook = await api('/api/payment-hook').then((r) => r.json()).catch(() => null);
  if (!hook) { box.textContent = 'Could not load connection info.'; box.classList.remove('hidden'); return; }
  const snippet =
`fetch("${hook.url}", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token: "${hook.token}", app: "YourApp", amount: 9.99, email: "buyer@x.com" })
});`;
  window.__paySnippet = snippet;
  box.innerHTML = `<div style="margin-bottom:8px">Add this one call to each app's payment-success code — then every payment shows up here automatically (amounts in USD):</div>
    <pre class="hook-snippet">${esc(snippet)}</pre>
    <button class="btn ghost" id="pay-copy">Copy</button>`;
  box.classList.remove('hidden');
  $('pay-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(window.__paySnippet); showToast('Copied — paste into your app.'); }
    catch { showToast('Copy failed — select it manually.'); }
  });
}
async function genNow() {
  const btn = $('gen-now'); btn.disabled = true; btn.textContent = 'Generating…';
  try { await api('/api/reports/run', { method: 'POST' }); await loadReports(); }
  finally { btn.disabled = false; btn.textContent = 'Generate report now'; }
}

// ---------------- emails / customers / sources ----------------
async function loadEmails() {
  const all = await api('/api/decisions').then((r) => r.json()).catch(() => []);
  const open = all.filter((d) => d.status === 'open');
  const box = $('emails-list'); box.innerHTML = '';
  if (!open.length) { box.innerHTML = '<div class="empty">No emails to handle. Click “Check an email” to try it.</div>'; return; }
  for (const d of open) {
    const card = document.createElement('div'); card.className = 'card decision';
    const opts = (d.options || []).map((o) => `<button class="opt" data-c="${o.replace(/"/g, '&quot;')}">${o}</button>`).join('');
    card.innerHTML = `<div class="h">${impBadge(d.importance)} ${d.subject || '(no subject)'}</div>
      <div class="from">${d.sender || 'unknown'}</div><p>${d.summary || ''}</p>
      <p class="needs">${d.needs ? 'Decide: ' + d.needs : ''}</p><p class="rec">${d.recommend ? 'Suggested: ' + d.recommend : ''}</p>
      <div class="opts">${opts}</div><textarea class="custom" rows="1" placeholder="…or write your own reply"></textarea>`;
    card.querySelectorAll('.opt').forEach((b) => b.addEventListener('click', async () => {
      await api(`/api/decisions/${d.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chosen: b.dataset.c }) });
      loadEmails(); loadApprovals();
    }));
    box.appendChild(card);
  }
}
async function checkEmail() {
  const sender = prompt('From (email):', 'dan@gmail.com'); if (sender === null) return;
  const subject = prompt('Subject:', 'iPhone'); if (subject === null) return;
  const body = prompt('Email text:', 'Hello, I can offer 100 bucks for your iPhone. Ok?'); if (body === null) return;
  await api('/api/email/triage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sender, subject, body }) });
  loadEmails();
}
// ---------------- projects ----------------
async function loadProjects() {
  const projects = await api('/api/projects').then((r) => r.json()).catch(() => []);
  const box = $('projects-list'); box.innerHTML = '';
  if (!projects.length) { box.innerHTML = '<div class="empty">No projects yet. Click “Add project” to link something you built.</div>'; return; }
  for (const p of projects) {
    const el = document.createElement('div'); el.className = 'proj';
    el.innerHTML =
      `<button class="p-del" title="Remove">×</button>
       <div class="p-top"><span class="p-name">${esc(p.name)}</span>
         <span class="p-status">${esc(p.status || 'active')}</span>
         <span class="p-rev">${p.revenue ? usd(p.revenue) : '—'}</span></div>
       ${p.folder ? `<div class="p-url">${esc(p.folder)}</div>` : ''}
       ${p.domain ? `<div class="p-url">${esc(p.domain)}</div>` : ''}
       <div class="p-actions">
         <button class="btn ghost p-needs-btn">Code</button>
         <button class="btn ghost p-stats-btn">See money</button>
         <button class="btn ghost p-money-btn">Add money</button>
         <button class="btn ghost p-chat-btn">Chat</button>
       </div>
       <div class="p-stats hidden"></div><div class="p-needs hidden"></div>`;
    el.querySelector('.p-del').addEventListener('click', async () => {
      await api(`/api/projects/${p.id}/delete`, { method: 'POST' });
      loadProjects();
    });
    el.querySelector('.p-stats-btn').addEventListener('click', (e) => showStats(p.id, el.querySelector('.p-stats'), e.currentTarget));
    el.querySelector('.p-needs-btn').addEventListener('click', (e) => showNeeds(p.id, el.querySelector('.p-needs'), e.currentTarget));
    el.querySelector('.p-chat-btn').addEventListener('click', () => chatAboutProject(p));
    el.querySelector('.p-money-btn').addEventListener('click', (e) =>
      addProjectMoney(p, el.querySelector('.p-stats'), el.querySelector('.p-stats-btn')));
    box.appendChild(el);
  }
}
async function showNeeds(id, box, btn) {
  box.classList.remove('hidden');
  box.textContent = 'Checking what this project needs… (analyzing on the CPU)';
  btn.disabled = true;
  try {
    const { needs, error } = await api(`/api/projects/${id}/needs`).then((r) => r.json());
    box.textContent = error ? error : (needs || 'Nothing obvious missing.');
  } catch (e) { box.textContent = `[error: ${e.message}]`; }
  finally { btn.disabled = false; }
}
async function showCommits(id, box) {
  box.classList.remove('hidden');
  box.textContent = 'Loading recent code changes…';
  try {
    const { commits, error } = await api(`/api/projects/${id}/commits`).then((r) => r.json());
    if (error) { box.textContent = error; return; }
    if (!commits.length) { box.textContent = 'No commits found.'; return; }
    box.innerHTML = commits.map((c) => {
      const d = c.date ? new Date(c.date).toLocaleDateString() : '';
      return `<div class="commit"><span class="c-sha">${esc(c.sha)}</span> ${esc(c.message)} <span class="c-meta">${esc(c.author)} · ${d}</span></div>`;
    }).join('');
  } catch (e) { box.textContent = `[error: ${e.message}]`; }
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function openProjectForm() {
  $('project-form').classList.remove('hidden');
  $('np-name').value = ''; $('np-github').value = ''; $('np-desc').value = '';
  $('np-name').focus();
}
async function saveProject() {
  const name = $('np-name').value.trim();
  if (!name) { showToast('Give the project a name.'); return; }
  await api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      folder: $('np-folder').value.trim(),
      domain: $('np-domain').value.trim(),
    }) });
  $('project-form').classList.add('hidden');
  loadProjects();
}

// ---------------- folder picker ----------------
let pickerPath = null;
async function openPicker(startPath) {
  $('picker').classList.remove('hidden');
  await loadPicker(startPath || null);
}
async function loadPicker(path) {
  const url = path ? `/api/browse?path=${encodeURIComponent(path)}` : '/api/browse';
  const d = await api(url).then((r) => r.json()).catch(() => null);
  const list = $('pk-list');
  if (!d || d.error) { list.innerHTML = `<div class="empty">${esc(d?.error || 'Cannot read that folder.')}</div>`; return; }
  pickerPath = d.path;
  $('pk-path').textContent = d.path;
  $('pk-up').disabled = !d.parent;
  $('pk-up').dataset.parent = d.parent || '';
  list.innerHTML = '';
  if (!d.dirs.length) { list.innerHTML = '<div class="empty">No sub-folders here — you can still use this folder.</div>'; return; }
  for (const dir of d.dirs) {
    const el = document.createElement('div');
    el.className = 'pk-item';
    el.textContent = dir.name;
    el.addEventListener('click', () => loadPicker(dir.path));
    list.appendChild(el);
  }
}
async function showStats(id, box, btn) {
  box.classList.remove('hidden');
  box.textContent = 'Reading this app’s database…';
  btn.disabled = true;
  try {
    const d = await api(`/api/projects/${id}/stats`).then((r) => r.json());
    if (d.error) { box.textContent = d.error; return; }
    const money = d.money != null ? usd(d.money) : '—';
    const users = d.users != null ? d.users : '—';
    const det = d.detected || {};
    const note = d.source === 'app'
      ? `read from ${esc((d.db || '').split(/[\\/]/).pop())}${det.salesTable ? ` · sales: ${esc(det.salesTable)}` : ''}${det.usersTable ? ` · users: ${esc(det.usersTable)}` : ''}`
      : 'this app has no database of its own — tracked here. Use “Add money” to log sales.';
    box.innerHTML = `<div class="stat-row"><span>Money made</span><b>${money}</b></div>
      <div class="stat-row"><span>Users</span><b>${users}</b></div>
      <div class="stat-note">${note}</div>`;
  } catch (e) { box.textContent = `[error: ${e.message}]`; }
  finally { btn.disabled = false; }
}

// Log money for this project (kept in the assistant's own records).
async function addProjectMoney(p, box, statsBtn) {
  const amount = prompt(`How much did "${p.name}" make? ($)`, '');
  if (amount === null || amount.trim() === '') return;
  const buyer = prompt('Buyer email (optional):', '') || '';
  await api('/api/revenue', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: parseFloat(amount) || 0, source: p.name, note: buyer }) });
  showToast('Added — it is in your money graphs too.');
  showStats(p.id, box, statsBtn);
}

// Open a fresh chat focused on this project.
function chatAboutProject(p) {
  newChat();
  cInput.value = `About my project "${p.name}"${p.folder ? ` (folder: ${p.folder})` : ''}: `;
  autoGrow();
  cInput.focus();
}
async function loadSources() {
  // YouTube URL
  const yt = await api('/api/youtube').then((r) => r.json()).catch(() => ({ url: null }));
  $('yt-url').value = yt.url || '';
  const badge = $('yt-badge');
  badge.textContent = yt.url ? 'linked' : 'not linked';
  badge.className = 'badge ' + (yt.url ? 'on' : 'off');
}
async function saveYouTube() {
  const url = $('yt-url').value.trim();
  if (!url) { showToast('Paste your channel URL first.'); return; }
  await api('/api/youtube', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
  showToast('Channel saved — I know your account now.');
  loadSources();
}
async function analyzeYouTube() {
  const out = $('yt-analysis');
  out.classList.remove('hidden'); out.textContent = 'Analyzing on the CPU… one moment.';
  const btn = $('yt-analyze'); btn.disabled = true;
  try {
    const { analysis, error } = await api('/api/youtube/analyze', { method: 'POST' }).then((r) => r.json());
    out.textContent = analysis || `[${error || 'error'}]`;
  } catch (e) { out.textContent = `[error: ${e.message}]`; }
  finally { btn.disabled = false; }
}
// ---------------- sidebar ----------------
function openSidebar() { $('sidebar').classList.add('open'); $('scrim').classList.add('show'); }
function closeSidebar() { $('sidebar').classList.remove('open'); $('scrim').classList.remove('show'); }

// ---------------- wiring ----------------
function autoGrow() { cInput.style.height = 'auto'; cInput.style.height = Math.min(cInput.scrollHeight, 200) + 'px'; }
function wire() {
  composer.addEventListener('submit', (e) => { e.preventDefault(); const t = cInput.value.trim(); cInput.value = ''; autoGrow(); sendMessage(t); });
  cInput.addEventListener('input', autoGrow);
  cInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); composer.requestSubmit(); } });
  cPick.addEventListener('click', () => cFile.click());
  cFile.addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });

  // device pairing
  $('pair-qr-btn').addEventListener('click', showPairQr);
  $('pair-qr-cancel').addEventListener('click', cancelPairQr);

  // model dropdown
  mBtn.addEventListener('click', (e) => { e.stopPropagation(); mMenu.classList.toggle('hidden'); });
  document.addEventListener('click', (e) => { if (!e.target.closest('[data-modelselect]')) mMenu.classList.add('hidden'); });
  document.addEventListener('paste', (e) => { for (const it of e.clipboardData?.items || []) if (it.type.startsWith('image/')) handleFiles([it.getAsFile()]); });

  // sidebar view navigation (NO chat injection)
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('btn-new').addEventListener('click', newChat);
  $('btn-clear').addEventListener('click', clearChat);

  // reports actions
  $('add-income').addEventListener('click', addIncome);
  $('connect-pay').addEventListener('click', toggleConnectPay);
  $('gen-now').addEventListener('click', genNow);
  $('check-email').addEventListener('click', checkEmail);

  // projects actions
  $('add-project').addEventListener('click', openProjectForm);
  $('np-save').addEventListener('click', saveProject);
  $('np-cancel').addEventListener('click', () => $('project-form').classList.add('hidden'));
  $('np-browse').addEventListener('click', () => openPicker($('np-folder').value.trim() || null));
  $('pk-up').addEventListener('click', (e) => { const up = e.currentTarget.dataset.parent; if (up) loadPicker(up); });
  $('pk-cancel').addEventListener('click', () => $('picker').classList.add('hidden'));
  $('pk-use').addEventListener('click', () => {
    if (pickerPath) { $('np-folder').value = pickerPath; if (!$('np-name').value.trim()) $('np-name').value = pickerPath.split(/[\\/]/).pop(); }
    $('picker').classList.add('hidden');
  });

  // welcome quick chips
  document.querySelectorAll('.q').forEach((q) => q.addEventListener('click', () => {
    const a = q.dataset.act;
    if (a === 'money') showView('reports');
    else if (a === 'email') showView('emails');
    else if (a === 'rate') sendMessage('Which of my open emails or problems are most important to answer first?');
    else if (a === 'views') sendMessage('Why are my video views low? What should I check?');
  }));

  // data sources actions
  $('yt-save').addEventListener('click', saveYouTube);
  $('yt-analyze').addEventListener('click', analyzeYouTube);
  $('btn-menu').addEventListener('click', openSidebar);
  $('scrim').addEventListener('click', closeSidebar);
}

boot();
