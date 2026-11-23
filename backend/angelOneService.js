const axios = require('axios');
const speakeasy = require('speakeasy');

class AngelOneService {
  constructor() {
    this.apiKey = process.env.ANGEL_API_KEY || '';
    this.clientCode = process.env.ANGEL_CLIENT_CODE || '';
    this.pin = process.env.ANGEL_PIN || '';
    this.totpSecret = process.env.ANGEL_TOTP_SECRET || '';
    this.jwtToken = null;
    this.refreshToken = null;
    this.feedToken = null;
    this.isAuthenticated = false;
    this.scripMaster = null;
    this.lastScripFetch = null;
    this.baseUrl = 'https://apiconnect.angelbroking.com';
  }

  isConfigured() {
    return Boolean(this.apiKey && this.clientCode && this.pin && this.totpSecret);
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      authenticated: this.isAuthenticated,
      clientCode: this.clientCode ? `${this.clientCode.slice(0, 2)}***${this.clientCode.slice(-2)}` : null,
      mode: this.isConfigured() ? (this.isAuthenticated ? 'Angel One Live' : 'Angel One (Not Connected)') : 'Simulated Real-Time Feed'
    };
  }

  // Generate TOTP dynamically using speakeasy
  generateTotp() {
    if (!this.totpSecret) return null;
    try {
      // Clean secret of spaces or formatting
      const cleanSecret = this.totpSecret.replace(/\s+/g, '').toUpperCase();
      return speakeasy.totp({
        secret: cleanSecret,
        encoding: 'base32'
      });
    } catch (err) {
      console.error('[AngelOne] Failed to generate TOTP:', err.message);
      return null;
    }
  }

  // Authenticate and generate session
  async login() {
    if (!this.isConfigured()) {
      return { success: false, message: 'Angel One credentials not configured in .env' };
    }

    try {
      const totp = this.generateTotp();
      if (!totp) {
        return { success: false, message: 'Invalid TOTP Secret. Check ANGEL_TOTP_SECRET in .env' };
      }

      console.log(`[AngelOne] Logging in for client code: ${this.clientCode}...`);
      const response = await axios.post(
        `${this.baseUrl}/rest/auth/partner/v1/loginByPassword`,
        {
          clientcode: this.clientCode,
          password: this.pin,
          totp: totp
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-UserType': 'USER',
            'X-SourceID': 'WEB',
            'X-ClientLocalIP': '127.0.0.1',
            'X-ClientPublicIP': '127.0.0.1',
            'X-MACAddress': '00:00:00:00:00:00',
            'X-PrivateKey': this.apiKey
          },
          timeout: 10000
        }
      );

      if (response.data && response.data.status) {
        this.jwtToken = response.data.data.jwtToken;
        this.refreshToken = response.data.data.refreshToken;
        this.feedToken = response.data.data.feedToken;
        this.isAuthenticated = true;
        console.log('[AngelOne] Authentication successful!');
        return { success: true, data: response.data.data };
      } else {
        this.isAuthenticated = false;
        console.warn('[AngelOne] Authentication failed:', response.data?.message);
        return { success: false, message: response.data?.message || 'Authentication failed' };
      }
    } catch (error) {
      this.isAuthenticated = false;
      const errMsg = error.response?.data?.message || error.message;
      console.error('[AngelOne] Login error:', errMsg);
      return { success: false, message: errMsg };
    }
  }

  // Fetch quotes from Angel One API if authenticated
  async getMarketQuote(exchange = 'NSE', symbolToken = '26000') {
    if (!this.isAuthenticated) {
      await this.login();
    }
    if (!this.isAuthenticated) {
      return null;
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/rest/secure/angelbroking/market/v1/quote`,
        {
          mode: 'FULL',
          exchangeTokens: {
            [exchange]: [symbolToken]
          }
        },
        {
          headers: {
            'Authorization': `Bearer ${this.jwtToken}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-UserType': 'USER',
            'X-SourceID': 'WEB',
            'X-ClientLocalIP': '127.0.0.1',
            'X-ClientPublicIP': '127.0.0.1',
            'X-MACAddress': '00:00:00:00:00:00',
            'X-PrivateKey': this.apiKey
          },
          timeout: 5000
        }
      );

      if (response.data && response.data.status && response.data.data) {
        return response.data.data.fetched?.[0] || null;
      }
      return null;
    } catch (error) {
      console.error('[AngelOne] Market quote error:', error.message);
      return null;
    }
  }
}

// Realistic Simulated Market Data Engine for Instant Testing
const DEFAULT_UNDERLYINGS = [
  { symbol: 'NIFTY', name: 'NIFTY 50', spot: 24350.50, lotSize: 75, strikeGap: 50, exchange: 'NSE', isIndex: true },
  { symbol: 'BANKNIFTY', name: 'NIFTY BANK', spot: 52180.20, lotSize: 30, strikeGap: 100, exchange: 'NSE', isIndex: true },
  { symbol: 'FINNIFTY', name: 'NIFTY FINANCIAL', spot: 24120.00, lotSize: 65, strikeGap: 50, exchange: 'NSE', isIndex: true },
  { symbol: 'MIDCPNIFTY', name: 'NIFTY MID SELECT', spot: 12950.00, lotSize: 120, strikeGap: 25, exchange: 'NSE', isIndex: true },
  { symbol: 'SENSEX', name: 'BSE SENSEX', spot: 80150.00, lotSize: 20, strikeGap: 100, exchange: 'BSE', isIndex: true },
  { symbol: 'RELIANCE', name: 'Reliance Industries', spot: 1275.40, lotSize: 500, strikeGap: 10, exchange: 'NSE', isIndex: false },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', spot: 1785.60, lotSize: 550, strikeGap: 10, exchange: 'NSE', isIndex: false },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', spot: 1290.30, lotSize: 700, strikeGap: 10, exchange: 'NSE', isIndex: false },
  { symbol: 'TCS', name: 'Tata Consultancy Services', spot: 4180.00, lotSize: 175, strikeGap: 50, exchange: 'NSE', isIndex: false },
  { symbol: 'INFY', name: 'Infosys Ltd', spot: 1890.50, lotSize: 400, strikeGap: 20, exchange: 'NSE', isIndex: false },
  { symbol: 'TATAMOTORS', name: 'Tata Motors Ltd', spot: 810.20, lotSize: 1425, strikeGap: 10, exchange: 'NSE', isIndex: false }
];

// Generate nearby expiry dates (upcoming Thursdays or expiries)
function generateExpiryDates() {
  const expiries = [];
  const now = new Date();
  
  // Find next 4 upcoming Thursdays
  let current = new Date(now);
  while (expiries.length < 4) {
    current.setDate(current.getDate() + 1);
    // Thursday is day 4
    if (current.getDay() === 4) {
      const day = String(current.getDate()).padStart(2, '0');
      const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      const monthStr = months[current.getMonth()];
      const year = current.getFullYear();
      expiries.push({
        date: current.toISOString().split('T')[0],
        formatted: `${day}-${monthStr}-${year}`,
        daysToExpiry: Math.max(1, Math.round((current - now) / (1000 * 60 * 60 * 24)))
      });
    }
  }
  return expiries;
}

// Generate complete Option Chain with realistic IV, Greeks, and Market Depth
function generateSimulatedOptionChain(symbol, expiryDate) {
  const underlying = DEFAULT_UNDERLYINGS.find(u => u.symbol === symbol) || DEFAULT_UNDERLYINGS[0];
  const spot = underlying.spot;
  const strikeGap = underlying.strikeGap;
  const atmStrike = Math.round(spot / strikeGap) * strikeGap;
  
  const expiries = generateExpiryDates();
  const matchedExpiry = expiries.find(e => e.formatted === expiryDate || e.date === expiryDate) || expiries[0];
  const t = Math.max(0.5, matchedExpiry.daysToExpiry) / 365;
  const r = 0.07; // Risk-free rate 7% (India RBI benchmark)
  
  // 15 strikes below and 15 strikes above ATM
  const numStrikes = 15;
  const strikes = [];
  for (let i = -numStrikes; i <= numStrikes; i++) {
    strikes.push(atmStrike + (i * strikeGap));
  }

  let totalCeOi = 0;
  let totalPeOi = 0;
  let maxPainStrike = atmStrike;
  let minLoss = Infinity;

  // Pre-calculate Black-Scholes approximations
  const rows = strikes.map(strike => {
    // Implied Volatility smile curve (higher OTM)
    const moneyness = Math.log(spot / strike);
    const baseIv = symbol === 'BANKNIFTY' ? 0.16 : (symbol === 'NIFTY' ? 0.135 : 0.22);
    const iv = Math.max(0.08, baseIv + Math.pow(moneyness, 2) * 0.8);
    
    // Black-Scholes for Call and Put
    const d1 = (Math.log(spot / strike) + (r + (iv * iv) / 2) * t) / (iv * Math.sqrt(t));
    const d2 = d1 - iv * Math.sqrt(t);
    
    const normCdf = (x) => {
      const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
      const sign = x < 0 ? -1 : 1;
      const absX = Math.abs(x) / Math.sqrt(2.0);
      const tVal = 1.0 / (1.0 + p * absX);
      const erf = 1.0 - (((((a5 * tVal + a4) * tVal) + a3) * tVal + a2) * tVal + a1) * tVal * Math.exp(-absX * absX);
      return 0.5 * (1.0 + sign * erf);
    };

    const normPdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

    const callPrice = Math.max(0.05, spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2));
    const putPrice = Math.max(0.05, strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1));

    // Greeks
    const callDelta = normCdf(d1);
    const putDelta = callDelta - 1;
    const gamma = normPdf(d1) / (spot * iv * Math.sqrt(t));
    const vega = (spot * normPdf(d1) * Math.sqrt(t)) / 100;
    const callTheta = (-(spot * normPdf(d1) * iv) / (2 * Math.sqrt(t)) - r * strike * Math.exp(-r * t) * normCdf(d2)) / 365;
    const putTheta = (-(spot * normPdf(d1) * iv) / (2 * Math.sqrt(t)) + r * strike * Math.exp(-r * t) * normCdf(-d2)) / 365;

    // Realistic Open Interest & Volume distributions
    const distanceFromAtm = Math.abs(strike - atmStrike) / strikeGap;
    const callOiFactor = Math.max(0.1, Math.exp(-distanceFromAtm * 0.15) + (strike > atmStrike ? 0.3 : 0));
    const putOiFactor = Math.max(0.1, Math.exp(-distanceFromAtm * 0.15) + (strike < atmStrike ? 0.3 : 0));

    const ceOi = Math.round(callOiFactor * (underlying.lotSize * 8000 + Math.random() * 20000));
    const peOi = Math.round(putOiFactor * (underlying.lotSize * 7500 + Math.random() * 18000));
    const ceChgOi = Math.round((Math.random() - 0.45) * 8500);
    const peChgOi = Math.round((Math.random() - 0.45) * 8200);
    const ceVol = Math.round(ceOi * (0.8 + Math.random() * 0.6));
    const peVol = Math.round(peOi * (0.8 + Math.random() * 0.6));

    totalCeOi += ceOi;
    totalPeOi += peOi;

    return {
      strike,
      isAtm: strike === atmStrike,
      ce: {
        ltp: parseFloat(callPrice.toFixed(2)),
        change: parseFloat(((Math.random() - 0.48) * 12).toFixed(2)),
        bid: parseFloat((callPrice * 0.995).toFixed(2)),
        ask: parseFloat((callPrice * 1.005).toFixed(2)),
        oi: ceOi,
        chgOi: ceChgOi,
        volume: ceVol,
        iv: parseFloat((iv * 100).toFixed(1)),
        delta: parseFloat(callDelta.toFixed(3)),
        gamma: parseFloat(gamma.toFixed(5)),
        theta: parseFloat(callTheta.toFixed(2)),
        vega: parseFloat(vega.toFixed(2))
      },
      pe: {
        ltp: parseFloat(putPrice.toFixed(2)),
        change: parseFloat(((Math.random() - 0.52) * 12).toFixed(2)),
        bid: parseFloat((putPrice * 0.995).toFixed(2)),
        ask: parseFloat((putPrice * 1.005).toFixed(2)),
        oi: peOi,
        chgOi: peChgOi,
        volume: peVol,
        iv: parseFloat((iv * 100).toFixed(1)),
        delta: parseFloat(putDelta.toFixed(3)),
        gamma: parseFloat(gamma.toFixed(5)),
        theta: parseFloat(putTheta.toFixed(2)),
        vega: parseFloat(vega.toFixed(2))
      }
    };
  });

  // Calculate Max Pain
  strikes.forEach(testStrike => {
    let loss = 0;
    rows.forEach(row => {
      // CE intrinsic value if expired at testStrike
      if (testStrike > row.strike) {
        loss += (testStrike - row.strike) * row.ce.oi;
      }
      // PE intrinsic value if expired at testStrike
      if (testStrike < row.strike) {
        loss += (row.strike - testStrike) * row.pe.oi;
      }
    });
    if (loss < minLoss) {
      minLoss = loss;
      maxPainStrike = testStrike;
    }
  });

  const pcr = totalCeOi > 0 ? parseFloat((totalPeOi / totalCeOi).toFixed(2)) : 1.0;

  return {
    symbol,
    underlyingName: underlying.name,
    spotPrice: spot,
    lotSize: underlying.lotSize,
    strikeGap: underlying.strikeGap,
    atmStrike,
    maxPainStrike,
    pcr,
    totalCeOi,
    totalPeOi,
    selectedExpiry: matchedExpiry.formatted,
    daysToExpiry: matchedExpiry.daysToExpiry,
    availableExpiries: expiries,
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
