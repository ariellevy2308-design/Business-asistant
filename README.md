# Private Business Assistant

A local-only assistant that reads your business data, finds **why** things succeed,
rates your customers 1–10, and chats with you — all powered by **your own AI on your
own PC**. It can see and advise, but it can **never take an action without your
approval**.

> Full vision & data plan: see [PLANNING.md](PLANNING.md).

---

## What it does today (v1)
- 💬 **Chat** with your assistant (streaming, remembers the conversation).
- 🧠 Runs on **your local model via Ollama** — no cloud AI, no API bills.
- 🔒 **PIN/password login**, encrypted secrets, local-only binding.
- ✅ **Approval gate**: if the assistant ever wants to *do* something, it becomes a
  card you Approve/Reject. Nothing runs on its own (v1 is fully read-only).
- 🔌 **Connect-later** slots for YouTube and email (read-only).

## What's coming (later, separate steps)
- Linking YouTube (read-only) + email (read-only) so it analyzes real numbers.
- Customer scoring from real revenue data.
- Daily report + optional phone push.

---

## Run it

```bash
cd "C:/Users/Levy_/CODE/youtube-assistant"
npm install
# make sure your local AI is running:
ollama serve            # (in another terminal, if it isn't already)
npm start
```

Then open **http://127.0.0.1:5060** and create your PIN.

First run auto-creates a `.env` with a strong `APP_SECRET`. To change the model or
port, copy `.env.example` to `.env` and edit.

### Use it from your phone (same home WiFi)
1. In `.env` set `HOST=0.0.0.0`.
2. Find your PC's local IP (`ipconfig` → IPv4, e.g. `192.168.1.20`).
3. On your phone's browser (same WiFi) go to `http://192.168.1.20:5060`.
4. Log in with your PIN. (Add it to your phone home screen for an app-like feel.)

---

## 🔒 The security model — honest version

**Strong, layered, real — but no honest tool claims "unbreakable."** Here's exactly
what protects you:

| Layer | What it does |
|-------|--------------|
| **Local-only binding** | Defaults to `127.0.0.1` (this PC only). Even in WiFi mode it stays on your home network — **never expose it to the internet / don't port-forward it.** |
| **PIN/password** | Required to open the assistant. Hashed with scrypt + salt; wrong-guess lockout after several tries. |
| **Encrypted secrets** | Your future YouTube/email tokens are AES-256-GCM encrypted at rest with a key only on your PC. |
| **Only your AI** | The brain is your local Ollama model. No outside AI ever sees your data. |
| **Read-only + approval gate** | The app can't act on its own. Any action needs your explicit Approve. |
| **Locked-down web app** | Strict Content-Security-Policy, HttpOnly SameSite=Strict cookies, no third-party scripts. |

**What still depends on you (be honest with yourself):**
- Keep `.env` and the `data/` folder private (they're git-ignored). Anyone with your
  Windows account can read your PC's files — use a strong Windows password / disk
  encryption (BitLocker) for real "no one but me" protection.
- **Never** port-forward this or put it behind a public URL.
- If you enable Telegram notifications, the notification *text* passes through
  Telegram's servers — your files/tokens/customer data never do, but keep secrets out
  of notification text.

---

## Project layout
```
server/
  index.js            Express server, auth, routes, security headers
  config.js           Config + auto-generated APP_SECRET
  security.js         scrypt hashing + AES-256-GCM encryption
  db.js               node:sqlite storage
  ollama.js           local AI client (streaming)
  assistant.js        system prompt + chat orchestration
  approval.js         the approval gate
  notify.js           notifications (in-app; optional Telegram)
  connectors/
    youtube.js        read-only YouTube slot (connect later)
    gmail.js          read-only email slot (connect later)
web/                  chat UI (login gate, streaming chat, approvals)
data/                 your local database (git-ignored)
```
