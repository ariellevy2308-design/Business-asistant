import { db, getSetting, setSetting } from './db.js';
import { ollamaChat } from './ollama.js';
import { config } from './config.js';

// Projects the owner has built + an "about me" profile. The assistant uses both
// to understand who the owner is and to analyze what's working.

export function listProjects() {
  return db.prepare('SELECT * FROM projects ORDER BY id DESC').all();
}

export function addProject(p) {
  const info = db.prepare(
    `INSERT INTO projects (name, description, status, url, revenue, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    String(p.name || '').slice(0, 120),
    String(p.description || '').slice(0, 1000),
    String(p.status || 'active'),
    String(p.url || '').slice(0, 300),
    Number(p.revenue) || 0,
    String(p.notes || '').slice(0, 1000),
    Date.now()
  );
  return info.lastInsertRowid;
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
