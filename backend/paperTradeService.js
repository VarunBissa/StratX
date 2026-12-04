const fs = require('fs');
const path = require('path');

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
}

module.exports = new PaperTradeService();
