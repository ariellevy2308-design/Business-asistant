import { db } from './db.js';
import { ollamaChat } from './ollama.js';
import { listConnectors } from './connectors/index.js';
import { createApproval } from './approval.js';
import { getProfile, listProjects } from './projects.js';
import { touchConversation } from './conversations.js';

const SYSTEM_PROMPT = `You are Ariel's private assistant, running locally on his own PC. Behave like a normal, friendly assistant — natural and relaxed.

HOW TO BEHAVE
- Just have a normal conversation. If he says "hi" or chats casually, reply naturally and briefly, and maybe ask what he'd like to do. Do NOT launch into analysis, plans, or ratings.
- Only analyze the business, rate the IMPORTANCE of an email or problem (1-10, how urgent/worth answering), or give money advice WHEN HE ASKS for it. Do exactly what he asked — nothing extra.
- Do NOT rate customers as people. If you rate, rate the importance of their email/problem.
- Never give a rating or score unless he asked for one.
- Keep replies short and to the point. No lectures, no forced recommendations.
- Write plainly and professionally. Do not use emojis.
- You are fully capable of the business tasks (find why things work, rate customers, review money, read emails) — but you wait to be asked.

HARD RULES
1. You can read and analyze, but never take a real-world action yourself (no sending email/messages, posting, booking, spending, changing settings).
2. The <<ACTION>> line is ONLY for concrete real-world actions he explicitly wants carried out (e.g. "send this email", "post this", "book that"). Use it almost never.
   - NEVER use it for answering questions, giving ideas, brainstorming, advice, plans, or ratings. Those are just normal replies — no ACTION line.
   - Only if a real external action is clearly requested, end your reply with EXACTLY ONE line:
     <<ACTION: short title | one sentence describing exactly what to do>>
   - When in doubt, do NOT add it. Just reply normally.
3. All data stays on this machine. Never suggest sending his data to any outside service.`;

// Build a short live-context block so the model knows what data is available.
export function buildContext() {
  const lines = [];
  const profile = getProfile();
  if (profile) lines.push(`About the owner: ${profile.slice(0, 600)}`);
  const projs = listProjects();
  if (projs.length) lines.push(`Their projects: ${projs.map((p) => `${p.name} (${p.status}, made ${p.revenue})`).join('; ')}.`);
  const connectors = listConnectors();
  const connected = connectors.filter((c) => c.status === 'connected').map((c) => c.name);
  lines.push(
    connected.length
      ? `Connected data sources: ${connected.join(', ')}.`
      : 'Connected data sources: none yet (YouTube and email are not linked).'
  );
  const cust = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(revenue), 0) AS rev FROM customers').get();
  lines.push(`Customers on file: ${cust.n}. Total tracked revenue: ${cust.rev}.`);
  return lines.join('\n');
}

// Strip any "data:image/...;base64," prefix — Ollama wants raw base64.
function cleanImages(images) {
  return (images || [])
    .map((s) => String(s).replace(/^data:[^,]+,/, ''))
    .filter(Boolean);
}

// Handle one chat turn. Persists messages, streams the reply, and if the model
// requested an action, records it in the approval gate (it does NOT run).
// `images` are base64 photos attached to this message (for the vision model).
export async function chat(userText, { onToken, images, model, conversationId } = {}) {
  const imgs = cleanImages(images);
  const stored = imgs.length ? `${userText || ''} [${imgs.length} photo attached]`.trim() : userText;
  db.prepare('INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(conversationId, 'user', stored, Date.now());
  touchConversation(conversationId, stored);

  // Only this thread's history — separate chats stay separate.
  const history = db
    .prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 20')
    .all(conversationId)
    .reverse();

  const messages = [
    { role: 'system', content: `${SYSTEM_PROMPT}\n\nLIVE CONTEXT:\n${buildContext()}` },
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    })),
  ];

  // Attach photos to the current (last) user message so the model can see them.
  if (imgs.length) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') { messages[i].images = imgs; break; }
    }
  }

  const reply = await ollamaChat(messages, { onToken, model });

  db.prepare('INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(conversationId, 'assistant', reply, Date.now());

  // Did the assistant request an action? Record it as pending (never auto-run).
  const match = reply.match(/<<ACTION:\s*([^|]+)\|\s*([^>]+)>>/);
  if (match) createApproval(match[1].trim(), match[2].trim());

  return reply;
}
