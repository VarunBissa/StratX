const { DEFAULT_UNDERLYINGS, AngelOneService } = require('./angelOneService');
const paperTradeService = require('./paperTradeService');

// Black-Scholes helpers for historical option pricing during backtest
function normCdf(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2.0);
  const t = 1.0 / (1.0 + p * absX);
  const erf = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * erf);
}

function bsPrice(S, K, T, r, sigma, type) {
  if (T <= 0.0005) {
    return type === 'CE' ? Math.max(0.05, S - K) : Math.max(0.05, K - S);
  }
  sigma = Math.max(0.05, sigma);
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (type === 'CE') {
    return Math.max(0.05, S * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2));
  }
  return Math.max(0.05, K * Math.exp(-r * T) * normCdf(-d2) - S * normCdf(-d1));
}

// Deterministic pseudo-random generator for reproducible historical paths
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

class BacktestService {
  constructor() {
    this.history = [];
  }

  // Generate daily trading candles between dateFrom and dateTo
  generateHistoricalSeries(symbol, dateFrom, dateTo, baseSpot) {
    const start = new Date(dateFrom);
    const end = new Date(dateTo);
    const rand = mulberry32(hashString(`${symbol}_${dateFrom}_${dateTo}`));

    const annualVol = symbol === 'BANKNIFTY' ? 0.175 : (symbol === 'NIFTY' ? 0.135 : 0.23);
    const dailyVol = annualVol / Math.sqrt(252);
    const drift = 0.10 / 252;

    const dates = [];
    const cur = new Date(start);
    while (cur <= end) {
      const day = cur.getDay();
      if (day !== 0 && day !== 6) {
        dates.push(cur.toISOString().split('T')[0]);
      }
      cur.setDate(cur.getDate() + 1);
    }

    if (dates.length < 5) {
      throw new Error('Date range must span at least 5 trading days');
    }

    // Walk backward from baseSpot or forward from scaled spot
    const prices = new Array(dates.length);
    let price = baseSpot * (0.90 + rand() * 0.08);
    for (let i = 0; i < dates.length; i++) {
      // Box-Muller normal sample
      const u1 = Math.max(1e-6, rand());
      const u2 = rand();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const ret = drift + dailyVol * z;
      price = Math.max(baseSpot * 0.5, price * Math.exp(ret));
      prices[i] = {
        date: dates[i],
        close: parseFloat(price.toFixed(2)),
        iv: parseFloat(((annualVol + (Math.abs(z) * 0.02 - 0.01)) * 100).toFixed(1))
      };
    }

    return prices;
  }

  buildStrategyLegs(strategyName, spot, strikeGap, ivPct, daysToExpiry) {
    const atm = Math.round(spot / strikeGap) * strikeGap;
    const T = Math.max(1, daysToExpiry) / 365;
    const r = 0.07;
    const sigma = ivPct / 100;

    const makeLeg = (action, type, strike) => ({
      action,
      optionType: type,
      strike,
      entryPrice: bsPrice(spot, strike, T, r, sigma, type)
    });

    const key = strategyName.toLowerCase().replace(/\s+/g, '_');
    switch (key) {
      case 'bull_call_spread':
        return [makeLeg('BUY', 'CE', atm), makeLeg('SELL', 'CE', atm + 2 * strikeGap)];
      case 'bear_put_spread':
        return [makeLeg('BUY', 'PE', atm), makeLeg('SELL', 'PE', atm - 2 * strikeGap)];
      case 'bull_put_spread':
        return [makeLeg('SELL', 'PE', atm), makeLeg('BUY', 'PE', atm - 2 * strikeGap)];
      case 'bear_call_spread':
        return [makeLeg('SELL', 'CE', atm), makeLeg('BUY', 'CE', atm + 2 * strikeGap)];
      case 'long_straddle':
        return [makeLeg('BUY', 'CE', atm), makeLeg('BUY', 'PE', atm)];
      case 'short_straddle':
        return [makeLeg('SELL', 'CE', atm), makeLeg('SELL', 'PE', atm)];
      case 'strangle':
      case 'short_strangle':
        return [makeLeg('SELL', 'CE', atm + 2 * strikeGap), makeLeg('SELL', 'PE', atm - 2 * strikeGap)];
      case 'iron_butterfly':
        return [
          makeLeg('SELL', 'CE', atm),
          makeLeg('SELL', 'PE', atm),
          makeLeg('BUY', 'CE', atm + 3 * strikeGap),
          makeLeg('BUY', 'PE', atm - 3 * strikeGap)
        ];
      case 'iron_condor':
      default:
        return [
          makeLeg('SELL', 'PE', atm - 2 * strikeGap),
          makeLeg('BUY', 'PE', atm - 4 * strikeGap),
          makeLeg('SELL', 'CE', atm + 2 * strikeGap),
          makeLeg('BUY', 'CE', atm + 4 * strikeGap)
        ];
    }
  }

  async fetchRealSeries(underlying, dateFrom, dateTo) {
    try {
      const candles = await AngelOneService.fetchHistoricalCandles(
        underlying.exchange,
        underlying.spotToken,
        'ONE_DAY',
        `${dateFrom} 09:15`,
        `${dateTo} 15:30`
      );
      if (!Array.isArray(candles) || candles.length < 5) return null;

      const defaultVol = underlying.symbol === 'BANKNIFTY' ? 17.5 : (underlying.symbol === 'NIFTY' ? 13.5 : 22);
      return candles.map((c, idx) => {
        // Estimate annualized IV from Parkinson high-low range or close-to-close move
        let estIv = defaultVol;
        if (c.high > 0 && c.low > 0 && c.high > c.low) {
          const parkinson = Math.sqrt((1 / (4 * Math.log(2))) * Math.pow(Math.log(c.high / c.low), 2)) * Math.sqrt(252) * 100;
          estIv = Math.min(45, Math.max(9, parkinson));
        } else if (idx > 0 && candles[idx - 1].close > 0) {
          const ret = Math.abs(Math.log(c.close / candles[idx - 1].close)) * Math.sqrt(252) * 100;
          estIv = Math.min(45, Math.max(9, ret));
        }
        return {
          date: c.date,
          close: c.close,
          high: Number(c.high) || c.close,
          low: Number(c.low) || c.close,
          iv: parseFloat(estIv.toFixed(1))
        };
      });
    } catch {
      return null;
    }
  }

  async runBacktest(params = {}) {
    const { symbol = 'NIFTY', strategy = 'iron_condor', dateFrom, dateTo, entryRule = 'weekly', exitRule = 'expiry', lots = 1 } = params;
    const upperSym = String(symbol || 'NIFTY').toUpperCase();
    let underlying = DEFAULT_UNDERLYINGS.find(u => u.symbol === upperSym);
    if (!underlying && typeof AngelOneService.resolveUnderlyingMeta === 'function') {
      underlying = await AngelOneService.resolveUnderlyingMeta(upperSym).catch(() => null);
    }
    if (!underlying) underlying = DEFAULT_UNDERLYINGS[0];
    const lotSize = underlying.lotSize;
    const strikeGap = underlying.strikeGap;
    const qty = Math.max(1, parseInt(lots) || 1) * lotSize;

    const toDate = dateTo || new Date().toISOString().split('T')[0];
    const fromDate = dateFrom || new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const realSeries = await this.fetchRealSeries(underlying, fromDate, toDate);
    const series = realSeries || this.generateHistoricalSeries(underlying.symbol, fromDate, toDate, underlying.spot);
    const dataSourceLabel = realSeries ? 'Angel One Historical Candles' : 'Simulated Historical Black-Scholes Engine';
    const stepDays = entryRule === 'monthly' ? 20 : 5;

    const trades = [];
    let cumulativePnl = 0;
    let peakPnl = 0;
    let maxDrawdown = 0;
    const r = 0.07;

    const evalLegsAt = (legs, spotVal, remT, ivPct, isFinal) => {
      let mtm = 0;
      const exitPrices = [];
      for (const leg of legs) {
        const mult = leg.action === 'BUY' ? 1 : -1;
        const val = isFinal
          ? (leg.optionType === 'CE' ? Math.max(0, spotVal - leg.strike) : Math.max(0, leg.strike - spotVal))
          : bsPrice(spotVal, leg.strike, remT, r, ivPct / 100, leg.optionType);
        exitPrices.push(val);
        mtm += (val - leg.entryPrice) * mult * qty;
      }
      return { mtm, exitPrices };
    };

    for (let i = 0; i + stepDays < series.length; i += stepDays) {
      const entryBar = series[i];
      const exitIdx = Math.min(series.length - 1, i + stepDays);
      const holdingDays = exitIdx - i;

      const legs = this.buildStrategyLegs(strategy, entryBar.close, strikeGap, entryBar.iv, holdingDays);

      // Compute actual strategy debit/credit & defined risk base for SL/Target triggers
      const netEntryCost = legs.reduce((s, l) => s + (l.action === 'BUY' ? 1 : -1) * l.entryPrice * qty, 0);
      const isNetDebit = netEntryCost > 0;
      const creditReceived = Math.max(100, Math.abs(netEntryCost));
      let spreadWidthMaxRisk = 0;
      if (!isNetDebit) {
        const ceSell = legs.find(l => l.action === 'SELL' && l.optionType === 'CE');
        const ceBuy = legs.find(l => l.action === 'BUY' && l.optionType === 'CE');
        const peSell = legs.find(l => l.action === 'SELL' && l.optionType === 'PE');
        const peBuy = legs.find(l => l.action === 'BUY' && l.optionType === 'PE');
        const ceWidth = (ceSell && ceBuy) ? Math.abs(ceBuy.strike - ceSell.strike) * qty : 0;
        const peWidth = (peSell && peBuy) ? Math.abs(peSell.strike - peBuy.strike) * qty : 0;
        const maxWing = Math.max(ceWidth, peWidth);
        spreadWidthMaxRisk = maxWing > creditReceived ? (maxWing - creditReceived) : creditReceived * 2;
      }
      const slLimit = isNetDebit ? -netEntryCost * 0.30 : -Math.max(creditReceived * 0.50, spreadWidthMaxRisk * 0.30);
      const targetLimit = isNetDebit ? netEntryCost * 0.50 : creditReceived * 0.50;

      let grossPnl = 0;
      let exitPrices = legs.map(l => l.entryPrice);
      let exitBar = series[exitIdx];
      let exitReason = 'Expiry';

      // Check day-by-day (including OHLC high/low if available) for SL / Target
      for (let d = 1; d <= holdingDays; d++) {
        const bar = series[i + d];
        const remT = Math.max(0, holdingDays - d) / 365;
        const isFinal = d === holdingDays;
        const closeEval = evalLegsAt(legs, bar.close, remT, bar.iv, isFinal);
        let dayMtm = closeEval.mtm;
        exitPrices = closeEval.exitPrices;

        if (exitRule === 'sl_30' || exitRule === 'target_50') {
          const highEval = bar.high && bar.high !== bar.close ? evalLegsAt(legs, bar.high, remT, bar.iv, isFinal) : closeEval;
          const lowEval = bar.low && bar.low !== bar.close ? evalLegsAt(legs, bar.low, remT, bar.iv, isFinal) : closeEval;
          const worstMtm = Math.min(closeEval.mtm, highEval.mtm, lowEval.mtm);
          const bestMtm = Math.max(closeEval.mtm, highEval.mtm, lowEval.mtm);

          if (exitRule === 'sl_30' && worstMtm <= slLimit) {
            dayMtm = Math.max(worstMtm, Math.min(closeEval.mtm, slLimit));
            grossPnl = Math.round(dayMtm);
            exitBar = bar;
            exitReason = 'Stop Loss';
            break;
          }
          if (exitRule === 'target_50' && bestMtm >= targetLimit) {
            dayMtm = Math.min(bestMtm, Math.max(closeEval.mtm, targetLimit));
            grossPnl = Math.round(dayMtm);
            exitBar = bar;
            exitReason = 'Target Hit';
            break;
          }
        }
        grossPnl = Math.round(dayMtm);
      }

      const tradeCharges = legs.reduce((s, l, idx) => {
        const ch = paperTradeService.estimateCharges(l.action, l.optionType, qty, l.entryPrice, exitPrices[idx]);
        return s + (ch.totalCharges || 0);
      }, 0);
      const tradePnl = Math.round(grossPnl - tradeCharges);

      cumulativePnl += tradePnl;
      if (cumulativePnl > peakPnl) peakPnl = cumulativePnl;
      const dd = cumulativePnl - peakPnl;
      if (dd < maxDrawdown) maxDrawdown = dd;

      trades.push({
        tradeNo: trades.length + 1,
        entryDate: entryBar.date,
        exitDate: exitBar.date,
        entrySpot: entryBar.close,
        exitSpot: exitBar.close,
        grossPnl,
        charges: tradeCharges,
        pnl: tradePnl,
        cumulativePnl,
        exitReason,
        status: tradePnl >= 0 ? 'WIN' : 'LOSS'
      });
    }

    const winners = trades.filter(t => t.pnl >= 0);
    const losers = trades.filter(t => t.pnl < 0);
    const totalTrades = trades.length;
    const winRate = totalTrades > 0 ? parseFloat(((winners.length / totalTrades) * 100).toFixed(1)) : 0;
    const avgPnl = totalTrades > 0 ? Math.round(cumulativePnl / totalTrades) : 0;
    const avgWin = winners.length > 0 ? Math.round(winners.reduce((s, t) => s + t.pnl, 0) / winners.length) : 0;
    const avgLoss = losers.length > 0 ? Math.round(losers.reduce((s, t) => s + t.pnl, 0) / losers.length) : 0;

    // Annualized Sharpe estimate
    let sharpe = 0;
    if (totalTrades > 2) {
      const mean = cumulativePnl / totalTrades;
      const variance = trades.reduce((s, t) => s + Math.pow(t.pnl - mean, 2), 0) / totalTrades;
      const std = Math.sqrt(variance);
      const periodsPerYear = entryRule === 'monthly' ? 12 : 52;
      sharpe = std > 0 ? parseFloat(((mean / std) * Math.sqrt(periodsPerYear)).toFixed(2)) : 0;
    }

    const result = {
      id: 'BT_' + Date.now(),
      symbol: underlying.symbol,
      strategy,
      dateFrom: fromDate,
      dateTo: toDate,
      entryRule,
      exitRule,
      lots: parseInt(lots) || 1,
      dataSource: dataSourceLabel,
      summary: {
        totalTrades,
        winners: winners.length,
        losers: losers.length,
        winRate,
        totalPnl: Math.round(cumulativePnl),
        avgPnl,
        maxDrawdown: Math.round(maxDrawdown),
        sharpe,
        avgWin,
        avgLoss
      },
      trades,
      equityCurve: trades.map(t => ({ date: t.exitDate, equity: t.cumulativePnl })),
      runAt: new Date().toISOString()
    };

    this.history.unshift({
      id: result.id,
      userId: params.userId || 'global',
      symbol: result.symbol,
      strategy: result.strategy,
      dateFrom: fromDate,
      dateTo: toDate,
      totalPnl: result.summary.totalPnl,
      winRate: result.summary.winRate,
      totalTrades: result.summary.totalTrades,
      runAt: result.runAt
    });
    this.history = this.history.slice(0, 60);

    return result;
  }

  getHistory(userId = null) {
    if (!userId) return this.history.slice(0, 20);
    return this.history.filter(h => h.userId === userId).slice(0, 20);
  }
}

module.exports = new BacktestService();
