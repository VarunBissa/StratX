/**
 * Options Strategy Greeks & Mathematical Engine
 * Accurate Black-Scholes Formulae, Normal CDF/PDF approximations,
 * Implied Volatility Solver, and Payoff Curves.
 */

const GreeksEngine = {
  // Constants
  RISK_FREE_RATE: 0.07, // 7.0% RBI reference rate

  // Standard Normal CDF (Abramowitz and Stegun 7.1.26 approximation, max error < 1.5e-7)
  normCdf(x) {
    const a1 = 0.254829592;
    const a2 = -0.284496736;
    const a3 = 1.421413741;
    const a4 = -1.453152027;
    const a5 = 1.061405429;
    const p = 0.3275911;

    const sign = x < 0 ? -1 : 1;
    const absX = Math.abs(x) / Math.sqrt(2.0);
    const t = 1.0 / (1.0 + p * absX);
    const erf = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
    return 0.5 * (1.0 + sign * erf);
  },

  // Standard Normal PDF
  normPdf(x) {
    return Math.exp(-0.5 * x * x) / Math.sqrt(2.0 * Math.PI);
  },

  // Black-Scholes Theoretical Price
  // S: Spot, K: Strike, T: Time in years, r: Risk-free rate, sigma: Volatility (decimal), type: 'CE'|'PE'
  blackScholesPrice(S, K, T, r, sigma, type) {
    if (T <= 0.0001) {
      if (type === 'CE') return Math.max(0, S - K);
      return Math.max(0, K - S);
    }
    sigma = Math.max(0.001, sigma);
    const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * Math.sqrt(T));
    const d2 = d1 - sigma * Math.sqrt(T);

    if (type === 'CE') {
      return S * this.normCdf(d1) - K * Math.exp(-r * T) * this.normCdf(d2);
    } else {
      return K * Math.exp(-r * T) * this.normCdf(-d2) - S * this.normCdf(-d1);
    }
  },

  // Calculate Greeks for an Option
  calculateGreeks(S, K, T, r, sigma, type) {
    if (T <= 0.0005) {
      const isCall = type === 'CE';
      const itm = isCall ? S > K : S < K;
      return {
        delta: isCall ? (itm ? 1 : 0) : (itm ? -1 : 0),
        gamma: 0,
        theta: 0,
        vega: 0,
        rho: 0
      };
    }

    sigma = Math.max(0.01, sigma);
    const sqrtT = Math.sqrt(T);
    const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sqrtT);
    const d2 = d1 - sigma * sqrtT;

    const nd1 = this.normPdf(d1);
    const cdfD1 = this.normCdf(d1);
    const cdfD2 = this.normCdf(d2);

    let delta = 0;
    if (type === 'CE') {
      delta = cdfD1;
    } else {
      delta = cdfD1 - 1.0;
    }

    // Gamma is the same for Call and Put
    const gamma = nd1 / (S * sigma * sqrtT);

    // Vega is sensitivity to 1% change in IV (same for Call and Put)
    const vega = (S * nd1 * sqrtT) / 100;

    // Theta (per 1 day)
    let theta = 0;
    const term1 = -(S * nd1 * sigma) / (2 * sqrtT);
    if (type === 'CE') {
      theta = (term1 - r * K * Math.exp(-r * T) * cdfD2) / 365;
    } else {
      theta = (term1 + r * K * Math.exp(-r * T) * this.normCdf(-d2)) / 365;
    }

    // Rho (per 1% change in interest rate)
    let rho = 0;
    if (type === 'CE') {
      rho = (K * T * Math.exp(-r * T) * cdfD2) / 100;
    } else {
      rho = (-K * T * Math.exp(-r * T) * this.normCdf(-d2)) / 100;
    }

    return {
      delta: parseFloat(delta.toFixed(4)),
      gamma: parseFloat(gamma.toFixed(6)),
      theta: parseFloat(theta.toFixed(2)),
      vega: parseFloat(vega.toFixed(2)),
      rho: parseFloat(rho.toFixed(2))
    };
  },

  // Calculate Net Greeks and Payoff Analytics for a Multi-Leg Strategy
  evaluateStrategy(legs, spotPrice, lotSize, targetDaysForward = 0, ivShiftPercent = 0) {
    if (!legs || legs.length === 0) {
      return {
        netPremium: 0,
        netType: 'Debit / Credit',
        totalNetDebit: 0,
        totalNetCredit: 0,
        maxProfit: 0,
        maxLoss: 0,
        riskRewardRatio: 'N/A',
        breakevens: [],
        pop: 0,
        netDelta: 0,
        netGamma: 0,
        netTheta: 0,
        netVega: 0,
        marginRequired: 0,
        points: []
      };
    }

    let netDelta = 0;
    let netGamma = 0;
    let netTheta = 0;
    let netVega = 0;
    let netPremium = 0; // positive = credit received, negative = debit paid

    const r = this.RISK_FREE_RATE;

    // Compute Net Greeks
    legs.forEach(leg => {
      const mult = leg.action === 'BUY' ? 1 : -1;
      const quantity = (leg.lots || 1) * lotSize;
      const sigma = Math.max(0.01, (leg.iv + ivShiftPercent) / 100);
      const T = Math.max(0.0001, (leg.daysToExpiry || 7) / 365);

      const greeks = this.calculateGreeks(spotPrice, leg.strike, T, r, sigma, leg.optionType);

      netDelta += greeks.delta * mult * quantity;
      netGamma += greeks.gamma * mult * quantity;
      netTheta += greeks.theta * mult * quantity;
      netVega += greeks.vega * mult * quantity;

      // Cash flow: BUY pays premium (-), SELL collects premium (+)
      const legCash = (leg.action === 'BUY' ? -1 : 1) * leg.price * quantity;
      netPremium += legCash;
    });

    // Generate payoff curve from spot - 12% to spot + 12%
    const minPrice = Math.floor(spotPrice * 0.88);
    const maxPrice = Math.ceil(spotPrice * 1.12);
    const step = Math.max(5, Math.round((maxPrice - minPrice) / 100));

    const points = [];
    let maxProfit = -Infinity;
    let maxLoss = Infinity;

    for (let p = minPrice; p <= maxPrice; p += step) {
      let pnlExpiry = 0;
      let pnlTarget = 0;

      legs.forEach(leg => {
        const mult = leg.action === 'BUY' ? 1 : -1;
        const quantity = (leg.lots || 1) * lotSize;
        const entryPrice = leg.price;

        // PnL at Expiry
        let intrinsicAtExpiry = 0;
        if (leg.optionType === 'CE') {
          intrinsicAtExpiry = Math.max(0, p - leg.strike);
        } else if (leg.optionType === 'PE') {
          intrinsicAtExpiry = Math.max(0, leg.strike - p);
        } else {
          // Future or stock
          intrinsicAtExpiry = p - leg.strike;
        }

        const legPnlExpiry = (intrinsicAtExpiry - entryPrice) * mult * quantity;
        pnlExpiry += legPnlExpiry;

        // PnL at Target Date
        const remainingDays = Math.max(0, (leg.daysToExpiry || 7) - targetDaysForward);
        const remainingT = remainingDays / 365;
        const sigma = Math.max(0.01, (leg.iv + ivShiftPercent) / 100);
        const theoreticalPriceAtTarget = this.blackScholesPrice(p, leg.strike, remainingT, r, sigma, leg.optionType);

        const legPnlTarget = (theoreticalPriceAtTarget - entryPrice) * mult * quantity;
        pnlTarget += legPnlTarget;
      });

      if (pnlExpiry > maxProfit) maxProfit = pnlExpiry;
      if (pnlExpiry < maxLoss) maxLoss = pnlExpiry;

      points.push({
        price: p,
        pnlExpiry: Math.round(pnlExpiry),
        pnlTarget: Math.round(pnlTarget)
      });
    }

    // Find Breakeven Points (where pnlExpiry crosses 0)
    const breakevens = [];
    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      if ((p1.pnlExpiry <= 0 && p2.pnlExpiry >= 0) || (p1.pnlExpiry >= 0 && p2.pnlExpiry <= 0)) {
        // Linear interpolation
        const fraction = Math.abs(p1.pnlExpiry) / (Math.abs(p1.pnlExpiry) + Math.abs(p2.pnlExpiry));
        const bePrice = Math.round(p1.price + fraction * (p2.price - p1.price));
        if (!breakevens.includes(bePrice)) {
          breakevens.push(bePrice);
        }
      }
    }

    // Check if profit or loss is unbounded
    const leftSlope = points[1].pnlExpiry - points[0].pnlExpiry;
    const rightSlope = points[points.length - 1].pnlExpiry - points[points.length - 2].pnlExpiry;

    const isUnlimitedProfit = (leftSlope < -5) || (rightSlope > 5);
    const isUnlimitedLoss = (leftSlope > 5) || (rightSlope < -5);

    // Compute Probability of Profit (POP)
    // Approximate based on standard deviation of underlying to breakevens
    const avgDays = Math.max(1, legs[0]?.daysToExpiry || 7);
    const avgIv = (legs.reduce((acc, l) => acc + l.iv, 0) / legs.length) / 100;
    const stdDev = spotPrice * avgIv * Math.sqrt(avgDays / 365);
    
    let pop = 50;
    if (breakevens.length === 1) {
      const be = breakevens[0];
      const z = (be - spotPrice) / stdDev;
      const probAbove = 1 - this.normCdf(z);
      pop = Math.round((points[points.length - 1].pnlExpiry > 0 ? probAbove : (1 - probAbove)) * 100);
    } else if (breakevens.length >= 2) {
      const beLow = Math.min(...breakevens);
      const beHigh = Math.max(...breakevens);
      const zLow = (beLow - spotPrice) / stdDev;
      const zHigh = (beHigh - spotPrice) / stdDev;
      const probBetween = this.normCdf(zHigh) - this.normCdf(zLow);
      const atmProfit = points.find(pt => Math.abs(pt.price - spotPrice) <= step)?.pnlExpiry || 0;
      pop = Math.round((atmProfit > 0 ? probBetween : (1 - probBetween)) * 100);
    }
    pop = Math.max(1, Math.min(99, pop));

    // Risk-to-Reward Ratio
    let rrRatio = 'N/A';
    if (!isUnlimitedProfit && !isUnlimitedLoss && Math.abs(maxLoss) > 0) {
      rrRatio = `1:${(Math.abs(maxProfit) / Math.abs(maxLoss)).toFixed(2)}`;
    } else if (isUnlimitedProfit) {
      rrRatio = 'Unlimited Profit';
    } else if (isUnlimitedLoss) {
      rrRatio = 'Unlimited Risk';
    }

    // Estimated Margin Requirement (Spread-aware Indian NSE/BSE SPAN + Exposure)
    const margin = this.calculateStrategyMargin(legs, spotPrice, lotSize);

    return {
      netPremium: Math.round(netPremium),
      netType: netPremium >= 0 ? 'Net Credit' : 'Net Debit',
      maxProfit: isUnlimitedProfit ? 'Unlimited' : Math.round(maxProfit),
      maxLoss: isUnlimitedLoss ? 'Unlimited' : Math.round(Math.abs(maxLoss)),
      riskRewardRatio: rrRatio,
      breakevens,
      pop,
      netDelta: parseFloat(netDelta.toFixed(2)),
      netGamma: parseFloat(netGamma.toFixed(4)),
      netTheta: Math.round(netTheta),
      netVega: Math.round(netVega),
      marginRequired: Math.round(margin),
      points
    };
  },

  // Spread-aware NSE/BSE SPAN + Exposure Margin Calculator
  calculateStrategyMargin(legs, spotPrice, lotSize) {
    if (!legs || legs.length === 0) return 0;

    const sellLegs = legs.filter(l => l.action === 'SELL');
    const buyLegs = legs.filter(l => l.action === 'BUY');

    let netDebit = 0;
    legs.forEach(l => {
      const qty = (l.lots || 1) * lotSize;
      netDebit += (l.action === 'BUY' ? 1 : -1) * (Number(l.price) || 0) * qty;
    });

    if (sellLegs.length === 0) {
      return Math.max(0, Math.round(netDebit));
    }

    const calcSideMargin = (optType) => {
      const sells = sellLegs.filter(l => l.optionType === optType).map(l => ({ ...l, remQty: (l.lots || 1) * lotSize }));
      const buys = buyLegs.filter(l => l.optionType === optType).map(l => ({ ...l, remQty: (l.lots || 1) * lotSize }));
      if (sells.length === 0) return 0;

      let sideMargin = 0;
      sells.forEach(s => {
        // Pair with protective buy legs of same optionType
        buys.forEach(b => {
          if (s.remQty > 0 && b.remQty > 0) {
            const paired = Math.min(s.remQty, b.remQty);
            const spreadWidth = Math.abs(s.strike - b.strike);
            const spreadRisk = spreadWidth * paired;
            const hedgedExposure = spotPrice * paired * 0.02;
            sideMargin += spreadRisk + hedgedExposure;
            s.remQty -= paired;
            b.remQty -= paired;
          }
        });
        // Any remaining naked sell qty
        if (s.remQty > 0) {
          sideMargin += spotPrice * s.remQty * 0.11;
        }
      });
      return sideMargin;
    };

    const ceMargin = calcSideMargin('CE');
    const peMargin = calcSideMargin('PE');

    // On NSE, short CE + short PE cannot both expire ITM -> max side + 35% of other side
    let totalMargin = 0;
    if (ceMargin > 0 && peMargin > 0) {
      totalMargin = Math.max(ceMargin, peMargin) + 0.35 * Math.min(ceMargin, peMargin);
    } else {
      totalMargin = ceMargin + peMargin;
    }

    return Math.max(1000, Math.round(totalMargin + Math.max(0, netDebit)));
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = GreeksEngine;
}
