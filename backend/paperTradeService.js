const fs = require('fs');
const path = require('path');
const GreeksEngine = require('../public/js/greeks');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_DATA_DIR = path.join(DATA_DIR, 'users');

const DEFAULT_CONFIG = {
  initialFund: 1000000, // ₹10,00,000 default virtual paper capital
  currency: 'INR',
  mode: 'PAPER_ONLY',
  updatedAt: new Date().toISOString()
};

class PaperTradeService {
  constructor() {
    if (!fs.existsSync(USERS_DATA_DIR)) {
      fs.mkdirSync(USERS_DATA_DIR, { recursive: true });
    }
  }

  getUserFiles(userId) {
    if (!userId) throw new Error('User ID is required');
    const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
    const userDir = path.join(USERS_DATA_DIR, safeUserId);
    if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
    }

    const files = {
      config: path.join(userDir, 'paper-config.json'),
      positions: path.join(userDir, 'paper-positions.json'),
      orders: path.join(userDir, 'paper-orders.json'),
      ledger: path.join(userDir, 'paper-ledger.json'),
      baskets: path.join(userDir, 'baskets.json')
    };

    if (!fs.existsSync(files.config)) this.writeJson(files.config, { ...DEFAULT_CONFIG, updatedAt: new Date().toISOString() });
    if (!fs.existsSync(files.positions)) this.writeJson(files.positions, []);
    if (!fs.existsSync(files.orders)) this.writeJson(files.orders, []);
    if (!fs.existsSync(files.ledger)) this.writeJson(files.ledger, []);
    if (!fs.existsSync(files.baskets)) this.writeJson(files.baskets, []);

    return files;
  }

  readJson(filePath, fallback) {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      const raw = fs.readFileSync(filePath, 'utf8');
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      console.error(`[PaperTrade] Failed to read ${filePath}:`, err.message);
      return fallback;
    }
  }

  writeJson(filePath, data) {
    const json = JSON.stringify(data, null, 2);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      try {
        fs.renameSync(tmpPath, filePath);
      } catch (renameErr) {
        if (renameErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EACCES') {
          fs.writeFileSync(filePath, json, 'utf8');
          try { fs.unlinkSync(tmpPath); } catch (_) {}
        } else {
          throw renameErr;
        }
      }
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      console.error(`[PaperTrade] Failed to write ${filePath}:`, err.message);
      throw err;
    }
  }

  // -------------------------------------------------------------
  // Fund & Status Management (Strictly Paper Trade Only, Per-User)
  // -------------------------------------------------------------
  getConfig(userId) {
    const files = this.getUserFiles(userId);
    return this.readJson(files.config, { ...DEFAULT_CONFIG });
  }

  setFund(userId, amount, resetAll = false) {
    const files = this.getUserFiles(userId);
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < 1000) {
      throw new Error('Paper trade fund must be at least ₹1,000');
    }

    const config = {
      initialFund: Math.round(numAmount),
      currency: 'INR',
      mode: 'PAPER_ONLY',
      updatedAt: new Date().toISOString()
    };
    this.writeJson(files.config, config);

    if (resetAll) {
      this.writeJson(files.positions, []);
      this.writeJson(files.orders, []);
      this.writeJson(files.ledger, []);
    }

    return this.getStatus(userId);
  }

  getStatus(userId) {
    const files = this.getUserFiles(userId);
    const config = this.getConfig(userId);
    const positions = this.getPositions(userId);
    const ledger = this.readJson(files.ledger, []);

    const realizedPnl = ledger.reduce((sum, t) => sum + (Number(t.netPnl ?? t.pnl) || 0), 0);
    const totalCharges = ledger.reduce((sum, t) => sum + (Number(t.charges) || 0), 0);
    const usedMargin = positions.reduce((sum, p) => sum + (Number(p.marginBlocked) || 0), 0);
    const unrealizedPnl = positions.reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0);

    const totalFund = Math.round(config.initialFund + realizedPnl);
    const availableFund = Math.round(totalFund - usedMargin);

    return {
      mode: 'PAPER_ONLY',
      initialFund: config.initialFund,
      totalFund,
      usedMargin: Math.round(usedMargin),
      availableFund,
      realizedPnl: Math.round(realizedPnl),
      totalCharges: Math.round(totalCharges),
      unrealizedPnl: Math.round(unrealizedPnl),
      netPnl: Math.round(realizedPnl + unrealizedPnl),
      openPositionsCount: positions.length,
      closedTradesCount: ledger.length,
      updatedAt: config.updatedAt
    };
  }

  // -------------------------------------------------------------
  // Simulated NSE F&O Brokerage & Statutory Charges (Paper Only)
  // -------------------------------------------------------------
  estimateCharges(action, optionType, qty, entryPrice, exitPrice = null) {
    const q = Math.max(1, Number(qty) || 1);
    const entryVal = Math.max(0, Number(entryPrice) || 0) * q;
    const exitVal = exitPrice !== null && exitPrice !== undefined ? Math.max(0, Number(exitPrice) || 0) * q : 0;
    const hasExit = exitPrice !== null && exitPrice !== undefined;
    const isBuyEntry = String(action || 'BUY').toUpperCase() === 'BUY';
    const isFut = String(optionType || 'CE').toUpperCase() === 'FUT';

    const buyTurnover = (isBuyEntry ? entryVal : 0) + (!isBuyEntry && hasExit ? exitVal : 0);
    const sellTurnover = (!isBuyEntry ? entryVal : 0) + (isBuyEntry && hasExit ? exitVal : 0);
    const totalTurnover = buyTurnover + sellTurnover;

    const brokerage = hasExit ? 40 : 20; // ₹20 per executed paper order leg
    const stt = isFut ? sellTurnover * 0.000125 : sellTurnover * 0.000625;
    const txnCharges = totalTurnover * (isFut ? 0.000019 : 0.00053);
    const sebiCharges = (totalTurnover / 10000000) * 10;
    const stampDuty = buyTurnover * (isFut ? 0.00002 : 0.00003);
    const gst = (brokerage + txnCharges + sebiCharges) * 0.18;
    const totalCharges = Math.round(brokerage + stt + txnCharges + sebiCharges + stampDuty + gst);

    return {
      brokerage: Math.round(brokerage),
      stt: parseFloat(stt.toFixed(2)),
      txnCharges: parseFloat(txnCharges.toFixed(2)),
      sebiCharges: parseFloat(sebiCharges.toFixed(2)),
      stampDuty: parseFloat(stampDuty.toFixed(2)),
      gst: parseFloat(gst.toFixed(2)),
      totalCharges
    };
  }

  // -------------------------------------------------------------
  // Margin Calculation
  // -------------------------------------------------------------
  calculateOrderMargin(order, hasHedge = false) {
    const lots = Math.max(1, parseInt(order.lots) || 1);
    const lotSize = Math.max(1, parseInt(order.lotSize) || 75);
    const qty = lots * lotSize;
    const price = Math.max(0.05, Number(order.price) || 0);
    const spot = Number(order.spotPrice) || 24350;

    if (order.action === 'BUY') {
      return Math.round(price * qty);
    }

    const rawSellMargin = spot * qty * 0.12;
    return Math.round(hasHedge ? rawSellMargin * 0.45 : rawSellMargin);
  }

  calculateBasketMargin(legs, lotSize = 75, spotPrice = 24350) {
    if (!Array.isArray(legs) || legs.length === 0) return 0;
    const sellLegs = legs.filter(l => l.action === 'SELL');
    const buyLegs = legs.filter(l => l.action === 'BUY');

    let netDebit = 0;
    legs.forEach(l => {
      const qty = (Math.max(1, parseInt(l.lots) || 1)) * lotSize;
      netDebit += (l.action === 'BUY' ? 1 : -1) * (Number(l.price) || 0) * qty;
    });

    if (sellLegs.length === 0) return Math.max(0, Math.round(netDebit));

    const calcSideMargin = (optType) => {
      const sells = sellLegs.filter(l => l.optionType === optType).map(l => ({ ...l, remQty: (Math.max(1, parseInt(l.lots) || 1)) * lotSize }));
      const buys = buyLegs.filter(l => l.optionType === optType).map(l => ({ ...l, remQty: (Math.max(1, parseInt(l.lots) || 1)) * lotSize }));
      if (sells.length === 0) return 0;

      let sideMargin = 0;
      sells.forEach(s => {
        buys.forEach(b => {
          if (s.remQty > 0 && b.remQty > 0) {
            const paired = Math.min(s.remQty, b.remQty);
            const spreadRisk = Math.abs(s.strike - b.strike) * paired;
            const hedgedExposure = spotPrice * paired * 0.02;
            sideMargin += spreadRisk + hedgedExposure;
            s.remQty -= paired;
            b.remQty -= paired;
          }
        });
        if (s.remQty > 0) sideMargin += spotPrice * s.remQty * 0.11;
      });
      return sideMargin;
    };

    const ceMargin = calcSideMargin('CE');
    const peMargin = calcSideMargin('PE');
    const totalMargin = (ceMargin > 0 && peMargin > 0)
      ? Math.max(ceMargin, peMargin) + 0.35 * Math.min(ceMargin, peMargin)
      : ceMargin + peMargin;

    return Math.max(1000, Math.round(totalMargin + Math.max(0, netDebit)));
  }

  // -------------------------------------------------------------
  // Expiry Auto-Square-Off Engine
  // -------------------------------------------------------------
  parseExpiryCutoffMs(expiryStr) {
    if (!expiryStr || expiryStr === 'Current') return null;
    const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

    let year, month, day;
    const ddmmyyyy = /^(\d{2})-([A-Z]{3})-(\d{4})$/i.exec(expiryStr.trim());
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiryStr.trim());

    if (ddmmyyyy) {
      day = parseInt(ddmmyyyy[1], 10);
      month = months[ddmmyyyy[2].toUpperCase()];
      year = parseInt(ddmmyyyy[3], 10);
    } else if (isoMatch) {
      year = parseInt(isoMatch[1], 10);
      month = parseInt(isoMatch[2], 10) - 1;
      day = parseInt(isoMatch[3], 10);
    } else {
      return null;
    }

    if (month === undefined || isNaN(year) || isNaN(day)) return null;
    return Date.UTC(year, month, day, 10, 0, 0);
  }

  autoSettleExpiredPositions(userId, spotLookup = {}) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    if (positions.length === 0) return [];

    const nowMs = Date.now();
    const expired = positions.filter(p => {
      const cutoff = this.parseExpiryCutoffMs(p.expiry);
      return cutoff !== null && nowMs >= cutoff;
    });

    if (expired.length === 0) return [];

    const settled = [];
    for (const pos of expired) {
      const spot = Number(spotLookup[pos.symbol]) || Number(pos.spotPrice) || Number(pos.strike);
      const intrinsic = pos.optionType === 'CE'
        ? Math.max(0, spot - pos.strike)
        : Math.max(0, pos.strike - spot);
      const exitPrice = parseFloat(intrinsic.toFixed(2));
      const res = this.squareOff(userId, pos.id, exitPrice, 'Auto-Expired at Expiry');
      settled.push(res.closedTrade);
    }
    return settled;
  }

  // -------------------------------------------------------------
  // Order Placement & Positions
  // -------------------------------------------------------------
  getPositions(userId) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    return positions.map(p => {
      const mult = p.action === 'BUY' ? 1 : -1;
      const ltp = Number(p.ltp ?? p.entryPrice);
      const unrealizedPnl = Math.round((ltp - p.entryPrice) * mult * p.qty);
      return { ...p, ltp, unrealizedPnl };
    });
  }

  getOrders(userId) {
    const files = this.getUserFiles(userId);
    return this.readJson(files.orders, []);
  }

  placeOrder(userId, orderInput) {
    const files = this.getUserFiles(userId);
    const status = this.getStatus(userId);
    const lots = Math.max(1, parseInt(orderInput.lots) || 1);
    const lotSize = Math.max(1, parseInt(orderInput.lotSize) || 75);
    const qty = lots * lotSize;
    const price = Math.max(0.05, parseFloat(Number(orderInput.price || 0).toFixed(2)));
    const action = (orderInput.action || 'BUY').toUpperCase();
    const optionType = (orderInput.optionType || 'CE').toUpperCase();
    const symbol = (orderInput.symbol || 'NIFTY').toUpperCase();
    const strike = Number(orderInput.strike);
    const expiry = orderInput.expiry || 'Current';

    if (!strike || isNaN(strike)) {
      throw new Error('Valid strike price is required');
    }

    const marginRequired = orderInput.marginOverride !== undefined
      ? Math.round(Number(orderInput.marginOverride))
      : this.calculateOrderMargin(
          { ...orderInput, action, lots, lotSize, price },
          Boolean(orderInput.hasHedge)
        );

    if (marginRequired > status.availableFund) {
      throw new Error(
        `Insufficient Paper Trade Funds. Required: ₹${marginRequired.toLocaleString('en-IN')}, Available: ₹${status.availableFund.toLocaleString('en-IN')}`
      );
    }

    const now = new Date().toISOString();
    const orderId = 'ORD_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const posId = 'POS_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6).toUpperCase();

    const orderRecord = {
      id: orderId,
      mode: 'PAPER',
      symbol,
      expiry,
      strike,
      optionType,
      action,
      lots,
      lotSize,
      qty,
      price,
      marginBlocked: marginRequired,
      strategyName: orderInput.strategyName || 'Single Leg',
      status: 'FILLED (PAPER)',
      timestamp: now
    };

    const positionRecord = {
      id: posId,
      orderId,
      mode: 'PAPER',
      symbol,
      expiry,
      strike,
      optionType,
      action,
      lots,
      lotSize,
      qty,
      entryPrice: price,
      ltp: price,
      iv: Number(orderInput.iv) || 14.5,
      marginBlocked: marginRequired,
      slPercent: orderInput.slPercent !== undefined && orderInput.slPercent !== null ? Number(orderInput.slPercent) : null,
      targetPercent: orderInput.targetPercent !== undefined && orderInput.targetPercent !== null ? Number(orderInput.targetPercent) : null,
      trailPercent: orderInput.trailPercent !== undefined && orderInput.trailPercent !== null ? Number(orderInput.trailPercent) : null,
      peakMtm: 0,
      strategyName: orderInput.strategyName || 'Manual Paper Trade',
      openedAt: now
    };

    const orders = this.readJson(files.orders, []);
    orders.unshift(orderRecord);
    this.writeJson(files.orders, orders.slice(0, 500));

    const positions = this.readJson(files.positions, []);
    positions.push(positionRecord);
    this.writeJson(files.positions, positions);

    return {
      order: orderRecord,
      position: { ...positionRecord, unrealizedPnl: 0 },
      status: this.getStatus(userId)
    };
  }

  placeBasketOrders(userId, legs, meta = {}) {
    if (!Array.isArray(legs) || legs.length === 0) {
      throw new Error('No legs provided to execute');
    }

    const lotSize = meta.lotSize || legs[0]?.lotSize || 75;
    const spotPrice = meta.spotPrice || legs[0]?.spotPrice || 24350;
    const totalMarginRequired = this.calculateBasketMargin(legs, lotSize, spotPrice);

    const status = this.getStatus(userId);
    if (totalMarginRequired > status.availableFund) {
      throw new Error(
        `Insufficient Paper Trade Funds for basket. Required: ₹${totalMarginRequired.toLocaleString('en-IN')}, Available: ₹${status.availableFund.toLocaleString('en-IN')}`
      );
    }

    const hasBuy = legs.some(l => l.action === 'BUY');
    const hasSell = legs.some(l => l.action === 'SELL');
    const hasHedge = hasBuy && hasSell;
    const marginScale = totalMarginRequired / Math.max(1, legs.reduce((s, l) => s + this.calculateOrderMargin({ ...l, lotSize, spotPrice }, hasHedge), 0));

    const placed = [];
    for (const leg of legs) {
      const rawLegMargin = this.calculateOrderMargin({ ...leg, lotSize, spotPrice }, hasHedge);
      const res = this.placeOrder(userId, {
        symbol: meta.symbol || leg.symbol || 'NIFTY',
        expiry: leg.expiry || meta.expiry || 'Current',
        strike: leg.strike,
        optionType: leg.optionType,
        action: leg.action,
        lots: leg.lots || 1,
        lotSize: meta.lotSize || leg.lotSize || 75,
        price: leg.price,
        iv: leg.iv,
        spotPrice,
        hasHedge,
        marginOverride: Math.round(rawLegMargin * marginScale),
        strategyName: meta.strategyName || 'Strategy Basket'
      });
      placed.push(res.position);
    }

    return {
      placedCount: placed.length,
      positions: placed,
      totalMarginBlocked: totalMarginRequired,
      status: this.getStatus(userId)
    };
  }

  updatePositionsLtp(userId, priceMap) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    let changed = false;

    positions.forEach(p => {
      const key = `${p.symbol}|${p.strike}|${p.optionType}`;
      if (priceMap[key] !== undefined && Number.isFinite(Number(priceMap[key]))) {
        p.ltp = parseFloat(Number(priceMap[key]).toFixed(2));
        changed = true;
      }
    });

    if (changed) {
      this.writeJson(files.positions, positions);
    }
    return this.getPositions(userId);
  }

  setPositionRiskConfig(userId, positionId, { slPercent = null, targetPercent = null, trailPercent = null } = {}) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    const pos = positions.find(p => p.id === positionId);
    if (!pos) throw new Error('Open paper position not found');

    const parseRule = (v) => {
      if (v === '' || v === null || v === undefined) return null;
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? parseFloat(n.toFixed(2)) : null;
    };

    pos.slPercent = parseRule(slPercent);
    pos.targetPercent = parseRule(targetPercent);
    pos.trailPercent = parseRule(trailPercent);
    if (pos.peakMtm === undefined) pos.peakMtm = 0;

    this.writeJson(files.positions, positions);
    return { position: pos, positions: this.getPositions(userId), status: this.getStatus(userId) };
  }

  checkAndAutoExit(userId) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    if (positions.length === 0) return [];

    let peakUpdated = false;
    const toExit = [];

    for (const pos of positions) {
      const hasRules = (pos.slPercent > 0) || (pos.targetPercent > 0) || (pos.trailPercent > 0);
      if (!hasRules) continue;

      const mult = pos.action === 'BUY' ? 1 : -1;
      const ltp = Number(pos.ltp ?? pos.entryPrice);
      const unrealizedPnl = (ltp - pos.entryPrice) * mult * pos.qty;
      const entryValue = Math.max(100, pos.entryPrice * pos.qty);

      if (unrealizedPnl > (Number(pos.peakMtm) || 0)) {
        pos.peakMtm = Math.round(unrealizedPnl);
        peakUpdated = true;
      }

      if (pos.slPercent > 0 && unrealizedPnl <= -(entryValue * (pos.slPercent / 100))) {
        toExit.push({ id: pos.id, ltp, reason: `Auto SL ${pos.slPercent}%` });
      } else if (pos.targetPercent > 0 && unrealizedPnl >= (entryValue * (pos.targetPercent / 100))) {
        toExit.push({ id: pos.id, ltp, reason: `Auto Target ${pos.targetPercent}%` });
      } else if (pos.trailPercent > 0 && pos.peakMtm > 0 && unrealizedPnl <= (pos.peakMtm - entryValue * (pos.trailPercent / 100))) {
        toExit.push({ id: pos.id, ltp, reason: `Trailing SL ${pos.trailPercent}%` });
      }
    }

    if (peakUpdated) {
      this.writeJson(files.positions, positions);
    }

    const autoExited = [];
    for (const item of toExit) {
      try {
        const res = this.squareOff(userId, item.id, item.ltp, item.reason);
        autoExited.push(res.closedTrade);
      } catch (e) { /* ignore if already closed */ }
    }
    return autoExited;
  }

  rollPosition(userId, positionId, { newStrike, newExpiry, newPrice, spotPrice } = {}) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    const pos = positions.find(p => p.id === positionId);
    if (!pos) throw new Error('Open paper position not found');

    const targetStrike = Number(newStrike) || pos.strike;
    const targetExpiry = newExpiry || pos.expiry || 'Current';
    const targetPrice = Math.max(0.05, Number(newPrice) || Number(pos.ltp) || Number(pos.entryPrice));

    const sqRes = this.squareOff(userId, positionId, null, `Rolled to ${targetStrike} ${targetExpiry}`);
    const newRes = this.placeOrder(userId, {
      symbol: pos.symbol,
      expiry: targetExpiry,
      strike: targetStrike,
      optionType: pos.optionType,
      action: pos.action,
      lots: pos.lots,
      lotSize: pos.lotSize,
      price: targetPrice,
      iv: pos.iv,
      spotPrice: Number(spotPrice) || targetStrike,
      slPercent: pos.slPercent,
      targetPercent: pos.targetPercent,
      trailPercent: pos.trailPercent,
      strategyName: `${pos.strategyName || 'Paper Trade'} (Rolled)`
    });

    return {
      closedTrade: sqRes.closedTrade,
      newPosition: newRes.position,
      rollPnl: sqRes.closedTrade.netPnl,
      status: newRes.status
    };
  }

  squareOff(userId, positionId, exitPriceOverride = null, reasonLabel = null) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    const idx = positions.findIndex(p => p.id === positionId);
    if (idx === -1) {
      throw new Error('Open paper position not found');
    }

    const pos = positions[idx];
    const exitPrice = exitPriceOverride !== null && Number.isFinite(Number(exitPriceOverride))
      ? parseFloat(Number(exitPriceOverride).toFixed(2))
      : Number(pos.ltp ?? pos.entryPrice);

    const mult = pos.action === 'BUY' ? 1 : -1;
    const realizedPnl = Math.round((exitPrice - pos.entryPrice) * mult * pos.qty);
    const chargesBreakdown = this.estimateCharges(pos.action, pos.optionType, pos.qty, pos.entryPrice, exitPrice);
    const charges = chargesBreakdown.totalCharges;
    const netPnl = realizedPnl - charges;

    const now = new Date();
    const iso = now.toISOString();
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(now.getTime() + istOffsetMs);
    const dateStr = istDate.toISOString().split('T')[0];
    const monthStr = dateStr.slice(0, 7);

    const strategyTag = reasonLabel
      ? `${pos.strategyName || 'Paper Trade'} (${reasonLabel})`
      : (pos.strategyName || 'Manual Paper Trade');

    const ledgerEntry = {
      id: 'TRD_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6).toUpperCase(),
      positionId: pos.id,
      mode: 'PAPER',
      symbol: pos.symbol,
      expiry: pos.expiry,
      strike: pos.strike,
      optionType: pos.optionType,
      action: pos.action,
      lots: pos.lots,
      lotSize: pos.lotSize,
      qty: pos.qty,
      entryPrice: pos.entryPrice,
      exitPrice,
      pnl: realizedPnl,
      charges,
      chargesBreakdown,
      netPnl,
      strategyName: strategyTag,
      openedAt: pos.openedAt,
      closedAt: iso,
      date: dateStr,
      month: monthStr
    };

    const orders = this.readJson(files.orders, []);
    orders.unshift({
      id: 'SQ_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6).toUpperCase(),
      mode: 'PAPER',
      symbol: pos.symbol,
      expiry: pos.expiry,
      strike: pos.strike,
      optionType: pos.optionType,
      action: pos.action === 'BUY' ? 'SELL' : 'BUY',
      lots: pos.lots,
      lotSize: pos.lotSize,
      qty: pos.qty,
      price: exitPrice,
      marginBlocked: 0,
      strategyName: `Square Off (${strategyTag})`,
      status: reasonLabel ? 'AUTO-EXPIRED (PAPER)' : 'SQUARED OFF (PAPER)',
      timestamp: iso
    });
    this.writeJson(files.orders, orders.slice(0, 500));

    positions.splice(idx, 1);
    this.writeJson(files.positions, positions);

    const ledger = this.readJson(files.ledger, []);
    ledger.unshift(ledgerEntry);
    this.writeJson(files.ledger, ledger);

    return {
      closedTrade: ledgerEntry,
      status: this.getStatus(userId)
    };
  }

  squareOffAll(userId) {
    const files = this.getUserFiles(userId);
    const positions = this.readJson(files.positions, []);
    const closedTrades = [];
    const ids = positions.map(p => p.id);
    for (const id of ids) {
      const res = this.squareOff(userId, id);
      closedTrades.push(res.closedTrade);
    }
    return {
      closedCount: closedTrades.length,
      closedTrades,
      status: this.getStatus(userId)
    };
  }

  // -------------------------------------------------------------
  // Statement & Ledger (Day-wise and Month-wise P&L)
  // -------------------------------------------------------------
  getLedger(userId, filter = {}) {
    const files = this.getUserFiles(userId);
    let trades = this.readJson(files.ledger, []);

    if (filter.from) {
      trades = trades.filter(t => t.date >= filter.from);
    }
    if (filter.to) {
      trades = trades.filter(t => t.date <= filter.to);
    }
    if (filter.month) {
      trades = trades.filter(t => t.month === filter.month);
    }

    const dailyMap = new Map();
    trades.forEach(t => {
      if (!dailyMap.has(t.date)) {
        dailyMap.set(t.date, {
          date: t.date,
          trades: 0,
          wins: 0,
          losses: 0,
          realizedPnl: 0,
          charges: 0,
          netPnl: 0
        });
      }
      const d = dailyMap.get(t.date);
      d.trades += 1;
      if (t.netPnl >= 0) d.wins += 1;
      else d.losses += 1;
      d.realizedPnl += t.pnl;
      d.charges += t.charges || 0;
      d.netPnl += t.netPnl;
    });

    const daily = Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date));

    const monthlyMap = new Map();
    trades.forEach(t => {
      if (!monthlyMap.has(t.month)) {
        monthlyMap.set(t.month, {
          month: t.month,
          trades: 0,
          wins: 0,
          losses: 0,
          realizedPnl: 0,
          charges: 0,
          netPnl: 0
        });
      }
      const m = monthlyMap.get(t.month);
      m.trades += 1;
      if (t.netPnl >= 0) m.wins += 1;
      else m.losses += 1;
      m.realizedPnl += t.pnl;
      m.charges += t.charges || 0;
      m.netPnl += t.netPnl;
    });

    const monthly = Array.from(monthlyMap.values())
      .map(m => ({
        ...m,
        winRate: m.trades > 0 ? Math.round((m.wins / m.trades) * 100) : 0
      }))
      .sort((a, b) => b.month.localeCompare(a.month));

    const totalPnl = trades.reduce((s, t) => s + t.netPnl, 0);
    const totalCharges = trades.reduce((s, t) => s + (Number(t.charges) || 0), 0);
    const totalWins = trades.filter(t => t.netPnl >= 0).length;

    return {
      summary: {
        totalTrades: trades.length,
        wins: totalWins,
        losses: trades.length - totalWins,
        winRate: trades.length > 0 ? Math.round((totalWins / trades.length) * 100) : 0,
        totalRealizedPnl: Math.round(totalPnl),
        totalCharges: Math.round(totalCharges)
      },
      daily,
      monthly,
      trades
    };
  }

  clearLedger(userId) {
    const files = this.getUserFiles(userId);
    const existing = this.readJson(files.ledger, []);
    this.writeJson(files.ledger, []);
    return {
      clearedCount: existing.length,
      status: this.getStatus(userId)
    };
  }

  // -------------------------------------------------------------
  // Saved Strategy Baskets
  // -------------------------------------------------------------
  getBaskets(userId) {
    const files = this.getUserFiles(userId);
    return this.readJson(files.baskets, []);
  }

  saveBasket(userId, name, underlying, legs) {
    if (!name || !name.trim()) {
      throw new Error('Basket name is required');
    }
    if (!Array.isArray(legs) || legs.length === 0) {
      throw new Error('Cannot save an empty basket');
    }

    const files = this.getUserFiles(userId);
    const baskets = this.getBaskets(userId);
    const basket = {
      id: 'BSK_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5).toUpperCase(),
      name: name.trim(),
      underlying: (underlying || 'NIFTY').toUpperCase(),
      legs: legs.map(l => ({
        action: l.action,
        optionType: l.optionType,
        strike: l.strike,
        expiry: l.expiry,
        lots: l.lots || 1,
        price: l.price,
        iv: l.iv || 14.5,
        daysToExpiry: l.daysToExpiry || 7
      })),
      createdAt: new Date().toISOString()
    };

    baskets.unshift(basket);
    this.writeJson(files.baskets, baskets);
    return basket;
  }

  deleteBasket(userId, id) {
    const files = this.getUserFiles(userId);
    const baskets = this.getBaskets(userId);
    const filtered = baskets.filter(b => b.id !== id);
    this.writeJson(files.baskets, filtered);
    return { deleted: baskets.length !== filtered.length, baskets: filtered };
  }

  // -------------------------------------------------------------
  // Pre-Execution Consequence & Impact Simulator (Dry-Run Only)
  // -------------------------------------------------------------
  simulateExecutionConsequences(userId, payload = {}) {
    const {
      actionType = 'basket_trade',
      symbol = 'NIFTY',
      spotPrice = 24350,
      lotSize = 75,
      legs = [],
      positionId = null,
      rollTarget = null,
      riskConfig = null,
      squareOffAll = false,
      defaultSlPercent = null,
      defaultTargetPercent = null
    } = payload;

    const sym = String(symbol || 'NIFTY').toUpperCase();
    const spot = Number(spotPrice) || 24350;
    const lot = Math.max(1, parseInt(lotSize, 10) || 75);
    const status = this.getStatus(userId);
    const allPositions = this.getPositions(userId);

    const computeDte = (expStr) => {
      const ms = this.parseExpiryCutoffMs(expStr);
      if (!ms) return 7;
      return Math.max(1, Math.ceil((ms - Date.now()) / (1000 * 60 * 60 * 24)));
    };

    const toEvalLeg = (p) => ({
      action: p.action,
      optionType: p.optionType,
      strike: Number(p.strike),
      lots: Number(p.lots) || 1,
      price: Number(p.ltp ?? p.entryPrice ?? p.price) || 0,
      iv: Number(p.iv) || 14.5,
      daysToExpiry: Number(p.daysToExpiry) || computeDte(p.expiry)
    });

    const symbolPositions = allPositions.filter(p => String(p.symbol || '').toUpperCase() === sym);
    const beforeLegs = symbolPositions.map(toEvalLeg);
    const beforeEval = beforeLegs.length > 0
      ? GreeksEngine.evaluateStrategy(beforeLegs, spot, lot, 0, 0)
      : { maxProfit: 0, maxLoss: 0, pop: 0, riskRewardRatio: '--', breakevens: [], netDelta: 0, netGamma: 0, netTheta: 0, netVega: 0, netPremium: 0 };

    let survivingPositions = [...symbolPositions];
    let addedLegs = [];
    let closedPositions = [];
    let realizedPnlOnClose = 0;
    let estimatedMarginRequired = 0;
    let marginReleased = 0;
    let totalCharges = 0;
    let chargeBreakdown = { brokerage: 0, stt: 0, txnCharges: 0, sebiCharges: 0, stampDuty: 0, gst: 0, totalCharges: 0 };
    let netCashflow = 0;

    const addCharges = (c) => {
      chargeBreakdown.brokerage += c.brokerage || 0;
      chargeBreakdown.stt += c.stt || 0;
      chargeBreakdown.txnCharges += c.txnCharges || 0;
      chargeBreakdown.sebiCharges += c.sebiCharges || 0;
      chargeBreakdown.stampDuty += c.stampDuty || 0;
      chargeBreakdown.gst += c.gst || 0;
      chargeBreakdown.totalCharges += c.totalCharges || 0;
      totalCharges += c.totalCharges || 0;
    };

    if (actionType === 'square_off') {
      const targets = squareOffAll
        ? allPositions
        : allPositions.filter(p => p.id === positionId);
      closedPositions = targets;
      survivingPositions = symbolPositions.filter(p => !targets.some(t => t.id === p.id));
      for (const p of targets) {
        const mult = p.action === 'BUY' ? 1 : -1;
        const exitPx = Number(p.ltp ?? p.entryPrice) || 0;
        const grossPnl = (exitPx - Number(p.entryPrice)) * mult * p.qty;
        const ch = this.estimateCharges(p.action, p.optionType, p.qty, p.entryPrice, exitPx);
        addCharges(ch);
        realizedPnlOnClose += Math.round(grossPnl - ch.totalCharges);
        marginReleased += Number(p.marginBlocked) || 0;
        netCashflow += Math.round(grossPnl - ch.totalCharges);
      }
    } else if (actionType === 'roll_position') {
      const targetPos = allPositions.find(p => p.id === positionId);
      if (targetPos) {
        closedPositions = [targetPos];
        survivingPositions = symbolPositions.filter(p => p.id !== targetPos.id);
        const mult = targetPos.action === 'BUY' ? 1 : -1;
        const exitPx = Number(targetPos.ltp ?? targetPos.entryPrice) || 0;
        const grossPnl = (exitPx - Number(targetPos.entryPrice)) * mult * targetPos.qty;
        const closeCh = this.estimateCharges(targetPos.action, targetPos.optionType, targetPos.qty, targetPos.entryPrice, exitPx);
        addCharges(closeCh);
        realizedPnlOnClose = Math.round(grossPnl - closeCh.totalCharges);
        marginReleased = Number(targetPos.marginBlocked) || 0;

        const newPrice = Number(rollTarget?.price) || exitPx;
        const newLeg = {
          action: targetPos.action,
          optionType: targetPos.optionType,
          strike: Number(rollTarget?.strike ?? targetPos.strike),
          expiry: rollTarget?.expiry || targetPos.expiry,
          lots: Number(targetPos.lots) || 1,
          price: newPrice,
          iv: Number(rollTarget?.iv ?? targetPos.iv) || 14.5,
          daysToExpiry: computeDte(rollTarget?.expiry || targetPos.expiry)
        };
        addedLegs = [newLeg];
        const openCh = this.estimateCharges(newLeg.action, newLeg.optionType, targetPos.qty, newPrice, null);
        addCharges(openCh);
        estimatedMarginRequired = this.calculateOrderMargin({ ...newLeg, lotSize: lot, spotPrice: spot }, false);
        netCashflow = Math.round((newLeg.action === 'BUY' ? -1 : 1) * newPrice * targetPos.qty + realizedPnlOnClose - openCh.totalCharges);
      }
    } else if (actionType === 'set_position_risk') {
      // Risk rule updates do not change margin or legs; compute exact rupee triggers
      survivingPositions = [...symbolPositions];
    } else {
      // basket_trade or portfolio_repair
      addedLegs = (Array.isArray(legs) ? legs : []).map(l => ({
        action: String(l.action || 'BUY').toUpperCase(),
        optionType: String(l.optionType || 'CE').toUpperCase(),
        strike: Number(l.strike),
        expiry: l.expiry || '',
        lots: Math.max(1, parseInt(l.lots, 10) || 1),
        price: Number(l.price) || 0,
        iv: Number(l.iv) || 14.5,
        daysToExpiry: Number(l.daysToExpiry) || computeDte(l.expiry)
      }));

      for (const l of addedLegs) {
        const qty = l.lots * lot;
        addCharges(this.estimateCharges(l.action, l.optionType, qty, l.price, null));
        netCashflow += (l.action === 'BUY' ? -1 : 1) * l.price * qty;
      }
      estimatedMarginRequired = addedLegs.length > 0
        ? this.calculateBasketMargin(addedLegs, lot, spot)
        : 0;
    }

    const afterLegs = [
      ...survivingPositions.map(toEvalLeg),
      ...addedLegs
    ];

    const afterEval = afterLegs.length > 0
      ? GreeksEngine.evaluateStrategy(afterLegs, spot, lot, 0, 0)
      : { maxProfit: 0, maxLoss: 0, pop: 0, riskRewardRatio: '--', breakevens: [], netDelta: 0, netGamma: 0, netTheta: 0, netVega: 0, netPremium: 0 };

    const marginDelta = Math.round(estimatedMarginRequired - marginReleased);
    const postTradeUsedMargin = Math.max(0, Math.round(status.usedMargin + marginDelta));
    const postTradeAvailableFund = Math.round(status.totalFund + realizedPnlOnClose - postTradeUsedMargin);
    const capitalUtilizationPct = status.totalFund > 0
      ? parseFloat(((postTradeUsedMargin / status.totalFund) * 100).toFixed(1))
      : 0;
    const marginSufficient = marginDelta <= 0 || postTradeAvailableFund >= 0;

    // Stress scenarios on AFTER portfolio (P&L change relative to current spot & IV)
    const calcPortfolioValueAt = (testSpot, daysPassed = 0, ivBump = 0) => {
      return afterLegs.reduce((sum, l) => {
        const qty = (l.lots || 1) * lot;
        const mult = l.action === 'BUY' ? 1 : -1;
        const remDays = Math.max(0, (l.daysToExpiry || 7) - daysPassed);
        const sigma = Math.max(0.05, ((l.iv || 14.5) + ivBump) / 100);
        const px = remDays === 0
          ? (l.optionType === 'CE' ? Math.max(0, testSpot - l.strike) : Math.max(0, l.strike - testSpot))
          : GreeksEngine.blackScholesPrice(testSpot, l.strike, remDays / 365, GreeksEngine.RISK_FREE_RATE, sigma, l.optionType);
        return sum + (px - l.price) * mult * qty;
      }, 0);
    };

    const stressScenarios = afterLegs.length > 0 ? [
      { label: 'Spot -3%', spot: Math.round(spot * 0.97), pnl: Math.round(calcPortfolioValueAt(spot * 0.97, 0, 0)) },
      { label: 'Spot -1.5%', spot: Math.round(spot * 0.985), pnl: Math.round(calcPortfolioValueAt(spot * 0.985, 0, 0)) },
      { label: 'Current Spot', spot: Math.round(spot), pnl: Math.round(calcPortfolioValueAt(spot, 0, 0)) },
      { label: 'Spot +1.5%', spot: Math.round(spot * 1.015), pnl: Math.round(calcPortfolioValueAt(spot * 1.015, 0, 0)) },
      { label: 'Spot +3%', spot: Math.round(spot * 1.03), pnl: Math.round(calcPortfolioValueAt(spot * 1.03, 0, 0)) },
      { label: 'IV Spike +5%', spot: Math.round(spot), pnl: Math.round(calcPortfolioValueAt(spot, 0, 5)) }
    ] : [];

    // Consequences & Risk Warnings
    const warnings = [];
    if (!marginSufficient) {
      warnings.push({
        severity: 'HIGH',
        code: 'INSUFFICIENT_MARGIN',
        message: `Insufficient margin: requires ₹${marginDelta.toLocaleString('en-IN')}, available ₹${status.availableFund.toLocaleString('en-IN')}.`
      });
    }
    const shortCeQty = afterLegs.filter(l => l.action === 'SELL' && l.optionType === 'CE').reduce((s, l) => s + l.lots, 0);
    const buyCeQty = afterLegs.filter(l => l.action === 'BUY' && l.optionType === 'CE').reduce((s, l) => s + l.lots, 0);
    const shortPeQty = afterLegs.filter(l => l.action === 'SELL' && l.optionType === 'PE').reduce((s, l) => s + l.lots, 0);
    const buyPeQty = afterLegs.filter(l => l.action === 'BUY' && l.optionType === 'PE').reduce((s, l) => s + l.lots, 0);
    if (shortCeQty > buyCeQty || shortPeQty > buyPeQty) {
      warnings.push({
        severity: 'HIGH',
        code: 'NAKED_SHORT',
        message: 'Naked short option exposure detected in post-trade portfolio — uncapped tail risk if spot moves sharply.'
      });
    }
    const nearExpiryShort = afterLegs.find(l => l.action === 'SELL' && (l.daysToExpiry || 7) <= 2 && Math.abs(spot - l.strike) / spot <= 0.015);
    if (nearExpiryShort) {
      warnings.push({
        severity: 'MEDIUM',
        code: 'GAMMA_PIN_RISK',
        message: `High Gamma/Pin risk: short ${nearExpiryShort.strike} ${nearExpiryShort.optionType} is within 1.5% of spot with ≤2 DTE.`
      });
    }
    if (capitalUtilizationPct > 40) {
      warnings.push({
        severity: 'MEDIUM',
        code: 'HIGH_UTILIZATION',
        message: `Post-trade margin utilization reaches ${capitalUtilizationPct}% of total virtual capital.`
      });
    }
    if ((actionType === 'basket_trade' || actionType === 'roll_position') && !defaultSlPercent && !riskConfig?.slPercent) {
      warnings.push({
        severity: 'INFO',
        code: 'NO_SL_ATTACHED',
        message: 'No automatic Stop-Loss attached. Consider enabling recommended SL (30%) / Target (50%) rules.'
      });
    }

    return {
      actionType,
      symbol: sym,
      spotPrice: spot,
      lotSize: lot,
      legsAdded: addedLegs,
      positionsClosed: closedPositions.map(p => ({
        id: p.id,
        symbol: p.symbol,
        strike: p.strike,
        optionType: p.optionType,
        action: p.action,
        lots: p.lots,
        entryPrice: p.entryPrice,
        ltp: p.ltp
      })),
      riskConfigApplied: riskConfig || (defaultSlPercent || defaultTargetPercent ? { slPercent: defaultSlPercent, targetPercent: defaultTargetPercent } : null),
      capital: {
        currentAvailableFund: status.availableFund,
        currentUsedMargin: status.usedMargin,
        estimatedMarginRequired,
        marginReleased,
        marginDelta,
        postTradeUsedMargin,
        postTradeAvailableFund,
        capitalUtilizationPct,
        marginSufficient,
        realizedPnlOnClose,
        netCashflow: Math.round(netCashflow),
        charges: chargeBreakdown
      },
      before: {
        netDelta: beforeEval.netDelta,
        netGamma: beforeEval.netGamma,
        netTheta: beforeEval.netTheta,
        netVega: beforeEval.netVega,
        maxProfit: beforeEval.maxProfit,
        maxLoss: beforeEval.maxLoss,
        pop: beforeEval.pop,
        riskRewardRatio: beforeEval.riskRewardRatio,
        breakevens: beforeEval.breakevens
      },
      after: {
        netDelta: afterEval.netDelta,
        netGamma: afterEval.netGamma,
        netTheta: afterEval.netTheta,
        netVega: afterEval.netVega,
        maxProfit: afterEval.maxProfit,
        maxLoss: afterEval.maxLoss,
        pop: afterEval.pop,
        riskRewardRatio: afterEval.riskRewardRatio,
        breakevens: afterEval.breakevens
      },
      stressScenarios,
      warnings
    };
  }

  // -------------------------------------------------------------
  // Post-Trade Journal & Mistake Pattern Analytics
  // -------------------------------------------------------------
  getJournalInsights(userId) {
    const ledger = this.getLedger(userId);
    const trades = ledger.trades || [];
    if (trades.length === 0) {
      return {
        totalTrades: 0,
        summary: ledger.summary,
        byStrategy: [],
        byAction: [],
        bySymbol: [],
        mistakePatterns: [],
        coachNote: 'No closed paper trades yet. Execute and close paper trades to unlock behavioral analytics.'
      };
    }

    const groupBy = (arr, keyFn) => {
      const map = new Map();
      arr.forEach(t => {
        const key = keyFn(t);
        if (!map.has(key)) map.set(key, { key, trades: 0, wins: 0, losses: 0, netPnl: 0, grossWin: 0, grossLoss: 0 });
        const g = map.get(key);
        g.trades += 1;
        const pnl = Number(t.netPnl ?? t.pnl) || 0;
        g.netPnl += pnl;
        if (pnl >= 0) { g.wins += 1; g.grossWin += pnl; }
        else { g.losses += 1; g.grossLoss += Math.abs(pnl); }
      });
      return Array.from(map.values()).map(g => ({
        ...g,
        netPnl: Math.round(g.netPnl),
        winRate: g.trades > 0 ? Math.round((g.wins / g.trades) * 100) : 0,
        expectancy: g.trades > 0 ? Math.round(g.netPnl / g.trades) : 0
      })).sort((a, b) => b.trades - a.trades);
    };

    const byStrategy = groupBy(trades, t => t.strategyName || 'Manual Trade');
    const byAction = groupBy(trades, t => t.action || 'BUY');
    const bySymbol = groupBy(trades, t => t.symbol || 'NIFTY');

    const wins = trades.filter(t => (t.netPnl ?? t.pnl) >= 0);
    const losses = trades.filter(t => (t.netPnl ?? t.pnl) < 0);
    const avgWin = wins.length > 0 ? Math.round(wins.reduce((s, t) => s + (t.netPnl ?? t.pnl), 0) / wins.length) : 0;
    const avgLoss = losses.length > 0 ? Math.round(Math.abs(losses.reduce((s, t) => s + (t.netPnl ?? t.pnl), 0)) / losses.length) : 0;
    const grossProfit = wins.reduce((s, t) => s + (t.netPnl ?? t.pnl), 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.netPnl ?? t.pnl), 0));
    const profitFactor = grossLoss > 0 ? parseFloat((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99 : 0);

    const mistakePatterns = [];
    if (avgLoss > avgWin * 1.4 && losses.length >= 2) {
      mistakePatterns.push(`Average loss (₹${avgLoss.toLocaleString('en-IN')}) is significantly larger than average win (₹${avgWin.toLocaleString('en-IN')}) — tighten Stop-Loss rules.`);
    }
    const buyStats = byAction.find(a => a.key === 'BUY');
    const sellStats = byAction.find(a => a.key === 'SELL');
    if (buyStats && buyStats.trades >= 3 && buyStats.winRate < 40) {
      mistakePatterns.push(`Option buying win rate is ${buyStats.winRate}% (${buyStats.trades} trades, Net ₹${buyStats.netPnl.toLocaleString('en-IN')}) — consider defined-risk spreads instead of naked buying.`);
    }
    if (sellStats && sellStats.trades >= 3 && sellStats.winRate >= 65) {
      mistakePatterns.push(`Strongest edge on option selling/credit trades: ${sellStats.winRate}% win rate across ${sellStats.trades} trades.`);
    }
    const autoSlExits = trades.filter(t => String(t.exitReason || '').includes('SL')).length;
    if (losses.length >= 3 && autoSlExits === 0) {
      mistakePatterns.push('Zero automatic SL exits recorded — consider attaching SL/Target rules at entry.');
    }

    return {
      totalTrades: trades.length,
      summary: ledger.summary,
      avgWin,
      avgLoss,
      profitFactor,
      byStrategy: byStrategy.slice(0, 6),
      byAction,
      bySymbol: bySymbol.slice(0, 6),
      mistakePatterns
    };
  }
}

module.exports = new PaperTradeService();
