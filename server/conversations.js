import { db } from './db.js';

// Separate chat threads. Starting a new chat never deletes an old one.

export function createConversation() {
  const info = db.prepare('INSERT INTO conversations (title, created_at, updated_at) VALUES (?, ?, ?)')
    .run(null, Date.now(), Date.now());
  return Number(info.lastInsertRowid);
}

// Only threads that actually have messages, newest first.
export function listConversations() {
  return db.prepare(`
    SELECT c.id, COALESCE(c.title, 'New chat') AS title, c.updated_at
    FROM conversations c
    WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)
    ORDER BY c.updated_at DESC
    LIMIT 30
  `).all();
}

export function getMessages(conversationId) {
  return db.prepare(
    'SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC LIMIT 200'
  ).all(Number(conversationId));
}

export function deleteConversation(id) {
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(Number(id));
  db.prepare('DELETE FROM conversations WHERE id = ?').run(Number(id));
}

// Name the thread after its first message, and bump its "last used" time.
export function touchConversation(id, firstUserText) {
  const row = db.prepare('SELECT title FROM conversations WHERE id = ?').get(Number(id));
  if (row && !row.title && firstUserText) {
    db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
      .run(String(firstUserText).slice(0, 60), Date.now(), Number(id));
  } else {
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), Number(id));
  }
}
