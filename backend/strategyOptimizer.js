const GreeksEngine = require('../public/js/greeks');

class StrategyOptimizer {
  analyzeMarket(chainData) {
    const chain = Array.isArray(chainData?.chain) ? chainData.chain : [];
    const spotPrice = Number(chainData?.spotPrice) || 24500;
    const atmStrike = Number(chainData?.atmStrike) || Math.round(spotPrice / 50) * 50;
    const maxPainStrike = Number(chainData?.maxPainStrike ?? chainData?.maxPain) || atmStrike;
    const pcr = Number(chainData?.pcr) || 1.0;

    const atmRow = chain.find(r => Number(r.strike) === atmStrike) || chain[Math.floor(chain.length / 2)];
    const ceIv = Number(atmRow?.ce?.iv ?? atmRow?.callIV ?? 14.5);
    const peIv = Number(atmRow?.pe?.iv ?? atmRow?.putIV ?? 14.5);
    const atmIv = parseFloat(((ceIv + peIv) / 2).toFixed(2));

    const topCallStrikes = [...chain]
      .filter(r => Number(r.strike) >= spotPrice)
      .sort((a, b) => (Number(b.ce?.oi ?? b.callOI ?? 0)) - (Number(a.ce?.oi ?? a.callOI ?? 0)))
      .slice(0, 3)
      .map(r => ({ strike: Number(r.strike), oi: Number(r.ce?.oi ?? r.callOI ?? 0) }));

    const topPutStrikes = [...chain]
      .filter(r => Number(r.strike) <= spotPrice)
      .sort((a, b) => (Number(b.pe?.oi ?? b.putOI ?? 0)) - (Number(a.pe?.oi ?? a.putOI ?? 0)))
      .slice(0, 3)
      .map(r => ({ strike: Number(r.strike), oi: Number(r.pe?.oi ?? r.putOI ?? 0) }));

    let bias = 'Rangebound';
    if (pcr >= 1.15 && spotPrice >= maxPainStrike * 0.995) {
      bias = 'Bullish';
    } else if (pcr <= 0.85 && spotPrice <= maxPainStrike * 1.005) {
      bias = 'Bearish';
    }

    const ivRegime = atmIv >= 18 ? 'High IV' : (atmIv <= 11.5 ? 'Low IV' : 'Moderate IV');

    const otmPutRow = chain.find(r => Number(r.strike) === atmStrike - 2 * (Number(chainData?.strikeGap) || 50));
    const otmCallRow = chain.find(r => Number(r.strike) === atmStrike + 2 * (Number(chainData?.strikeGap) || 50));
    const otmPutIv = Number(otmPutRow?.pe?.iv ?? otmPutRow?.putIV ?? atmIv);
    const otmCallIv = Number(otmCallRow?.ce?.iv ?? otmCallRow?.callIV ?? atmIv);
    const putSkew = parseFloat((otmPutIv - atmIv).toFixed(2));
    const callSkew = parseFloat((otmCallIv - atmIv).toFixed(2));
    const skewBias = putSkew - callSkew > 1.5
      ? 'Put Skew Elevated'
      : (callSkew - putSkew > 1.5 ? 'Call Skew Elevated' : 'Balanced');

    return {
      symbol: chainData?.symbol || 'NIFTY',
      spotPrice,
      lotSize: Number(chainData?.lotSize) || 75,
      strikeGap: Number(chainData?.strikeGap) || 50,
      atmStrike,
      maxPainStrike,
      pcr,
      atmIv,
      ivRegime,
      putSkew,
      callSkew,
      skewBias,
      bias,
      selectedExpiry: chainData?.selectedExpiry || 'Current',
      daysToExpiry: Number(chainData?.daysToExpiry) || 7,
      topCallStrikes,
      topPutStrikes
    };
  }

  _getQuote(chain, strike, type, spotPrice) {
    const row = chain.find(r => Number(r.strike) === Number(strike));
    if (row) {
      const side = type === 'CE' ? (row.ce || {}) : (row.pe || {});
      const ltp = Number(side.ltp ?? (type === 'CE' ? row.callLTP : row.putLTP) ?? 0);
      const iv = Number(side.iv ?? (type === 'CE' ? row.callIV : row.putIV) ?? 14.5);
      if (ltp > 0) return { price: parseFloat(ltp.toFixed(2)), iv };
    }
    const dist = Math.abs(strike - spotPrice);
    const est = Math.max(5, 80 - dist * 0.12);
    return { price: parseFloat(est.toFixed(2)), iv: 14.5 };
  }

  _makeLeg(id, action, optionType, strike, chain, spotPrice, expiry) {
    const q = this._getQuote(chain, strike, optionType, spotPrice);
    return {
      id,
      action,
      optionType,
      strike,
      expiry,
      lots: 1,
      price: q.price,
      iv: q.iv
    };
  }

  _generateCandidates(chainData, market, { outlook = 'auto', strategyType = null, definedRiskOnly = true, positionStyle = 'any' } = {}) {
    const chain = Array.isArray(chainData?.chain) ? chainData.chain : [];
    const { spotPrice, atmStrike, strikeGap, selectedExpiry } = market;
    const candidates = [];
    const effectiveOutlook = outlook === 'auto' ? market.bias.toLowerCase() : outlook.toLowerCase();
    const style = (positionStyle || 'any').toLowerCase();
    const allowSell = style !== 'buy';
    const allowBuy = style !== 'sell';

    const want = (id) => !strategyType || strategyType === id;

    // BUYING / DEBIT STRATEGIES
    if (allowBuy) {
      // Single-leg Long Call (Bullish buying)
      if (want('long_call') && (strategyType || style === 'buy' || effectiveOutlook === 'bullish')) {
        for (let offset = -1; offset <= 1; offset++) {
          const k = atmStrike + offset * strikeGap;
          candidates.push({
            strategyId: 'long_call',
            strategyName: 'Long Call (CE Buy)',
            outlookTag: 'bullish',
            styleTag: 'buy',
            legs: [this._makeLeg('leg_1', 'BUY', 'CE', k, chain, spotPrice, selectedExpiry)]
          });
        }
      }

      // Single-leg Long Put (Bearish buying)
      if (want('long_put') && (strategyType || style === 'buy' || effectiveOutlook === 'bearish')) {
        for (let offset = -1; offset <= 1; offset++) {
          const k = atmStrike + offset * strikeGap;
          candidates.push({
            strategyId: 'long_put',
            strategyName: 'Long Put (PE Buy)',
            outlookTag: 'bearish',
            styleTag: 'buy',
            legs: [this._makeLeg('leg_1', 'BUY', 'PE', k, chain, spotPrice, selectedExpiry)]
          });
        }
      }

      // Bull Call Spread (Debit bullish buying spread)
      if (want('bull_call_spread') && (strategyType || style === 'buy' || effectiveOutlook === 'bullish')) {
        for (let width = 1; width <= 3; width++) {
          candidates.push({
            strategyId: 'bull_call_spread',
            strategyName: 'Bull Call Spread',
            outlookTag: 'bullish',
            styleTag: 'buy',
            legs: [
              this._makeLeg('leg_1', 'BUY', 'CE', atmStrike, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_2', 'SELL', 'CE', atmStrike + width * strikeGap, chain, spotPrice, selectedExpiry)
            ]
          });
        }
      }

      // Bear Put Spread (Debit bearish buying spread)
      if (want('bear_put_spread') && (strategyType || style === 'buy' || effectiveOutlook === 'bearish')) {
        for (let width = 1; width <= 3; width++) {
          candidates.push({
            strategyId: 'bear_put_spread',
            strategyName: 'Bear Put Spread',
            outlookTag: 'bearish',
            styleTag: 'buy',
            legs: [
              this._makeLeg('leg_1', 'BUY', 'PE', atmStrike, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_2', 'SELL', 'PE', atmStrike - width * strikeGap, chain, spotPrice, selectedExpiry)
            ]
          });
        }
      }

      // Long Straddle & Long Strangle (Volatility / breakout buying)
      if (strategyType === 'long_straddle' || effectiveOutlook === 'volatile' || (style === 'buy' && !strategyType)) {
        candidates.push({
          strategyId: 'long_straddle',
          strategyName: 'Long Straddle',
          outlookTag: 'volatile',
          styleTag: 'buy',
          legs: [
            this._makeLeg('leg_1', 'BUY', 'CE', atmStrike, chain, spotPrice, selectedExpiry),
            this._makeLeg('leg_2', 'BUY', 'PE', atmStrike, chain, spotPrice, selectedExpiry)
          ]
        });
      }
      if (strategyType === 'long_strangle' || (style === 'buy' && effectiveOutlook === 'volatile')) {
        candidates.push({
          strategyId: 'long_strangle',
          strategyName: 'Long Strangle',
          outlookTag: 'volatile',
          styleTag: 'buy',
          legs: [
            this._makeLeg('leg_1', 'BUY', 'CE', atmStrike + strikeGap, chain, spotPrice, selectedExpiry),
            this._makeLeg('leg_2', 'BUY', 'PE', atmStrike - strikeGap, chain, spotPrice, selectedExpiry)
          ]
        });
      }
    }

    // SELLING / CREDIT STRATEGIES
    if (allowSell) {
      // 1. Dynamic Iron Condors
      if (want('iron_condor')) {
        for (let offset = 1; offset <= 8; offset++) {
          for (let width = 1; width <= 4; width++) {
            const sc = atmStrike + offset * strikeGap;
            const bc = sc + width * strikeGap;
            const sp = atmStrike - offset * strikeGap;
            const bp = sp - width * strikeGap;
            candidates.push({
              strategyId: 'iron_condor',
              strategyName: 'Iron Condor',
              outlookTag: 'rangebound',
              styleTag: 'sell',
              legs: [
                this._makeLeg('leg_1', 'SELL', 'CE', sc, chain, spotPrice, selectedExpiry),
                this._makeLeg('leg_2', 'BUY', 'CE', bc, chain, spotPrice, selectedExpiry),
                this._makeLeg('leg_3', 'SELL', 'PE', sp, chain, spotPrice, selectedExpiry),
                this._makeLeg('leg_4', 'BUY', 'PE', bp, chain, spotPrice, selectedExpiry)
              ]
            });
          }
        }
      }

      // 2. Dynamic Bull Put Spreads
      if (want('bull_put_spread') && (strategyType || effectiveOutlook !== 'bearish')) {
        for (let offset = 0; offset <= 8; offset++) {
          for (let width = 1; width <= 4; width++) {
            const sp = atmStrike - offset * strikeGap;
            const bp = sp - width * strikeGap;
            candidates.push({
              strategyId: 'bull_put_spread',
              strategyName: 'Bull Put Spread',
              outlookTag: 'bullish',
              styleTag: 'sell',
              legs: [
                this._makeLeg('leg_1', 'SELL', 'PE', sp, chain, spotPrice, selectedExpiry),
                this._makeLeg('leg_2', 'BUY', 'PE', bp, chain, spotPrice, selectedExpiry)
              ]
            });
          }
        }
      }

      // 3. Dynamic Bear Call Spreads
      if (want('bear_call_spread') && (strategyType || effectiveOutlook !== 'bullish')) {
        for (let offset = 0; offset <= 8; offset++) {
          for (let width = 1; width <= 4; width++) {
            const sc = atmStrike + offset * strikeGap;
            const bc = sc + width * strikeGap;
            candidates.push({
              strategyId: 'bear_call_spread',
              strategyName: 'Bear Call Spread',
              outlookTag: 'bearish',
              styleTag: 'sell',
              legs: [
                this._makeLeg('leg_1', 'SELL', 'CE', sc, chain, spotPrice, selectedExpiry),
                this._makeLeg('leg_2', 'BUY', 'CE', bc, chain, spotPrice, selectedExpiry)
              ]
            });
          }
        }
      }

      // 4. Iron Butterfly
      if (want('iron_butterfly')) {
        for (let width = 2; width <= 4; width++) {
          candidates.push({
            strategyId: 'iron_butterfly',
            strategyName: 'Iron Butterfly',
            outlookTag: 'rangebound',
            styleTag: 'sell',
            legs: [
              this._makeLeg('leg_1', 'SELL', 'CE', atmStrike, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_2', 'SELL', 'PE', atmStrike, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_3', 'BUY', 'CE', atmStrike + width * strikeGap, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_4', 'BUY', 'PE', atmStrike - width * strikeGap, chain, spotPrice, selectedExpiry)
            ]
          });
        }
      }

      // 5. Short Strangle (when undefined risk is allowed)
      if (!definedRiskOnly && (want('short_strangle') || !strategyType)) {
        for (let offset = 2; offset <= 5; offset++) {
          candidates.push({
            strategyId: 'short_strangle',
            strategyName: 'Short Strangle',
            outlookTag: 'rangebound',
            styleTag: 'sell',
            legs: [
              this._makeLeg('leg_1', 'SELL', 'CE', atmStrike + offset * strikeGap, chain, spotPrice, selectedExpiry),
              this._makeLeg('leg_2', 'SELL', 'PE', atmStrike - offset * strikeGap, chain, spotPrice, selectedExpiry)
            ]
          });
        }
      }

      // 6. Calendar Spread
      const nextExpiry = Array.isArray(chainData?.availableExpiries) && chainData.availableExpiries.length > 1
        ? (chainData.availableExpiries[1]?.formatted || chainData.availableExpiries[1] || 'Next')
        : 'Next';
      if (want('calendar_spread') || (market.ivRegime === 'High IV' && !strategyType)) {
        const optType = market.skewBias === 'Put Skew Elevated' ? 'PE' : 'CE';
        const strike = optType === 'PE' ? atmStrike - strikeGap : atmStrike + strikeGap;
        const frontLeg = this._makeLeg('leg_1', 'SELL', optType, strike, chain, spotPrice, selectedExpiry);
        const backLeg = {
          ...this._makeLeg('leg_2', 'BUY', optType, strike, chain, spotPrice, nextExpiry),
          price: parseFloat((frontLeg.price * 1.38).toFixed(2))
        };
        candidates.push({
          strategyId: 'calendar_spread',
          strategyName: `Calendar Spread (${optType})`,
          outlookTag: 'rangebound',
          styleTag: 'sell',
          legs: [frontLeg, backLeg]
        });
      }
    }

    return candidates;
  }

  _scoreAndFilterCandidates(chainData, market, { minPop = null, outlook = 'auto', strategyType = null, definedRiskOnly = true, maxCapital = null, positionStyle = 'any' } = {}) {
    const normalizedType = strategyType ? String(strategyType).toLowerCase().replace(/\s+/g, '_') : null;
    const candidates = this._generateCandidates(chainData, market, {
      outlook,
      strategyType: normalizedType,
      definedRiskOnly,
      positionStyle
    });

    const resWall = market.topCallStrikes[0]?.strike || (market.atmStrike + 2 * market.strikeGap);
    const supWall = market.topPutStrikes[0]?.strike || (market.atmStrike - 2 * market.strikeGap);
    let targetOutlook = outlook === 'auto' ? market.bias.toLowerCase() : outlook.toLowerCase();
    if (positionStyle === 'buy' && targetOutlook === 'rangebound') {
      targetOutlook = (market.pcr < 0.95 || market.spotPrice < market.maxPainStrike) ? 'bearish' : 'bullish';
    }

    const evaluated = candidates.map(cand => {
      const ev = GreeksEngine.evaluateStrategy(cand.legs, market.spotPrice, market.lotSize, 0, 0);
      const isPureBuy = cand.legs.every(l => l.action === 'BUY');
      const rrNum = typeof ev.maxProfit === 'number' && typeof ev.maxLoss === 'number' && ev.maxLoss > 0
        ? ev.maxProfit / ev.maxLoss
        : (isPureBuy ? 1.8 : 0.45);

      let score = positionStyle === 'buy'
        ? (ev.pop * 0.4 + Math.min(rrNum, 3) * 22 + (ev.netVega > 0 ? 8 : 0))
        : (ev.pop * 0.6 + Math.min(rrNum, 2) * 20 + (ev.netTheta > 0 ? 10 : 0));
      if (cand.outlookTag === targetOutlook) score += 18;
      if (positionStyle === 'buy' && isPureBuy) {
        score += 24;
      } else if (positionStyle === 'buy' && (cand.strategyId === 'bull_call_spread' || cand.strategyId === 'bear_put_spread')) {
        score += 6;
      }
      if (market.ivRegime === 'Low IV' && ev.netVega > 0) score += 10;
      if (market.ivRegime !== 'Low IV' && positionStyle !== 'buy' && ev.netTheta > 0) score += 10;

      const shortCall = cand.legs.find(l => l.action === 'SELL' && l.optionType === 'CE');
      const shortPut = cand.legs.find(l => l.action === 'SELL' && l.optionType === 'PE');
      if (shortCall && shortCall.strike >= resWall) score += 8;
      if (shortPut && shortPut.strike <= supWall) score += 8;

      return { ...cand, evalResult: ev, score };
    }).filter(c => {
      const mp = c.evalResult.maxProfit;
      if (typeof mp === 'number' && mp <= 0) return false;
      if (maxCapital && c.evalResult.marginRequired > maxCapital) return false;
      return true;
    });

    const popTarget = minPop !== null && minPop !== undefined ? Number(minPop) : null;
    let passing = popTarget ? evaluated.filter(c => c.evalResult.pop >= popTarget) : evaluated;
    const constraintMet = passing.length > 0;

    if (!constraintMet) {
      passing = [...evaluated].sort((a, b) => b.evalResult.pop - a.evalResult.pop);
    } else {
      passing.sort((a, b) => b.score - a.score);
    }

    return { passing, constraintMet, popTarget };
  }

  _formatCandidate(cand, market, constraintMet, popTarget) {
    const ev = cand.evalResult;
    const strikeLabel = cand.legs.map(l => `${l.strike}${l.optionType}`).slice(0, 2).join('/');
    return {
      strategyId: cand.strategyId,
      strategyName: cand.strategyName,
      variantLabel: `${cand.strategyName} (${strikeLabel})`,
      constraintMet,
      targetPop: popTarget,
      marketAnalysis: market,
      legs: cand.legs,
      metrics: {
        pop: ev.pop,
        maxProfit: ev.maxProfit,
        maxLoss: ev.maxLoss,
        riskRewardRatio: ev.riskRewardRatio,
        breakevens: ev.breakevens,
        netDelta: ev.netDelta,
        netGamma: ev.netGamma,
        netTheta: ev.netTheta,
        netVega: ev.netVega,
        marginRequired: ev.marginRequired,
        netPremium: ev.netPremium,
        netType: ev.netType
      },
      points: ev.points
    };
  }

  findBestStrategy(opts = {}) {
    const market = this.analyzeMarket(opts.chainData);
    const { passing, constraintMet, popTarget } = this._scoreAndFilterCandidates(opts.chainData, market, opts);
    if (!passing[0]) return null;
    return this._formatCandidate(passing[0], market, constraintMet, popTarget);
  }

  findTopStrategies({ chainData, minPop = null, outlook = 'auto', strategyType = null, definedRiskOnly = true, maxCapital = null, positionStyle = 'any', mode = 'variants', limit = 3 } = {}) {
    const market = this.analyzeMarket(chainData);
    const { passing, constraintMet, popTarget } = this._scoreAndFilterCandidates(chainData, market, {
      minPop, outlook, strategyType, definedRiskOnly, maxCapital, positionStyle
    });
    if (passing.length === 0) return [];

    let selected = [];
    if (mode === 'distinct') {
      const seen = new Set();
      for (const c of passing) {
        if (!seen.has(c.strategyId)) {
          seen.add(c.strategyId);
          selected.push(c);
          if (selected.length >= limit) break;
        }
      }
    } else {
      // Default: top 3 variants of the best-matching strategy (or requested strategyType)
      const primaryId = strategyType
        ? String(strategyType).toLowerCase().replace(/\s+/g, '_')
        : passing[0].strategyId;
      selected = passing.filter(c => c.strategyId === primaryId).slice(0, limit);
      if (selected.length < limit) {
        for (const c of passing) {
          if (!selected.includes(c)) selected.push(c);
          if (selected.length >= limit) break;
        }
      }
    }

    return selected.map(c => this._formatCandidate(c, market, constraintMet, popTarget));
  }

  suggestPositionAdjustment({ positions = [], chainData }) {
    const market = this.analyzeMarket(chainData);
    if (!Array.isArray(positions) || positions.length === 0) return null;

    const chain = Array.isArray(chainData?.chain) ? chainData.chain : [];
    // Pick the most tested short position (or first open position)
    const sorted = [...positions].sort((a, b) => {
      const aShort = a.action === 'SELL' ? 0 : 1;
      const bShort = b.action === 'SELL' ? 0 : 1;
      if (aShort !== bShort) return aShort - bShort;
      return Math.abs(Number(a.strike) - market.spotPrice) - Math.abs(Number(b.strike) - market.spotPrice);
    });
    const pos = sorted[0];
    const curStrike = Number(pos.strike);
    const isCall = pos.optionType === 'CE';
    const gap = market.strikeGap || 50;

    const targetStrike = isCall
      ? Math.max(curStrike + 2 * gap, market.topCallStrikes[0]?.strike || curStrike + 2 * gap)
      : Math.min(curStrike - 2 * gap, market.topPutStrikes[0]?.strike || curStrike - 2 * gap);

    const curLegs = positions.map((p, idx) => ({
      id: p.id || `pos_${idx}`,
      action: p.action,
      optionType: p.optionType,
      strike: Number(p.strike),
      expiry: p.expiry || market.selectedExpiry,
      lots: Number(p.lots) || 1,
      price: Number(p.ltp || p.entryPrice || 50)
    }));

    const proposedLegs = curLegs.map(l => {
      if (l.strike === curStrike && l.optionType === pos.optionType && l.action === pos.action) {
        const q = this._getQuote(chain, targetStrike, l.optionType, market.spotPrice);
        return { ...l, strike: targetStrike, price: q.price, iv: q.iv };
      }
      return l;
    });

    const beforeEval = GreeksEngine.evaluateStrategy(curLegs, market.spotPrice, market.lotSize, 0, 0);
    const afterEval = GreeksEngine.evaluateStrategy(proposedLegs, market.spotPrice, market.lotSize, 0, 0);

    return {
      symbol: market.symbol,
      spotPrice: market.spotPrice,
      position: {
        id: pos.id,
        action: pos.action,
        optionType: pos.optionType,
        strike: curStrike,
        expiry: pos.expiry || market.selectedExpiry
      },
      targetStrike,
      targetExpiry: pos.expiry || market.selectedExpiry,
      rationale: `${pos.action} ${curStrike} ${pos.optionType} is closest to Spot (₹${market.spotPrice}). Rolling to ${targetStrike} ${pos.optionType} aligns with OI walls and reduces directional risk.`,
      before: { pop: beforeEval.pop, netDelta: beforeEval.netDelta, netTheta: beforeEval.netTheta, maxLoss: beforeEval.maxLoss },
      after: { pop: afterEval.pop, netDelta: afterEval.netDelta, netTheta: afterEval.netTheta, maxLoss: afterEval.maxLoss },
      proposedLegs,
      points: afterEval.points
    };
  }

  runStressTest({ legs = [], spotPrice = 24500, lotSize = 75, spotMovePct = 0, daysForward = 0, ivShift = 0 } = {}) {
    if (!Array.isArray(legs) || legs.length === 0) return null;
    const baseEval = GreeksEngine.evaluateStrategy(legs, spotPrice, lotSize, 0, 0);
    const shockedSpot = parseFloat((spotPrice * (1 + Number(spotMovePct) / 100)).toFixed(2));
    const shockedEval = GreeksEngine.evaluateStrategy(legs, shockedSpot, lotSize, Number(daysForward) || 0, Number(ivShift) || 0);

    // Find closest point to base spot and shocked spot
    const nearestPnl = (pts, target) => {
      if (!pts?.length) return 0;
      let best = pts[0];
      for (const p of pts) {
        if (Math.abs(p.price - target) < Math.abs(best.price - target)) best = p;
      }
      return Math.round(best.pnlTarget ?? best.pnlExpiry ?? 0);
    };

    const currentPnl = nearestPnl(baseEval.points, spotPrice);
    const shockedPnl = nearestPnl(shockedEval.points, shockedSpot);
    const breakevens = baseEval.breakevens || [];
    const breakevenBreached = shockedPnl < 0 && currentPnl >= 0;

    return {
      spotPrice,
      shockedSpot,
      spotMovePct: Number(spotMovePct),
      daysForward: Number(daysForward),
      ivShift: Number(ivShift),
      currentPnl,
      shockedPnl,
      pnlChange: shockedPnl - currentPnl,
      shockedDelta: shockedEval.netDelta,
      shockedTheta: shockedEval.netTheta,
      shockedVega: shockedEval.netVega,
      breakevens,
      breakevenBreached
    };
  }
}

module.exports = new StrategyOptimizer();
