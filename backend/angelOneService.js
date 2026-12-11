const axios = require('axios');
const dns = require('dns');
const EventEmitter = require('events');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
const fs = require('fs');
const https = require('https');
const path = require('path');
const speakeasy = require('speakeasy');
const { SmartAPI, WebSocketV2 } = require('smartapi-javascript');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SCRIP_CACHE_FILE = path.join(DATA_DIR, 'scrip-master-filtered.json');
const STOCK_DIR_FILE = path.join(DATA_DIR, 'stocks-directory.json');
const CHAIN_CACHE_FILE = path.join(DATA_DIR, 'chain-cache.json');

const EXCHANGES = {
  NSE: 1,
  NFO: 2,
  BSE: 3,
  BFO: 4
};

// Official Angel One Exchange Tokens for Indices & Major Equities
const DEFAULT_UNDERLYINGS = [
  { symbol: 'NIFTY', name: 'NIFTY 50', spot: 24350.50, lotSize: 75, strikeGap: 50, exchange: 'NSE', optExchange: 'NFO', spotToken: '99926000', isIndex: true },
  { symbol: 'BANKNIFTY', name: 'NIFTY BANK', spot: 52180.20, lotSize: 30, strikeGap: 100, exchange: 'NSE', optExchange: 'NFO', spotToken: '99926009', isIndex: true },
  { symbol: 'FINNIFTY', name: 'NIFTY FINANCIAL', spot: 24120.00, lotSize: 65, strikeGap: 50, exchange: 'NSE', optExchange: 'NFO', spotToken: '99926037', isIndex: true },
  { symbol: 'MIDCPNIFTY', name: 'NIFTY MID SELECT', spot: 12950.00, lotSize: 120, strikeGap: 25, exchange: 'NSE', optExchange: 'NFO', spotToken: '99926074', isIndex: true },
  { symbol: 'SENSEX', name: 'BSE SENSEX', spot: 80150.00, lotSize: 20, strikeGap: 100, exchange: 'BSE', optExchange: 'BFO', spotToken: '99919000', isIndex: true },
  { symbol: 'RELIANCE', name: 'Reliance Industries', spot: 1275.40, lotSize: 500, strikeGap: 10, exchange: 'NSE', optExchange: 'NFO', spotToken: '2885', isIndex: false },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', spot: 1785.60, lotSize: 550, strikeGap: 10, exchange: 'NSE', optExchange: 'NFO', spotToken: '1333', isIndex: false },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', spot: 1290.30, lotSize: 700, strikeGap: 10, exchange: 'NSE', optExchange: 'NFO', spotToken: '4963', isIndex: false },
  { symbol: 'TCS', name: 'Tata Consultancy Services', spot: 4180.00, lotSize: 175, strikeGap: 50, exchange: 'NSE', optExchange: 'NFO', spotToken: '11536', isIndex: false },
  { symbol: 'INFY', name: 'Infosys Ltd', spot: 1890.50, lotSize: 400, strikeGap: 20, exchange: 'NSE', optExchange: 'NFO', spotToken: '1594', isIndex: false },
  { symbol: 'TATAMOTORS', name: 'Tata Motors Ltd', spot: 810.20, lotSize: 1425, strikeGap: 10, exchange: 'NSE', optExchange: 'NFO', spotToken: '3456', isIndex: false }
];

const SUPPORTED_SET = new Set(DEFAULT_UNDERLYINGS.map(u => u.symbol));

class AngelOneService extends EventEmitter {
  constructor() {
    super();
    this.apiKey = process.env.ANGEL_API_KEY || '';
    this.clientCode = process.env.ANGEL_CLIENT_CODE || '';
    this.pin = process.env.ANGEL_PIN || '';
    this.totpSecret = process.env.ANGEL_TOTP_SECRET || '';
    this.jwtToken = null;
    this.refreshToken = null;
    this.feedToken = null;
    this.isAuthenticated = false;
    this.baseUrl = 'https://apiconnect.angelone.in';

    // Per-endpoint rate limiters (aligned with Angel One SmartAPI official limits)
    this.quoteLimiter = this._createRateLimiter(1100);   // market/v1/quote: 1 req/sec
    this.greekLimiter = this._createRateLimiter(1050);   // optionGreek / OIBuildup / PCR: ~1 req/sec safe spacing
    this.candleLimiter = this._createRateLimiter(380);   // getCandleData: 3 req/sec
    this.marginLimiter = this._createRateLimiter(150);   // margin/v1/batch & estimateCharges: 10 req/sec

    // Login concurrency & rate-limit backoff (loginByPassword: 1 req/sec)
    this.loginInFlight = null;
    this.lastLoginAttemptMs = 0;
    this.loginBackoffUntil = 0;
    this.stockDirectory = [];
    this.stockDirMap = new Map();

    // Caches & in-flight deduplication
    this.scripContracts = null;
    this.scripLoadedAt = 0;
    this.chainCache = new Map();
    this.wsSnapshotCache = new Map(); // 300ms memoization for SSE multi-client broadcasts
    this.lastGoodChainCache = new Map();
    this.greekCache = new Map();   // 60s cache for real optionGreek API anchor
    this.spotCache = new Map();
    this.restQuoteCache = new Map(); // token -> { data, ts }
    this.chainRestSeedTs = new Map(); // chainKey -> last REST seed timestamp
    this.marginCache = new Map();
    this.chargesCache = new Map();
    this.oiCache = new Map();
    this.pcrCache = new Map();
    this.candleCache = new Map();
    this.prevCloseMap = new Map(); // token -> official previous day's close price
    this.baselineOiMap = new Map();
    this.underlyingsInFlight = null;
    this.chainInFlight = new Map();
    this.greekInFlight = new Map();
    this.oiInFlight = new Map();
    this.pcrInFlight = new Map();
    this.marginInFlight = new Map();
    this.chargesInFlight = new Map();
    this.candleInFlight = new Map();
    this._saveChainTimer = null;
    this.loadDiskChainCache();

    // WebSocketV2 real-time streamer (multi-user reference-counted union)
    this.wsClient = null;
    this.wsConnected = false;
    this.liveTickMap = new Map();  // token -> { ltp, close, oi, volume, changePct, ts }
    this.activeChains = new Map(); // chainKey -> { spotExchCode, spotToken, optExchCode, optTokens, refCount, lastUsed }
    this.subscribedSpotMap = new Map(); // exchCode -> Set<token>
    this.subscribedOptMap = new Map();  // exchCode -> Set<token>
    this.tickEmitTimer = null;
  }

  loadDiskChainCache() {
    try {
      if (!fs.existsSync(CHAIN_CACHE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(CHAIN_CACHE_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        Object.entries(raw).forEach(([k, v]) => {
          if (v && Array.isArray(v.chain)) {
            this.lastGoodChainCache.set(k, v);
          }
        });
      }
    } catch (e) { /* ignore corrupt cache */ }
  }

  scheduleSaveDiskChainCache() {
    clearTimeout(this._saveChainTimer);
    this._saveChainTimer = setTimeout(() => {
      try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        const obj = {};
        let count = 0;
        for (const [k, v] of this.lastGoodChainCache.entries()) {
          if (count >= 20) break;
          obj[k] = v;
          count++;
        }
        fs.writeFileSync(CHAIN_CACHE_FILE, JSON.stringify(obj), 'utf8');
      } catch (e) { /* ignore */ }
    }, 2000);
  }

  isConfigured() {
    return Boolean(this.apiKey && this.clientCode && this.pin && this.totpSecret);
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      authenticated: this.isAuthenticated,
      wsConnected: this.wsConnected,
      clientCode: this.clientCode ? `${this.clientCode.slice(0, 2)}***${this.clientCode.slice(-2)}` : null,
      mode: this.isConfigured()
        ? (this.wsConnected ? 'Angel One Live (WS)' : (this.isAuthenticated ? 'Angel One Live' : 'Angel One (Not Connected)'))
        : 'Simulated Real-Time Feed'
    };
  }

  generateTotp() {
    if (!this.totpSecret) return null;
    try {
      const cleanSecret = this.totpSecret.replace(/\s+/g, '').toUpperCase();
      return speakeasy.totp({ secret: cleanSecret, encoding: 'base32' });
    } catch (err) {
      console.error('[AngelOne] Failed to generate TOTP:', err.message);
      return null;
    }
  }

  async login(force = false) {
    if (!this.isConfigured()) {
      return { success: false, message: 'Angel One credentials not configured in .env' };
    }
    if (this.loginInFlight) {
      return this.loginInFlight;
    }
    if (!force && Date.now() < this.loginBackoffUntil) {
      const waitSec = Math.ceil((this.loginBackoffUntil - Date.now()) / 1000);
      return { success: false, message: `Angel One login cooling down (${waitSec}s) after rate limit` };
    }

    this.loginInFlight = (async () => {
      try {
        const sinceLastMs = Date.now() - this.lastLoginAttemptMs;
        if (sinceLastMs < 2000) {
          await new Promise(r => setTimeout(r, 2000 - sinceLastMs));
        }
        this.lastLoginAttemptMs = Date.now();

        const totp = this.generateTotp();
        if (!totp) return { success: false, message: 'Invalid TOTP Secret' };

        console.log(`[AngelOne] Logging in for client code: ${this.clientCode}...`);
        const smart_api = new SmartAPI({ api_key: this.apiKey });
        const response = await smart_api.generateSession(this.clientCode, this.pin, totp);

        if (response && response.status && response.data) {
          this.jwtToken = response.data.jwtToken;
          this.refreshToken = response.data.refreshToken;
          this.feedToken = response.data.feedToken;
          this.isAuthenticated = true;
          this.loginBackoffUntil = 0;
          console.log('[AngelOne] Authentication successful!');
          this.initWebSocket().catch(() => {});
          // Pre-warm Scrip Master, Underlyings, and default NIFTY chain in background
          this.ensureScripMaster()
            .then(() => this.getLiveUnderlyings())
            .then(() => this.getLiveOptionChain('NIFTY'))
            .catch(() => {});
          return { success: true, data: response.data };
        } else {
          this.isAuthenticated = false;
          const msg = response?.message || 'Authentication failed';
          if (/exceeding access rate|rate/i.test(msg)) {
            this.loginBackoffUntil = Date.now() + 15000;
          }
          return { success: false, message: msg };
        }
      } catch (error) {
        this.isAuthenticated = false;
        const errMsg = error.response?.data?.message || (typeof error.response?.data === 'string' ? error.response.data : '') || error.message;
        if (error.response?.status === 429 || error.response?.status === 403 || /exceeding access rate|rate/i.test(errMsg)) {
          this.loginBackoffUntil = Date.now() + 15000;
        }
        console.error('[AngelOne] Login error:', errMsg);
        return { success: false, message: errMsg };
      } finally {
        this.loginInFlight = null;
      }
    })();

    return this.loginInFlight;
  }

  // -------------------------------------------------------------
  // WebSocketV2 Real-Time Streaming (1 shared connection)
  // -------------------------------------------------------------
  async initWebSocket() {
    if (!this.isAuthenticated || !this.feedToken) return;
    if (this.wsClient && this.wsConnected) return;

    try {
      if (this.wsClient) {
        try { this.wsClient.close(); } catch (e) { /* ignore */ }
      }

      const ws = new WebSocketV2({
        jwttoken: this.jwtToken,
        apikey: this.apiKey,
        clientcode: this.clientCode,
        feedtype: this.feedToken
      });
      ws.reconnection('simple', 15000, 1);

      ws.on('tick', (tick) => {
        if (!tick || !tick.token || tick === 'pong') return;
        const cleanToken = String(tick.token).replace(/"/g, '').trim();
        if (!cleanToken) return;

        const rawLtp = Number(tick.last_traded_price);
        if (!Number.isFinite(rawLtp) || rawLtp <= 0) return;

        const prev = this.liveTickMap.get(cleanToken) || {};
        const ltp = parseFloat((rawLtp / 100).toFixed(2));
        const rawClose = Number(tick.closed_price);
        let close = prev.close || this.prevCloseMap.get(cleanToken) || 0;
        if (Number.isFinite(rawClose) && rawClose > 0) {
          close = parseFloat((rawClose / 100).toFixed(2));
          this.prevCloseMap.set(cleanToken, close);
        }
        const changePct = close > 0 ? parseFloat((((ltp - close) / close) * 100).toFixed(2)) : (prev.changePct || 0);
        const oi = Number(tick.open_interest) || undefined;
        const volume = Number(tick.volume_trade_for_the_day) || undefined;

        this.liveTickMap.set(cleanToken, {
          ltp,
          close,
          changePct,
          oi: oi !== undefined ? oi : prev.oi,
          volume: volume !== undefined ? volume : prev.volume,
          ts: Date.now()
        });

        // Coalesce rapid ticks into a 350ms broadcast
        if (!this.tickEmitTimer) {
          this.tickEmitTimer = setTimeout(() => {
            this.tickEmitTimer = null;
            this.emit('marketTick');
          }, 350);
        }
      });

      ws.on('close', () => {
        this.wsConnected = false;
      });
      ws.on('error', (err) => {
        this.wsConnected = false;
        console.warn('[AngelOne] WebSocketV2 error:', err?.message || err);
      });

      this.wsClient = ws;
      await ws.connect();
      this.wsConnected = true;
      console.log('[AngelOne] WebSocketV2 connected for real-time streaming!');

      // Re-subscribe all active chains after reconnect
      this.subscribedSpotMap.clear();
      this.subscribedOptMap.clear();
      this.syncWebSocketSubscriptions();
    } catch (err) {
      this.wsConnected = false;
      console.warn('[AngelOne] WebSocketV2 connection error:', err.message);
    }
  }

  retainChain(chainKey) {
    const existing = this.activeChains.get(chainKey);
    if (existing) {
      existing.refCount += 1;
      existing.lastUsed = Date.now();
    } else {
      this.activeChains.set(chainKey, {
        spotExchCode: null,
        spotToken: null,
        optExchCode: null,
        optTokens: [],
        refCount: 1,
        lastUsed: Date.now()
      });
    }
  }

  releaseChain(chainKey) {
    const existing = this.activeChains.get(chainKey);
    if (!existing) return;
    existing.refCount = Math.max(0, existing.refCount - 1);
    existing.lastUsed = Date.now();
    if (existing.refCount === 0) {
      // Keep briefly for fast reconnects, prune stale unreferenced chains
      this.pruneIdleChains();
      this.syncWebSocketSubscriptions();
    }
  }

  pruneIdleChains() {
    const now = Date.now();
    for (const [key, entry] of this.activeChains.entries()) {
      if (entry.refCount <= 0 && (now - entry.lastUsed) > 120000) {
        this.activeChains.delete(key);
      }
    }
  }

  subscribeForChain(symbol, spotExchange, spotToken, optExchange, optTokens, expiryKey = '') {
    const spotExchCode = EXCHANGES[spotExchange];
    const optExchCode = EXCHANGES[optExchange];
    const chainKey = `${symbol}|${expiryKey || 'NEAREST'}`;

    const existing = this.activeChains.get(chainKey);
    const refCount = existing ? existing.refCount : 0;
    this.activeChains.set(chainKey, {
      spotExchCode,
      spotToken: String(spotToken),
      optExchCode,
      optTokens: optTokens.map(String),
      refCount,
      lastUsed: Date.now()
    });

    this.pruneIdleChains();
    this.syncWebSocketSubscriptions();
  }

  syncWebSocketSubscriptions() {
    if (!this.wsClient || !this.wsConnected) return;

    const desiredSpot = new Map();
    const desiredOpt = new Map();
    let totalOptTokens = 0;

    // Prioritize refCount > 0 chains first, staying well within Angel One's 1,000-token WS limit
    const orderedChains = Array.from(this.activeChains.values()).sort((a, b) => (b.refCount - a.refCount) || (b.lastUsed - a.lastUsed));
    for (const chain of orderedChains) {
      if (!chain.spotExchCode || !chain.spotToken) continue;
      if (!desiredSpot.has(chain.spotExchCode)) desiredSpot.set(chain.spotExchCode, new Set());
      desiredSpot.get(chain.spotExchCode).add(chain.spotToken);

      if (chain.optExchCode && Array.isArray(chain.optTokens)) {
        if (!desiredOpt.has(chain.optExchCode)) desiredOpt.set(chain.optExchCode, new Set());
        const targetSet = desiredOpt.get(chain.optExchCode);
        for (const t of chain.optTokens) {
          if (totalOptTokens >= 900) break;
          if (!targetSet.has(t)) {
            targetSet.add(t);
            totalOptTokens += 1;
          }
        }
      }
    }

    const diffAndApply = (desiredMap, currentMap, mode, tag) => {
      // Unsubscribe removed tokens
      for (const [exch, curSet] of currentMap.entries()) {
        const desSet = desiredMap.get(exch) || new Set();
        const toUnsub = Array.from(curSet).filter(t => !desSet.has(t));
        if (toUnsub.length > 0) {
          try {
            this.wsClient.fetchData({ correlationID: `unsub_${tag}_${exch}`, action: 0, mode, exchangeType: exch, tokens: toUnsub });
          } catch (e) {}
          toUnsub.forEach(t => curSet.delete(t));
        }
      }
      // Subscribe newly added tokens
      for (const [exch, desSet] of desiredMap.entries()) {
        if (!currentMap.has(exch)) currentMap.set(exch, new Set());
        const curSet = currentMap.get(exch);
        const toSub = Array.from(desSet).filter(t => !curSet.has(t));
        if (toSub.length > 0) {
          try {
            this.wsClient.fetchData({ correlationID: `sub_${tag}_${exch}`, action: 1, mode, exchangeType: exch, tokens: toSub });
            toSub.forEach(t => curSet.add(t));
          } catch (err) {
            console.warn(`[AngelOne] WS subscribe (${tag}) error:`, err.message);
          }
        }
      }
    };

    diffAndApply(desiredSpot, this.subscribedSpotMap, 2, 'spot');
    diffAndApply(desiredOpt, this.subscribedOptMap, 3, 'opts');
  }

  getAuthHeaders() {
    return {
      'Authorization': `Bearer ${this.jwtToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': '127.0.0.1',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': this.apiKey
    };
  }

  _createRateLimiter(minIntervalMs) {
    let lastCallMs = 0;
    let chain = Promise.resolve();
    return (fn) => {
      const run = chain.then(async () => {
        const wait = Math.max(0, minIntervalMs - (Date.now() - lastCallMs));
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        try {
          return await fn();
        } finally {
          lastCallMs = Date.now();
        }
      });
      chain = run.catch(() => {});
      return run;
    };
  }

  _isTokenExpiredResponse(resData) {
    const code = String(resData?.errorcode || '').toUpperCase();
    const msg = String(resData?.message || '').toLowerCase();
    return code === 'AG8001' || code === 'AG8002' || msg.includes('invalid token') || msg.includes('token expired');
  }

  async _requestWithRetry(limiter, requestFn, { label = 'API', ensureAuth = true } = {}) {
    if (ensureAuth && !this.isAuthenticated) await this.login();
    if (ensureAuth && !this.isAuthenticated) return null;

    return limiter(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await requestFn();
          if (res?.data && !res.data.status && this._isTokenExpiredResponse(res.data)) {
            this.isAuthenticated = false;
            await this.login(true);
            if (attempt === 0 && this.isAuthenticated) continue;
          }
          return res;
        } catch (err) {
          const status = err.response?.status;
          const isDnsOrNet =
            err.code === 'ENOTFOUND' ||
            err.code === 'EAI_AGAIN' ||
            err.code === 'ECONNRESET' ||
            err.code === 'ETIMEDOUT' ||
            err.code === 'ECONNABORTED';

          if (status === 401) {
            this.isAuthenticated = false;
            await this.login(true);
          }

          if (attempt === 0) {
            const backoffMs = (status === 403 || status === 429 || isDnsOrNet) ? 1200 : 500;
            await new Promise(r => setTimeout(r, backoffMs));
            continue;
          }

          if (!isDnsOrNet) {
            console.warn(`[AngelOne] ${label} failed (${status || 'ERR'}):`, err.response?.data?.message || err.message);
          } else {
            console.warn(`[AngelOne] ${label} network/timeout (${err.code}); using cached/WS data.`);
          }
          return null;
        }
      }
      return null;
    });
  }

  async fetchQuotesBatch(exchangeTokens) {
    const res = await this._requestWithRetry(
      this.quoteLimiter,
      () => axios.post(
        `${this.baseUrl}/rest/secure/angelbroking/market/v1/quote`,
        { mode: 'FULL', exchangeTokens },
        { headers: this.getAuthHeaders(), timeout: 15000 }
      ),
      { label: 'QuoteBatch' }
    );
    if (res?.data?.status && res?.data?.data?.fetched) {
      return res.data.data.fetched;
    }
    return [];
  }

  // Fetch & cache real Option Greeks from Angel One (60s cache, <= 1 req/sec, deduplicated)
  async fetchOptionGreeks(symbol, expiryFormatted) {
    if (!this.isAuthenticated) return [];
    const upperSym = String(symbol || '').toUpperCase();
    const cleanExpiry = String(expiryFormatted || '').replace(/-/g, '').toUpperCase();
    if (!cleanExpiry) return [];

    const cacheKey = `${upperSym}|${cleanExpiry}`;
    const cached = this.greekCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 60000) {
      return cached.data;
    }
    if (this.greekInFlight.has(cacheKey)) {
      return this.greekInFlight.get(cacheKey);
    }

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.greekLimiter,
        () => axios.post(
          `${this.baseUrl}/rest/secure/angelbroking/marketData/v1/optionGreek`,
          { name: upperSym, expirydate: cleanExpiry },
          { headers: this.getAuthHeaders(), timeout: 12000 }
        ),
        { label: 'OptionGreek', ensureAuth: false }
      );
      if (res?.data?.status && Array.isArray(res?.data?.data)) {
        this.greekCache.set(cacheKey, { ts: Date.now(), data: res.data.data });
        return res.data.data;
      }
      return cached?.data || [];
    })().finally(() => {
      this.greekInFlight.delete(cacheKey);
    });

    this.greekInFlight.set(cacheKey, p);
    return p;
  }

  async ensureScripMaster() {
    const TWELVE_HOURS = 12 * 60 * 60 * 1000;
    if (this.scripContracts && (Date.now() - this.scripLoadedAt) < TWELVE_HOURS) {
      return this.scripContracts;
    }

    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

    let staleCache = null;
    if (fs.existsSync(SCRIP_CACHE_FILE)) {
      try {
        const stat = fs.statSync(SCRIP_CACHE_FILE);
        const cached = JSON.parse(fs.readFileSync(SCRIP_CACHE_FILE, 'utf8'));
        if (Array.isArray(cached) && cached.length > 0) {
          if ((Date.now() - stat.mtimeMs) < TWELVE_HOURS) {
            this.scripContracts = cached;
            this.scripLoadedAt = stat.mtimeMs;
            return this.scripContracts;
          }
          staleCache = cached;
          this.scripContracts = cached;
          this.scripLoadedAt = stat.mtimeMs;
        }
      } catch (e) { /* re-download */ }
    }

    if (this.scripInFlight) {
      return staleCache || this.scripInFlight;
    }

    this.scripInFlight = (async () => {
      const controller = new AbortController();
      const hardTimer = setTimeout(() => controller.abort(), 60000);
      try {
        console.log('[AngelOne] Downloading OpenAPIScripMaster.json (daily cache)...');
        const res = await axios.get(
          'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json',
          {
            timeout: 60000,
            signal: controller.signal,
            httpsAgent: new https.Agent({ family: 4 }),
            headers: { 'Accept-Encoding': 'gzip, deflate' }
          }
        );
        if (Array.isArray(res.data)) {
          const filtered = res.data
            .filter(item =>
              (item.exch_seg === 'NFO' || item.exch_seg === 'BFO') &&
              (item.instrumenttype === 'OPTIDX' || item.instrumenttype === 'OPTSTK')
            )
            .map(item => ({
              token: item.token,
              symbol: item.symbol,
              name: item.name,
              expiry: item.expiry,
              strike: Math.round(Number(item.strike) / 100),
              lotsize: Number(item.lotsize) || 1,
              exch_seg: item.exch_seg,
              optType: item.symbol.endsWith('CE') ? 'CE' : (item.symbol.endsWith('PE') ? 'PE' : '')
            }))
            .filter(c => c.optType === 'CE' || c.optType === 'PE');

          // Build full NSE Equity + F&O Stock Directory from the same Scrip Master
          const optMetaBySym = new Map();
          for (const c of filtered) {
            if (c.exch_seg !== 'NFO') continue;
            let meta = optMetaBySym.get(c.name);
            if (!meta) {
              meta = { lotSize: c.lotsize || 1, strikes: new Set() };
              optMetaBySym.set(c.name, meta);
            }
            if (meta.strikes.size < 40 && c.strike > 0) meta.strikes.add(c.strike);
          }

          const stockDir = [];
          const seenSyms = new Set();
          for (const item of res.data) {
            if (item.exch_seg !== 'NSE' || !String(item.symbol || '').endsWith('-EQ')) continue;
            const sym = String(item.symbol).replace(/-EQ$/i, '').toUpperCase();
            if (!sym || seenSyms.has(sym)) continue;
            seenSyms.add(sym);
            const optMeta = optMetaBySym.get(sym);
            let strikeGap = 10;
            if (optMeta && optMeta.strikes.size >= 2) {
              const sorted = Array.from(optMeta.strikes).sort((a, b) => a - b);
              let minDiff = Infinity;
              for (let i = 1; i < sorted.length; i++) {
                const d = sorted[i] - sorted[i - 1];
                if (d > 0 && d < minDiff) minDiff = d;
              }
              if (Number.isFinite(minDiff)) strikeGap = minDiff;
            }
            const preset = DEFAULT_UNDERLYINGS.find(u => u.symbol === sym);
            stockDir.push({
              symbol: sym,
              name: preset?.name || item.name || sym,
              spotToken: String(item.token),
              exchange: 'NSE',
              optExchange: 'NFO',
              lotSize: preset?.lotSize || optMeta?.lotSize || 1,
              strikeGap: preset?.strikeGap || strikeGap,
              hasOptions: Boolean(optMeta),
              isIndex: false
            });
          }

          fs.writeFileSync(SCRIP_CACHE_FILE, JSON.stringify(filtered), 'utf8');
          fs.writeFileSync(STOCK_DIR_FILE, JSON.stringify(stockDir), 'utf8');
          this.scripContracts = filtered;
          this.scripLoadedAt = Date.now();
          this._setStockDirectory(stockDir);
          console.log(`[AngelOne] Cached ${filtered.length} option contracts and ${stockDir.length} NSE equities from Scrip Master.`);
          return this.scripContracts;
        }
      } catch (err) {
        console.warn('[AngelOne] Failed to download Scrip Master:', err.message);
      } finally {
        clearTimeout(hardTimer);
        this.scripInFlight = null;
      }
      return this.scripContracts || [];
    })();

    // If a slightly older cache exists on disk, return it immediately and refresh in background
    if (staleCache) {
      return staleCache;
    }
    return this.scripInFlight;
  }

  async getLiveUnderlyings() {
    if (this.underlyingsCache && (Date.now() - this.underlyingsCache.ts) < 5000) {
      return this.underlyingsCache.data;
    }
    if (this.underlyingsInFlight) {
      return this.underlyingsInFlight;
    }
    this.underlyingsInFlight = (async () => {
      try {
        if (!this.isAuthenticated) await this.login();
        if (!this.isAuthenticated) {
          return DEFAULT_UNDERLYINGS.map(u => ({ ...u, changePct: 0, dataSource: 'Simulated' }));
        }

        const nseTokens = DEFAULT_UNDERLYINGS.filter(u => u.exchange === 'NSE').map(u => u.spotToken);
        const bseTokens = DEFAULT_UNDERLYINGS.filter(u => u.exchange === 'BSE').map(u => u.spotToken);

        const allWsFresh = DEFAULT_UNDERLYINGS.every(u => {
          const t = this.liveTickMap.get(String(u.spotToken));
          return t && t.ltp > 0 && (Date.now() - t.ts) < 15000;
        });
        const fetched = allWsFresh ? [] : await this.fetchQuotesBatch({ NSE: nseTokens, BSE: bseTokens });
        const byToken = new Map();
        fetched.forEach(q => {
          if (q.symbolToken) byToken.set(String(q.symbolToken), q);
        });

        const result = DEFAULT_UNDERLYINGS.map(u => {
          const wsTick = this.liveTickMap.get(String(u.spotToken));
          const q = byToken.get(String(u.spotToken));
          if (wsTick && wsTick.ltp > 0) {
            this.spotCache.set(u.symbol, { ts: Date.now(), ltp: wsTick.ltp, changePct: wsTick.changePct });
            return { ...u, spot: wsTick.ltp, changePct: wsTick.changePct, dataSource: 'Angel One Live' };
          }
          if (q && Number(q.ltp) > 0) {
            const ltp = Number(q.ltp);
            const close = Number(q.close) || ltp;
            if (Number(q.close) > 0) this.prevCloseMap.set(String(u.spotToken), Number(q.close));
            const changePct = close > 0 ? parseFloat((((ltp - close) / close) * 100).toFixed(2)) : (Number(q.percentChange) || 0);
            this.spotCache.set(u.symbol, { ts: Date.now(), ltp, changePct });
            return { ...u, spot: ltp, changePct, dataSource: 'Angel One Live' };
          }
          const cached = this.spotCache.get(u.symbol);
          return {
            ...u,
            spot: cached?.ltp || u.spot,
            changePct: cached?.changePct || 0,
            dataSource: cached ? 'Angel One Cached' : 'Simulated'
          };
        });
        this.underlyingsCache = { ts: Date.now(), data: result };
        return result;
      } finally {
        this.underlyingsInFlight = null;
      }
    })();
    return this.underlyingsInFlight;
  }

  parseScripExpiry(expStr) {
    const m = /^(\d{2})([A-Z]{3})(\d{4})$/i.exec(String(expStr || '').trim());
    if (!m) return null;
    const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
    const month = months[m[2].toUpperCase()];
    if (month === undefined) return null;
    return {
      dateObj: new Date(Date.UTC(parseInt(m[3], 10), month, parseInt(m[1], 10), 10, 0, 0)),
      formatted: `${m[1]}-${m[2].toUpperCase()}-${m[3]}`,
      raw: `${m[1]}${m[2].toUpperCase()}${m[3]}`
    };
  }

  // Build Option Chain using WebSocketV2 live ticks (if active) + REST fallback + calibrated fractional DTE Greeks
  async getLiveOptionChain(symbol, requestedExpiry = '', preferWsOnly = false) {
    const upperSym = (symbol || 'NIFTY').toUpperCase();
    const cacheKey = `${upperSym}|${requestedExpiry || 'NEAREST'}`;

    if (preferWsOnly) {
      const wsSnap = this.wsSnapshotCache.get(cacheKey);
      if (wsSnap && (Date.now() - wsSnap.ts) < 300) {
        return wsSnap.data;
      }
    } else {
      const cached = this.chainCache.get(cacheKey);
      if (cached && (Date.now() - cached.ts) < 15000) {
        return cached.data;
      }
      // Stale-while-revalidate: return last good chain immediately (<5ms) & refresh in background
      const stale = this.lastGoodChainCache.get(cacheKey);
      if (stale) {
        this._refreshChainInBackground(upperSym, requestedExpiry, cacheKey);
        return stale;
      }
    }

    return this._buildLiveOptionChain(upperSym, requestedExpiry, cacheKey, preferWsOnly);
  }

  _refreshChainInBackground(upperSym, requestedExpiry, cacheKey) {
    if (this.chainInFlight.has(cacheKey)) return;
    const p = this._buildLiveOptionChain(upperSym, requestedExpiry, cacheKey, false)
      .then(() => { this.emit('marketTick'); })
      .catch(() => {})
      .finally(() => { this.chainInFlight.delete(cacheKey); });
    this.chainInFlight.set(cacheKey, p);
  }

  async _buildLiveOptionChain(upperSym, requestedExpiry, cacheKey, preferWsOnly) {
    if (!preferWsOnly && this.chainInFlight.has(cacheKey)) {
      return this.chainInFlight.get(cacheKey);
    }

    if (!this.isAuthenticated) await this.login();
    if (!this.isAuthenticated) {
      const stale = this.lastGoodChainCache.get(cacheKey) || this.lastGoodChainCache.get(`${upperSym}|NEAREST`);
      if (stale) return { ...stale, stale: true, dataSource: 'Angel One Cached (Reconnecting)' };
      return generateSimulatedOptionChain(upperSym, requestedExpiry);
    }

    // If getLiveUnderlyings is already fetching spot prices, wait for it once so we reuse spotCache
    if (this.underlyingsInFlight) {
      await this.underlyingsInFlight.catch(() => {});
    }

    const underlying = await this.resolveUnderlyingMeta(upperSym);

    // Prefer live WebSocketV2 spot tick or fresh spotCache (<10s) before hitting REST quote
    let spot = 0;
    let changePct = 0;
    const wsSpot = underlying.spotToken ? this.liveTickMap.get(String(underlying.spotToken)) : null;
    const cachedSpot = this.spotCache.get(upperSym);
    if (wsSpot && (Date.now() - wsSpot.ts) < 30000) {
      spot = wsSpot.ltp;
      const knownClose = this.prevCloseMap.get(String(underlying.spotToken)) || wsSpot.close;
      changePct = knownClose > 0 ? parseFloat((((spot - knownClose) / knownClose) * 100).toFixed(2)) : wsSpot.changePct;
    } else if (cachedSpot && (Date.now() - cachedSpot.ts) < 10000 && cachedSpot.ltp > 0) {
      spot = cachedSpot.ltp;
      changePct = cachedSpot.changePct || 0;
    } else if (underlying.spotToken) {
      const spotQuotes = await this.fetchQuotesBatch({ [underlying.exchange]: [underlying.spotToken] });
      const spotQ = spotQuotes[0];
      if (!spotQ || !Number(spotQ.ltp)) {
        const stale = this.lastGoodChainCache.get(cacheKey) || this.lastGoodChainCache.get(`${upperSym}|NEAREST`);
        if (stale) return { ...stale, stale: true, dataSource: 'Angel One Cached (Reconnecting)' };
        return generateSimulatedOptionChain(upperSym, requestedExpiry);
      }
      spot = Number(spotQ.ltp);
      const prevClose = Number(spotQ.close) || spot;
      if (Number(spotQ.close) > 0) this.prevCloseMap.set(String(underlying.spotToken), Number(spotQ.close));
      changePct = prevClose > 0 ? parseFloat((((spot - prevClose) / prevClose) * 100).toFixed(2)) : 0;
    } else {
      return generateSimulatedOptionChain(upperSym, requestedExpiry);
    }
    this.spotCache.set(upperSym, { ts: Date.now(), ltp: spot, changePct });

    const contracts = await this.ensureScripMaster();
    const symContracts = contracts.filter(c => c.name === upperSym);
    if (symContracts.length === 0) {
      return generateSimulatedOptionChain(upperSym, requestedExpiry, spot, changePct);
    }

    const nowMs = Date.now();
    const expMap = new Map();
    symContracts.forEach(c => {
      const parsed = this.parseScripExpiry(c.expiry);
      if (parsed && parsed.dateObj.getTime() >= nowMs - 6 * 3600 * 1000) {
        if (!expMap.has(parsed.formatted)) {
          const exactDays = Math.max(0.01, (parsed.dateObj.getTime() - nowMs) / (1000 * 60 * 60 * 24));
          expMap.set(parsed.formatted, {
            date: parsed.dateObj.toISOString().split('T')[0],
            formatted: parsed.formatted,
            raw: parsed.raw,
            daysToExpiry: Math.max(1, Math.ceil(exactDays)),
            exactDaysToExpiry: parseFloat(exactDays.toFixed(4)),
            ts: parsed.dateObj.getTime()
          });
        }
      }
    });

    const availableExpiries = Array.from(expMap.values())
      .sort((a, b) => a.ts - b.ts)
      .filter((e, idx) => idx < 6 || e.daysToExpiry <= 90)
      .slice(0, 12);
    if (availableExpiries.length === 0) {
      return generateSimulatedOptionChain(upperSym, requestedExpiry, spot, changePct);
    }

    const matchedExpiry = availableExpiries.find(e => e.formatted === requestedExpiry || e.raw === requestedExpiry) || availableExpiries[0];

    const expContracts = symContracts.filter(c => {
      const p = this.parseScripExpiry(c.expiry);
      return p && p.formatted === matchedExpiry.formatted;
    });

    const uniqueStrikes = Array.from(new Set(expContracts.map(c => c.strike))).sort((a, b) => a - b);
    let atmStrike = uniqueStrikes[0] || Math.round(spot / underlying.strikeGap) * underlying.strikeGap;
    let minDist = Infinity;
    uniqueStrikes.forEach(s => {
      const d = Math.abs(s - spot);
      if (d < minDist) { minDist = d; atmStrike = s; }
    });

    const atmIdx = Math.max(0, uniqueStrikes.indexOf(atmStrike));
    const startIdx = Math.max(0, atmIdx - 40);
    const endIdx = Math.min(uniqueStrikes.length - 1, atmIdx + 40);
    const selectedStrikes = uniqueStrikes.slice(startIdx, endIdx + 1);
    const strikeSet = new Set(selectedStrikes);

    const targetContracts = expContracts.filter(c => strikeSet.has(c.strike));
    const tokens = targetContracts.map(c => c.token);

    // Subscribe WebSocketV2 to these exact tokens for sub-second updates (multi-chain safe)
    this.subscribeForChain(upperSym, underlying.exchange, underlying.spotToken, underlying.optExchange, tokens, matchedExpiry.formatted);

    // Fetch REST quotes only for initial fill or when WS ticks are not yet populated (with 15s cooldown per chain)
    const quoteByToken = new Map();
    const nowTs = Date.now();
    tokens.forEach(t => {
      const cachedQ = this.restQuoteCache.get(String(t));
      if (cachedQ && (nowTs - cachedQ.ts) < 30000) {
        quoteByToken.set(String(t), cachedQ.data);
      }
    });
    const lastSeedTs = this.chainRestSeedTs.get(cacheKey) || 0;
    const hasMissingTokens = tokens.some(t => !this.liveTickMap.has(String(t)) && !quoteByToken.has(String(t)));
    const needRestQuotes = !preferWsOnly || (hasMissingTokens && (nowTs - lastSeedTs) > 15000);

    const cleanGreekExp = String(matchedExpiry.formatted || '').replace(/-/g, '').toUpperCase();
    const greekKey = `${upperSym}|${cleanGreekExp}`;
    const cachedGreek = this.greekCache.get(greekKey);
    const hasFreshGreeks = cachedGreek && (Date.now() - cachedGreek.ts) < 60000;

    // Fetch REST quotes immediately; only await Option Greeks if already cached, else warm in background
    if (needRestQuotes) {
      this.chainRestSeedTs.set(cacheKey, nowTs);
      for (let i = 0; i < tokens.length; i += 50) {
        const chunk = tokens.slice(i, i + 50);
        const batchRes = await this.fetchQuotesBatch({ [underlying.optExchange]: chunk });
        batchRes.forEach(q => {
          if (q.symbolToken) {
            const tok = String(q.symbolToken);
            quoteByToken.set(tok, q);
            this.restQuoteCache.set(tok, { data: q, ts: Date.now() });
            const qClose = Number(q.close);
            const qLtp = Number(q.ltp);
            const qNet = Number(q.netChange);
            if (qClose > 0) {
              this.prevCloseMap.set(tok, qClose);
            } else if (qLtp > 0 && Number.isFinite(qNet) && qNet !== 0 && (qLtp - qNet) > 0) {
              this.prevCloseMap.set(tok, parseFloat((qLtp - qNet).toFixed(2)));
            }
          }
        });
      }
    }

    const apiGreeks = hasFreshGreeks ? cachedGreek.data : (cachedGreek?.data || []);
    if (!hasFreshGreeks && !preferWsOnly) {
      this.fetchOptionGreeks(upperSym, matchedExpiry.formatted)
        .then(() => {
          this.chainCache.delete(cacheKey);
          this.chainCache.delete(`${upperSym}|${matchedExpiry.formatted}`);
          this.emit('marketTick');
        })
        .catch(() => {});
    }
    const greekMap = new Map();
    apiGreeks.forEach(g => {
      const strikeNum = Math.round(Number(g.strikePrice));
      const optType = (g.optionType || '').toUpperCase();
      if (strikeNum && optType) {
        greekMap.set(`${strikeNum}|${optType}`, g);
      }
    });

    let totalCeOi = 0;
    let totalPeOi = 0;
    // Calibrated exact fractional time-to-expiry (matches Angel One optionGreek)
    const exactT = Math.max(0.0005, matchedExpiry.exactDaysToExpiry / 365);
    const r = 0.07;
    const lotSize = targetContracts[0]?.lotsize || underlying.lotSize;

    const rows = selectedStrikes.map(strike => {
      const ceC = targetContracts.find(c => c.strike === strike && c.optType === 'CE');
      const peC = targetContracts.find(c => c.strike === strike && c.optType === 'PE');
      const ceQ = ceC ? quoteByToken.get(String(ceC.token)) : null;
      const peQ = peC ? quoteByToken.get(String(peC.token)) : null;
      const ceWs = ceC ? this.liveTickMap.get(String(ceC.token)) : null;
      const peWs = peC ? this.liveTickMap.get(String(peC.token)) : null;
      const ceG = greekMap.get(`${strike}|CE`);
      const peG = greekMap.get(`${strike}|PE`);

      const ceOi = Number(ceWs?.oi ?? ceQ?.opnInterest) || 0;
      const peOi = Number(peWs?.oi ?? peQ?.opnInterest) || 0;
      totalCeOi += ceOi;
      totalPeOi += peOi;

      const buildSide = (q, wsTick, g, type, contract) => {
        const tokKey = contract?.token ? String(contract.token) : `${upperSym}_${strike}_${type}`;
        const ltp = Number(wsTick?.ltp ?? q?.ltp) || 0;
        const close =
          (Number(wsTick?.close) > 0 ? Number(wsTick.close) : 0) ||
          (Number(q?.close) > 0 ? Number(q.close) : 0) ||
          (this.prevCloseMap.get(tokKey) || 0) ||
          (Number(q?.netChange) && ltp > 0 ? Math.max(0.05, ltp - Number(q.netChange)) : 0) ||
          ltp;
        const iv = Number(g?.impliedVolatility) || 14.5;
        const bs = computeFallbackGreeks(spot, strike, exactT, r, iv / 100, type);
        const oi = type === 'CE' ? ceOi : peOi;
        if (oi > 0 && !this.baselineOiMap.has(tokKey)) {
          this.baselineOiMap.set(tokKey, oi);
        }
        const baseOi = this.baselineOiMap.get(tokKey) || oi;
        const chgOi = oi - baseOi;
        return {
          ltp: parseFloat(ltp.toFixed(2)),
          change: parseFloat((ltp - close).toFixed(2)),
          bid: Number(q?.depth?.buy?.[0]?.price) || ltp,
          ask: Number(q?.depth?.sell?.[0]?.price) || ltp,
          oi,
          chgOi,
          volume: Number(wsTick?.volume ?? q?.tradeVolume) || 0,
          iv: parseFloat(Number(iv).toFixed(1)),
          delta: g?.delta !== undefined ? parseFloat(Number(g.delta).toFixed(3)) : bs.delta,
          gamma: g?.gamma !== undefined ? parseFloat(Number(g.gamma).toFixed(5)) : bs.gamma,
          theta: g?.theta !== undefined ? parseFloat(Number(g.theta).toFixed(2)) : bs.theta,
          vega: g?.vega !== undefined ? parseFloat(Number(g.vega).toFixed(2)) : bs.vega
        };
      };

      return {
        strike,
        isAtm: strike === atmStrike,
        ce: buildSide(ceQ, ceWs, ceG, 'CE', ceC),
        pe: buildSide(peQ, peWs, peG, 'PE', peC)
      };
    });

    let maxPainStrike = atmStrike;
    let minLoss = Infinity;
    selectedStrikes.forEach(testStrike => {
      let loss = 0;
      rows.forEach(row => {
        if (testStrike > row.strike) loss += (testStrike - row.strike) * row.ce.oi;
        if (testStrike < row.strike) loss += (row.strike - testStrike) * row.pe.oi;
      });
      if (loss < minLoss) { minLoss = loss; maxPainStrike = testStrike; }
    });

    const pcr = totalCeOi > 0 ? parseFloat((totalPeOi / totalCeOi).toFixed(2)) : 1.0;

    const result = {
      symbol: upperSym,
      underlyingName: underlying.name,
      spotPrice: spot,
      changePct,
      lotSize,
      strikeGap: underlying.strikeGap,
      atmStrike,
      maxPainStrike,
      pcr,
      totalCeOi,
      totalPeOi,
      selectedExpiry: matchedExpiry.formatted,
      daysToExpiry: matchedExpiry.exactDaysToExpiry,
      availableExpiries,
      dataSource: this.wsConnected ? 'Angel One Live (WS)' : 'Angel One Live',
      timestamp: new Date().toISOString(),
      chain: rows
    };

    const exactKey = `${upperSym}|${matchedExpiry.formatted}`;
    const nowDone = Date.now();
    this.wsSnapshotCache.set(cacheKey, { ts: nowDone, data: result });
    this.wsSnapshotCache.set(exactKey, { ts: nowDone, data: result });
    this.chainCache.set(cacheKey, { ts: nowDone, data: result });
    this.chainCache.set(exactKey, { ts: nowDone, data: result });
    this.lastGoodChainCache.set(cacheKey, result);
    this.lastGoodChainCache.set(exactKey, result);
    if (!requestedExpiry) this.lastGoodChainCache.set(`${upperSym}|NEAREST`, result);
    this.scheduleSaveDiskChainCache();
    return result;
  }

  async resolveLegTokens(symbol, expiry, legs = []) {
    const contracts = await this.ensureScripMaster();
    const upperSym = String(symbol || 'NIFTY').toUpperCase();
    const underlying = await this.resolveUnderlyingMeta(upperSym);
    const cleanExp = String(expiry || '').replace(/-/g, '').toUpperCase();
    const symContracts = (contracts || []).filter(c => c.name === upperSym);

    return legs.map(leg => {
      const strikeNum = Number(leg.strike);
      const optType = String(leg.optionType || 'CE').toUpperCase();
      const legExp = String(leg.expiry || cleanExp).replace(/-/g, '').toUpperCase();
      const match = symContracts.find(c =>
        Number(c.strike) === strikeNum &&
        c.optType === optType &&
        (!legExp || String(c.expiry || '').toUpperCase() === legExp)
      ) || symContracts.find(c => Number(c.strike) === strikeNum && c.optType === optType);

      return {
        exchange: underlying.optExchange,
        token: match?.token ? String(match.token) : null,
        qty: (Math.max(1, parseInt(leg.lots) || 1)) * (Number(leg.lotSize) || underlying.lotSize),
        price: Number(leg.price) || 0,
        productType: 'CARRYFORWARD',
        tradeType: String(leg.action || 'BUY').toUpperCase(),
        orderType: 'LIMIT'
      };
    });
  }

  // Fetch live (or theoretical fallback) LTPs for open positions outside the displayed option chain window
  async fetchMissingPositionQuotes(positions = [], priceMap = {}, spotHints = {}) {
    const out = { ...(priceMap || {}) };
    const missing = (positions || []).filter(p => {
      const key = `${p.symbol}|${p.strike}|${p.optionType}`;
      return !(Number(out[key]) > 0);
    });
    if (missing.length === 0) return out;

    const nowTs = Date.now();
    const toFetchByExch = {};
    const tokenToKeys = new Map();

    for (const pos of missing) {
      const key = `${pos.symbol}|${pos.strike}|${pos.optionType}`;
      const resolved = await this.resolveLegTokens(pos.symbol, pos.expiry, [pos]);
      const tok = resolved?.[0]?.token;
      const exch = resolved?.[0]?.exchange || 'NFO';
      if (tok) {
        const wsTick = this.liveTickMap?.get(tok);
        const cachedQ = this.restQuoteCache?.get(tok);
        if (wsTick && Number(wsTick.ltp) > 0) {
          out[key] = parseFloat(Number(wsTick.ltp).toFixed(2));
          continue;
        }
        if (cachedQ && (nowTs - cachedQ.ts) < 30000 && Number(cachedQ.data?.ltp) > 0) {
          out[key] = parseFloat(Number(cachedQ.data.ltp).toFixed(2));
          continue;
        }
        if (!tokenToKeys.has(tok)) tokenToKeys.set(tok, []);
        tokenToKeys.get(tok).push(key);
        if (!toFetchByExch[exch]) toFetchByExch[exch] = [];
        if (!toFetchByExch[exch].includes(tok)) toFetchByExch[exch].push(tok);
      }
    }

    // Batch fetch up to 50 missing tokens per exchange (0 extra calls when cached or WS-populated)
    const exchEntries = Object.entries(toFetchByExch).filter(([, arr]) => arr.length > 0);
    if (this.isAuthenticated && exchEntries.length > 0) {
      for (const [exch, toks] of exchEntries) {
        for (let i = 0; i < toks.length; i += 50) {
          const chunk = toks.slice(i, i + 50);
          if (typeof this.subscribeTokens === 'function') {
            try { this.subscribeTokens(exch, chunk); } catch {}
          }
          const batchRes = await this.fetchQuotesBatch({ [exch]: chunk });
          batchRes.forEach(q => {
            const tok = q?.symbolToken ? String(q.symbolToken) : null;
            const ltp = Number(q?.ltp);
            if (tok && ltp > 0) {
              this.restQuoteCache.set(tok, { data: q, ts: Date.now() });
              (tokenToKeys.get(tok) || []).forEach(k => {
                out[k] = parseFloat(ltp.toFixed(2));
              });
            }
          });
        }
      }
    }

    // Theoretical Black-Scholes fallback for any position still missing a live quote (e.g. offline/simulated)
    const GreeksEngine = require('../public/js/greeks');
    for (const pos of missing) {
      const key = `${pos.symbol}|${pos.strike}|${pos.optionType}`;
      if (Number(out[key]) > 0) continue;
      const upperSym = String(pos.symbol || 'NIFTY').toUpperCase();
      const underlying = DEFAULT_UNDERLYINGS.find(u => u.symbol === upperSym) || DEFAULT_UNDERLYINGS[0];
      const spot = Number(spotHints[upperSym]) || Number(this.spotCache?.get(upperSym)?.ltp) || underlying.spot;
      const expParsed = this.parseScripExpiry(pos.expiry);
      const dte = expParsed ? Math.max(0.2, (expParsed.date.getTime() - Date.now()) / 86400000) : 7;
      const theo = GreeksEngine.blackScholesPrice(spot, Number(pos.strike), dte / 365, 0.07, 0.145, pos.optionType);
      out[key] = parseFloat(Math.max(0.05, theo).toFixed(2));
    }

    return out;
  }

  // Read-only Margin Estimation via Angel One margin/v1/batch (10 req/sec, max 50 positions)
  async fetchMarginEstimate(positions) {
    if (!this.isAuthenticated || !Array.isArray(positions) || positions.length === 0) return null;
    if (positions.some(p => !p.token)) return null;

    const batch = positions.slice(0, 50);
    const cacheKey = JSON.stringify(batch);
    const cached = this.marginCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 60000) return cached.data;
    if (this.marginInFlight.has(cacheKey)) return this.marginInFlight.get(cacheKey);

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.marginLimiter,
        () => axios.post(
          `${this.baseUrl}/rest/secure/angelbroking/margin/v1/batch`,
          { positions: batch },
          { headers: this.getAuthHeaders(), timeout: 8000 }
        ),
        { label: 'MarginEstimate', ensureAuth: false }
      );
      if (res?.data?.status && res?.data?.data) {
        const d = res.data.data;
        const total = Math.round(Number(d.totalMarginRequired) || 0);
        const span = Math.round(Number(d.marginComponents?.spanMargin) || total * 0.72);
        const exposure = Math.round(Number(d.marginComponents?.exposureMargin) || Math.max(0, total - span));
        const out = { totalMarginRequired: total, spanMargin: span, exposureMargin: exposure, source: 'Angel One Margin API' };
        this.marginCache.set(cacheKey, { ts: Date.now(), data: out });
        return out;
      }
      return null;
    })().finally(() => {
      this.marginInFlight.delete(cacheKey);
    });

    this.marginInFlight.set(cacheKey, p);
    return p;
  }

  // Read-only Charges Estimation via Angel One brokerage/v1/estimateCharges (10 req/sec)
  async fetchChargesEstimate(orders) {
    if (!this.isAuthenticated || !Array.isArray(orders) || orders.length === 0) return null;
    if (orders.some(o => !o.symbol_name)) return null;

    const cacheKey = JSON.stringify(orders);
    const cached = this.chargesCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 60000) return cached.data;
    if (this.chargesInFlight.has(cacheKey)) return this.chargesInFlight.get(cacheKey);

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.marginLimiter,
        () => axios.post(
          `${this.baseUrl}/rest/secure/angelbroking/brokerage/v1/estimateCharges`,
          { orders },
          { headers: this.getAuthHeaders(), timeout: 8000 }
        ),
        { label: 'ChargesEstimate', ensureAuth: false }
      );
      if (res?.data?.status && res?.data?.data?.summary) {
        const s = res.data.data.summary;
        const out = {
          totalCharges: Math.round(Number(s.total_charges) || 0),
          brokerage: Math.round(Number(s.trade_value ? 20 * orders.length : 0)),
          source: 'Angel One Charges API'
        };
        this.chargesCache.set(cacheKey, { ts: Date.now(), data: out });
        return out;
      }
      return null;
    })().finally(() => {
      this.chargesInFlight.delete(cacheKey);
    });

    this.chargesInFlight.set(cacheKey, p);
    return p;
  }

  // Read-only OI Buildup & PCR endpoints (60s cache, deduplicated)
  async fetchOIBuildup(symbol, expiryFormatted = '', datatype = 'Long Built Up') {
    if (!this.isAuthenticated) return [];
    const upperSym = String(symbol || '').toUpperCase();
    const cacheKey = `${upperSym}|${expiryFormatted}|${datatype}`;
    const cached = this.oiCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 60000) return cached.data;
    if (this.oiInFlight.has(cacheKey)) return this.oiInFlight.get(cacheKey);

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.greekLimiter,
        () => axios.post(
          `${this.baseUrl}/rest/secure/angelbroking/marketData/v1/OIBuildup`,
          { expirytype: 'NEAR', datatype },
          { headers: this.getAuthHeaders(), timeout: 8000 }
        ),
        { label: 'OIBuildup', ensureAuth: false }
      );
      if (res?.data?.status && Array.isArray(res?.data?.data)) {
        const rows = upperSym
          ? res.data.data.filter(r => !r.tradingSymbol || String(r.tradingSymbol).toUpperCase().includes(upperSym))
          : res.data.data;
        const out = rows.length > 0 ? rows : res.data.data;
        this.oiCache.set(cacheKey, { ts: Date.now(), data: out });
        return out;
      }
      return cached?.data || [];
    })().finally(() => {
      this.oiInFlight.delete(cacheKey);
    });

    this.oiInFlight.set(cacheKey, p);
    return p;
  }

  async fetchPutCallRatio(symbol) {
    if (!this.isAuthenticated) return [];
    const upperSym = String(symbol || '').toUpperCase();
    const cached = this.pcrCache.get(upperSym);
    if (cached && (Date.now() - cached.ts) < 60000) return cached.data;
    if (this.pcrInFlight.has(upperSym)) return this.pcrInFlight.get(upperSym);

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.greekLimiter,
        () => axios.get(
          `${this.baseUrl}/rest/secure/angelbroking/marketData/v1/putCallRatio`,
          { headers: this.getAuthHeaders(), timeout: 8000 }
        ),
        { label: 'PutCallRatio', ensureAuth: false }
      );
      if (res?.data?.status && Array.isArray(res?.data?.data)) {
        this.pcrCache.set(upperSym, { ts: Date.now(), data: res.data.data });
        return res.data.data;
      }
      return cached?.data || [];
    })().finally(() => {
      this.pcrInFlight.delete(upperSym);
    });

    this.pcrInFlight.set(upperSym, p);
    return p;
  }

  // Read-only Historical Candle Data (getCandleData: 3 req/sec, 5-min cache, deduplicated)
  async fetchHistoricalCandles(exchange, symbolToken, interval, fromDate, toDate) {
    const cacheKey = `candle|${exchange}|${symbolToken}|${interval}|${fromDate}|${toDate}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < 300000) return cached.data;
    if (this.candleInFlight.has(cacheKey)) return this.candleInFlight.get(cacheKey);

    const p = (async () => {
      const res = await this._requestWithRetry(
        this.candleLimiter,
        () => axios.post(
          `${this.baseUrl}/rest/secure/angelbroking/historical/v1/getCandleData`,
          { exchange, symboltoken: String(symbolToken), interval, fromdate: fromDate, todate: toDate },
          { headers: this.getAuthHeaders(), timeout: 10000 }
        ),
        { label: 'HistoricalCandles' }
      );
      if (res?.data?.status && Array.isArray(res?.data?.data)) {
        const candles = res.data.data.map(c => ({
          ts: String(c[0] || ''),
          date: String(c[0] || '').split('T')[0],
          open: Number(c[1]),
          high: Number(c[2]),
          low: Number(c[3]),
          close: Number(c[4]),
          volume: Number(c[5]) || 0
        }));
        this.candleCache.set(cacheKey, { ts: Date.now(), data: candles });
        return candles;
      }
      return cached?.data || null;
    })().finally(() => {
      this.candleInFlight.delete(cacheKey);
    });

    this.candleInFlight.set(cacheKey, p);
    return p;
  }

  _setStockDirectory(list = []) {
    this.stockDirectory = Array.isArray(list) ? list : [];
    this.stockDirMap = new Map();
    for (const item of this.stockDirectory) {
      if (item?.symbol) this.stockDirMap.set(item.symbol.toUpperCase(), item);
    }
  }

  async _ensureStockDirectory() {
    if (this.stockDirectory.length > 0) return this.stockDirectory;
    try {
      if (fs.existsSync(STOCK_DIR_FILE)) {
        const cached = JSON.parse(fs.readFileSync(STOCK_DIR_FILE, 'utf8'));
        if (Array.isArray(cached) && cached.length > 0) {
          this._setStockDirectory(cached);
          return this.stockDirectory;
        }
      }
    } catch (e) { /* ignore corrupt cache */ }
    await this.ensureScripMaster();
    if (this.stockDirectory.length === 0) {
      this._setStockDirectory(DEFAULT_UNDERLYINGS.filter(u => !u.isIndex).map(u => ({ ...u, hasOptions: true })));
    }
    return this.stockDirectory;
  }

  async resolveUnderlyingMeta(symbol) {
    const upperSym = String(symbol || 'NIFTY').toUpperCase();
    const preset = DEFAULT_UNDERLYINGS.find(u => u.symbol === upperSym);
    if (preset) return { ...preset, hasOptions: true };
    await this._ensureStockDirectory();
    const found = this.stockDirMap.get(upperSym);
    if (found) return found;
    return {
      symbol: upperSym,
      name: upperSym,
      spot: 1000,
      lotSize: 1,
      strikeGap: 10,
      exchange: 'NSE',
      optExchange: 'NFO',
      spotToken: null,
      isIndex: false,
      hasOptions: false
    };
  }

  async searchStocks(query = '', limit = 15) {
    const dir = await this._ensureStockDirectory();
    const q = String(query || '').trim().toUpperCase();
    if (!q) {
      return dir.filter(s => s.hasOptions).slice(0, limit);
    }
    const words = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const s of dir) {
      const sym = s.symbol.toUpperCase();
      const name = String(s.name || '').toUpperCase();
      const hay = `${sym} ${name}`;
      if (!words.every(w => hay.includes(w))) continue;
      let score = 0;
      if (sym === q) score += 1000;
      else if (sym.startsWith(q)) score += 500;
      else if (name.startsWith(q)) score += 300;
      else if (words.some(w => name.split(/\s+/).some(nw => nw.startsWith(w)))) score += 200;
      else score += 100;
      if (s.hasOptions) score += 80;
      scored.push({ ...s, _score: score });
    }
    scored.sort((a, b) => b._score - a._score || a.symbol.localeCompare(b.symbol));
    return scored.slice(0, limit).map(({ _score, ...rest }) => rest);
  }

  async getStockOverview(symbol) {
    const meta = await this.resolveUnderlyingMeta(symbol);
    let ltp = meta.spot || 0;
    let open = ltp, high = ltp, low = ltp, close = ltp, volume = 0;
    let change = 0, changePct = 0, dataSource = 'Simulated';

    if (this.isAuthenticated && meta.spotToken) {
      const ws = this.liveTickMap.get(String(meta.spotToken));
      if (ws && (Date.now() - ws.ts) < 30000 && ws.ltp > 0) {
        ltp = ws.ltp;
        close = this.prevCloseMap.get(String(meta.spotToken)) || ws.close || ltp;
        change = parseFloat((ltp - close).toFixed(2));
        changePct = close > 0 ? parseFloat(((change / close) * 100).toFixed(2)) : (ws.changePct || 0);
        open = ws.open || ltp;
        high = ws.high || ltp;
        low = ws.low || ltp;
        volume = ws.volume || 0;
        dataSource = 'Angel One Live WS';
      } else {
        const quotes = await this.fetchQuotesBatch({ [meta.exchange]: [meta.spotToken] });
        const q = quotes[0];
        if (q && Number(q.ltp) > 0) {
          ltp = Number(q.ltp);
          open = Number(q.open) || ltp;
          high = Number(q.high) || ltp;
          low = Number(q.low) || ltp;
          close = Number(q.close) || ltp;
          volume = Number(q.tradeVolume) || 0;
          if (close > 0) this.prevCloseMap.set(String(meta.spotToken), close);
          change = parseFloat((ltp - close).toFixed(2));
          changePct = close > 0 ? parseFloat(((change / close) * 100).toFixed(2)) : 0;
          dataSource = 'Angel One Live';
          this.spotCache.set(meta.symbol, { ts: Date.now(), ltp, changePct });
        }
      }
    }

    return {
      ...meta,
      ltp: parseFloat(Number(ltp).toFixed(2)),
      open: parseFloat(Number(open).toFixed(2)),
      high: parseFloat(Number(high).toFixed(2)),
      low: parseFloat(Number(low).toFixed(2)),
      close: parseFloat(Number(close).toFixed(2)),
      volume,
      change,
      changePct,
      dataSource
    };
  }
}

function normCdf(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2.0);
  const tVal = 1.0 / (1.0 + p * absX);
  const erf = 1.0 - (((((a5 * tVal + a4) * tVal) + a3) * tVal + a2) * tVal + a1) * tVal * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * erf);
}

function normPdf(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function computeFallbackGreeks(spot, strike, t, r, iv, type) {
  const sigma = Math.max(0.05, iv);
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + (sigma * sigma) / 2) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const delta = type === 'CE' ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = normPdf(d1) / (spot * sigma * sqrtT);
  const vega = (spot * normPdf(d1) * sqrtT) / 100;
  const theta = type === 'CE'
    ? (-(spot * normPdf(d1) * sigma) / (2 * sqrtT) - r * strike * Math.exp(-r * t) * normCdf(d2)) / 365
    : (-(spot * normPdf(d1) * sigma) / (2 * sqrtT) + r * strike * Math.exp(-r * t) * normCdf(-d2)) / 365;
  return {
    delta: parseFloat(delta.toFixed(3)),
    gamma: parseFloat(gamma.toFixed(5)),
    theta: parseFloat(theta.toFixed(2)),
    vega: parseFloat(vega.toFixed(2))
  };
}

function generateExpiryDates() {
  const expiries = [];
  const seen = new Set();
  const now = new Date();
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

  const pushExpiry = (dt) => {
    const day = String(dt.getDate()).padStart(2, '0');
    const monthStr = months[dt.getMonth()];
    const year = dt.getFullYear();
    const formatted = `${day}-${monthStr}-${year}`;
    if (seen.has(formatted)) return;
    seen.add(formatted);
    const exactDays = Math.max(0.5, (dt - now) / (1000 * 60 * 60 * 24));
    expiries.push({
      date: dt.toISOString().split('T')[0],
      formatted,
      daysToExpiry: Math.max(1, Math.round(exactDays)),
      exactDaysToExpiry: parseFloat(exactDays.toFixed(4))
    });
  };

  // First 4 weekly Thursday expiries
  const current = new Date(now);
  while (expiries.length < 4) {
    current.setDate(current.getDate() + 1);
    if (current.getDay() === 4) {
      pushExpiry(new Date(current));
    }
  }

  // Monthly (last-Thursday) expiries out to ~90 DTE (covers 45-60+ DTE)
  for (let mOffset = 1; mOffset <= 3; mOffset++) {
    const lastDay = new Date(now.getFullYear(), now.getMonth() + mOffset + 1, 0);
    while (lastDay.getDay() !== 4) {
      lastDay.setDate(lastDay.getDate() - 1);
    }
    const dte = (lastDay - now) / (1000 * 60 * 60 * 24);
    if (dte >= 28 && dte <= 95) {
      pushExpiry(lastDay);
    }
  }

  return expiries.sort((a, b) => a.daysToExpiry - b.daysToExpiry);
}

function generateSimulatedOptionChain(symbol, expiryDate, spotOverride = null, changePctOverride = 0) {
  const underlying = DEFAULT_UNDERLYINGS.find(u => u.symbol === symbol) || DEFAULT_UNDERLYINGS[0];
  const spot = spotOverride || underlying.spot;
  const strikeGap = underlying.strikeGap;
  const atmStrike = Math.round(spot / strikeGap) * strikeGap;

  const expiries = generateExpiryDates();
  const matchedExpiry = expiries.find(e => e.formatted === expiryDate || e.date === expiryDate) || expiries[0];
  const t = Math.max(0.5, matchedExpiry.exactDaysToExpiry || matchedExpiry.daysToExpiry) / 365;
  const r = 0.07;

  const strikes = [];
  for (let i = -40; i <= 40; i++) strikes.push(atmStrike + (i * strikeGap));

  let totalCeOi = 0, totalPeOi = 0, maxPainStrike = atmStrike, minLoss = Infinity;

  const rows = strikes.map(strike => {
    const moneyness = Math.log(spot / strike);
    const baseIv = symbol === 'BANKNIFTY' ? 0.16 : (symbol === 'NIFTY' ? 0.135 : 0.22);
    const iv = Math.max(0.08, baseIv + Math.pow(moneyness, 2) * 0.8);
    const d1 = (Math.log(spot / strike) + (r + (iv * iv) / 2) * t) / (iv * Math.sqrt(t));
    const d2 = d1 - iv * Math.sqrt(t);

    const callPrice = Math.max(0.05, spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2));
    const putPrice = Math.max(0.05, strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1));
    const ceG = computeFallbackGreeks(spot, strike, t, r, iv, 'CE');
    const peG = computeFallbackGreeks(spot, strike, t, r, iv, 'PE');

    const dist = Math.abs(strike - atmStrike) / strikeGap;
    const ceOi = Math.round(Math.max(0.1, Math.exp(-dist * 0.15) + (strike > atmStrike ? 0.3 : 0)) * (underlying.lotSize * 8000));
    const peOi = Math.round(Math.max(0.1, Math.exp(-dist * 0.15) + (strike < atmStrike ? 0.3 : 0)) * (underlying.lotSize * 7500));
    totalCeOi += ceOi;
    totalPeOi += peOi;

    return {
      strike,
      isAtm: strike === atmStrike,
      ce: { ltp: parseFloat(callPrice.toFixed(2)), change: 0, bid: parseFloat((callPrice * 0.995).toFixed(2)), ask: parseFloat((callPrice * 1.005).toFixed(2)), oi: ceOi, chgOi: 0, volume: Math.round(ceOi * 1.1), iv: parseFloat((iv * 100).toFixed(1)), ...ceG },
      pe: { ltp: parseFloat(putPrice.toFixed(2)), change: 0, bid: parseFloat((putPrice * 0.995).toFixed(2)), ask: parseFloat((putPrice * 1.005).toFixed(2)), oi: peOi, chgOi: 0, volume: Math.round(peOi * 1.1), iv: parseFloat((iv * 100).toFixed(1)), ...peG }
    };
  });

  strikes.forEach(testStrike => {
    let loss = 0;
    rows.forEach(row => {
      if (testStrike > row.strike) loss += (testStrike - row.strike) * row.ce.oi;
      if (testStrike < row.strike) loss += (row.strike - testStrike) * row.pe.oi;
    });
    if (loss < minLoss) { minLoss = loss; maxPainStrike = testStrike; }
  });

  return {
    symbol,
    underlyingName: underlying.name,
    spotPrice: spot,
    changePct: changePctOverride,
    lotSize: underlying.lotSize,
    strikeGap: underlying.strikeGap,
    atmStrike,
    maxPainStrike,
    pcr: totalCeOi > 0 ? parseFloat((totalPeOi / totalCeOi).toFixed(2)) : 1.0,
    totalCeOi,
    totalPeOi,
    selectedExpiry: matchedExpiry.formatted,
    daysToExpiry: matchedExpiry.exactDaysToExpiry || matchedExpiry.daysToExpiry,
    availableExpiries: expiries,
    dataSource: 'Simulated Fallback',
    timestamp: new Date().toISOString(),
    chain: rows
  };
}

module.exports = {
  AngelOneService: new AngelOneService(),
  DEFAULT_UNDERLYINGS,
  generateExpiryDates,
  generateSimulatedOptionChain
};
