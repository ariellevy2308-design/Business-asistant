import { db } from './db.js';

// The approval gate. The assistant can REQUEST an action, but it only becomes a
// pending item here — it never runs on its own. You approve or reject each one.
// (Even 'approved' does nothing yet: actually executing actions is a later,
// separately-built, still-gated phase. Right now the whole system is read-only.)

export function createApproval(action, detail) {
  const info = db.prepare(
    'INSERT INTO approvals (action, detail, status, created_at) VALUES (?, ?, ?, ?)'
  ).run(action, detail, 'pending', Date.now());
  return info.lastInsertRowid;
}

export function listApprovals(status) {
  return status
    ? db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY id DESC').all(status)
    : db.prepare('SELECT * FROM approvals ORDER BY id DESC LIMIT 50').all();
}

export function resolveApproval(id, status) {
  db.prepare('UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ?')
    .run(status, Date.now(), id);
}
