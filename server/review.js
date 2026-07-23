import { db } from './db.js';
import { ollamaChat } from './ollama.js';
import { config } from './config.js';

// Generate a daily money review from whatever data we have on file.
// Today that's the customers table; once YouTube/email/revenue are linked it gets
// far richer. It gives: what you made & from what, a 1-10 day score, tomorrow's
// best moves, and what to fix.

const REVIEW_PROMPT = `You are the owner's business assistant writing a short DAILY REVIEW. Use ONLY the data provided. If data is thin, say so briefly and still give useful direction. Do NOT use emojis. Format:

MONEY: <how much made today and from what — or "no revenue data yet">
DAY SCORE: <X/10> — <one-line reason>
TOMORROW (best moves):
- <move>
- <move>
- <move>
FIX:
- <thing to fix>
- <thing to fix>

Keep it tight and specific. No fluff.`;

function gatherData() {
  const customers = db.prepare(
    'SELECT name, revenue, effort, score FROM customers ORDER BY revenue DESC LIMIT 20'
  ).all();
  const totals = db.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(revenue),0) AS rev FROM customers'
  ).get();
  const connectors = db.prepare('SELECT name, status FROM connectors').all();
  return { customers, totals, connectors };
}

export async function dailyReview() {
  const data = gatherData();
  const dataText = [
    `Total customers on file: ${data.totals.n}, total revenue tracked: ${data.totals.rev}`,
    data.customers.length
      ? 'Customers: ' + data.customers.map((c) => `${c.name || 'unnamed'} (rev ${c.revenue}, effort ${c.effort}, score ${c.score ?? '?'})`).join('; ')
      : 'No customers recorded yet.',
    'Linked data sources: ' + (data.connectors.filter((c) => c.status === 'connected').map((c) => c.name).join(', ') || 'none yet'),
  ].join('\n');

  const messages = [
    { role: 'system', content: REVIEW_PROMPT },
    { role: 'user', content: `Data for today:\n${dataText}` },
  ];
  return ollamaChat(messages, { model: config.ollamaTaskModel, numGpu: config.ollamaTaskNumGpu });
}
