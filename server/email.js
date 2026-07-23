import { db } from './db.js';
import { ollamaChat } from './ollama.js';
import { config } from './config.js';

// Read ONE incoming email and work out: what it wants, what you must decide, and
// 2-4 short reply OPTIONS with a recommendation. Returns a structured object.
// (Reading only — it never sends. Sending a chosen reply is a separate gated step.)

const TRIAGE_PROMPT = `You are triaging ONE incoming email/problem for the business owner. Read it and reply in EXACTLY this format and nothing else:

IMPORTANCE: <1-10> — <why this matters, one short line>
SUMMARY: <one sentence — what the sender wants>
NEEDS: <what the owner must decide, one short line>
OPTIONS:
- <short reply option>
- <short reply option>
- <short reply option>
RECOMMEND: <which option you'd choose and why, one short line>

Rules:
- IMPORTANCE rates how important/urgent THIS email or problem is to answer: 10 = urgent or high-value, must answer now; 1 = trivial, can ignore. Rate the email/problem, NOT the person.
- 2 to 4 options, each a short action like "Accept the offer", "Counter at $120", "Ask what condition it's in", "Decline politely", "Don't reply".
- Base everything on THIS email's content. Be practical and money-aware.`;

function parseTriage(text) {
  const grab = (re) => (text.match(re)?.[1] || '').trim();
  const summary = grab(/SUMMARY:\s*(.+)/i);
  const needs = grab(/NEEDS:\s*(.+)/i);
  const recommend = grab(/RECOMMEND:\s*(.+)/i);
  const impNum = Number((text.match(/IMPORTANCE:\s*(\d+)/i) || [])[1]);
  const importance = Number.isFinite(impNum) ? Math.min(10, Math.max(1, impNum)) : null;
  const impReason = grab(/IMPORTANCE:\s*\d+\s*[—\-–:]\s*(.+)/i);
  const optsBlock = text.split(/OPTIONS:/i)[1]?.split(/RECOMMEND:/i)[0] || '';
  const options = optsBlock
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter((l) => l.length > 1)
    .slice(0, 4);
  return { summary, needs, recommend, options, importance, impReason };
}

export async function triageEmail({ sender, subject, body }) {
  const messages = [
    { role: 'system', content: TRIAGE_PROMPT },
    { role: 'user', content: `From: ${sender || 'unknown'}\nSubject: ${subject || '(none)'}\n\n${body || ''}` },
  ];
  const raw = await ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
  const parsed = parseTriage(raw);
  if (!parsed.options.length) {
    parsed.options = ['Write my own reply', "Don't reply"];
  }

  const info = db.prepare(
    `INSERT INTO decisions (source, sender, subject, body, summary, needs, options, recommend, importance, status, created_at)
     VALUES ('email', ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
  ).run(
    sender || '', subject || '', body || '',
    parsed.summary, parsed.needs, JSON.stringify(parsed.options), parsed.recommend, parsed.importance,
    Date.now()
  );
  return { id: info.lastInsertRowid, ...parsed };
}

export function listDecisions(status) {
  // Most important first, then newest.
  const order = 'ORDER BY COALESCE(importance, 0) DESC, id DESC';
  const rows = status
    ? db.prepare(`SELECT * FROM decisions WHERE status = ? ${order}`).all(status)
    : db.prepare(`SELECT * FROM decisions ${order} LIMIT 50`).all();
  return rows.map((r) => ({ ...r, options: JSON.parse(r.options || '[]') }));
}

export function resolveDecision(id, chosen) {
  db.prepare('UPDATE decisions SET status = ?, chosen = ?, resolved_at = ? WHERE id = ?')
    .run('resolved', chosen, Date.now(), id);
}
