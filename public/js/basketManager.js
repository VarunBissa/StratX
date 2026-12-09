/**
 * Basket Order Builder & Day-Wise P&L Breakdown
 * Handles saving, loading, and deleting named option strategy baskets,
 * and computing day-by-day payoff & theta decay progression.
 */

class BasketManager {
  constructor(app) {
    this.app = app;
    this.baskets = [];
    this.initEvents();
    this.fetchBaskets();
  }

  initEvents() {
    const btnToggle = document.getElementById('btnSaveBasketToggle');
    const saveBar = document.getElementById('saveBasketBar');
    const btnConfirm = document.getElementById('btnConfirmSaveBasket');
    const btnCancel = document.getElementById('btnCancelSaveBasket');
    const nameInput = document.getElementById('basketNameInput');
    const loadSelect = document.getElementById('loadBasketSelect');
    const btnDelete = document.getElementById('btnDeleteBasket');

    if (btnToggle && saveBar) {
      btnToggle.addEventListener('click', () => {
        if (!this.app.legs || this.app.legs.length === 0) {
          this.app.showToast('Add at least one leg before saving a basket', 'error');
          return;
        }
        saveBar.style.display = saveBar.style.display === 'none' ? 'flex' : 'none';
        if (saveBar.style.display === 'flex' && nameInput) {
          nameInput.value = `${this.app.currentUnderlying} Basket (${this.app.legs.length}L)`;
          nameInput.focus();
        }
      });
    }

    if (btnCancel && saveBar) {
      btnCancel.addEventListener('click', () => {
        saveBar.style.display = 'none';
      });
    }

    if (btnConfirm) {
      btnConfirm.addEventListener('click', async () => {
        const name = nameInput ? nameInput.value.trim() : '';
        await this.saveBasket(name);
      });
    }

    if (loadSelect) {
      loadSelect.addEventListener('change', (e) => {
        const id = e.target.value;
        if (btnDelete) btnDelete.style.display = id ? 'inline-block' : 'none';
        if (id) {
          this.loadBasketById(id);
        }
      });
    }

    if (btnDelete) {
      btnDelete.addEventListener('click', async () => {
        const id = loadSelect ? loadSelect.value : '';
        if (id) {
          await this.deleteBasket(id);
        }
      });
    }
  }

  async fetchBaskets() {
    try {
      const res = await StratXAuth.authFetch('/api/baskets');
      const data = await res.json();
      this.baskets = data.baskets || [];
      this.renderDropdown();
    } catch (err) {
      console.warn('Failed to fetch baskets:', err);
    }
  }

  renderDropdown() {
    const select = document.getElementById('loadBasketSelect');
    const btnDelete = document.getElementById('btnDeleteBasket');
    if (!select) return;

    const prevVal = select.value;
    select.innerHTML = '<option value="">Load Basket...</option>';
    this.baskets.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = `${b.name} (${b.underlying} · ${b.legs.length}L)`;
      select.appendChild(opt);
    });

    if (prevVal && this.baskets.some(b => b.id === prevVal)) {
      select.value = prevVal;
      if (btnDelete) btnDelete.style.display = 'inline-block';
    } else if (btnDelete) {
      btnDelete.style.display = 'none';
    }
  }

  async saveBasket(name) {
    if (!name) {
      this.app.showToast('Please enter a basket name', 'error');
      return;
    }
    if (!this.app.legs || this.app.legs.length === 0) {
      this.app.showToast('No legs to save', 'error');
      return;
    }

    try {
      const res = await StratXAuth.authFetch('/api/baskets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          underlying: this.app.currentUnderlying,
          legs: this.app.legs
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save basket');

      this.baskets = data.baskets || [];
      this.renderDropdown();
      const saveBar = document.getElementById('saveBasketBar');
      if (saveBar) saveBar.style.display = 'none';
      this.app.showToast(`Basket "${name}" saved`, 'success');
      return data.basket;
    } catch (err) {
      this.app.showToast(err.message, 'error');
      return null;
    }
  }

  async loadBasketById(id) {
    const basket = this.baskets.find(b => b.id === id);
    if (!basket) return false;

    const targetSym = basket.underlying ? basket.underlying.toUpperCase() : this.app.currentUnderlying;
    const sel = document.getElementById('underlyingSelect');
    if (targetSym !== this.app.currentUnderlying || (sel && sel.value !== targetSym)) {
      if (typeof this.app.setAnalyzerContext === 'function') {
        await this.app.setAnalyzerContext(targetSym, {
          expiry: basket.legs?.[0]?.expiry || '',
          reloadChain: true,
          reconnectStream: true,
          skipRecalculate: true
        });
      } else {
        this.app.currentUnderlying = targetSym;
        if (sel) sel.value = targetSym;
      }
    }

    this.app.legs = basket.legs.map((l, idx) => ({
      ...l,
      id: 'leg_' + Date.now() + '_' + idx
    }));
    this.app.recalculateStrategy();
    this.app.showToast(`Loaded basket "${basket.name}"`, 'info');
    return true;
  }

  loadBasketByName(name) {
    const lower = (name || '').toLowerCase();
    const match = this.baskets.find(b => b.name.toLowerCase().includes(lower));
    if (!match) return false;
    return this.loadBasketById(match.id);
  }

  async deleteBasket(id) {
    try {
      const res = await StratXAuth.authFetch(`/api/baskets/${id}`, { method: 'DELETE' });
      const data = await res.json();
      this.baskets = data.baskets || [];
      this.renderDropdown();
      this.app.showToast('Basket deleted', 'info');
    } catch (err) {
      this.app.showToast('Failed to delete basket', 'error');
    }
  }

  // Compute and render Day-Wise Payoff & Theta Breakdown (T+0 through Expiry)
  renderDayWiseBreakdown(legs, spotPrice, lotSize, ivShiftPercent = 0) {
    const tbody = document.getElementById('daywiseTableBody');
    if (!tbody) return;

    if (!legs || legs.length === 0) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="6">Add legs to view day-wise P&amp;L projection.</td></tr>';
      return;
    }

    const maxDte = Math.max(1, Math.min(30, Math.round(legs[0].daysToExpiry || 7)));
    const r = GreeksEngine.RISK_FREE_RATE;
    let html = '';
    let prevPnl = null;

    for (let dayOffset = 0; dayOffset <= maxDte; dayOffset++) {
      const remainingDays = Math.max(0, maxDte - dayOffset);
      const isExpiry = remainingDays === 0;
      let dayPnl = 0;
      let dayDelta = 0;
      let dayTheta = 0;

      legs.forEach(leg => {
        const mult = leg.action === 'BUY' ? 1 : -1;
        const qty = (leg.lots || 1) * lotSize;
        const sigma = Math.max(0.01, ((leg.iv || 14.5) + ivShiftPercent) / 100);
        const legRemDays = Math.max(0, (leg.daysToExpiry || maxDte) - dayOffset);
        const T = legRemDays / 365;

        const theoPrice = legRemDays === 0
          ? (leg.optionType === 'CE' ? Math.max(0, spotPrice - leg.strike) : Math.max(0, leg.strike - spotPrice))
          : GreeksEngine.blackScholesPrice(spotPrice, leg.strike, T, r, sigma, leg.optionType);

        dayPnl += (theoPrice - leg.price) * mult * qty;

        const g = GreeksEngine.calculateGreeks(spotPrice, leg.strike, Math.max(0.0005, T), r, sigma, leg.optionType);
        dayDelta += g.delta * mult * qty;
        dayTheta += g.theta * mult * qty;
      });

      const roundedPnl = Math.round(dayPnl);
      const dailyChange = prevPnl === null ? 0 : roundedPnl - prevPnl;
      prevPnl = roundedPnl;

      const pnlClass = roundedPnl >= 0 ? 'text-success' : 'text-danger';
      const chgClass = dailyChange >= 0 ? 'text-success' : 'text-danger';

      html += `
        <tr class="${isExpiry ? 'atm-row' : ''}">
          <td><strong>${isExpiry ? 'Expiry' : `T+${dayOffset}`}</strong></td>
          <td>${remainingDays}d</td>
          <td class="${pnlClass}"><strong>${roundedPnl >= 0 ? '+' : ''}₹${roundedPnl.toLocaleString('en-IN')}</strong></td>
          <td class="${chgClass}">${dayOffset === 0 ? '--' : `${dailyChange >= 0 ? '+' : ''}₹${dailyChange.toLocaleString('en-IN')}`}</td>
          <td>${dayDelta.toFixed(2)}</td>
          <td class="${dayTheta >= 0 ? 'text-success' : 'text-danger'}">${dayTheta >= 0 ? '+' : ''}₹${Math.round(dayTheta).toLocaleString('en-IN')}</td>
        </tr>
      `;
    }

    tbody.innerHTML = html;
  }
}
