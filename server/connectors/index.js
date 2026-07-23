import { db } from '../db.js';

const KNOWN = ['youtube', 'gmail'];

// Returns the status of each data source, creating rows for known ones on first use.
export function listConnectors() {
  for (const name of KNOWN) {
    const exists = db.prepare('SELECT 1 FROM connectors WHERE name = ?').get(name);
    if (!exists) {
      db.prepare('INSERT INTO connectors (name, status, updated_at) VALUES (?, ?, ?)')
        .run(name, 'disconnected', Date.now());
    }
  }
  return db.prepare('SELECT name, status, updated_at FROM connectors ORDER BY name').all();
}
