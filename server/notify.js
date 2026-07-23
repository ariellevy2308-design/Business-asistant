// Notifications. In-app / console by default. Optional Telegram push to your phone.
//
// PRIVACY: If you enable Telegram, ONLY the short notification text goes through
// Telegram's servers. Your files, tokens, customer data, and email NEVER leave your
// PC. Telegram is off unless you set both env vars. See README for the tradeoff.

export async function notify(title, body) {
  console.log(`[NOTIFY] ${title}: ${body}`);

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: `${title}\n${body}` }),
    });
  } catch (e) {
    console.error('Telegram notify failed:', e.message);
  }
}
