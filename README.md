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

### Install it as an app

It's a PWA, so it installs on both platforms with no App Store, no developer account
and no extra code.

- **iPhone** — open it in **Safari** → Share → **Add to Home Screen**. You get an icon
  and a full-screen app with no browser bar.
- **Windows** — open it in **Edge** or **Chrome** → the install icon in the address bar
  → **Install**. It gets its own window and a taskbar icon.

Only the app *shell* is cached on the device. Every number is fetched live from your PC,
so a lost phone holds no business data.

## Add your phone (scan a QR, no typing)
1. In `.env` set `HOST=0.0.0.0` and restart.
2. On the PC open **Security → Add a device → Show QR code**.
3. Scan it with your phone's camera. Done — the phone is trusted instantly.

The QR holds a **one-time invite** that dies after 5 minutes and cannot be reused.

> **Never publish that QR.** It is the key itself — anyone who photographs it can pair
> until it expires. Show it on your own screen only; never put it on a website, a shared
> photo, or a public page. The app only ever generates it for the PC for this reason.

If you'd rather not scan, just open the app on the phone: it shows a 6-letter code and
appears in **Security** as waiting. Check the code matches, click **Approve**.

## Use it from anywhere (outside the house)
Install [Tailscale](https://tailscale.com) on both the PC and the phone and sign into the
same account. They join a private encrypted network, so your phone reaches your PC on
mobile data with **nothing exposed to the public internet**. Then use the PC's Tailscale
address (`100.x.y.z:5060`) and approve the device as above.

- Do **not** enable Tailscale *Funnel* — that publishes your machine to the internet.
- The PC must be awake for the phone to reach it.
- Turn on 2FA for the Tailscale account; it is now a key to your devices.

### What the model check can't do
A browser reports `iPhone` or `Windows` — **never** the model. There is no way to check
"is this an iPhone 15 Pro Max / Acer Nitro V15," and the text can be faked in seconds.
`DEVICE_FILTER=true` adds that filter anyway as a nuisance blocker, but the real lock is
the approved-device secret. Don't rely on the filter.

---

## 🔒 The security model — honest version

**Strong, layered, real — but no honest tool claims "unbreakable."** Here's exactly
what protects you:

| Layer | What it does |
|-------|--------------|
| **Local-only binding** | Defaults to `127.0.0.1` (this PC only). Even in WiFi mode it stays on your home network — **never expose it to the internet / don't port-forward it.** |
| **Device lock (no password)** | A device gets in only if it holds a 256-bit secret this app gave it — and it only gets that secret after **you approve it from the PC**. Unknown device = refused. Nothing to type, guess, phish or reuse. Approving new devices is PC-only, so a paired phone can never let anything else in. |
| **Instant revoke** | Phone stolen? One click on the PC and its secret is dead. |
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
  devices.js          The device lock — pairing, approval, revoke, the gate
  security.js         scrypt hashing + AES-256-GCM encryption
  db.js               node:sqlite storage
  ollama.js           local AI client (streaming)
  assistant.js        system prompt + chat orchestration
  approval.js         the approval gate
  notify.js           notifications (in-app; optional Telegram)
  connectors/
    youtube.js        read-only YouTube slot (connect later)
    gmail.js          read-only email slot (connect later)
web/                  the UI (chat, reports, security, pairing lock screen)
  manifest.webmanifest  makes it installable as an app
  sw.js                 service worker — caches the shell only, never your data
  icons/                app icons
data/                 your local database (git-ignored)
```
