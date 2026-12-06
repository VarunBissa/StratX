const axios = require('axios');

class StockAnalyticsService {
  constructor() {
    this.fundamentalsCache = new Map(); // symbol -> { ts, data }
    this.TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
    this.yahooSession = null; // { cookie, crumb, ts }
  }

  async _getYahooSession(force = false) {
    if (!force && this.yahooSession && (Date.now() - this.yahooSession.ts) < 30 * 60 * 1000) {
      return this.yahooSession;
    }
    const r1 = await axios.get('https://fc.yahoo.com', {
      validateStatus: () => true,
      timeout: 5000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    const cookie = (r1.headers['set-cookie'] || []).map(x => x.split(';')[0]).join('; ');
    const r2 = await axios.get('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      timeout: 5000,
      headers: { Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    const crumb = String(r2.data || '').trim();
    if (!crumb) throw new Error('Failed to obtain Yahoo crumb');
    this.yahooSession = { cookie, crumb, ts: Date.now() };
    return this.yahooSession;
  }

  async _fetchScreenerFallback(sym, base) {
    const urls = [
      `https://www.screener.in/company/${encodeURIComponent(sym)}/consolidated/`,
      `https://www.screener.in/company/${encodeURIComponent(sym)}/`
    ];
    for (const url of urls) {
      try {
        const res = await axios.get(url, {
          timeout: 6000,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        const html = String(res.data || '');
        if (!html.includes('Market Cap')) continue;
        const extractNum = (label) => {
          const re = new RegExp(`${label}[\\s\\S]{0,180}?<span class="number">([\\d.,-]+)<\\/span>`, 'i');
          const m = html.match(re);
          if (!m) return null;
          const n = Number(m[1].replace(/,/g, ''));
          return Number.isFinite(n) ? n : null;
        };
        const mcapCr = extractNum('Market Cap');
        const pe = extractNum('Stock P/E');
        const bv = extractNum('Book Value');
        const divY = extractNum('Dividend Yield');
        const roe = extractNum('ROE');
        const hlMatch = html.match(/High\s*\/\s*Low[\s\S]{0,200}?<span class="number">([\d.,]+)<\/span>[\s\S]{0,40}?<span class="number">([\d.,]+)<\/span>/i);
        const h52 = hlMatch ? Number(hlMatch[1].replace(/,/g, '')) : null;
        const l52 = hlMatch ? Number(hlMatch[2].replace(/,/g, '')) : null;
        if (mcapCr || pe || roe) {
          return {
            ...base,
            marketCap: mcapCr ? mcapCr * 1e7 : null,
            peRatio: pe,
            bookValue: bv,
            dividendYield: divY,
            roe,
            week52High: Number.isFinite(h52) ? h52 : null,
            week52Low: Number.isFinite(l52) ? l52 : null,
            source: 'Screener.in NSE'
          };
        }
      } catch (e) { /* try next */ }
    }
    return null;
  }

  async getFundamentals(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) throw new Error('Stock symbol is required');

    const cached = this.fundamentalsCache.get(sym);
    if (cached && (Date.now() - cached.ts) < this.TTL_MS) {
      return cached.data;
    }

    const fallback = {
      symbol: sym,
      companyName: sym,
      sector: '--',
      industry: '--',
      marketCap: null,
      peRatio: null,
      forwardPe: null,
      pbRatio: null,
      eps: null,
      roe: null,
      debtToEquity: null,
      dividendYield: null,
      week52High: null,
      week52Low: null,
      bookValue: null,
      beta: null,
      source: 'Unavailable (Public feed offline)'
    };

    try {
      let sess = await this._getYahooSession(false);
      let res;
      try {
        res = await axios.get(
          `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}.NS?modules=price,summaryDetail,defaultKeyStatistics,financialData,assetProfile&crumb=${encodeURIComponent(sess.crumb)}`,
          {
            timeout: 7000,
            headers: {
              Cookie: sess.cookie,
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Accept: 'application/json'
            }
          }
        );
      } catch (err) {
        if (err.response?.status === 401 || err.response?.status === 403) {
          sess = await this._getYahooSession(true);
          res = await axios.get(
            `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}.NS?modules=price,summaryDetail,defaultKeyStatistics,financialData,assetProfile&crumb=${encodeURIComponent(sess.crumb)}`,
            {
              timeout: 7000,
              headers: {
                Cookie: sess.cookie,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                Accept: 'application/json'
              }
            }
          );
        } else {
          throw err;
        }
      }
      const r = res.data?.quoteSummary?.result?.[0];
      if (!r) {
        const scr = await this._fetchScreenerFallback(sym, fallback);
        if (scr) {
          this.fundamentalsCache.set(sym, { ts: Date.now(), data: scr });
          return scr;
        }
        this.fundamentalsCache.set(sym, { ts: Date.now() - this.TTL_MS + 120000, data: fallback });
        return fallback;
      }

      const raw = (obj) => (obj && obj.raw !== undefined && Number.isFinite(Number(obj.raw))) ? Number(obj.raw) : null;
      const p = r.price || {};
      const sd = r.summaryDetail || {};
      const ks = r.defaultKeyStatistics || {};
      const fd = r.financialData || {};
      const ap = r.assetProfile || {};

      const data = {
        symbol: sym,
        companyName: p.longName || p.shortName || sym,
        sector: ap.sector || '--',
        industry: ap.industry || '--',
        marketCap: raw(p.marketCap) || raw(sd.marketCap),
        peRatio: raw(sd.trailingPE),
        forwardPe: raw(sd.forwardPE) || raw(ks.forwardPE),
        pbRatio: raw(ks.priceToBook),
        eps: raw(ks.trailingEps),
        roe: raw(fd.returnOnEquity) !== null ? parseFloat((raw(fd.returnOnEquity) * 100).toFixed(2)) : null,
        debtToEquity: raw(fd.debtToEquity),
        dividendYield: raw(sd.dividendYield) !== null ? parseFloat((raw(sd.dividendYield) * 100).toFixed(2)) : null,
        week52High: raw(sd.fiftyTwoWeekHigh),
        week52Low: raw(sd.fiftyTwoWeekLow),
        bookValue: raw(ks.bookValue),
        beta: raw(ks.beta) || raw(sd.beta),
        source: 'Yahoo Finance NSE'
      };
      this.fundamentalsCache.set(sym, { ts: Date.now(), data });
      return data;
    } catch (err) {
      const scr = await this._fetchScreenerFallback(sym, fallback);
      if (scr) {
        this.fundamentalsCache.set(sym, { ts: Date.now(), data: scr });
        return scr;
      }
      this.fundamentalsCache.set(sym, { ts: Date.now() - this.TTL_MS + 120000, data: fallback });
      return fallback;
    }
  }

  _calcEma(values, period) {
    if (!Array.isArray(values) || values.length === 0) return null;
    const k = 2 / (period + 1);
    let ema = values[0];
    for (let i = 1; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
    }
    return parseFloat(ema.toFixed(2));
  }

  _calcRsi(closes, period = 14) {
    if (!Array.isArray(closes) || closes.length <= period) return null;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      avgGain = ((avgGain * (period - 1)) + (diff > 0 ? diff : 0)) / period;
      avgLoss = ((avgLoss * (period - 1)) + (diff < 0 ? -diff : 0)) / period;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return parseFloat((100 - 100 / (1 + rs)).toFixed(2));
  }

  _calcMacd(closes) {
    if (!Array.isArray(closes) || closes.length < 35) return { macd: null, signal: null, histogram: null };
    const emaSeries = (vals, p) => {
      const k = 2 / (p + 1);
      const out = [vals[0]];
      for (let i = 1; i < vals.length; i++) out.push(vals[i] * k + out[i - 1] * (1 - k));
      return out;
    };
    const e12 = emaSeries(closes, 12);
    const e26 = emaSeries(closes, 26);
    const macdLine = closes.map((_, i) => e12[i] - e26[i]);
    const sigLine = emaSeries(macdLine.slice(25), 9);
    const macd = parseFloat(macdLine[macdLine.length - 1].toFixed(2));
    const signal = parseFloat(sigLine[sigLine.length - 1].toFixed(2));
    return { macd, signal, histogram: parseFloat((macd - signal).toFixed(2)) };
  }

  computeTechnicals(candles = [], liveLtp = null) {
    if (!Array.isArray(candles) || candles.length === 0) {
      return {
        signal: 'Neutral',
        bullishCount: 0,
        bearishCount: 0,
        rsi14: null,
        ema20: null,
        ema50: null,
        ema200: null,
        macd: null,
        macdSignal: null,
        macdHist: null,
        pivots: null
      };
    }

    const closes = candles.map(c => Number(c.close)).filter(n => Number.isFinite(n) && n > 0);
    const ltp = Number(liveLtp) > 0 ? Number(liveLtp) : closes[closes.length - 1];

    const ema20 = this._calcEma(closes, 20);
    const ema50 = this._calcEma(closes, 50);
    const ema200 = closes.length >= 60 ? this._calcEma(closes, Math.min(200, closes.length)) : null;
    const rsi14 = this._calcRsi(closes, 14);
    const { macd, signal: macdSignal, histogram: macdHist } = this._calcMacd(closes);

    const prev = candles[candles.length - 2] || candles[candles.length - 1];
    const p = (Number(prev.high) + Number(prev.low) + Number(prev.close)) / 3;
    const pivots = {
      p: parseFloat(p.toFixed(2)),
      r1: parseFloat((2 * p - Number(prev.low)).toFixed(2)),
      s1: parseFloat((2 * p - Number(prev.high)).toFixed(2)),
      r2: parseFloat((p + (Number(prev.high) - Number(prev.low))).toFixed(2)),
      s2: parseFloat((p - (Number(prev.high) - Number(prev.low))).toFixed(2))
    };

    let bullishCount = 0;
    let bearishCount = 0;
    if (ema20 !== null) (ltp >= ema20 ? bullishCount++ : bearishCount++);
    if (ema50 !== null) (ltp >= ema50 ? bullishCount++ : bearishCount++);
    if (ema200 !== null) (ltp >= ema200 ? bullishCount++ : bearishCount++);
    if (rsi14 !== null) {
      if (rsi14 >= 55 && rsi14 <= 75) bullishCount++;
      else if (rsi14 <= 45 && rsi14 >= 25) bearishCount++;
    }
    if (macd !== null && macdSignal !== null) {
      if (macd > macdSignal) bullishCount++;
      else bearishCount++;
    }

    let signal = 'Neutral';
    const diff = bullishCount - bearishCount;
    if (diff >= 3) signal = 'Strong Buy';
    else if (diff >= 1) signal = 'Bullish';
    else if (diff <= -3) signal = 'Strong Sell';
    else if (diff <= -1) signal = 'Bearish';

    return {
      signal,
      bullishCount,
      bearishCount,
      rsi14,
      ema20,
      ema50,
      ema200,
      macd,
      macdSignal,
      macdHist,
      pivots
    };
  }
}

module.exports = new StockAnalyticsService();
