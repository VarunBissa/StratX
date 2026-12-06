# StratX Options Terminal — Project Context

> **Purpose:** Living architectural reference for StratX (India F&O Indices + NSE Stock Research & Options Paper Trading Terminal). Update this file whenever routes, services, UI modules, or data contracts change.

---

## 1. Tech Stack & Core Principles
- **Backend:** Node.js + Express (`server.js`), SSE (`/api/market-stream`), Angel One SmartAPI (`smartapi-javascript`, WebSocketV2 + REST), Google Gemini API (`geminiService.js`).
- **Frontend:** Vanilla HTML/CSS/JS (`public/index.html`, `public/css/style.css`, `public/js/*.js`) — mobile-first + desktop responsive.
- **Trading Mode:** **100% Virtual Paper Trading Only** (per-user JSON storage under `data/users/<userId>/`). Zero real-money order execution.

---

## 2. Backend Modules (`backend/`)
- **`angelOneService.js`**:
  - SmartAPI authentication (TOTP + JWT), WebSocketV2 live streaming, rate-limited quote/Greek/margin/candle requests.
  - `loadScripMaster()`: Caches all `NFO`/`BFO` `OPTIDX` & `OPTSTK` contracts (`data/scrip-master-filtered.json`) and all NSE `-EQ` equities (`data/stocks-directory.json`).
  - `searchStocks(query, limit)`: Prefix + word-by-word search prioritizing F&O stocks (`hasOptions: true`).
  - `getStockOverview(symbol)`, `getLiveOptionChain(symbol, expiry)`, `resolveLegTokens(...)`, `fetchMissingPositionQuotes(...)`, `fetchHistoricalCandles(...)`.
- **`stockAnalyticsService.js`**:
  - `getFundamentals(symbol)`: 6-hour cached public equity fundamentals (Market Cap, P/E, P/B, EPS, ROE, Dividend Yield, 52W H/L, Sector/Industry).
  - `computeTechnicals(candles, ltp)`: Computes EMA 20/50/200, RSI-14, MACD (12,26,9), Classic Pivots (`P, R1, R2, S1, S2`), and overall trend signal from Angel One candles.
- **`paperTradeService.js`**:
  - Virtual capital (`₹10,00,000` default), margin calculation, brokerage/statutory charges, live LTP sync, SL/Target/Trailing SL auto-exit, position rolling, day/month ledger (`getLedger`, `clearLedger`).
- **`authService.js`**:
  - Multi-user JWT auth + email OTP verification + RBAC (`admin` vs `user`).
  - `listUsers()`, `requireAuth`, `requireAdmin`.
- **`geminiService.js`**, **`strategyOptimizer.js`**, **`backtestService.js`**, **`alertService.js`**, **`emailService.js`**.

---

## 3. Key API Endpoints (`server.js`)
- **Auth & Admin**: `/api/auth/*`, `GET /api/admin/users`, `GET /api/admin/users/:userId/ledger`, `DELETE /api/admin/users/:userId/ledger` (`requireAdmin`).
- **Indices & Option Chain**: `GET /api/underlyings`, `GET /api/option-chain`, `GET /api/market-stream` (SSE).
- **Stock Research & Options**:
  - `GET /api/stocks/search?q=`
  - `GET /api/stocks/:symbol/overview`
  - `GET /api/stocks/:symbol/fundamentals`
  - `GET /api/stocks/:symbol/candles?interval=`
  - `GET /api/stocks/:symbol/technicals`
- **Paper Trading**: `GET /api/paper/status`, `GET /api/paper/positions`, `POST /api/paper/positions/ltp`, `POST /api/paper/quote-lookup`, `POST /api/paper/order`, `POST /api/paper/order/basket`, `POST /api/paper/squareoff`, `GET /api/paper/ledger`.
- **AI Copilot**: `POST /api/ai/stream`, `POST /api/ai/chat`, `POST /api/ai/review-ledger` (on-click only).

---

## 4. Frontend Modules (`public/js/`)
- **`app.js`**: Main `OptionAnalyzerApp` controller (Indices workflow, Strategy Builder, live chain sync, AI action dispatcher including `change_expiry` with basket sync).
- **`stockDetail.js`**: `StockDetailManager` — separate Stock Search dropdown, `#stockDetailView` (Overview + Live Candle Chart, Fundamentals, Technicals), Chain icon -> Live Stock Option Chain, and inline **Ready-to-Go Payoff** panel (desktop split / mobile bottom sheet).
- **`optionChain.js`**: Zero-flicker in-place DOM patching for the main Option Chain (`handleChainAction`).
- **`ledgerView.js`**: Day-wise, Month-wise, Closed Trades, **Interactive Calendar Heatmap** (hover/click PC + tap Mobile), Cumulative Equity Curve, Profit Factor, and Admin-only User P&L / Clear Ledger.
- **`paperTrading.js`**, **`positionChart.js`**, **`chartManager.js`**, **`aiAgent.js`**, **`strategyEngine.js`**, **`greeks.js`**, **`oiDashboard.js`**, **`backtestEngine.js`**, **`alertManager.js`**, **`authClient.js`**.
