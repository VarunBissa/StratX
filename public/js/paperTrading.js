/**
 * Paper Trading Manager (Strictly Virtual Paper Capital Only)
 * Manages virtual funds, paper order execution, live P&L tracking,
 * and square-off actions. Zero real-money functionality.
 */

class PaperTradingManager {
  constructor(app) {
    this.app = app;
    this.status = {
      initialFund: 1000000,
      totalFund: 1000000,
      usedMargin: 0,
      availableFund: 1000000,
      realizedPnl: 0,
      unrealizedPnl: 0
    };
    this.positions = [];
    this.positionChart = typeof PositionChartManager !== 'undefined' ? new PositionChartManager(app) : null;
    this.initEvents();
    this.refreshAll();
  }

  initEvents() {
    const btnExecBasket = document.getElementById('btnExecutePaperBasket');
    const btnAnalyzePos = document.getElementById('btnAnalyzePaperPositions');
    const btnSquareOffAll = document.getElementById('btnSquareOffAll');
    const btnApplyFund = document.getElementById('btnApplyPaperFund');
    const btnResetPaper = document.getElementById('btnResetPaperAccount');
    const fundDisplay = document.getElementById('fundDisplay');

    if (btnExecBasket) {
      btnExecBasket.addEventListener('click', () => this.executeCurrentBasket(true));
    }

    if (btnAnalyzePos) {
      btnAnalyzePos.addEventListener('click', () => this.analyzePositionsPayoff());
    }

    if (btnSquareOffAll) {
      btnSquareOffAll.addEventListener('click', () => this.squareOffAll());
    }

    if (fundDisplay) {
      fundDisplay.addEventListener('click', () => {
        const modal = document.getElementById('settingsModal');
        if (modal) modal.classList.add('active');
      });
    }

    if (btnApplyFund) {
      btnApplyFund.addEventListener('click', async () => {
        const input = document.getElementById('cfgPaperFund');
        const amount = Number(input ? input.value : 0);
        await this.updateFundConfig(amount, false);
      });
    }

    if (btnResetPaper) {
      btnResetPaper.addEventListener('click', async () => {
        const input = document.getElementById('cfgPaperFund');
        const amount = Number(input && input.value ? input.value : this.status.initialFund || 1000000);
        await this.updateFundConfig(amount, true);
      });
    }
  }

  async refreshAll() {
    try {
      const res = await StratXAuth.authFetch('/api/paper/positions');
      const data = await res.json();
      if (data.status) this.status = data.status;
      if (Array.isArray(data.positions)) this.positions = data.positions;
      if (Array.isArray(data.autoSettled) && data.autoSettled.length > 0) {
        this.app.showToast(
          `[Paper] ${data.autoSettled.length} expired position(s) auto-squared off & moved to Ledger`,
          'info'
        );
      }
      this.renderHeaderFunds();
      this.renderPositions();
    } catch (err) {
      console.warn('Failed to refresh paper trading status:', err);
    }
  }

  renderHeaderFunds() {
    const fundAmountEl = document.getElementById('fundAmount');
    const cfgPaperFund = document.getElementById('cfgPaperFund');

    if (fundAmountEl) {
      fundAmountEl.textContent = `₹${this.status.availableFund.toLocaleString('en-IN')}`;
      fundAmountEl.className = 'fund-amount ' + (this.status.availableFund >= 0 ? 'text-success' : 'text-danger');
    }
    if (cfgPaperFund && document.activeElement !== cfgPaperFund) {
      cfgPaperFund.value = this.status.initialFund;
    }
  }

  renderPositions() {
    const tbody = document.getElementById('paperPositionsBody');
    const countEl = document.getElementById('paperPosCount');
    const unrlEl = document.getElementById('paperUnrealizedPnl');
    const marginEl = document.getElementById('paperUsedMargin');
    const btnSqAll = document.getElementById('btnSquareOffAll');
    const btnAnalyzePos = document.getElementById('btnAnalyzePaperPositions');

    if (countEl) countEl.textContent = this.positions.length;

    const totalUnrl = this.positions.reduce((s, p) => s + (p.unrealizedPnl || 0), 0);
    if (unrlEl) {
      unrlEl.textContent = `${totalUnrl >= 0 ? '+' : ''}₹${totalUnrl.toLocaleString('en-IN')}`;
      unrlEl.className = totalUnrl >= 0 ? 'text-success' : 'text-danger';
    }
    if (marginEl) {
      marginEl.textContent = `₹${this.status.usedMargin.toLocaleString('en-IN')}`;
    }
    if (btnSqAll) {
      btnSqAll.style.display = this.positions.length > 0 ? 'inline-block' : 'none';
    }
    if (btnAnalyzePos) {
      btnAnalyzePos.style.display = this.positions.length > 0 ? 'inline-block' : 'none';
    }

    if (!tbody) return;

    if (this.positions.length === 0) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="11">No open paper positions. Click "Execute Paper Trade" on a basket or trade from the Option Chain.</td></tr>';
      return;
    }

    tbody.innerHTML = this.positions.map(pos => {
      const pnlClass = pos.unrealizedPnl >= 0 ? 'text-success' : 'text-danger';
      const actionClass = pos.action === 'BUY' ? 'badge-buy' : 'badge-sell';
      const hasRisk = (pos.slPercent > 0) || (pos.targetPercent > 0) || (pos.trailPercent > 0);
      const riskTip = hasRisk
        ? `Active: ${pos.slPercent ? `SL ${pos.slPercent}%` : ''} ${pos.targetPercent ? `Tgt ${pos.targetPercent}%` : ''} ${pos.trailPercent ? `Trl ${pos.trailPercent}%` : ''}`.trim()
        : 'Set Target, SL & Trailing SL on Option Chart';
      return `
        <tr>
          <td><span class="paper-pill">PAPER</span></td>
          <td><strong>${pos.symbol}</strong></td>
          <td>${pos.expiry || 'Current'}</td>
          <td>₹${Number(pos.strike).toLocaleString('en-IN')}</td>
          <td><strong>${pos.optionType}</strong></td>
          <td><span class="${actionClass}">${pos.action}</span></td>
          <td>${pos.lots} (${pos.qty})</td>
          <td>₹${pos.entryPrice}</td>
          <td>₹${pos.ltp}</td>
          <td class="${pnlClass}"><strong>${pos.unrealizedPnl >= 0 ? '+' : ''}₹${pos.unrealizedPnl.toLocaleString('en-IN')}</strong></td>
          <td>
            <div style="display:flex; gap:4px;">
              <button class="btn-sm ${hasRisk ? 'btn-primary' : 'btn-secondary-outline'}" onclick="window.app.paperTrading.openChartModal('${pos.id}')" title="${riskTip}">${hasRisk ? 'Chart ✓' : 'Chart'}</button>
              <button class="btn-sm btn-secondary-outline" onclick="window.app.paperTrading.openRollModal('${pos.id}')">Roll</button>
              <button class="btn-sm btn-danger-outline" onclick="window.app.paperTrading.squareOff('${pos.id}')">Square Off</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  async updateFundConfig(amount, resetAll = false) {
    if (!amount || amount < 1000) {
      this.app.showToast('Paper trade fund must be at least ₹1,000', 'error');
      return;
    }
    try {
      const res = await StratXAuth.authFetch('/api/paper/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fund: amount, resetAll })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update paper funds');

      this.status = data.status;
      if (resetAll) this.positions = [];
      this.renderHeaderFunds();
      this.renderPositions();
      this.app.showToast(
        resetAll
          ? `[Paper] Account reset to ₹${Number(amount).toLocaleString('en-IN')}`
          : `[Paper] Fund updated to ₹${Number(amount).toLocaleString('en-IN')}`,
        'success'
      );
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }

  async placeSingleOrder(order) {
    try {
      const res = await StratXAuth.authFetch('/api/paper/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: order.symbol || this.app.currentUnderlying,
          expiry: order.expiry || this.app.currentExpiry,
          strike: order.strike,
          optionType: order.optionType,
          action: order.action,
          lots: order.lots || 1,
          lotSize: order.lotSize || this.app.lotSize,
          price: order.price,
          iv: order.iv || 14.5,
          spotPrice: this.app.spotPrice,
          strategyName: order.strategyName || 'Option Chain Paper Trade'
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Paper order rejected');

      this.status = data.status;
      this.positions.push(data.position);
      this.renderHeaderFunds();
      this.renderPositions();
      this.app.showToast(
        `[Paper] ${order.action} ${order.lots || 1} lot ${order.symbol || this.app.currentUnderlying} ${order.strike} ${order.optionType} @ ₹${order.price}`,
        'success'
      );
      return true;
    } catch (err) {
      this.app.showToast(err.message, 'error');
      return false;
    }
  }

  async executeCurrentBasket(skipPreview = false) {
    const activeLegs = (this.app.legs || []).filter(l => l.enabled !== false);
    if (activeLegs.length === 0) {
      this.app.showToast('Enable or add at least one strategy leg before executing a paper trade', 'error');
      return false;
    }

    const skipSetting = Boolean(this.app.getRiskThresholds?.().skipManualConsequencePreview);
    if (!skipPreview && !skipSetting && typeof this.app.showConsequencePreview === 'function') {
      return new Promise((resolve) => {
        this.app.showConsequencePreview({
          actionType: 'basket_trade',
          symbol: this.app.currentUnderlying,
          spotPrice: this.app.spotPrice,
          lotSize: this.app.lotSize,
          legs: activeLegs
        }, async () => {
          const ok = await this._commitBasketExecution(activeLegs);
          resolve(ok);
        }, `Consequences: Execute ${this.app.currentUnderlying} Basket (${activeLegs.length}L)`);
      });
    }

    return await this._commitBasketExecution(activeLegs);
  }

  async _commitBasketExecution(activeLegs) {
    try {
      const res = await StratXAuth.authFetch('/api/paper/order/basket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          legs: activeLegs,
          meta: {
            symbol: this.app.currentUnderlying,
            expiry: this.app.currentExpiry,
            lotSize: this.app.lotSize,
            spotPrice: this.app.spotPrice,
            strategyName: `${this.app.currentUnderlying} Basket (${activeLegs.length}L)`
          }
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Basket paper execution failed');

      this.status = data.status;
      await this.refreshAll();
      this.app.showToast(
        `[Paper] Executed ${data.placedCount} legs | Margin blocked: ₹${data.totalMarginBlocked.toLocaleString('en-IN')}`,
        'success'
      );
      return true;
    } catch (err) {
      this.app.showToast(err.message, 'error');
      return false;
    }
  }

  computeDteFromExpiry(expiryStr) {
    if (!expiryStr) return this.app.chainData?.daysToExpiry || 7;
    const m = /^(\d{2})-([A-Z]{3})-(\d{4})$/i.exec(expiryStr.trim());
    if (!m) return this.app.chainData?.daysToExpiry || 7;
    const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
    const month = months[m[2].toUpperCase()];
    if (month === undefined) return 7;
    const expMs = Date.UTC(parseInt(m[3], 10), month, parseInt(m[1], 10), 10, 0, 0);
    return Math.max(1, Math.ceil((expMs - Date.now()) / (1000 * 60 * 60 * 24)));
  }

  async analyzePositionsPayoff() {
    if (!this.positions || this.positions.length === 0) {
      this.app.showToast('No open paper positions to analyze', 'info');
      return;
    }

    const primarySym = (this.positions[0].symbol || this.app.currentUnderlying || 'NIFTY').toUpperCase();
    const matchingPositions = this.positions.filter(p => String(p.symbol || '').toUpperCase() === primarySym);
    const primaryExpiry = matchingPositions[0]?.expiry || '';
    const primaryLotSize = matchingPositions[0]?.lotSize ? Number(matchingPositions[0].lotSize) : null;
    const sel = document.getElementById('underlyingSelect');
    const needsContextSync =
      primarySym !== this.app.currentUnderlying ||
      (sel && sel.value !== primarySym) ||
      (primaryExpiry && primaryExpiry !== this.app.currentExpiry);

    if (needsContextSync) {
      if (typeof this.app.setAnalyzerContext === 'function') {
        await this.app.setAnalyzerContext(primarySym, {
          expiry: primaryExpiry || this.app.currentExpiry,
          lotSize: primaryLotSize,
          reloadChain: true,
          reconnectStream: true,
          skipRecalculate: true
        });
      } else {
        this.app.currentUnderlying = primarySym;
        if (primaryExpiry) this.app.currentExpiry = primaryExpiry;
        await this.app.loadOptionChain({ skipRecalculate: true });
      }
    }

    this.app.legs = matchingPositions.map((pos, idx) => ({
      id: 'pos_leg_' + Date.now() + '_' + idx,
      action: pos.action,
      optionType: pos.optionType,
      strike: Number(pos.strike),
      expiry: pos.expiry || this.app.currentExpiry,
      lots: Number(pos.lots) || 1,
      price: Number(pos.entryPrice) || 0,
      iv: Number(pos.iv) || 14.5,
      daysToExpiry: this.computeDteFromExpiry(pos.expiry),
      manualPrice: true,
      enabled: true
    }));

    this.app.switchTab?.('tab-strategy');
    this.app.recalculateStrategy();
    document.querySelector('.chart-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.app.showToast(
      `Loaded ${matchingPositions.length} open ${primarySym} paper position(s) into Payoff Analyzer`,
      'success'
    );
  }

  async squareOff(positionId) {
    try {
      const res = await StratXAuth.authFetch('/api/paper/squareoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ positionId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Square off failed');

      const pnl = data.closedTrade?.pnl || 0;
      this.app.showToast(
        `[Paper] Squared off ${data.closedTrade.symbol} ${data.closedTrade.strike} ${data.closedTrade.optionType} | P&L: ${pnl >= 0 ? '+' : ''}₹${pnl.toLocaleString('en-IN')}`,
        pnl >= 0 ? 'success' : 'info'
      );
      await this.refreshAll();
      return data;
    } catch (err) {
      this.app.showToast(err.message, 'error');
      return null;
    }
  }

  async squareOffAll() {
    try {
      const res = await StratXAuth.authFetch('/api/paper/squareoff-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Square off all failed');

      this.app.showToast(`[Paper] Squared off ${data.closedCount} position(s). Check Ledger for P&L.`, 'info');
      await this.refreshAll();
      return data;
    } catch (err) {
      this.app.showToast(err.message, 'error');
      return null;
    }
  }

  applyServerPositions(data) {
    if (!data) return;
    if (Array.isArray(data.autoExited) && data.autoExited.length > 0) {
      data.autoExited.forEach(t => {
        this.app.showToast(`[Auto-Exit] ${t.symbol} ${t.strike} ${t.optionType}: ${t.strategyName} | Net P&L: ${t.netPnl >= 0 ? '+' : ''}₹${t.netPnl.toLocaleString('en-IN')}`, t.netPnl >= 0 ? 'success' : 'info');
      });
    }
    if (Array.isArray(data.positions)) {
      this.positions = data.positions;
      if (data.status) this.status = data.status;
      this.renderHeaderFunds();
      this.renderPositions();
    }
  }

  // Sync live/simulated option chain LTPs into open paper positions (skipped when SSE stream is active)
  async syncLtpFromChain(chainData) {
    if (!chainData || !Array.isArray(chainData.chain) || this.positions.length === 0) return;
    if (this.app?.eventSource && this.app.eventSource.readyState === 1) return;
    const now = Date.now();
    if (this._ltpSyncInFlight || (this._lastLtpSyncAt && now - this._lastLtpSyncAt < 3000)) return;
    this._ltpSyncInFlight = true;
    this._lastLtpSyncAt = now;

    const priceMap = {};
    chainData.chain.forEach(row => {
      priceMap[`${chainData.symbol}|${row.strike}|CE`] = row.ce.ltp;
      priceMap[`${chainData.symbol}|${row.strike}|PE`] = row.pe.ltp;
    });

    try {
      const res = await StratXAuth.authFetch('/api/paper/positions/ltp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          priceMap,
          symbol: chainData.symbol,
          spotPrice: chainData.spotPrice
        })
      });
      const data = await res.json();
      this.applyServerPositions(data);
    } catch (err) {
      // silent
    } finally {
      this._ltpSyncInFlight = false;
    }
  }

  async saveRiskRules(positionId) {
    const slPercent = document.getElementById(`sl_${positionId}`)?.value || null;
    const targetPercent = document.getElementById(`tgt_${positionId}`)?.value || null;
    const trailPercent = document.getElementById(`trl_${positionId}`)?.value || null;
    try {
      const res = await StratXAuth.authFetch(`/api/paper/positions/${encodeURIComponent(positionId)}/risk-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slPercent, targetPercent, trailPercent })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save risk rules');
      if (Array.isArray(data.positions)) this.positions = data.positions;
      this.renderPositions();
      this.app.showToast('[Paper] Auto SL/Target/Trail rules updated', 'success');
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }

  openChartModal(positionId) {
    const pos = this.positions.find(p => p.id === positionId);
    if (pos && this.positionChart) this.positionChart.open(pos);
  }

  openRollModal(positionId) {
    const pos = this.positions.find(p => p.id === positionId);
    if (!pos) return;
    this._rollingPosId = positionId;

    const modal = document.getElementById('rollPositionModal');
    const infoEl = document.getElementById('rollCurrentInfo');
    const strikeSel = document.getElementById('rollNewStrike');
    const expSel = document.getElementById('rollNewExpiry');
    const priceInput = document.getElementById('rollNewPrice');

    if (infoEl) infoEl.textContent = `Rolling ${pos.action} ${pos.lots} lot ${pos.symbol} ${pos.strike} ${pos.optionType} (${pos.expiry})`;

    const chainRows = this.app.chainData?.chain || [];
    if (strikeSel) {
      const strikes = chainRows.length > 0 ? chainRows.map(r => r.strike) : [pos.strike - 100, pos.strike - 50, pos.strike, pos.strike + 50, pos.strike + 100];
      strikeSel.innerHTML = strikes.map(s => `<option value="${s}" ${s === pos.strike ? 'selected' : ''}>${s}</option>`).join('');
      strikeSel.onchange = () => {
        const row = chainRows.find(r => r.strike === Number(strikeSel.value));
        if (row && priceInput) {
          priceInput.value = pos.optionType === 'CE' ? row.ce.ltp : row.pe.ltp;
        }
      };
    }

    if (expSel) {
      const exps = this.app.availableExpiries || [{ formatted: pos.expiry || 'Current' }];
      expSel.innerHTML = exps.map(e => `<option value="${e.formatted}" ${e.formatted === pos.expiry ? 'selected' : ''}>${e.formatted}</option>`).join('');
    }

    if (priceInput) priceInput.value = pos.ltp || pos.entryPrice;

    const closeBtn = document.getElementById('btnCloseRollModal');
    const cancelBtn = document.getElementById('btnCancelRoll');
    const confirmBtn = document.getElementById('btnConfirmRoll');
    if (closeBtn) closeBtn.onclick = () => modal?.classList.remove('active');
    if (cancelBtn) cancelBtn.onclick = () => modal?.classList.remove('active');
    if (confirmBtn) confirmBtn.onclick = () => this.confirmRoll();

    if (modal) modal.classList.add('active');
  }

  async confirmRoll() {
    if (!this._rollingPosId) return;
    const newStrike = Number(document.getElementById('rollNewStrike')?.value);
    const newExpiry = document.getElementById('rollNewExpiry')?.value;
    const newPrice = Number(document.getElementById('rollNewPrice')?.value);

    try {
      const res = await StratXAuth.authFetch(`/api/paper/positions/${encodeURIComponent(this._rollingPosId)}/roll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newStrike, newExpiry, newPrice, spotPrice: this.app.spotPrice })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Position roll failed');

      document.getElementById('rollPositionModal')?.classList.remove('active');
      await this.refreshAll();
      this.app.showToast(
        `[Paper] Rolled to ${newStrike} (${newExpiry}) | Closed P&L: ${data.rollPnl >= 0 ? '+' : ''}₹${data.rollPnl.toLocaleString('en-IN')}`,
        'success'
      );
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }
}
