import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(__dirname, '..');
const ENV_PATH = join(ROOT, '.env');

// On first run, make sure a strong APP_SECRET exists (used to encrypt saved logins).
// If .env already has one, load it; otherwise generate + persist it (local file, 0600).
function ensureSecret() {
  if (process.env.APP_SECRET) return;
  let env = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : '';
  const m = env.match(/^APP_SECRET=(.+)$/m);
  if (m) {
    process.env.APP_SECRET = m[1].trim();
    return;
  }
  const secret = randomBytes(48).toString('hex');
  env += (env && !env.endsWith('\n') ? '\n' : '') + `APP_SECRET=${secret}\n`;
  writeFileSync(ENV_PATH, env, { mode: 0o600 });
  process.env.APP_SECRET = secret;
  console.log('  Generated a new APP_SECRET and saved it to .env (keep this file private).');
}
ensureSecret();

export const config = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 5060),
  appSecret: process.env.APP_SECRET,
  ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
  // Default model for CHAT (you can switch it in the UI picker).
  ollamaModel: process.env.OLLAMA_MODEL || 'gemma3:4b',
  // Model used for TASKS (daily report, email triage, reviews) — always the smart 7B.
  ollamaTaskModel: process.env.OLLAMA_TASK_MODEL || process.env.OLLAMA_MODEL || 'gemma3:4b',
  // How many layers TASKS run on the GPU. 0 = run tasks fully on the i9 CPU, so
  // they never fight the GPU that's handling your live chat. This is the split idea.
  ollamaTaskNumGpu: process.env.OLLAMA_TASK_NUM_GPU !== undefined ? Number(process.env.OLLAMA_TASK_NUM_GPU) : 0,
  // How many model layers to run on the GPU. Lower = less GPU load, more on the
  // i9 CPU (slower). Higher/unset = more on GPU (faster). Your call.
  ollamaNumGpu: process.env.OLLAMA_NUM_GPU ? Number(process.env.OLLAMA_NUM_GPU) : undefined,
  dbPath: process.env.DB_PATH || join(ROOT, 'data', 'assistant.db'),
  sessionTtlMs: 1000 * 60 * 60 * 8, // 8 hours of inactivity
  maxLoginAttempts: 8,
  lockoutMs: 1000 * 60 * 15, // 15 min lockout after too many wrong tries
};

// Is the app locked to THIS PC only?
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1'];
config.localhostOnly = LOCAL_HOSTS.includes(config.host);

// PIN is now OPTIONAL. The lock is the DEVICE GATE (server/devices.js): a device
// gets in only if it holds a secret you personally approved from this PC — no
// password to type, guess or phish. When the app is opened to your network
// (HOST=0.0.0.0, for your phone), the gate is what stops everyone else on the
// WiFi. Set REQUIRE_PIN=true if you also want a PIN on top.
config.requirePin = process.env.REQUIRE_PIN === 'true';

// Extra (cosmetic) filter: only let iPhones and Windows PCs even knock.
// Honest warning — a browser reports "iPhone"/"Windows", never the model, and
// that text can be faked in seconds. This is a nuisance filter, not a lock.
config.deviceFilter = process.env.DEVICE_FILTER === 'true';
