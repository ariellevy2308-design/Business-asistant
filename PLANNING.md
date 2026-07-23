# Business Assistant Agent (YouTube = first module) — Planning Doc

> **Status:** Planning only. No code yet. API key to be added later.
> **Scope grew (2026-07-22):** originally a YouTube-only assistant; now a broader
> **local business assistant** with read access to my PC. YouTube is the first data
> module. Runs on my own hardware (RTX 5090 32GB + 9950X3D 64GB) — local LLM, no
> paid API, business data never leaves the machine. Likely lives inside / extends my
> **business-ops-dashboard ("AI Money Maker")** project and reuses its approval gate.
> **Core constraint:** READ-ONLY and supervised. It can SEE everything but DO
> nothing. If it ever needs to take an action it must stop, ask me, and explain what
> it needs and why — every time, no exceptions.
> **Date drafted:** 2026-07-21

---

## 1. What the idea is

A local assistant for my own YouTube channel that:

1. **Analyzes channel data** — pulls recent videos, compares best-performing vs
   worst-performing, and identifies what's actually different between them (topic,
   length, thumbnail, posting time, format, etc.).
2. **Generates a daily report** summarizing performance and trends.
3. **Suggests content ideas** based on what's working.

Read-only. Supervised. Reports and suggestions only.

---

## 2. API access — what it actually requires

There are **two different Google APIs** involved, and the distinction matters a lot
for this project:

| API | What it gives you | Auth needed |
|-----|-------------------|-------------|
| **YouTube Data API v3** | Public metadata + public stats: video titles, descriptions, tags, publish time, duration, thumbnails, view/like/comment counts, subscriber count | API key (public data) **or** OAuth (private data) |
| **YouTube Analytics API** | Owner-only metrics: **impressions, thumbnail click-through rate (CTR), average view duration/percentage, watch time, traffic sources, audience retention, subscribers gained/lost** | OAuth 2.0 required (`yt-analytics.readonly`), channel owner only |

**Key takeaway:** The Data API alone gives you views/likes/comments but **not
impressions or CTR**. To compare thumbnails/titles the way I described ("what's
different between best and worst"), I need CTR and average-view-duration, which
**only come from the Analytics API via OAuth on my own channel**. A plain API key
is not enough for the good stuff.

### Cost
- **Free.** No credit card required for either API.
- Both run inside a free quota system, not a paid billing model.

### Quota / rate limits (Data API v3)
- Default **10,000 units/day** per Google Cloud project, resets at **midnight
  Pacific Time**.
- Per-method costs: `videos.list` = **1 unit**, `channels.list` = **1 unit**,
  `search.list` = **100 units** (expensive — avoid for routine polling).
- **Important recent change (June 1, 2026):** `search.list` now bills to its own
  separate daily bucket (~100 calls/day) rather than draining the shared 10k pool.
  Still: prefer `playlistItems.list` (cheap) to enumerate my own uploads instead of
  `search.list`.
- Higher quota can be requested via Google Cloud Console (free, requires a form).
- Exceeding quota → `403 quotaExceeded` for the rest of the day.

### Age / verification requirements
- No published *developer age* requirement for creating a Google Cloud project and
  using the APIs (standard Google account terms apply).
- **OAuth verification:** apps requesting *sensitive* or *restricted* scopes must
  pass Google's OAuth verification (justification + demo video) **before other users
  can grant access**. BUT — while the app is in **"Testing"** publishing status and I
  add **myself as a test user**, I can use sensitive scopes on my *own* account
  **without full verification**. Since this tool is for my channel only, single-user,
  I can likely stay unverified in "Testing" mode indefinitely.
  - Caveat: refresh tokens for unverified/testing apps can expire after **7 days**,
    which means periodic re-consent. Flag this — see open questions.
- Read-only analytics scopes (`yt-analytics.readonly`, `youtube.readonly`) are
  classified sensitive; the upload/manage scopes are the restricted ones. Since I'm
  read-only, I avoid the heaviest verification tier.

### Sources
- [YouTube API Quota Limits 2026 (Phyllo)](https://www.getphyllo.com/post/youtube-api-limits-how-to-calculate-api-usage-cost-and-fix-exceeded-api-quota)
- [Quota Calculator (Google)](https://developers.google.com/youtube/v3/determine_quota_cost)
- [YouTube Data API 2026: Quotas, Costs & Real Limits (SocialCrawl)](https://www.socialcrawl.dev/blog/youtube-data-api-2026)
- [Determine quota cost / getting started (Google)](https://developers.google.com/youtube/v3/getting-started)
- [OAuth App Verification (Google Cloud Help)](https://support.google.com/cloud/answer/9110914)
- [Restricted scope verification (Google)](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [YouTube Analytics API — Channel Reports (Google)](https://developers.google.com/youtube/analytics/channel_reports)
- [YouTube Analytics API — Metrics (Google)](https://developers.google.com/youtube/analytics/metrics)
- [YouTube Analytics reports.query reference (Google)](https://developers.google.com/youtube/analytics/reference/reports/query)

---

## 3. Draft architecture

### 3.1 High-level flow

```
                    ┌─────────────────────────────────────┐
                    │        Scheduler (daily cron)        │
                    └───────────────────┬─────────────────┘
                                        │
        ┌───────────────────────────────┼───────────────────────────────┐
        ▼                               ▼                               ▼
┌───────────────┐            ┌────────────────────┐          ┌──────────────────┐
│ Data API v3   │            │ Analytics API      │          │  Local store     │
│ (metadata,    │            │ (impressions, CTR, │          │  (SQLite/JSON     │
│  public stats)│            │  retention, watch) │          │  snapshots)      │
└───────┬───────┘            └─────────┬──────────┘          └────────┬─────────┘
        │                              │                              │
        └──────────────┬───────────────┘                              │
                       ▼                                              │
              ┌──────────────────┐                                    │
              │  Ingestion +     │◄───────────────────────────────────┘
              │  normalization   │   (compares today vs history)
              └────────┬─────────┘
                       ▼
              ┌──────────────────┐        ┌──────────────────────────┐
              │  Analysis engine │        │  LLM (Claude) for         │
              │  best/worst,     │───────▶│  narrative report +       │
              │  trend detection │        │  content-idea suggestions │
              └────────┬─────────┘        └───────────┬──────────────┘
                       ▼                              ▼
              ┌───────────────────────────────────────────────┐
              │  Daily report (Markdown/HTML) — READ ONLY      │
              │  shown to me. No actions taken.                │
              └───────────────────────────────────────────────┘
```

### 3.2 Data that gets pulled

**From Data API v3 (per video):**
- videoId, title, description, tags, categoryId
- publishedAt (→ derive day-of-week + hour, posting time)
- duration (→ length in seconds; long-form vs Short)
- thumbnail URLs (for later thumbnail analysis)
- statistics: viewCount, likeCount, commentCount

**From Analytics API (per video, owner-only, the important signals):**
- impressions, impressions CTR (thumbnail/title effectiveness)
- averageViewDuration, averageViewPercentage (hook / retention)
- estimatedMinutesWatched, watch time
- subscribersGained / subscribersLost
- traffic source breakdown (browse, search, suggested, external)
- (optional) audience retention curve per video

**Derived / computed locally:**
- views-per-day-since-publish (age-normalized, so new and old videos are comparable)
- engagement rate = (likes + comments) / views
- "velocity" = views in first 24–48h (needs daily snapshots — see storage)

### 3.3 Storage
- Local **SQLite** (or JSON snapshots) storing a **daily snapshot per video**.
- Why: YouTube's APIs give current totals, not history. To see trends and
  first-48h velocity, I have to snapshot daily myself and diff over time.
- Tables (rough): `videos` (static metadata), `daily_stats` (videoId, date, all
  metrics), `reports` (generated report archive).

### 3.4 Best/worst comparison logic (first-cut design)

The naive version — "sort by view count" — is misleading because older videos
have had more time to accumulate views. Better approach:

1. **Pick a fair scope:** last N videos (e.g. last 20–30), or last 90 days.
2. **Normalize for age:** rank by a time-fair metric, not raw views. Candidates:
   - views ÷ days-since-publish, **or**
   - views relative to the channel's own median at the same age.
3. **Segment before comparing:** never compare Shorts against long-form, or a
   collab against a solo video. Group by format/length band first.
4. **Take top quartile vs bottom quartile** within a segment.
5. **Diff the attributes** across the two groups and surface where they diverge:
   - length band, publish day-of-week, publish hour
   - title characteristics (length, has number, has question, keywords)
   - topic/category cluster (LLM can tag topics from title+description)
   - **thumbnail CTR** and **avg view %** (the strongest causal signals)
   - traffic source mix (are winners driven by "suggested" vs "search"?)
6. **Report the differences as observations, not proven causation.** Small
   channels have tiny sample sizes; frame as "patterns worth testing," and show
   sample size so I don't over-read noise.

### 3.5 What the daily report contains
- **Snapshot header:** subs, total views (Δ vs yesterday), videos tracked.
- **Yesterday's movers:** which videos gained the most views/watch time.
- **Best vs worst panel:** top vs bottom performers (age-normalized) + the concrete
  attribute differences between them.
- **Trends:** rolling 7/30-day view of CTR, avg view duration, subs — up or down.
- **Traffic sources:** where views are coming from and shifts over time.
- **Content suggestions:** 3–5 ideas grounded in what the analysis found (e.g.
  "your 8–12 min how-to videos posted Tue/Wed outperform — here are 3 topics in
  that lane"). Explicitly labeled as suggestions, not actions.
- Delivered as a local Markdown/HTML file (later maybe email/WhatsApp — I already
  have infra for that in other projects, but that's optional).

### 3.6 Supervision / safety design (non-negotiable)
- **Read-only scopes only** at the OAuth consent screen: `youtube.readonly`,
  `yt-analytics.readonly`. Do **not** request `youtube.upload` or `youtube` (manage)
  scopes at all — this makes automatic actions technically impossible, not just
  policy-forbidden. This is the strongest guarantee.
- No write code paths in the codebase for phase 1.
- Any future action feature (phase 2) = separate scope request + a manual approval
  gate on every single action, with a human-readable diff of what it would do.
  (I already have an approval-gate pattern in my business-ops-dashboard project I
  can reuse as a model.)

---

## 4. Suggested build phases (for later)

- **Phase 0 — Auth spike:** create Google Cloud project, enable both APIs, set OAuth
  consent to "Testing," add myself as test user, complete the read-only OAuth flow,
  pull one video's stats end to end. Confirms the hard part works before building.
- **Phase 1 — Ingestion + storage:** daily snapshot job → SQLite.
- **Phase 2 — Analysis engine:** best/worst + trends (pure local computation).
- **Phase 3 — Report + LLM narrative/suggestions.**
- **Phase 4 (separate, gated):** any action-taking, manual approval per action.

---

## 5. Open questions to decide before building

**Scope & data**
1. Analytics API means OAuth, not just an API key — am I OK doing the OAuth consent
   flow (browser + Google verification screen) rather than a simple key? (Needed for
   CTR/retention, which are the most useful signals.)
2. How many videos does the channel have, and how many should I track? (Affects
   quota planning and whether I ever need `search.list`.)
3. Do I care about Shorts vs long-form separately? (Changes the segmentation logic.)

**The OAuth refresh-token expiry problem**
4. "Testing"-mode apps may need re-consent every ~7 days. Options: (a) accept a
   weekly re-login, (b) go through Google's OAuth verification to get durable tokens,
   (c) use the YouTube Reporting API's bulk reports instead. Which trade-off do I
   want? Decide before Phase 0.

**History / cold start**
5. The APIs give current totals, not daily history. First-48h "velocity" only works
   *after* I start snapshotting. Am I OK that trend features have a ramp-up period,
   or do I want to backfill what limited historical data the Analytics API can give?

**Analysis philosophy**
6. What "best/worst" metric do I actually trust — raw views, views/day, CTR, or
   watch time? (My gut ranking of which matters most will shape the whole engine.)
7. Small-channel sample-size problem: how do I want the report to handle low
   confidence — hide weak conclusions, or show them flagged as low-confidence?

**Product / delivery**
8. Where does the daily report go — local file only, or reuse my email/WhatsApp
   infra from other projects?
9. Local-only app, or a small web dashboard? (Local script is simplest for a
   single-user read-only tool.)
10. ~~Which LLM handles the narrative + idea generation?~~ **DECIDED:** run a
    **local** model on my own hardware (RTX 5090 32GB + 9950X3D) via Ollama/LM
    Studio — no paid LLM API. Feed it **pre-computed stats**, not raw API dumps, to
    keep it grounded. Sweet spot is a ~14–32B model (e.g. Qwen2.5 32B Q4 ≈ 20GB,
    fits the 5090 comfortably). Still open: exact model choice.

**Stack (deferred until build time)**
11. Language/stack — Python (great Google client libs, pandas for the analysis) vs
    Node (matches my other projects). Lean Python for the data work unless I want
    consistency with existing repos.

---

## 6. Quick reference — decisions already locked
- Read-only, supervised, no automatic actions. ✅
- Request only read-only OAuth scopes; never add write scopes in phase 1. ✅
- Actions are a separate future phase, manual approval every time. ✅
- Both APIs are free; Data API = 10k units/day; use cheap methods, avoid
  `search.list` for routine polling. ✅
- Need Analytics API (OAuth) for CTR/retention — API key alone is insufficient. ✅
- **No paid LLM API.** Report narrative + content ideas run on a **local** model
  (RTX 5090 32GB + 9950X3D, via Ollama/LM Studio). Only signup needed anywhere in
  the project is the **free** Google Cloud project. The YouTube API cannot be
  self-hosted (data lives on Google's servers) but costs nothing. ✅

---

## 7. Expanded scope — full business assistant (added 2026-07-22)

YouTube analysis is **module 1** of a wider assistant. Same brain, same rules,
more data sources. What it should do across the whole business:

### 7.1 Capabilities
- **Read access to my PC** — reads my project folders / business data directly (not
  real-time screen spying; it reads the data + files I point it at). Local only.
- **Revenue attribution + "why":** look at things I've done, see **how much each
  made**, average it, and figure out **why the winners won** — the same best/worst
  age-normalized, segment-first comparison logic from §3.4, generalized beyond
  YouTube (products, gigs, videos, bookings, etc.).
- **Customer scoring (1–10):** rate each customer on value/effort. Tell me which
  customers are worth my time, which aren't, and **what to say to each** (suggested
  message/offer — as a draft I approve, never sent automatically).
- **Cross-project view:** pull from my other projects (ReserveAI bookings, YouTube
  stats, AI-agent, etc.) into one daily "where's the money / where to focus" brief.
- **Daily briefing:** what happened, what's making money, what's dying, top 3 moves.

### 7.2 The hard safety model (non-negotiable, my explicit requirement)
- It can **SEE everything but DO nothing.**
- If it needs to take **any** action (send a message, book, spend, change a setting,
  post), it must **stop, ask me, and show exactly what it wants to do and why.**
  I approve each action manually, every time. No auto-actions, ever.
- Reuse the **approval-gate pattern already built in business-ops-dashboard** as the
  enforcement mechanism.
- Read access is scoped to folders/data I choose — not a blanket keylogger.
- **ONLY my own local AI ever touches my PC.** No cloud/external AI (Claude,
  OpenAI, Google, etc.) is ever given access to my machine or files. The brain is a
  local model on the 5090, running offline. The only thing that crosses the internet
  is pulling my own YouTube stats *in* from Google's API — my PC/files never go out.
  (Cloud AI like Claude is used for *planning only*, never as the running app's brain
  and never with access to my data.)

### 7.3 New open questions this raises
- Where does customer data live today (CRM? spreadsheet? ReserveAI DB?) so it can
  read it? Need a source of truth for "customers" and "how much I made."
- How is revenue recorded per project so it can compute real profit, not just views?
- Is this a new module inside business-ops-dashboard, or a separate local service
  that feeds the dashboard? (Leaning: extend the dashboard.)
- Privacy: customer data stays 100% local — confirm no module ever sends it out.

---

## 8. BUILT (v1, 2026-07-22) + model stack + video plan

### 8.1 What's built and tested (runnable now)
Local Node app in this folder (`npm start` → http://127.0.0.1:5060). Verified working
against local Ollama:
- **Chat** with the local model (streaming, remembers history).
- **PIN login**, scrypt-hashed, brute-force lockout, AES-256-GCM encrypted secrets,
  localhost/LAN binding, strict CSP.
- **Approval gate** — assistant can request an action; it becomes a pending card,
  never runs on its own.
- **Email assistant** (`/api/email/triage`) — reads one email, outputs summary +
  what you must decide + 2-4 **reply options** + a recommendation. You pick an option
  or write your own; a real reply is queued in the approval gate (never auto-sent).
  Tested with the "$100 for an iPhone" case → gave Accept / Counter $150 / Decline /
  Don't reply. ✅
- **Daily money review** (`/api/review`) — money made & from what, **1-10 day score**,
  tomorrow's best moves, things to fix. ✅
- Read-only **connect-later** slots for YouTube + email.

### 8.2 The model question — no LLM "watches" video directly
- A **text 32B** model (e.g. Qwen 32B) is **text only** — it cannot see images/video.
- Video analysis = **split the video**: audio → **Whisper** (transcript); sampled
  frames (via FFmpeg) → a **vision model (VLM)**; then a model reasons over transcript
  + frames + the video's **YouTube retention/CTR** data to explain *why* views are
  high/low (where retention drops vs what's on screen, thumbnail vs CTR, hook, pacing).

### 8.3 Recommended local stack for the 5090 (32GB) — does ALL the tasks
- **One multimodal model** for chat + email + business reasoning + seeing thumbnails/
  video frames: **Qwen3-VL / Qwen 3.6 (~27B-class) multimodal** — natively handles
  image *and* video, ~17GB at Q4_K_M, fits the 5090 with headroom. Alternatives:
  MiniCPM-V, InternVL, Llama vision.
- **+ Whisper** (faster-whisper) for audio transcription — small, fast on the 5090.
- Current `gemma3:4b` on this PC is fine for chat/email/review today, but **cannot do
  video** — the vision model is needed for that, on the 5090.
- Set the model via `OLLAMA_MODEL` in `.env`. Sources verified 2026-07.

### 8.4 Video "why views" — build phase (needs YouTube link first)
1. Pull video + retention/CTR/traffic (read-only YouTube APIs).
2. Transcribe audio (Whisper). 3. Sample frames + thumbnail → vision model.
4. Correlate retention dips ↔ transcript/frames; thumbnail ↔ CTR → written "why" +
   fixes. Heavy but fully local on the 5090.
