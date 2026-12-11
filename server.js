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
const stockAnalyticsService = require('./backend/stockAnalyticsService');
const emailService = require('./backend/emailService');
const AlertService = require('./backend/alertService');
const { authService, requireAuth, requireAdmin } = require('./backend/authService');
const alertService = new AlertService(emailService);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Lightweight in-memory IP rate limiter for auth & AI endpoints
function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits.entries()) {
      if (now > v.resetAt) hits.delete(k);
    }
  }, Math.max(30000, windowMs));
  if (typeof timer.unref === 'function') timer.unref();

  return (req, res, next) => {
    const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'local';
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: message || 'Too many requests, please slow down.' });
    }
    next();
  };
}

const authRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 25,
  message: 'Too many authentication requests. Please wait a minute and try again.'
});
const aiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'Too many AI Copilot requests. Please wait a moment.'
});

app.use('/api/auth', authRateLimiter);
app.use('/api/ai', aiRateLimiter);

// Lightweight gzip compression for faster transfers over Cloudflare/remote tunnels (skip SSE)
app.use((req, res, next) => {
  if (req.path === '/api/market-stream' || req.path.endsWith('/stream')) return next();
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
  let lastPosFingerprint = '';
  let lastMissingFetchAt = 0;
  const sendSnapshot = async (preferWsOnly = true) => {
    if (closed) return;
    try {
      const data = await AngelOneService.getLiveOptionChain(symbol, expiry, preferWsOnly);
      if (!closed) {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
        const openPositions = paperTradeService.getPositions(req.user.id);
        let currentPositions = openPositions;
        if (!data.stale && openPositions.length > 0 && Array.isArray(data.chain)) {
          const priceMap = {};
          data.chain.forEach(row => {
            if (row.ce) priceMap[`${data.symbol}|${row.strike}|CE`] = row.ce.ltp;
            if (row.pe) priceMap[`${data.symbol}|${row.strike}|PE`] = row.pe.ltp;
          });
          let enrichedMap = priceMap;
          const now = Date.now();
          if (now - lastMissingFetchAt >= 3000) {
            lastMissingFetchAt = now;
            const spotHints = getSpotLookupMap();
            if (data.symbol && Number(data.spotPrice) > 0) {
              spotHints[String(data.symbol).toUpperCase()] = Number(data.spotPrice);
            }
            enrichedMap = await AngelOneService.fetchMissingPositionQuotes(openPositions, priceMap, spotHints);
          }
          paperTradeService.updatePositionsLtp(req.user.id, enrichedMap);
          const autoExited = paperTradeService.checkAndAutoExit(req.user.id);
          currentPositions = paperTradeService.getPositions(req.user.id);
          const fp = `${currentPositions.map(p => `${p.id}:${p.ltp}:${p.unrealizedPnl}`).join('|')}|${autoExited.length}`;
          if (!closed && (fp !== lastPosFingerprint || autoExited.length > 0)) {
            lastPosFingerprint = fp;
            res.write(`event: positions\ndata: ${JSON.stringify({ positions: currentPositions, status: paperTradeService.getStatus(req.user.id), autoExited })}\n\n`);
          }
        }
        const atmRow = data.chain?.find(r => r.strike === data.atmStrike);
        const atmIv = atmRow ? ((Number(atmRow.ce?.iv) + Number(atmRow.pe?.iv)) / 2 || 14.5) : 14.5;
        const triggered = alertService.checkAlerts(req.user.id, {
          symbol: data.symbol,
          spotPrice: data.spotPrice,
          positions: currentPositions,
          pcr: data.pcr,
          atmIv,
          userEmail: req.user.email
        });
        if (triggered.length > 0) {
          res.write(`event: alert\ndata: ${JSON.stringify(triggered)}\n\n`);
        }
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

app.get('/api/oi-buildup', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const expiry = req.query.expiry || '';
    const data = await AngelOneService.fetchOIBuildup(symbol, expiry);
    res.json({ data });
  } catch (err) {
    res.json({ data: [] });
  }
});

app.get('/api/pcr', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const data = await AngelOneService.fetchPutCallRatio(symbol);
    res.json({ data });
  } catch (err) {
    res.json({ data: [] });
  }
});

app.post('/api/margin-estimate', requireAuth, async (req, res) => {
  try {
    const { legs = [], symbol = 'NIFTY', expiry = '', spotPrice = 24350, lotSize = 75 } = req.body || {};
    if (!Array.isArray(legs) || legs.length === 0) {
      return res.json({ totalMarginRequired: 0, spanMargin: 0, exposureMargin: 0, source: 'Local' });
    }
    const resolved = await AngelOneService.resolveLegTokens(symbol, expiry, legs.map(l => ({ ...l, lotSize })));
    const apiMargin = await AngelOneService.fetchMarginEstimate(resolved);
    if (apiMargin) return res.json(apiMargin);

    const total = paperTradeService.calculateBasketMargin(legs, lotSize, spotPrice);
    const span = Math.round(total * 0.72);
    const exposure = Math.max(0, total - span);
    res.json({ totalMarginRequired: total, spanMargin: span, exposureMargin: exposure, source: 'Simulated SPAN+Exp' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/charges-estimate', requireAuth, (req, res) => {
  try {
    const { legs = [], lotSize = 75 } = req.body || {};
    let brokerage = 0, stt = 0, txnCharges = 0, sebiCharges = 0, stampDuty = 0, gst = 0, totalCharges = 0;
    for (const leg of legs) {
      const qty = (Math.max(1, parseInt(leg.lots) || 1)) * (Number(leg.lotSize) || lotSize);
      const c = paperTradeService.estimateCharges(leg.action, leg.optionType, qty, leg.price, leg.price);
      brokerage += c.brokerage;
      stt += c.stt;
      txnCharges += c.txnCharges;
      sebiCharges += c.sebiCharges;
      stampDuty += c.stampDuty;
      gst += c.gst;
      totalCharges += c.totalCharges;
    }
    res.json({
      brokerage: Math.round(brokerage),
      stt: parseFloat(stt.toFixed(2)),
      txnCharges: parseFloat(txnCharges.toFixed(2)),
      sebiCharges: parseFloat(sebiCharges.toFixed(2)),
      stampDuty: parseFloat(stampDuty.toFixed(2)),
      gst: parseFloat(gst.toFixed(2)),
      totalCharges: Math.round(totalCharges),
      source: 'Paper F&O Charges Model'
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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

    const response = await geminiService.chatWithAgent(message, history, currentAppState, req.user.id);
    res.json(response);
  } catch (error) {
    console.error('Error in AI chat endpoint:', error);
    res.status(500).json({ error: 'Internal AI processing error', details: error.message });
  }
});

// AI Copilot Streaming SSE Endpoint (Protected)
app.post('/api/ai/stream', requireAuth, async (req, res) => {
  try {
    const { message, history, currentAppState } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message is required' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    await geminiService.streamChatWithAgent(message, history, currentAppState, (event, payload) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    }, req.user.id);
    if (!res.writableEnded) res.end();
  } catch (error) {
    console.error('Error in AI stream endpoint:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal AI streaming error', details: error.message });
    } else if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`);
      res.end();
    }
  }
});

// AI Post-Trade Ledger Review Endpoint (Protected)
app.post('/api/ai/review-ledger', requireAuth, async (req, res) => {
  try {
    const month = req.body?.month || undefined;
    const ledger = paperTradeService.getLedger(req.user.id, { month });
    const result = await geminiService.analyzeLedger(ledger);
    res.json(result);
  } catch (error) {
    console.error('Error in AI ledger review endpoint:', error);
    res.status(500).json({ error: 'Failed to analyze paper trade ledger', details: error.message });
  }
});

// Pre-Execution Consequence & Impact Simulator (Dry-Run Only)
app.post('/api/ai/simulate-consequences', requireAuth, async (req, res) => {
  try {
    const result = paperTradeService.simulateExecutionConsequences(req.user.id, req.body || {});
    res.json(result);
  } catch (error) {
    console.error('Error simulating execution consequences:', error);
    res.status(400).json({ error: error.message || 'Failed to simulate execution consequences' });
  }
});

// Post-Trade Journal & Mistake Pattern Analytics
app.get('/api/paper/journal-insights', requireAuth, (req, res) => {
  try {
    res.json(paperTradeService.getJournalInsights(req.user.id));
  } catch (error) {
    res.status(500).json({ error: error.message || 'Failed to compute journal insights' });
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

app.get('/api/paper/positions', requireAuth, async (req, res) => {
  try {
    if (AngelOneService.isConfigured() && !AngelOneService.isAuthenticated) {
      await (AngelOneService.loginInFlight || AngelOneService.login());
    }
    const autoSettled = paperTradeService.autoSettleExpiredPositions(req.user.id, getSpotLookupMap());
    const openPositions = paperTradeService.getPositions(req.user.id);
    if (openPositions.length > 0) {
      const enrichedMap = await AngelOneService.fetchMissingPositionQuotes(openPositions, {}, getSpotLookupMap());
      paperTradeService.updatePositionsLtp(req.user.id, enrichedMap);
      paperTradeService.checkAndAutoExit(req.user.id);
    }
    res.json({
      positions: paperTradeService.getPositions(req.user.id),
      status: paperTradeService.getStatus(req.user.id),
      autoSettled
    });
  } catch (err) {
    res.json({
      positions: paperTradeService.getPositions(req.user.id),
      status: paperTradeService.getStatus(req.user.id),
      autoSettled: []
    });
  }
});

app.post('/api/paper/positions/ltp', requireAuth, async (req, res) => {
  try {
    const { priceMap, spotPrice, symbol } = req.body || {};
    const openPositions = paperTradeService.getPositions(req.user.id);
    const spotHints = getSpotLookupMap();
    if (symbol && Number(spotPrice) > 0) {
      spotHints[String(symbol).toUpperCase()] = Number(spotPrice);
    }
    const enrichedMap = await AngelOneService.fetchMissingPositionQuotes(openPositions, priceMap || {}, spotHints);
    paperTradeService.updatePositionsLtp(req.user.id, enrichedMap);
    const autoExited = paperTradeService.checkAndAutoExit(req.user.id);
    const positions = paperTradeService.getPositions(req.user.id);
    res.json({ positions, status: paperTradeService.getStatus(req.user.id), autoExited });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/positions/:id/risk-config', requireAuth, (req, res) => {
  try {
    const result = paperTradeService.setPositionRiskConfig(req.user.id, req.params.id, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/positions/:id/roll', requireAuth, (req, res) => {
  try {
    const result = paperTradeService.rollPosition(req.user.id, req.params.id, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function resolveLiveLegQuoteMap(legs = [], spotPrice = 0, defaultSymbol = 'NIFTY') {
  const spotHints = {};
  DEFAULT_UNDERLYINGS.forEach(u => { spotHints[u.symbol] = u.spot; });
  if (defaultSymbol && Number(spotPrice) > 0) {
    spotHints[String(defaultSymbol).toUpperCase()] = Number(spotPrice);
  }
  const normalized = (legs || []).map(l => ({
    symbol: String(l.symbol || defaultSymbol || 'NIFTY').toUpperCase(),
    expiry: l.expiry || 'Current',
    strike: Number(l.strike),
    optionType: String(l.optionType || 'CE').toUpperCase()
  })).filter(l => l.strike > 0);
  if (normalized.length === 0) return {};
  return AngelOneService.fetchMissingPositionQuotes(normalized, {}, spotHints);
}

app.post('/api/paper/quote-lookup', requireAuth, async (req, res) => {
  try {
    const { legs = [], symbol = 'NIFTY', spotPrice = 0 } = req.body || {};
    const quotes = await resolveLiveLegQuoteMap(legs, spotPrice, symbol);
    const quotesByExpiry = {};
    // Resolve per-expiry so calendar spreads (same strike, different expiry) never collide
    const byExp = new Map();
    (legs || []).forEach(l => {
      const exp = l.expiry || 'Current';
      if (!byExp.has(exp)) byExp.set(exp, []);
      byExp.get(exp).push(l);
    });
    for (const [exp, expLegs] of byExp.entries()) {
      const qMap = byExp.size === 1 ? quotes : await resolveLiveLegQuoteMap(expLegs, spotPrice, symbol);
      expLegs.forEach(l => {
        const sym = String(l.symbol || symbol || 'NIFTY').toUpperCase();
        const opt = String(l.optionType || 'CE').toUpperCase();
        const k = `${sym}|${Number(l.strike)}|${opt}`;
        if (qMap[k] !== undefined) {
          quotesByExpiry[`${sym}|${exp}|${Number(l.strike)}|${opt}`] = qMap[k];
        }
      });
    }
    res.json({ quotes, quotesByExpiry });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/order', requireAuth, async (req, res) => {
  try {
    const body = { ...(req.body || {}) };
    const quotes = await resolveLiveLegQuoteMap([body], body.spotPrice, body.symbol);
    const sym = String(body.symbol || 'NIFTY').toUpperCase();
    const key = `${sym}|${Number(body.strike)}|${String(body.optionType || 'CE').toUpperCase()}`;
    const liveLtp = Number(quotes[key]);
    if (Number.isFinite(liveLtp) && liveLtp > 0) {
      body.price = liveLtp;
    }
    const result = paperTradeService.placeOrder(req.user.id, body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/order/basket', requireAuth, async (req, res) => {
  try {
    const { legs, meta } = req.body;
    const mObj = meta || {};
    const quotes = await resolveLiveLegQuoteMap(legs || [], mObj.spotPrice, mObj.symbol);
    const defaultSym = String(mObj.symbol || 'NIFTY').toUpperCase();
    const enrichedLegs = (legs || []).map(l => {
      const sym = String(l.symbol || defaultSym).toUpperCase();
      const key = `${sym}|${Number(l.strike)}|${String(l.optionType || 'CE').toUpperCase()}`;
      const liveLtp = Number(quotes[key]);
      return (Number.isFinite(liveLtp) && liveLtp > 0) ? { ...l, price: liveLtp } : l;
    });
    const result = paperTradeService.placeBasketOrders(req.user.id, enrichedLegs, mObj);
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
// Admin Endpoints: View All Registered Users' P&L & Ledgers, Create User, Clear Ledgers
// -------------------------------------------------------------
app.post('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
  try {
    const user = authService.createUserByAdmin(req.body || {});
    res.status(201).json({
      message: `User "${user.username}" created (email pre-verified)`,
      user
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || 'Failed to create user' });
  }
});

app.get('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
  try {
    const users = authService.listUsers().map(u => {
      const status = paperTradeService.getStatus(u.id);
      const ledger = paperTradeService.getLedger(u.id);
      return {
        ...u,
        status,
        totalTrades: ledger.summary.totalTrades,
        winRate: ledger.summary.winRate,
        totalCharges: ledger.summary.totalCharges
      };
    });
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/users/:userId/ledger', requireAuth, requireAdmin, (req, res) => {
  try {
    const targetUser = authService.getUserById(req.params.userId);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });
    const { period, month, from, to } = req.query;
    const ledger = paperTradeService.getLedger(targetUser.id, { period, month, from, to });
    const status = paperTradeService.getStatus(targetUser.id);
    const positions = paperTradeService.getPositions(targetUser.id);
    res.json({ user: targetUser, status, positions, ...ledger });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/users/:userId/ledger', requireAuth, requireAdmin, (req, res) => {
  try {
    const targetUser = authService.getUserById(req.params.userId);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });
    const result = paperTradeService.clearLedger(targetUser.id);
    res.json({
      message: `Cleared ${result.clearedCount} ledger trade(s) for ${targetUser.username}`,
      userId: targetUser.id,
      ...result
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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
app.post('/api/backtest/run', requireAuth, async (req, res) => {
  try {
    const result = await backtestService.runBacktest({ ...(req.body || {}), userId: req.user.id });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/historical-candles', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const u = DEFAULT_UNDERLYINGS.find(item => item.symbol === symbol) || DEFAULT_UNDERLYINGS[0];
    const to = req.query.to || new Date().toISOString().split('T')[0];
    const from = req.query.from || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const candles = await AngelOneService.fetchHistoricalCandles(u.exchange, u.spotToken, 'ONE_DAY', `${from} 09:15`, `${to} 15:30`);
    res.json({ symbol, candles: candles || [] });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/index-candles', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const interval = req.query.interval || 'FIVE_MINUTE';
    const u = DEFAULT_UNDERLYINGS.find(item => item.symbol === symbol) || DEFAULT_UNDERLYINGS[0];
    const toDate = new Date();
    const daysBack = interval === 'ONE_HOUR' ? 15 : 4;
    const fromDate = new Date(toDate.getTime() - daysBack * 24 * 60 * 60 * 1000);
    const fmt = (d, tm) => `${d.toISOString().split('T')[0]} ${tm}`;
    const candles = await AngelOneService.fetchHistoricalCandles(u.exchange, u.spotToken, interval, fmt(fromDate, '09:15'), fmt(toDate, '15:30'));
    if (Array.isArray(candles) && candles.length >= 2) {
      return res.json({ source: `Angel One ${symbol} Candles`, candles: candles.slice(-200) });
    }
    res.json({ source: `${symbol} Cached Candles`, candles: [] });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/option-candles', requireAuth, async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const expiry = req.query.expiry || '';
    const strike = Number(req.query.strike);
    const optionType = (req.query.optionType || 'CE').toUpperCase();
    const interval = req.query.interval || 'FIVE_MINUTE';
    const anchorPrice = Math.max(1, Number(req.query.ltp) || 100);

    const resolved = await AngelOneService.resolveLegTokens(symbol, expiry, [
      { strike, optionType, lots: 1, price: anchorPrice, action: 'BUY' }
    ]);
    const item = resolved[0];
    let candles = null;
    if (item && item.token) {
      const toDate = new Date();
      const fromDate = new Date(toDate.getTime() - 4 * 24 * 60 * 60 * 1000);
      const fmt = (d, tm) => `${d.toISOString().split('T')[0]} ${tm}`;
      candles = await AngelOneService.fetchHistoricalCandles(item.exchange, item.token, interval, fmt(fromDate, '09:15'), fmt(toDate, '15:30'));
    }

    if (Array.isArray(candles) && candles.length >= 2) {
      return res.json({ source: 'Angel One Intraday Candles', candles: candles.slice(-200) });
    }

    // Fallback synthetic intraday candles anchored to current LTP
    const synth = [];
    let p = anchorPrice * 0.94;
    const now = Date.now();
    for (let i = 40; i >= 1; i--) {
      const open = p;
      const delta = (Math.sin(i * 0.6) * 0.015 + (anchorPrice - p) / anchorPrice * 0.15) * anchorPrice;
      const close = Math.max(0.5, i === 1 ? anchorPrice : open + delta);
      const high = Math.max(open, close) * 1.015;
      const low = Math.max(0.5, Math.min(open, close) * 0.985);
      const t = new Date(now - i * 5 * 60000);
      synth.push({
        ts: t.toISOString(),
        date: t.toISOString().split('T')[0],
        open: parseFloat(open.toFixed(2)),
        high: parseFloat(high.toFixed(2)),
        low: parseFloat(low.toFixed(2)),
        close: parseFloat(close.toFixed(2)),
        volume: 1000
      });
      p = close;
    }
    res.json({ source: 'Simulated Intraday Candles', candles: synth });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/alerts', requireAuth, (req, res) => {
  res.json({ alerts: alertService.getAlerts(req.user.id) });
});

app.post('/api/alerts', requireAuth, (req, res) => {
  try {
    const alert = alertService.createAlert(req.user.id, req.body || {});
    res.json({ alert });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/alerts/:id', requireAuth, (req, res) => {
  res.json(alertService.deleteAlert(req.user.id, req.params.id));
});

app.get('/api/backtest/history', requireAuth, (req, res) => {
  res.json({ history: backtestService.getHistory(req.user.id) });
});

// -------------------------------------------------------------
// Dedicated Stock Research & Analytics Endpoints
// -------------------------------------------------------------
app.get('/api/stocks/search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '');
    const limit = Math.min(25, Math.max(1, parseInt(req.query.limit, 10) || 15));
    const results = await AngelOneService.searchStocks(q, limit);
    res.json({ data: results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stocks/:symbol/overview', requireAuth, async (req, res) => {
  try {
    const overview = await AngelOneService.getStockOverview(req.params.symbol);
    res.json(overview);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/stocks/:symbol/stream', requireAuth, async (req, res) => {
  let symbol = String(req.params.symbol || '').toUpperCase();
  let spotKey = `${symbol}|SPOT`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');

  let closed = false;
  let lastSentAt = 0;

  try {
    const meta = await AngelOneService.resolveUnderlyingMeta(symbol);
    symbol = meta.symbol;
    spotKey = `${symbol}|SPOT`;
    AngelOneService.retainChain(spotKey);
    if (meta.spotToken) {
      AngelOneService.subscribeForChain(symbol, meta.exchange, meta.spotToken, meta.exchange, [], 'SPOT');
    }
  } catch (e) { /* fallback to requested symbol */ }

  const sendQuote = async () => {
    if (closed) return;
    const now = Date.now();
    if (now - lastSentAt < 400) return;
    lastSentAt = now;
    try {
      const overview = await AngelOneService.getStockOverview(symbol);
      if (!closed) {
        res.write(`data: ${JSON.stringify(overview)}\n\n`);
      }
    } catch (e) { /* ignore transient */ }
  };

  await sendQuote();

  const onTick = () => sendQuote();
  AngelOneService.on('marketTick', onTick);

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    AngelOneService.off('marketTick', onTick);
    AngelOneService.releaseChain(spotKey);
  });
});

app.get('/api/stocks/:symbol/fundamentals', requireAuth, async (req, res) => {
  try {
    const data = await stockAnalyticsService.getFundamentals(req.params.symbol);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/stocks/:symbol/candles', requireAuth, async (req, res) => {
  try {
    const interval = req.query.interval || 'FIVE_MINUTE';
    const meta = await AngelOneService.resolveUnderlyingMeta(req.params.symbol);
    const overview = await AngelOneService.getStockOverview(meta.symbol);
    const anchor = Number(overview.ltp) || 1000;
    let candles = null;
    if (AngelOneService.isAuthenticated && meta.spotToken) {
      const daysBack = interval === 'ONE_DAY' ? 240 : (interval === 'ONE_HOUR' ? 20 : 5);
      const toDate = new Date();
      const fromDate = new Date(toDate.getTime() - daysBack * 24 * 60 * 60 * 1000);
      const fmt = (d, tm) => `${d.toISOString().split('T')[0]} ${tm}`;
      candles = await AngelOneService.fetchHistoricalCandles(meta.exchange, meta.spotToken, interval, fmt(fromDate, '09:15'), fmt(toDate, '15:30'));
    }
    if (Array.isArray(candles) && candles.length >= 2) {
      return res.json({ source: 'Live Candles', candles: candles.slice(-220) });
    }
    const synth = [];
    let p = anchor * 0.96;
    const now = Date.now();
    const stepMs = interval === 'ONE_DAY' ? 86400000 : 300000;
    for (let i = 60; i >= 1; i--) {
      const open = p;
      const close = Math.max(1, i === 1 ? anchor : open + (Math.sin(i * 0.45) * 0.008 + ((anchor - p) / anchor) * 0.12) * anchor);
      const high = Math.max(open, close) * 1.007;
      const low = Math.max(1, Math.min(open, close) * 0.993);
      const t = new Date(now - i * stepMs);
      synth.push({
        ts: t.toISOString(),
        date: t.toISOString().split('T')[0],
        open: parseFloat(open.toFixed(2)),
        high: parseFloat(high.toFixed(2)),
        low: parseFloat(low.toFixed(2)),
        close: parseFloat(close.toFixed(2)),
        volume: Math.round(12000 + Math.random() * 8000)
      });
      p = close;
    }
    res.json({ source: 'Simulated Candles', candles: synth });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/stocks/:symbol/technicals', requireAuth, async (req, res) => {
  try {
    const meta = await AngelOneService.resolveUnderlyingMeta(req.params.symbol);
    const overview = await AngelOneService.getStockOverview(meta.symbol);
    const anchor = Number(overview.ltp) || 1000;
    let candles = null;
    if (AngelOneService.isAuthenticated && meta.spotToken) {
      const toDate = new Date();
      const fromDate = new Date(toDate.getTime() - 260 * 24 * 60 * 60 * 1000);
      const fmt = (d, tm) => `${d.toISOString().split('T')[0]} ${tm}`;
      candles = await AngelOneService.fetchHistoricalCandles(meta.exchange, meta.spotToken, 'ONE_DAY', fmt(fromDate, '09:15'), fmt(toDate, '15:30'));
    }
    let source = 'Daily Candles';
    if (!Array.isArray(candles) || candles.length < 15) {
      source = 'Estimated Daily Candles';
      candles = [];
      let p = anchor * 0.92;
      const now = Date.now();
      for (let i = 90; i >= 1; i--) {
        const open = p;
        const close = Math.max(1, i === 1 ? anchor : open + (Math.sin(i * 0.35) * 0.01 + ((anchor - p) / anchor) * 0.08) * anchor);
        candles.push({
          date: new Date(now - i * 86400000).toISOString().split('T')[0],
          open: parseFloat(open.toFixed(2)),
          high: parseFloat((Math.max(open, close) * 1.012).toFixed(2)),
          low: parseFloat((Math.min(open, close) * 0.988).toFixed(2)),
          close: parseFloat(close.toFixed(2)),
          volume: 50000
        });
        p = close;
      }
    }
    const technicals = stockAnalyticsService.computeTechnicals(candles, overview.ltp);
    res.json({ symbol: meta.symbol, ltp: overview.ltp, source, ...technicals });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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
