import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  role       TEXT    NOT NULL,          -- 'user' | 'assistant'
  content    TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

-- Anything the assistant wants to DO in the real world lands here as 'pending'.
-- Nothing runs until you approve it (and execution is a later, gated phase).
CREATE TABLE IF NOT EXISTS approvals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  action      TEXT    NOT NULL,
  detail      TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);

-- YouTube / Gmail links. credentials are AES-256-GCM encrypted before storage.
CREATE TABLE IF NOT EXISTS connectors (
  name        TEXT PRIMARY KEY,                     -- 'youtube' | 'gmail'
  status      TEXT NOT NULL DEFAULT 'disconnected', -- disconnected | connected
  credentials TEXT,
  updated_at  INTEGER
);

CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT,
  revenue    REAL DEFAULT 0,
  effort     REAL DEFAULT 0,
  score      REAL,               -- 1..10 rating
  notes      TEXT,
  updated_at INTEGER
);

-- Projects the owner has built. The assistant tracks and analyzes them.
CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT,
  status      TEXT DEFAULT 'active',   -- active | paused | done | idea
  url         TEXT,
  revenue     REAL DEFAULT 0,
  notes       TEXT,
  created_at  INTEGER
);

-- Money you've made. Until accounts are linked, you can log income here by hand,
-- and later the connectors fill it automatically. This powers the charts.
CREATE TABLE IF NOT EXISTS revenue (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  amount REAL    NOT NULL,
  source TEXT,
  note   TEXT,
  ts     INTEGER NOT NULL          -- when it was earned (epoch ms)
);

-- The auto-generated daily report (fired at 20:00 Israel time). One row per day.
CREATE TABLE IF NOT EXISTS daily_reports (
  day        TEXT PRIMARY KEY,      -- YYYY-MM-DD in Israel time
  summary    TEXT,
  totals     TEXT,                  -- JSON: {day, week, month}
  created_at INTEGER
);

-- Email decisions. The assistant reads an email, works out what it needs, and
-- offers reply OPTIONS. You pick one (or write your own). Choosing a reply that
-- sends becomes a pending approval — nothing is ever sent without you.
CREATE TABLE IF NOT EXISTS decisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT    NOT NULL DEFAULT 'email',
  sender      TEXT,
  subject     TEXT,
  body        TEXT,
  summary     TEXT,
  needs       TEXT,
  options     TEXT,               -- JSON array of short reply options
  recommend   TEXT,
  status      TEXT    NOT NULL DEFAULT 'open',  -- open | resolved
  chosen      TEXT,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
`);

// Add newer columns to older databases (no-op if they already exist).
try { db.exec('ALTER TABLE decisions ADD COLUMN importance INTEGER'); } catch { /* already there */ }
try { db.exec('ALTER TABLE projects ADD COLUMN github TEXT'); } catch { /* already there */ }

export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}
