import { db } from '../db.js';
import { encrypt, decrypt } from '../security.js';

// READ-ONLY email connector.
//
// When you link email later, OAuth credentials are stored here — AES-256-GCM
// encrypted, on your PC only. The scope requested will be READ-ONLY
// (gmail.readonly). The app can READ to help you (summarize, spot customers,
// draft replies for your approval) but can NEVER send or delete on its own.

export function saveGmailCreds(credsObject) {
  db.prepare(
    `INSERT INTO connectors (name, status, credentials, updated_at)
     VALUES ('gmail', 'connected', ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       status = 'connected', credentials = excluded.credentials, updated_at = excluded.updated_at`
  ).run(encrypt(JSON.stringify(credsObject)), Date.now());
}

export function getGmailCreds() {
  const row = db.prepare("SELECT credentials FROM connectors WHERE name='gmail'").get();
  if (!row?.credentials) return null;
  return JSON.parse(decrypt(row.credentials));
}

// Placeholder read — wired to the Gmail API (read-only) in a later step.
export async function getInboxSummary() {
  if (!getGmailCreds()) {
    throw new Error('Email is not linked yet. Add read-only OAuth credentials to enable it.');
  }
  throw new Error('Email fetch not implemented yet (connect-later phase).');
}
