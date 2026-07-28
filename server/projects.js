import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { db, getSetting, setSetting } from './db.js';
import { ollamaChat } from './ollama.js';
import { config } from './config.js';

// Projects the owner has built + an "about me" profile. The assistant uses both
// to understand who the owner is and to analyze what's working.

export function listProjects() {
  return db.prepare('SELECT * FROM projects ORDER BY id DESC').all();
}

export function addProject(p) {
  const s = (v, n = 300) => String(v || '').slice(0, n);
  const info = db.prepare(
    `INSERT INTO projects (name, description, status, github, domain, folder, db_file, sales_table, amount_col, users_table, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    s(p.name, 120), s(p.description, 1000), s(p.status || 'active', 20),
    s(p.github), s(p.domain), s(p.folder), s(p.db_file), s(p.sales_table, 80), s(p.amount_col, 80), s(p.users_table, 80),
    Date.now()
  );
  return info.lastInsertRowid;
}

// ---- Auto-detect an app's database from its folder ----
function findDbFile(folder) {
  if (!folder) return null;
  for (const dir of [folder, join(folder, 'data'), join(folder, 'db'), join(folder, 'server')]) {
    try {
      for (const f of readdirSync(dir)) {
        if (/\.(db|sqlite3?|sqlite)$/i.test(f)) return join(dir, f);
      }
    } catch { /* dir missing */ }
  }
  return null;
}
// Guess which tables hold sales and users, and which column is the amount.
function detectTables(adb) {
  const tables = adb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  const pick = (words) => tables.find((t) => words.some((w) => t.toLowerCase().includes(w)));
  const salesT = pick(['payment', 'sale', 'revenue', 'order', 'transaction', 'invoice', 'purchase', 'booking']);
  const usersT = pick(['user', 'customer', 'account', 'member', 'client']);
  let amountCol = null;
  if (salesT) {
    const cols = adb.prepare(`PRAGMA table_info(${salesT.replace(/[^a-zA-Z0-9_]/g, '')})`).all().map((c) => c.name);
    amountCol = cols.find((c) => /amount|total|price|sum|value|paid|cost/i.test(c)) || null;
  }
  return { salesT, usersT, amountCol, tables };
}

// Read one app's OWN database for its money + user count (all local, read-only).
export function getProjectStats(id) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(id));
  if (!p) throw new Error('Project not found.');

  const clean = (v) => String(v || '').replace(/[^a-zA-Z0-9_]/g, '');
  const dbPath = p.db_file
    ? (isAbsolute(p.db_file) ? p.db_file : join(p.folder || '', p.db_file))
    : findDbFile(p.folder);

  // 1) If the app has its own database with sales/users, read that.
  if (dbPath) {
    let adb = null;
    try {
      adb = new DatabaseSync(dbPath, { readOnly: true });
      const auto = detectTables(adb);
      const salesT = p.sales_table || auto.salesT;
      const usersT = p.users_table || auto.usersT;
      if (salesT || usersT) {
        const amountCol = p.amount_col || auto.amountCol || 'amount';
        const out = {
          source: 'app', db: dbPath, money: 0, users: 0,
          detected: { salesTable: salesT || null, usersTable: usersT || null, amountColumn: salesT ? amountCol : null },
        };
        if (salesT) out.money = adb.prepare(`SELECT COALESCE(SUM(${clean(amountCol)}), 0) AS s FROM ${clean(salesT)}`).get().s;
        if (usersT) out.users = adb.prepare(`SELECT COUNT(*) AS n FROM ${clean(usersT)}`).get().n;
        return out;
      }
    } catch { /* fall through to our own records */ }
    finally { if (adb) { try { adb.close(); } catch { /* ignore */ } } }
  }

  // 2) Otherwise the assistant keeps this project's money itself — starts at 0.
  const row = db.prepare(
    `SELECT COALESCE(SUM(amount), 0) AS money, COUNT(DISTINCT NULLIF(note, '')) AS users
     FROM revenue WHERE source = ?`
  ).get(p.name);
  return { source: 'assistant', money: row.money, users: row.users, detected: null };
}

// List a local project's files (for the Code helper).
function listLocalFiles(folder, max = 200) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 3 || out.length >= max) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= max) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else out.push(relative(folder, full));
    }
  };
  walk(folder, 0);
  return out;
}

// Parse "github.com/owner/repo" out of any GitHub URL.
function parseRepo(url) {
  const m = String(url || '').match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/, '') };
}

// Analyze the repo's structure + README and say what code/features it still needs.
export async function getProjectNeeds(id) {
  const p = db.prepare('SELECT name, github, folder FROM projects WHERE id = ?').get(Number(id));
  if (!p) throw new Error('Project not found.');

  let files = [];
  let readme = '';

  // Prefer the local folder (works for private projects); fall back to GitHub.
  if (p.folder && existsSync(p.folder)) {
    files = listLocalFiles(p.folder);
    for (const name of ['README.md', 'readme.md', 'README.txt']) {
      const rp = join(p.folder, name);
      if (existsSync(rp)) { try { readme = readFileSync(rp, 'utf8').slice(0, 1500); } catch { /* ignore */ } break; }
    }
  } else {
    const repo = parseRepo(p.github);
    if (!repo) throw new Error('No folder or GitHub link on this project.');
    const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
    const headers = { 'User-Agent': 'business-assistant', Accept: 'application/vnd.github+json' };
    const tr = await fetch(`${base}/git/trees/HEAD?recursive=1`, { headers });
    if (!tr.ok) throw new Error(tr.status === 404 ? 'Repo not found or private.' : `GitHub error ${tr.status}`);
    const tree = await tr.json();
    files = (tree.tree || []).filter((t) => t.type === 'blob').map((t) => t.path).slice(0, 200);
    try {
      const rr = await fetch(`${base}/readme`, { headers });
      if (rr.ok) { const j = await rr.json(); readme = Buffer.from(j.content || '', 'base64').toString('utf8').slice(0, 1500); }
    } catch { /* no readme */ }
  }

  const messages = [
    { role: 'system', content: 'You are a pragmatic senior developer. From a project\'s file list and README, say what is MISSING or needs to be added for it to actually work and ship. Be concrete: name specific files/features/code (e.g. "no auth", "no error handling", "README mentions payments but no payment route", "no tests", "no .env.example"). Give a short prioritized checklist of what to add. No emojis.' },
    { role: 'user', content: `Project: ${p.name}\nFiles:\n${files.join('\n')}\n\nREADME:\n${readme || '(none)'}` },
  ];
  return ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
}

// Recent commits for a project's linked repo (public repos; private needs a token).
export async function getProjectCommits(id) {
  const p = db.prepare('SELECT github FROM projects WHERE id = ?').get(Number(id));
  const repo = parseRepo(p?.github);
  if (!repo) throw new Error('No GitHub link on this project.');
  const r = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/commits?per_page=8`, {
    headers: { 'User-Agent': 'business-assistant', Accept: 'application/vnd.github+json' },
  });
  if (!r.ok) {
    throw new Error(r.status === 404 ? 'Repo not found or private (private repos need a token).' : `GitHub error ${r.status}`);
  }
  const data = await r.json();
  return data.map((c) => ({
    sha: (c.sha || '').slice(0, 7),
    message: (c.commit?.message || '').split('\n')[0],
    author: c.commit?.author?.name || '',
    date: c.commit?.author?.date || '',
  }));
}

export function deleteProject(id) {
  db.prepare('DELETE FROM projects WHERE id = ?').run(Number(id));
}

export function getProfile() { return getSetting('profile') || ''; }
export function setProfile(text) { setSetting('profile', String(text || '').slice(0, 4000)); }

// Analyze the portfolio (runs on the task model → i9 CPU).
export async function analyzeProjects() {
  const projects = listProjects();
  const profile = getProfile();
  if (!projects.length) {
    return 'No projects added yet. Add a few (with what each made) and I will find the pattern behind your winners and where the money is.';
  }
  const list = projects.map((p) =>
    `- ${p.name} [${p.status}] revenue ${p.revenue}${p.url ? ` (${p.url})` : ''}: ${p.description || ''}${p.notes ? ` — ${p.notes}` : ''}`
  ).join('\n');

  const messages = [
    { role: 'system', content: 'You are a sharp business analyst. From the owner\'s background and their projects, work out: which projects made the most money, what the winners have in common (the pattern), which to drop, and 3 concrete money-making next steps. Give an overall portfolio score X/10 with one reason. No emojis. Be concrete and short.' },
    { role: 'user', content: `About the owner:\n${profile || '(not provided yet)'}\n\nProjects:\n${list}` },
  ];
  return ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
}
