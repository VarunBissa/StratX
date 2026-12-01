# StratX Options Terminal — System Design Document

## 1. Overview
**StratX Options Terminal** is a full-stack Indian equity & index options strategy analyzer, real-time option chain viewer, virtual paper-trading desk, historical backtester, and AI copilot web application. It runs on Node.js + Express with a vanilla HTML/CSS/JavaScript frontend, supports live market feeds via **Angel One SmartAPI** (REST + `WebSocketV2` -> Server-Sent Events) with seamless **Black-Scholes simulated fallback**, and is engineered for both **desktop** and **mobile** browsers (including self-hosting on Android via Termux + Cloudflare Tunnel).

---

## 2. High-Level Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients (Desktop & Mobile)"]
    UI["StratX Web UI (public/index.html, app.js)"]
    SSE["EventSource (/api/market-stream)"]
    Login["Auth UI (public/login.html)"]
  end

  subgraph Tunnel["Remote Access (Optional / Termux)"]
    CF["cloudflared Quick Tunnel"]
    TG["Telegram Bot API (Tunnel & LAN Links)"]
  end

  subgraph Server["Node.js / Express Server (server.js)"]
    AuthMW["JWT Auth & IP Rate Limiters"]
    AngelSvc["AngelOneService (WS + Per-Endpoint Limiters)"]
    GeminiSvc["GeminiService (RPM Pacing + Cooldowns)"]
    PaperSvc["PaperTradeService (Per-User JSON)"]
    BacktestSvc["BacktestService (BS + Historical)"]
    AlertSvc["AlertService (Spot/MTM/PCR/IV)"]
    EmailSvc["EmailService (Pooled SMTP)"]
  end

  subgraph External["External APIs & Storage"]
    AO_REST["Angel One SmartAPI REST"]
    AO_WS["Angel One WebSocketV2"]
    GeminiAPI["Google Gemini API"]
    SMTP["SMTP Server (Gmail)"]
    Disk["data/ (users.json, per-user JSON, caches)"]
  end

  Clients <--> CF
  CF <--> Server
  Clients <--> Server
  CF -.-> TG

  Server --> AuthMW
  AngelSvc <--> AO_REST
  AngelSvc <--> AO_WS
  GeminiSvc <--> GeminiAPI
  EmailSvc --> SMTP
  AuthMW --> Disk
  PaperSvc --> Disk
  AlertSvc --> Disk
```

---

## 3. Repository Structure

| Path | Responsibility |
| :--- | :--- |
| `server.js` | Express HTTP server, gzip compression, IP rate limiters (`/api/auth`, `/api/ai`), SSE `/api/market-stream`, and all REST routes. |
| `start-tunnel.js` | Process supervisor that starts `server.js`, spawns `cloudflared`, detects LAN IPv4 URLs, sends Telegram notifications, and runs a 30s health watchdog. |
| `termux-setup.sh` | Termux installer: installs `cloudflared`, registers `startx`/`stratx` shell functions in `~/.bashrc`, and configures `~/.termux/boot/start-stratx.sh`. |
| `backend/angelOneService.js` | Angel One SmartAPI auth, `WebSocketV2` multi-chain streamer, Scrip Master 12h cache, option chain builder, Greeks/OI/PCR/Margin/Charges/Candles. |
| `backend/geminiService.js` | AlphaQuant AI Copilot using Gemini `generateContent` function calling with model cooldowns and built-in offline Quantitative AI fallback. |
| `backend/paperTradeService.js` | Strictly per-user virtual capital, order execution, basket orders, position MTM, risk-config auto-exit, rolling, and daily/monthly ledger. |
| `backend/backtestService.js` | Historical strategy backtesting using Angel One daily candles (when live) or deterministic Box-Muller + Black-Scholes series. |
| `backend/authService.js` | User registration/password-reset via email OTP, `scrypt` password hashing, and JWT signing/verification (`requireAuth`, `requireAdmin`). |
| `backend/alertService.js` | Per-user alert rules (`SPOT_*`, `MTM_*`, `PCR_*`, `IV_*`) evaluated on market ticks with optional email notifications. |
| `backend/emailService.js` | Pooled Nodemailer SMTP client with IPv4 DNS caching and branded HTML OTP/alert emails. |
| `public/index.html` & `public/login.html` | Single-page terminal UI and authentication UI. |
| `public/css/style.css` & `public/css/auth.css` | Dark/light themes, desktop mirrored option chain, mobile Quick Chain Drawer, touch rules, and safe-area layout. |
| `public/js/*` | Modular frontend controllers (`app.js`, `authClient.js`, `optionChain.js`, `quickChainDrawer.js`, `strategyEngine.js`, `greeks.js`, `chartManager.js`, `ivSkewChart.js`, `oiDashboard.js`, `paperTrading.js`, `positionChart.js`, `basketManager.js`, `backtestEngine.js`, `alertManager.js`, `aiAgent.js`, `ledgerView.js`). |

---

## 4. External APIs & Rate-Limiting Design

### 4.1 Angel One SmartAPI (`backend/angelOneService.js`)
Every endpoint uses a dedicated rate limiter aligned to Angel One's official limits, unified `_requestWithRetry` (`401`/`AG8001`/`AG8002` auto-relogin + `429`/`403` backoff), and in-flight request deduplication:

| Endpoint | Official Limit | Implementation Safeguard |
| :--- | :--- | :--- |
| `loginByPassword` | 1 req/sec | Single-flight `loginInFlight` lock, 2000ms min spacing, 15s backoff on rate-limit errors. |
| `market/v1/quote` | 1 req/sec, 500/min, 50 tokens/req | `quoteLimiter` (1100ms spacing), 30s `restQuoteCache`, `prevCloseMap` persistence for option `%` change. |
| `marketData/v1/optionGreek` | ~1–10 req/sec | `greekLimiter` (1050ms spacing), 60s `greekCache`, `greekInFlight` deduplication. |
| `marketData/v1/OIBuildup` / `putCallRatio` | Utility tier | `greekLimiter` (1050ms spacing), 60s cache, in-flight deduplication. |
| `historical/v1/getCandleData` | 3 req/sec, 180/min | `candleLimiter` (380ms spacing), 5-min `candleCache`, `candleInFlight` deduplication. |
| `margin/v1/batch` & `estimateCharges` | 10 req/sec, 500/min, 50 legs/req | `marginLimiter` (150ms spacing), 60s cache, in-flight deduplication, local SPAN+Exp fallback. |
| `WebSocketV2` | 1,000 tokens max | Reference-counted `activeChains` union capped at 900 option tokens + spot tokens; 350ms tick coalescing + 300ms `wsSnapshotCache` for SSE broadcasts. |
| `OpenAPIScripMaster.json` | Static daily file | Filtered to `NFO`/`BFO` `OPTIDX`/`OPTSTK` for supported underlyings; 12h disk cache with stale-while-revalidate. |

### 4.2 Google Gemini AI (`backend/geminiService.js`)
- **RPM Pacing**: 1500ms minimum spacing (`_scheduleCall`) between `generateContent` requests.
- **Model Cooldowns & Fallback**:
  - `429` (`RESOURCE_EXHAUSTED`): Honors `Retry-After` (default 60s) and rotates to the next healthy Flash model (`gemini-2.5-flash-lite`, `gemini-2.5-flash`, `gemini-2.0-flash`, `gemini-flash-latest`).
  - `404`: Cools down deprecated/unavailable models for 1 hour.
  - `401` / `403`: Aborts fallback loop immediately and routes to `generateLocalAgentResponse()`.
  - `503`: Retries once with jittered backoff before falling back.

### 4.3 Email & Telegram
- **SMTP (`backend/emailService.js`)**: Pooled Nodemailer transport (`pool: true, maxConnections: 3, maxMessages: 50`) with 5-minute IPv4 DNS resolution cache.
- **Telegram (`start-tunnel.js`)**: Merges `TELEGRAM_CHAT_ID`, `TG_CHAT_ID`, `CHAT_ID`, `TELEGRAM_GROUP_ID`, `TELEGRAM_GROUP_CHAT_ID`, and `GROUP_CHAT_ID`; paces multi-chat sends at 1050ms; honors `parameters.retry_after` on `429` and `parameters.migrate_to_chat_id` for upgraded supergroups.

---

## 5. Internal API Endpoints (`server.js`)

- **Auth (Public, IP rate-limited 25 req/min)**:
  - `POST /api/auth/register/request-otp`, `POST /api/auth/register/verify-otp`
  - `POST /api/auth/login`
  - `POST /api/auth/forgot-password/request-otp`, `POST /api/auth/forgot-password/verify-reset`
  - `GET /api/auth/me` (Protected)
- **Config & Market Data (Protected)**:
  - `GET /api/config`, `POST /api/config` (Admin only)
  - `GET /api/underlyings`, `GET /api/expiries`, `GET /api/option-chain`
  - `GET /api/market-stream` (SSE stream with 15s keep-alive ping and inline `alert` events)
  - `GET /api/oi-buildup`, `GET /api/pcr`, `POST /api/margin-estimate`, `POST /api/charges-estimate`
  - `GET /api/historical-candles`, `GET /api/index-candles`, `GET /api/option-candles`
- **AI Copilot (Protected, IP rate-limited 20 req/min)**:
  - `POST /api/ai/chat`
- **Paper Trading, Baskets, Backtest & Alerts (Protected, Per-User)**:
  - `GET /api/paper/status`, `POST /api/paper/config`, `GET /api/paper/positions`, `POST /api/paper/positions/ltp`
  - `POST /api/paper/positions/:id/risk-config`, `POST /api/paper/positions/:id/roll`
  - `POST /api/paper/order`, `POST /api/paper/order/basket`, `POST /api/paper/squareoff`, `POST /api/paper/squareoff-all`
  - `GET /api/paper/orders`, `GET /api/paper/ledger`
  - `GET /api/baskets`, `POST /api/baskets`, `DELETE /api/baskets/:id`, `POST /api/baskets/:id/execute`
  - `POST /api/backtest/run`, `GET /api/backtest/history`
  - `GET /api/alerts`, `POST /api/alerts`, `DELETE /api/alerts/:id`

---

## 6. Security & Data Persistence

- **Authentication**: Passwords hashed with per-user 16-byte random salt via `crypto.scryptSync` and compared with `crypto.timingSafeEqual`. OTPs hashed with SHA-256, expire in 10 minutes, capped at 5 attempts with 45s resend cooldown. Sessions use HS256 JWTs (`JWT_SECRET`).
- **Per-User Isolation**: Every user's paper trading state, orders, ledger, baskets, and alerts are stored under `data/users/<userId>/` using atomic temp-file writes (`writeFileSync` + `renameSync` with Windows `EPERM`/`EBUSY` fallback).

---

## 7. Frontend & Cross-Device (Desktop + Mobile) Design

- **Resilient API Client (`public/js/authClient.js`)**: `authFetch` enforces a 20s `AbortController` timeout, auto-logs out on `401`, and provides `safeJson()` to handle non-JSON gateway errors gracefully.
- **SSE & Mobile Lifecycle (`public/js/app.js`)**: `connectMarketStream()` implements exponential backoff reconnect (2s -> 30s) on `onerror`, while `visibilitychange` and `online` listeners immediately refresh the option chain, positions, and SSE stream when a mobile device wakes from sleep.
- **Responsive Layout (`public/css/style.css`, `public/index.html`)**:
  - **Desktop (`>1024px`)**: Full mirrored option chain (`optionChain.js`), side-by-side XAi Copilot panel, payoff & Greeks charts.
  - **Mobile (`<=768px`)**: Dedicated bottom-sheet **Quick Chain Drawer** (`quickChainDrawer.js`), `viewport-fit=cover`, `env(safe-area-inset-bottom)` drawer padding, `16px` modal/chat input sizing to prevent iOS auto-zoom, and `@media (hover: none), (pointer: coarse)` rules so trade buttons (`B`/`S`/`P`) are tappable without hover.
  - **Stable Strike Column**: `.qc-spot-pill` is `position: absolute` inside `.chain-spot-center-cell` and `.qc-spot-divider`, while `.gd-strike-cell` is locked to `110px` (desktop) / `92px` (mobile) so live spot ticks never resize the `STRIKE` column.

---

## 8. Running & Deployment

- **Local Development**: `npm install`, configure `.env` (from `.env.example`), then `npm start` or `npm run dev`.
- **Android / Termux + Cloudflare Tunnel**:
  1. Run `bash termux-setup.sh && source ~/.bashrc`.
  2. Start with `stratx` (or `startx`), which launches `start-tunnel.js`, exposes the local server via `cloudflared`, prints the public tunnel URL, and notifies configured Telegram personal/group chats with both the **Public Tunnel** and **Local Network** (`http://<lan-ip>:3000`) links.
