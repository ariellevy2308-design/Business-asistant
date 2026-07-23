'use strict';

const $ = (id) => document.getElementById(id);
const api = (url, opts) => fetch(url, { credentials: 'same-origin', ...opts });
const ils = (n) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 0 }).format(n || 0);

// composer (one instance, moved between home & dock)
const composer = $('composer-tpl').content.firstElementChild.cloneNode(true);
const cInput = composer.querySelector('[data-input]');
const cSend = composer.querySelector('[data-send]');
const cPick = composer.querySelector('[data-pick]');
const cFile = composer.querySelector('[data-file]');
const cAttach = composer.querySelector('[data-attach]');

let attachments = [];
let hasConversation = false;
const charts = {};

const VIEW_TITLES = { chat: 'Assistant', reports: 'Money & reports', emails: 'Emails', priorities: 'Priorities', projects: 'Projects', sources: 'Data sources' };
const impLevel = (n) => (n >= 8 ? 'high' : n >= 5 ? 'med' : 'low');
const impBadge = (n) => (n ? `<span class="imp imp-${impLevel(n)}">${n}/10</span>` : '');

// ---------------- boot ----------------
async function boot() {
  const s = await api('/api/status').then((r) => r.json()).catch(() => ({}));
  if (s.requirePin && !s.authed) {
    const pw = prompt('Enter your PIN:');
    if (pw) await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
  }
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
  if (name === 'reports') loadReports();
  if (name === 'emails') loadEmails();
  if (name === 'priorities') loadPriorities();
  if (name === 'sources') loadSources();
  if (name === 'projects') loadProjects();
  closeSidebar();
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
async function loadMessages() {
  const rows = await api('/api/messages').then((r) => r.json()).catch(() => []);
  $('conversation').innerHTML = '';
  if (rows.length) { enterConversation(); for (const m of rows) addMsg(m.role === 'assistant' ? 'assistant' : 'user', m.content); }
  else resetToWelcome();
  renderRecents(rows);
}
function renderRecents(rows) {
  const box = $('recents');
  const first = rows.find((m) => m.role === 'user');
  if (!first) { box.innerHTML = '<div class="empty">No recent chats</div>'; return; }
  const title = first.content.slice(0, 30) + (first.content.length > 30 ? '…' : '');
  box.innerHTML = `<div class="r"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.8 7.2L3 20l1.3-4.1A8.4 8.4 0 1 1 21 11.5Z"/></svg> ${title}</div>`;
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
    const res = await api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text, images: imgs, model: chatModel }) });
    if (!res.ok) { bubble.textContent = '[error]'; bubble.parentElement.classList.remove('thinking'); return; }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let full = '';
    bubble.parentElement.classList.remove('thinking'); bubble.textContent = '';
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      full += dec.decode(value, { stream: true });
      bubble.textContent = full.replace(/<<ACTION:[^>]*>>/g, '').trim();
      $('conversation').scrollTop = $('conversation').scrollHeight; }
  } catch (e) { bubble.textContent = `[connection error: ${e.message}]`; bubble.parentElement.classList.remove('thinking'); }
  finally { cSend.disabled = false; loadApprovals(); }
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
    scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: (v) => '₪' + v }, grid: { color: 'rgba(237,234,227,0.06)' } } }, ...extra };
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
  $('kpi-day').textContent = ils(d.totals.day);
  $('kpi-week').textContent = ils(d.totals.week);
  $('kpi-month').textContent = ils(d.totals.month);
  const sum = $('rep-summary'), empty = $('rep-empty');
  if (d.latestSummary && d.latestSummary.summary) { sum.textContent = `Report · ${d.latestSummary.day}\n\n${d.latestSummary.summary}`; sum.classList.remove('hidden'); }
  else sum.classList.add('hidden');
  empty.classList.toggle('hidden', d.hasData);
  drawLine('c-daily', d.daily);
  drawBar('c-weekly', d.weekly);
  drawBar('c-monthly', d.monthly);
  drawCustomers('c-radar', d.customers);
}
async function addIncome() {
  const amount = prompt('How much did you make? (₪)', ''); if (amount === null || amount.trim() === '') return;
  const source = prompt('From what? (e.g. iPhone resale, web gig, YouTube)', '') || '';
  await api('/api/revenue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: parseFloat(amount), source }) });
  loadReports();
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
// ---------------- projects + about-me ----------------
let profileText = '';
async function loadProjects() {
  const [projects, prof] = await Promise.all([
    api('/api/projects').then((r) => r.json()).catch(() => []),
    api('/api/profile').then((r) => r.json()).catch(() => ({ profile: '' })),
  ]);
  profileText = prof.profile || '';

  const card = $('profile-card');
  if (profileText) { card.textContent = `About you\n\n${profileText}`; card.classList.remove('hidden'); }
  else card.classList.add('hidden');

  const box = $('projects-list'); box.innerHTML = '';
  if (!projects.length) { box.innerHTML = '<div class="empty">No projects yet. Click “Add project” to link something you built.</div>'; return; }
  for (const p of projects) {
    const el = document.createElement('div'); el.className = 'proj';
    el.innerHTML =
      `<button class="p-del" title="Remove">×</button>
       <div class="p-top"><span class="p-name">${esc(p.name)}</span>
         <span class="p-status">${esc(p.status || 'active')}</span>
         <span class="p-rev">${p.revenue ? ils(p.revenue) : '—'}</span></div>
       ${p.description ? `<div class="p-desc">${esc(p.description)}</div>` : ''}
       ${p.url ? `<div class="p-url">${esc(p.url)}</div>` : ''}`;
    el.querySelector('.p-del').addEventListener('click', async () => {
      await api(`/api/projects/${p.id}/delete`, { method: 'POST' });
      loadProjects();
    });
    box.appendChild(el);
  }
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

async function addProjectFlow() {
  const name = prompt('Project name:'); if (!name) return;
  const description = prompt('What is it? (short description)') || '';
  const url = prompt('Link (optional):') || '';
  const revenue = prompt('How much has it made? (₪, 0 if none)', '0') || '0';
  const status = prompt('Status: active / paused / done / idea', 'active') || 'active';
  await api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description, url, revenue: parseFloat(revenue) || 0, status }) });
  loadProjects();
}
function openProfileEditor() {
  $('profile-text').value = profileText;
  $('profile-editor').classList.remove('hidden');
  $('profile-text').focus();
}
async function saveProfile() {
  const text = $('profile-text').value.trim();
  await api('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: text }) });
  $('profile-editor').classList.add('hidden');
  showToast('Saved — I know your background now.');
  loadProjects();
}
async function analyzeProjectsFlow() {
  const out = $('projects-analysis');
  out.classList.remove('hidden'); out.textContent = 'Analyzing on the CPU… (this runs on your i9, give it a moment)';
  const btn = $('analyze-projects'); btn.disabled = true;
  try {
    const { analysis } = await api('/api/projects/analyze', { method: 'POST' }).then((r) => r.json());
    out.textContent = analysis || 'No analysis.';
  } catch (e) { out.textContent = `[error: ${e.message}]`; }
  finally { btn.disabled = false; }
}

async function loadPriorities() {
  const all = await api('/api/decisions').then((r) => r.json()).catch(() => []);
  const open = all.filter((d) => d.status === 'open'); // server sorts by importance desc
  const box = $('priorities-list'); box.innerHTML = '';
  if (!open.length) { box.innerHTML = '<div class="empty">Nothing to prioritize yet. Add an email in “Emails” → “Check an email”.</div>'; return; }
  for (const d of open) {
    const el = document.createElement('div'); el.className = 'row-item prio';
    el.innerHTML = `${impBadge(d.importance) || '<span class="imp imp-low">—</span>'}
      <div class="p-body"><div class="t">${esc(d.subject || '(no subject)')}</div>
      <div class="s">${esc(d.sender || '')}${d.needs ? ' · ' + esc(d.needs) : (d.summary ? ' · ' + esc(d.summary) : '')}</div></div>`;
    box.appendChild(el);
  }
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

  // model dropdown
  mBtn.addEventListener('click', (e) => { e.stopPropagation(); mMenu.classList.toggle('hidden'); });
  document.addEventListener('click', (e) => { if (!e.target.closest('[data-modelselect]')) mMenu.classList.add('hidden'); });
  document.addEventListener('paste', (e) => { for (const it of e.clipboardData?.items || []) if (it.type.startsWith('image/')) handleFiles([it.getAsFile()]); });

  // sidebar view navigation (NO chat injection)
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('btn-new').addEventListener('click', async () => { await api('/api/new-chat', { method: 'POST' }); clearAttachments(); resetToWelcome(); renderRecents([]); showView('chat'); });

  // reports actions
  $('add-income').addEventListener('click', addIncome);
  $('gen-now').addEventListener('click', genNow);
  $('check-email').addEventListener('click', checkEmail);

  // projects actions
  $('add-project').addEventListener('click', addProjectFlow);
  $('edit-profile').addEventListener('click', openProfileEditor);
  $('profile-save').addEventListener('click', saveProfile);
  $('profile-cancel').addEventListener('click', () => $('profile-editor').classList.add('hidden'));
  $('analyze-projects').addEventListener('click', analyzeProjectsFlow);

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
