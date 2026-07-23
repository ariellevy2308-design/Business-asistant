import { db } from './db.js';
import { ollamaChat } from './ollama.js';
import { notify } from './notify.js';
import { config } from './config.js';

const TZ = 'Asia/Jerusalem';

// ---- Israel-time date helpers ----
// Returns YYYY-MM-DD for a given epoch (default now) in Israel time.
export function israelDay(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ts));
}
// Current hour (0-23) in Israel time.
function israelHour(ts = Date.now()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date(ts)));
}

const DAY = 86400000;

// ---- Aggregations ----
function sumBetween(fromTs, toTs) {
  const row = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM revenue WHERE ts >= ? AND ts < ?').get(fromTs, toTs);
  return row.s;
}

// Total for the current Israel day / last 7 days / last 30 days.
export function totals() {
  const now = Date.now();
  const startOfToday = new Date(`${israelDay(now)}T00:00:00`).getTime();
  return {
    day: sumBetween(startOfToday, now + 1),
    week: sumBetween(now - 7 * DAY, now + 1),
    month: sumBetween(now - 30 * DAY, now + 1),
  };
}

// Daily series for the last N days -> [{label, value}] for the line chart.
export function seriesDaily(days = 14) {
  const out = [];
  const todayStart = new Date(`${israelDay()}T00:00:00`).getTime();
  for (let i = days - 1; i >= 0; i--) {
    const from = todayStart - i * DAY;
    const label = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short' }).format(new Date(from));
    out.push({ label, value: sumBetween(from, from + DAY) });
  }
  return out;
}

// Weekly (last 8 weeks) and monthly (last 6 months) buckets.
export function seriesWeekly(weeks = 8) {
  const out = [];
  const todayStart = new Date(`${israelDay()}T00:00:00`).getTime();
  for (let i = weeks - 1; i >= 0; i--) {
    const from = todayStart - (i * 7 + 6) * DAY;
    const to = todayStart - i * 7 * DAY + DAY;
    out.push({ label: `wk ${weeks - i}`, value: sumBetween(from, to) });
  }
  return out;
}
export function seriesMonthly(months = 6) {
  const out = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const from = d.getTime();
    const to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1).getTime();
    const label = new Intl.DateTimeFormat('en-GB', { month: 'short' }).format(d);
    out.push({ label, value: sumBetween(from, to) });
  }
  return out;
}

// Customer ratings for the radar chart.
export function customerRatings() {
  return db.prepare('SELECT name, score FROM customers WHERE score IS NOT NULL ORDER BY score DESC LIMIT 6').all();
}

// Everything the Reports view needs.
export function reportData() {
  const t = totals();
  const latest = db.prepare('SELECT day, summary FROM daily_reports ORDER BY day DESC LIMIT 1').get();
  return {
    totals: t,
    daily: seriesDaily(14),
    weekly: seriesWeekly(8),
    monthly: seriesMonthly(6),
    customers: customerRatings(),
    hasData: db.prepare('SELECT COUNT(*) AS n FROM revenue').get().n > 0,
    latestSummary: latest || null,
  };
}

// ---- The daily auto-report (always uses the smart task model) ----
export async function generateDailyReport(day = israelDay()) {
  const t = totals();
  let summary;
  try {
    const messages = [
      { role: 'system', content: 'You are a business assistant. Write a SHORT daily money note (3-4 lines max): what came in today, this week, this month, a 1-10 day score with one reason, and one action for tomorrow. If all zero, say data isn\'t flowing yet and what to do. No emojis. No fluff.' },
      { role: 'user', content: `Today: ${t.day}\nLast 7 days: ${t.week}\nLast 30 days: ${t.month}\n(currency: ILS shekel)` },
    ];
    summary = await ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
  } catch {
    summary = `Today ${t.day} · week ${t.week} · month ${t.month} (shekel).`;
  }
  db.prepare(
    `INSERT INTO daily_reports (day, summary, totals, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET summary=excluded.summary, totals=excluded.totals, created_at=excluded.created_at`
  ).run(day, summary, JSON.stringify(t), Date.now());
  notify('Daily money report ready', `Today ${t.day} · this week ${t.week} · this month ${t.month} (shekel)`);
  return { day, summary, totals: t };
}

// ---- Scheduler: one report per day, generated at/after 20:00 Israel time ----
// Catch-up: if the PC was off at 8 PM, this runs the missed report the moment the
// app next opens — even the next morning. Safe to call repeatedly.
export async function maybeRunDailyReport() {
  const now = Date.now();
  // The most recent day whose 8 PM has already passed.
  const dueDay = israelHour(now) >= 20 ? israelDay(now) : israelDay(now - DAY);
  const already = db.prepare('SELECT 1 FROM daily_reports WHERE day = ?').get(dueDay);
  if (already) return false;
  await generateDailyReport(dueDay);
  return true;
}

export function startScheduler() {
  // check shortly after boot, then every 5 minutes
  const tick = () => maybeRunDailyReport().catch((e) => console.error('daily report failed:', e.message));
  setTimeout(tick, 8000);
  setInterval(tick, 5 * 60 * 1000);
}
