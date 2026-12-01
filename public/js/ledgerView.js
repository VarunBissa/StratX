/**
 * Paper Trade Statement & P&L Ledger View
 * Displays Day-wise, Month-wise, and Individual Closed Trades P&L
 * with month filtering and CSV export.
 */

class LedgerViewManager {
  constructor(app) {
    this.app = app;
    this.currentView = 'daily';
    this.ledgerData = null;
    this.initEvents();
  }

  initEvents() {
    const modal = document.getElementById('ledgerModal');
    const btnOpenHeader = document.getElementById('btnOpenLedger');
    const btnOpenSettings = document.getElementById('btnViewLedgerFromSettings');
    const btnClose = document.getElementById('btnCloseLedgerModal');
    const monthFilter = document.getElementById('ledgerMonthFilter');
    const btnExport = document.getElementById('btnExportLedgerCsv');
    const btnAiReview = document.getElementById('btnAiReviewLedger');

    const openModal = async () => {
      const settingsModal = document.getElementById('settingsModal');
      if (settingsModal) settingsModal.classList.remove('active');
      if (modal) modal.classList.add('active');
      await this.fetchAndRender();
    };

    if (btnOpenHeader) btnOpenHeader.addEventListener('click', openModal);
    if (btnOpenSettings) btnOpenSettings.addEventListener('click', openModal);
    if (btnClose && modal) {
      btnClose.addEventListener('click', () => modal.classList.remove('active'));
    }

    document.querySelectorAll('.ledger-view-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.ledger-view-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.currentView = btn.getAttribute('data-view');
        this.renderTable();
      });
    });

    if (monthFilter) {
      monthFilter.addEventListener('change', () => this.fetchAndRender());
    }

    if (btnExport) {
      btnExport.addEventListener('click', () => this.exportCsv());
    }

    if (btnAiReview) {
      btnAiReview.addEventListener('click', () => this.runAiReview());
    }
  }

  async open(view = 'daily') {
    this.currentView = view;
    document.querySelectorAll('.ledger-view-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-view') === view);
    });
    const modal = document.getElementById('ledgerModal');
    if (modal) modal.classList.add('active');
    await this.fetchAndRender();
  }

  async fetchAndRender() {
    const month = document.getElementById('ledgerMonthFilter')?.value || '';
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    try {
      const res = await StratXAuth.authFetch(`/api/paper/ledger${qs}`);
      this.ledgerData = await res.json();
      this.renderSummary();
      this.renderTable();
    } catch (err) {
      this.app.showToast('Failed to load paper trade ledger', 'error');
    }
  }

  renderSummary() {
    if (!this.ledgerData) return;
    const s = this.ledgerData.summary;
    const tEl = document.getElementById('ldgTotalTrades');
    const wEl = document.getElementById('ldgWinRate');
    const cEl = document.getElementById('ldgTotalCharges');
    const pEl = document.getElementById('ldgTotalPnl');

    if (tEl) tEl.textContent = s.totalTrades;
    if (wEl) wEl.textContent = `${s.winRate}%`;
    if (cEl) cEl.textContent = `₹${(s.totalCharges || 0).toLocaleString('en-IN')}`;
    if (pEl) {
      pEl.textContent = `${s.totalRealizedPnl >= 0 ? '+' : ''}₹${s.totalRealizedPnl.toLocaleString('en-IN')}`;
      pEl.className = s.totalRealizedPnl >= 0 ? 'text-success' : 'text-danger';
    }
  }

  renderTable() {
    const thead = document.getElementById('ledgerTableHead');
    const tbody = document.getElementById('ledgerTableBody');
    if (!thead || !tbody || !this.ledgerData) return;

    if (this.currentView === 'daily') {
      thead.innerHTML = `
        <tr>
          <th>DATE</th>
          <th>TRADES</th>
          <th>WINS / LOSSES</th>
          <th>REALIZED P&amp;L</th>
          <th>CHARGES</th>
          <th>NET P&amp;L</th>
        </tr>
      `;
      const rows = this.ledgerData.daily || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="6">No squared-off paper trades recorded yet.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(r => `
        <tr>
          <td><strong>${r.date}</strong></td>
          <td>${r.trades}</td>
          <td>${r.wins}W / ${r.losses}L</td>
          <td class="${r.realizedPnl >= 0 ? 'text-success' : 'text-danger'}">${r.realizedPnl >= 0 ? '+' : ''}₹${r.realizedPnl.toLocaleString('en-IN')}</td>
          <td>₹${r.charges}</td>
          <td class="${r.netPnl >= 0 ? 'text-success' : 'text-danger'}"><strong>${r.netPnl >= 0 ? '+' : ''}₹${r.netPnl.toLocaleString('en-IN')}</strong></td>
        </tr>
      `).join('');
    } else if (this.currentView === 'monthly') {
      thead.innerHTML = `
        <tr>
          <th>MONTH</th>
          <th>TRADES</th>
          <th>WIN RATE</th>
          <th>REALIZED P&amp;L</th>
          <th>CHARGES</th>
          <th>NET P&amp;L</th>
        </tr>
      `;
      const rows = this.ledgerData.monthly || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="6">No monthly paper trade data yet.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(r => `
        <tr>
          <td><strong>${r.month}</strong></td>
          <td>${r.trades}</td>
          <td>${r.winRate}%</td>
          <td class="${r.realizedPnl >= 0 ? 'text-success' : 'text-danger'}">${r.realizedPnl >= 0 ? '+' : ''}₹${r.realizedPnl.toLocaleString('en-IN')}</td>
          <td>₹${(r.charges || 0).toLocaleString('en-IN')}</td>
          <td class="${r.netPnl >= 0 ? 'text-success' : 'text-danger'}"><strong>${r.netPnl >= 0 ? '+' : ''}₹${r.netPnl.toLocaleString('en-IN')}</strong></td>
        </tr>
      `).join('');
    } else {
      thead.innerHTML = `
        <tr>
          <th>DATE</th>
          <th>SYMBOL</th>
          <th>CONTRACT</th>
          <th>SIDE</th>
          <th>QTY</th>
          <th>ENTRY</th>
          <th>EXIT</th>
          <th>CHARGES</th>
          <th>NET P&amp;L</th>
        </tr>
      `;
      const rows = this.ledgerData.trades || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="9">No closed paper trades yet.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(t => {
        const bd = t.chargesBreakdown;
        const tip = bd
          ? `Brok: ₹${bd.brokerage} | STT: ₹${bd.stt} | Txn: ₹${bd.txnCharges} | GST: ₹${bd.gst} | Stamp: ₹${bd.stampDuty}`
          : 'Simulated NSE F&O statutory charges';
        return `
        <tr>
          <td>${t.date}</td>
          <td><strong>${t.symbol}</strong></td>
          <td>${t.strike} ${t.optionType}</td>
          <td><span class="${t.action === 'BUY' ? 'badge-buy' : 'badge-sell'}">${t.action}</span></td>
          <td>${t.qty}</td>
          <td>₹${t.entryPrice}</td>
          <td>₹${t.exitPrice}</td>
          <td title="${tip}">₹${(t.charges || 0).toLocaleString('en-IN')}</td>
          <td class="${t.netPnl >= 0 ? 'text-success' : 'text-danger'}"><strong>${t.netPnl >= 0 ? '+' : ''}₹${t.netPnl.toLocaleString('en-IN')}</strong></td>
        </tr>
      `;
      }).join('');
    }
  }

  exportCsv() {
    if (!this.ledgerData || !this.ledgerData.trades || this.ledgerData.trades.length === 0) {
      this.app.showToast('No closed trades to export', 'info');
      return;
    }
    const headers = ['Date', 'Month', 'Symbol', 'Strike', 'Type', 'Action', 'Qty', 'EntryPrice', 'ExitPrice', 'Charges', 'NetPnL'];
    const lines = [headers.join(',')];
    this.ledgerData.trades.forEach(t => {
      lines.push([t.date, t.month, t.symbol, t.strike, t.optionType, t.action, t.qty, t.entryPrice, t.exitPrice, t.charges || 0, t.netPnl].join(','));
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stratx-paper-ledger-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async runAiReview() {
    const box = document.getElementById('ledgerAiReviewBox');
    const btn = document.getElementById('btnAiReviewLedger');
    if (!box) return;

    const month = document.getElementById('ledgerMonthFilter')?.value || '';
    box.style.display = 'block';
    box.innerHTML = '<em>AlphaQuant is analyzing your closed paper trades...</em>';
    if (btn) btn.disabled = true;

    try {
      const res = await StratXAuth.authFetch('/api/ai/review-ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: month || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to analyze ledger');
      const html = window.app?.aiAgent?.formatMarkdown
        ? window.app.aiAgent.formatMarkdown(data.review)
        : (data.review || '').replace(/\n/g, '<br>');
      box.innerHTML = `<div style="margin-bottom:6px; font-weight:600; color:var(--accent-color, #58a6ff);">AlphaQuant Trade Review (${data.modelUsed || 'AI'})</div>${html}`;
    } catch (err) {
      box.innerHTML = `<span class="text-danger">Review error: ${err.message}</span>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }
}
