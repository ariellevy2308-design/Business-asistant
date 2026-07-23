import { db } from '../db.js';
import { encrypt, decrypt } from '../security.js';
import { ollamaChat } from '../ollama.js';
import { config } from '../config.js';

// Save just the channel URL (the simple "know my account" step, no API needed yet).
export function saveYouTubeUrl(url) {
  db.prepare(
    `INSERT INTO connectors (name, status, credentials, updated_at)
     VALUES ('youtube', 'connected', ?, ?)
     ON CONFLICT(name) DO UPDATE SET status='connected', credentials=excluded.credentials, updated_at=excluded.updated_at`
  ).run(encrypt(JSON.stringify({ url })), Date.now());
}
export function getYouTubeUrl() {
  const row = db.prepare("SELECT credentials FROM connectors WHERE name='youtube'").get();
  if (!row?.credentials) return null;
  try { return JSON.parse(decrypt(row.credentials)).url || null; } catch { return null; }
}

// Analyze the channel. Runs ONLY when the user clicks Analyze. Without the API key
// there are no real view numbers yet, so it's honest about that and still helps.
export async function analyzeYouTube() {
  const url = getYouTubeUrl();
  if (!url) return 'No channel yet. Paste your YouTube URL and save it first.';
  const messages = [
    { role: 'system', content: 'You are a YouTube growth analyst. The owner gave their channel URL, but the YouTube API is not connected, so you have NO real view/CTR/retention numbers. In 2 short lines, say what you will analyze once the API key is added (best vs worst videos and WHY, thumbnails, length, posting time). Then give 3 concrete general growth tips. No emojis. Keep it short.' },
    { role: 'user', content: `My channel: ${url}` },
  ];
  return ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
}

// READ-ONLY YouTube connector.
//
// When you're ready to link YouTube (a later step), this is where OAuth credentials
// get stored — AES-256-GCM encrypted, on your PC only. The scopes requested will be
// READ-ONLY (youtube.readonly + yt-analytics.readonly). We will NEVER request upload
// or manage scopes, so the app is physically unable to change your channel.
//
// See PLANNING.md for the full data model (impressions, CTR, retention, etc.).

export function saveYouTubeCreds(credsObject) {
  db.prepare(
    `INSERT INTO connectors (name, status, credentials, updated_at)
     VALUES ('youtube', 'connected', ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       status = 'connected', credentials = excluded.credentials, updated_at = excluded.updated_at`
  ).run(encrypt(JSON.stringify(credsObject)), Date.now());
}

export function getYouTubeCreds() {
  const row = db.prepare("SELECT credentials FROM connectors WHERE name='youtube'").get();
  if (!row?.credentials) return null;
  return JSON.parse(decrypt(row.credentials));
}

// Placeholder read — wired to the YouTube Data + Analytics APIs in a later step.
export async function getChannelSummary() {
  if (!getYouTubeCreds()) {
    throw new Error('YouTube is not linked yet. Add read-only OAuth credentials to enable it.');
  }
  throw new Error('YouTube data fetch not implemented yet (connect-later phase).');
}
