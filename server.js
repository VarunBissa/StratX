require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const zlib = require('zlib');
const {
  AngelOneService,
  DEFAULT_UNDERLYINGS,
  generateExpiryDates,
  generateSimulatedOptionChain
} = require('./backend/angelOneService');
const geminiService = require('./backend/geminiService');
const paperTradeService = require('./backend/paperTradeService');
const backtestService = require('./backend/backtestService');
const { authService, requireAuth, requireAdmin } = require('./backend/authService');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Lightweight gzip compression for faster transfers over Cloudflare/remote tunnels (skip SSE)
app.use((req, res, next) => {
  if (req.path === '/api/market-stream') return next();
  const acceptEnc = req.headers['accept-encoding'] || '';
  if (!acceptEnc.includes('gzip')) return next();

  const origJson = res.json.bind(res);
  res.json = (body) => {
    const payload = Buffer.from(JSON.stringify(body));
    if (payload.length < 1024) return origJson(body);
    zlib.gzip(payload, (err, compressed) => {
      if (err) return origJson(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
  };
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// -------------------------------------------------------------
// Authentication & Email OTP Endpoints (Public)
// -------------------------------------------------------------
app.post('/api/auth/register/request-otp', async (req, res) => {
  try {
    const result = await authService.requestRegisterOtp(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/auth/register/verify-otp', (req, res) => {
  try {
    const result = authService.verifyRegisterOtp(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const result = authService.login(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.status || 401).json({ error: err.message });
  }
});

app.post('/api/auth/forgot-password/request-otp', async (req, res) => {
  try {
    const result = await authService.requestPasswordResetOtp(req.body?.email);
    res.json(result);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/auth/forgot-password/verify-reset', (req, res) => {
  try {
    const result = authService.verifyAndResetPassword(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// -------------------------------------------------------------
// System & Connection Configuration Endpoints (Protected)
// -------------------------------------------------------------
app.get('/api/config', requireAuth, (req, res) => {
  res.json({
    user: req.user,
    angelOne: AngelOneService.getStatus(),
    gemini: geminiService.getStatus(),
    marketMode: process.env.MARKET_DATA_MODE || 'auto',
    serverTime: new Date().toISOString()
  });
});

// Only Admin can update shared Angel One / Gemini keys at runtime
app.post('/api/config', requireAuth, requireAdmin, async (req, res) => {
  const { angelApiKey, clientCode, pin, totpSecret, geminiApiKey, geminiModel } = req.body;

  if (geminiApiKey !== undefined) {
    geminiService.apiKey = geminiApiKey.trim();
  }
  if (geminiModel) {
    geminiService.model = geminiModel.trim();
  }
  if (angelApiKey !== undefined) AngelOneService.apiKey = angelApiKey.trim();
  if (clientCode !== undefined) AngelOneService.clientCode = clientCode.trim();
  if (pin !== undefined) AngelOneService.pin = pin.trim();
  if (totpSecret !== undefined) AngelOneService.totpSecret = totpSecret.trim();

  let angelLoginResult = null;
  if (AngelOneService.isConfigured()) {
    angelLoginResult = await AngelOneService.login();
  }

  res.json({
    message: 'Configuration updated',
    angelOne: AngelOneService.getStatus(),
    angelLoginResult,
    gemini: geminiService.getStatus()
  });
});

// -------------------------------------------------------------
// Market Data Endpoints (Protected, Shared Angel One Feed)
// -------------------------------------------------------------
app.get('/api/underlyings', requireAuth, async (req, res) => {
  try {
    const data = await AngelOneService.getLiveUnderlyings();
    res.json({ data });
  } catch (err) {
    res.json({ data: DEFAULT_UNDERLYINGS });
  }
});

app.get('/api/expiries', requireAuth, (req, res) => {
  const expiries = generateExpiryDates();
  res.json({ data: expiries });
});

app.get('/api/option-chain', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const expiry = req.query.expiry || '';

    const chainData = await AngelOneService.getLiveOptionChain(symbol, expiry);
    res.json(chainData);
  } catch (error) {
    console.error('Error fetching option chain:', error);
    const fallback = generateSimulatedOptionChain((req.query.symbol || 'NIFTY').toUpperCase(), req.query.expiry || '');
    res.json(fallback);
  }
});

// Real-Time Server-Sent Events (SSE) Market Stream pushed from Angel One WebSocketV2
app.get('/api/market-stream', requireAuth, async (req, res) => {
  const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
  const expiry = req.query.expiry || '';
  const chainKey = `${symbol}|${expiry || 'NEAREST'}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');

  AngelOneService.retainChain(chainKey);

  let closed = false;
  const sendSnapshot = async (preferWsOnly = true) => {
    if (closed) return;
    try {
      const data = await AngelOneService.getLiveOptionChain(symbol, expiry, preferWsOnly);
      if (!closed) {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      }
    } catch (e) { /* ignore transient */ }
  };

  await sendSnapshot(false);

  const onTick = () => sendSnapshot(true);
  AngelOneService.on('marketTick', onTick);

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    AngelOneService.off('marketTick', onTick);
    AngelOneService.releaseChain(chainKey);
  });
});

// -------------------------------------------------------------
// AI Copilot Agent Chat Endpoint (Protected)
// -------------------------------------------------------------
app.post('/api/ai/chat', requireAuth, async (req, res) => {
  try {
    const { message, history, currentAppState } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message is required' });
    }

    const response = await geminiService.chatWithAgent(message, history, currentAppState);
    res.json(response);
  } catch (error) {
    console.error('Error in AI chat endpoint:', error);
    res.status(500).json({ error: 'Internal AI processing error', details: error.message });
  }
});

// -------------------------------------------------------------
// Paper Trading Endpoints (Strictly Per-User Virtual Capital)
// -------------------------------------------------------------
function getSpotLookupMap() {
  const map = {};
  DEFAULT_UNDERLYINGS.forEach(u => { map[u.symbol] = u.spot; });
  return map;
}

app.get('/api/paper/status', requireAuth, (req, res) => {
  paperTradeService.autoSettleExpiredPositions(req.user.id, getSpotLookupMap());
  res.json(paperTradeService.getStatus(req.user.id));
});

app.post('/api/paper/config', requireAuth, (req, res) => {
  try {
    const { fund, resetAll } = req.body;
    const status = paperTradeService.setFund(req.user.id, fund, Boolean(resetAll));
    res.json({ message: 'Paper trade funds updated', status });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/paper/positions', requireAuth, (req, res) => {
  const autoSettled = paperTradeService.autoSettleExpiredPositions(req.user.id, getSpotLookupMap());
  res.json({
    positions: paperTradeService.getPositions(req.user.id),
    status: paperTradeService.getStatus(req.user.id),
    autoSettled
  });
});

app.post('/api/paper/positions/ltp', requireAuth, (req, res) => {
  try {
    const { priceMap } = req.body;
    const positions = paperTradeService.updatePositionsLtp(req.user.id, priceMap || {});
    res.json({ positions, status: paperTradeService.getStatus(req.user.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/order', requireAuth, (req, res) => {
  try {
    const result = paperTradeService.placeOrder(req.user.id, req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/order/basket', requireAuth, (req, res) => {
  try {
    const { legs, meta } = req.body;
    const result = paperTradeService.placeBasketOrders(req.user.id, legs, meta || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/squareoff', requireAuth, (req, res) => {
  try {
    const { positionId, exitPrice } = req.body;
    const result = paperTradeService.squareOff(req.user.id, positionId, exitPrice ?? null);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/squareoff-all', requireAuth, (req, res) => {
  try {
    const result = paperTradeService.squareOffAll(req.user.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/paper/orders', requireAuth, (req, res) => {
  res.json({ orders: paperTradeService.getOrders(req.user.id) });
});

app.get('/api/paper/ledger', requireAuth, (req, res) => {
  const { period, month, from, to } = req.query;
  const ledger = paperTradeService.getLedger(req.user.id, { period, month, from, to });
  res.json(ledger);
});

// -------------------------------------------------------------
// Saved Strategy Baskets Endpoints (Per-User)
// -------------------------------------------------------------
app.get('/api/baskets', requireAuth, (req, res) => {
  res.json({ baskets: paperTradeService.getBaskets(req.user.id) });
});

app.post('/api/baskets', requireAuth, (req, res) => {
  try {
    const { name, underlying, legs } = req.body;
    const basket = paperTradeService.saveBasket(req.user.id, name, underlying, legs);
    res.json({ basket, baskets: paperTradeService.getBaskets(req.user.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/baskets/:id', requireAuth, (req, res) => {
  const result = paperTradeService.deleteBasket(req.user.id, req.params.id);
  res.json(result);
});

app.post('/api/baskets/:id/execute', requireAuth, (req, res) => {
  try {
    const baskets = paperTradeService.getBaskets(req.user.id);
    const basket = baskets.find(b => b.id === req.params.id);
    if (!basket) {
      return res.status(404).json({ error: 'Basket not found' });
    }
    const result = paperTradeService.placeBasketOrders(req.user.id, basket.legs, {
      symbol: basket.underlying,
      strategyName: basket.name,
      lotSize: req.body?.lotSize,
      spotPrice: req.body?.spotPrice
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// Strategy Backtest Endpoints (Per-User History)
// -------------------------------------------------------------
app.post('/api/backtest/run', requireAuth, (req, res) => {
  try {
    const result = backtestService.runBacktest({ ...(req.body || {}), userId: req.user.id });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/backtest/history', requireAuth, (req, res) => {
  res.json({ history: backtestService.getHistory(req.user.id) });
});

// Serve frontend for all standard routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Express server on 0.0.0.0 (supports Termux, LAN, and tunnels)
app.listen(PORT, '0.0.0.0', async () => {
  console.log(`=======================================================`);
  console.log(` Option Strategy Analyzer running on http://localhost:${PORT}`);
  console.log(` Angel One SmartAPI: ${AngelOneService.isConfigured() ? 'CONFIGURED' : 'PENDING KEYS (Simulation active)'}`);
  if (AngelOneService.isConfigured()) {
    try {
      const loginRes = await AngelOneService.login();
      if (loginRes.success) {
        console.log(` Angel One SmartAPI: LOGIN SUCCESSFUL (Client: ${AngelOneService.clientCode})`);
      } else {
        console.log(` Angel One SmartAPI Login note: ${loginRes.message}`);
      }
    } catch (e) {
      console.log(` Angel One SmartAPI Login error: ${e.message}`);
    }
  }
  console.log(` Google Gemini API:  ${geminiService.isConfigured() ? 'CONFIGURED (' + geminiService.model + ')' : 'PENDING KEY (High-grade offline agent active)'}`);
  console.log(` Multi-User Auth:    JWT + Email OTP active`);
  console.log(`=======================================================`);
});
