/**
 * Historical Strategy Backtest Engine (Frontend)
 * Runs historical strategy simulations via /api/backtest/run,
 * renders KPI summary, trade-by-trade log, and HTML5 Canvas Equity Curve.
 */

class BacktestEngine {
  constructor(app) {
    this.app = app;
    this.lastResult = null;
    this.initDefaults();
    this.initEvents();
  }

  initDefaults() {
    const fromEl = document.getElementById('btDateFrom');
    const toEl = document.getElementById('btDateTo');
    const today = new Date();
    const sixMonthsAgo = new Date(today.getTime() - 180 * 24 * 60 * 60 * 1000);

    if (toEl) toEl.value = today.toISOString().split('T')[0];
    if (fromEl) fromEl.value = sixMonthsAgo.toISOString().split('T')[0];
  }

  initEvents() {
    const form = document.getElementById('backtestForm');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.runBacktest();
      });
    }

    window.addEventListener('resize', () => {
      if (this.lastResult) this.drawEquityCurve(this.lastResult.equityCurve);
    });
  }

  async runBacktest(overrides = {}) {
    const symbol = overrides.symbol || document.getElementById('btSymbol')?.value || 'NIFTY';
    const strategy = overrides.strategy || document.getElementById('btStrategy')?.value || 'iron_condor';
    const dateFrom = overrides.dateFrom || document.getElementById('btDateFrom')?.value;
    const dateTo = overrides.dateTo || document.getElementById('btDateTo')?.value;
    const entryRule = overrides.entryRule || document.getElementById('btEntryRule')?.value || 'weekly';
    const exitRule = overrides.exitRule || document.getElementById('btExitRule')?.value || 'expiry';
    const lots = overrides.lots || parseInt(document.getElementById('btLots')?.value) || 1;

    const btn = document.getElementById('btnRunBacktest');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Running...';
    }

    try {
      const res = await StratXAuth.authFetch('/api/backtest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, strategy, dateFrom, dateTo, entryRule, exitRule, lots })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Backtest failed');

      this.lastResult = data;
      this.renderResults(data);
      this.app.showToast(`Backtest complete: ${data.summary.totalTrades} trades simulated`, 'success');
    } catch (err) {
      this.app.showToast(err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Run Backtest';
      }
    }
  }

  renderResults(data) {
    const s = data.summary;
    const srcEl = document.getElementById('backtestDataSource');
    if (srcEl) srcEl.textContent = data.dataSource;

    const setEl = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) el.className = cls;
    };

    setEl('btTotalTrades', s.totalTrades);
    setEl('btWinLossCount', `W: ${s.winners} / L: ${s.losers}`);
    setEl('btWinRate', `${s.winRate}%`);
    setEl('btTotalPnl', `${s.totalPnl >= 0 ? '+' : ''}₹${s.totalPnl.toLocaleString('en-IN')}`, `metric-value ${s.totalPnl >= 0 ? 'text-success' : 'text-danger'}`);
    setEl('btAvgPnl', `${s.avgPnl >= 0 ? '+' : ''}₹${s.avgPnl.toLocaleString('en-IN')}`, `metric-value ${s.avgPnl >= 0 ? 'text-success' : 'text-danger'}`);
    setEl('btMaxDrawdown', `₹${s.maxDrawdown.toLocaleString('en-IN')}`);
    setEl('btSharpe', s.sharpe);

    // Trade log table
    const tbody = document.getElementById('backtestTradesBody');
    if (tbody) {
      if (!data.trades || data.trades.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="9">No trades generated in this date range.</td></tr>';
      } else {
        tbody.innerHTML = data.trades.map(t => `
          <tr>
            <td>${t.tradeNo}</td>
            <td>${t.entryDate}</td>
            <td>${t.exitDate}</td>
            <td>₹${t.entrySpot.toLocaleString('en-IN')}</td>
            <td>₹${t.exitSpot.toLocaleString('en-IN')}</td>
            <td>${t.exitReason}</td>
            <td class="${t.pnl >= 0 ? 'text-success' : 'text-danger'}"><strong>${t.pnl >= 0 ? '+' : ''}₹${t.pnl.toLocaleString('en-IN')}</strong></td>
            <td class="${t.cumulativePnl >= 0 ? 'text-success' : 'text-danger'}">${t.cumulativePnl >= 0 ? '+' : ''}₹${t.cumulativePnl.toLocaleString('en-IN')}</td>
            <td><span class="${t.status === 'WIN' ? 'badge-buy' : 'badge-sell'}">${t.status}</span></td>
          </tr>
        `).join('');
      }
    }

    setTimeout(() => this.drawEquityCurve(data.equityCurve || []), 50);
  }

  drawEquityCurve(curve) {
    const canvas = document.getElementById('backtestEquityCanvas');
    if (!canvas || !canvas.parentElement) return;

    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(300, rect.width);
    const h = Math.max(180, rect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!curve || curve.length < 2) {
      ctx.fillStyle = '#6e7681';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Run a backtest to plot the cumulative P&L equity curve', w / 2, h / 2);
      return;
    }

    const padL = 64, padR = 20, padT = 18, padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const vals = curve.map(c => c.equity);
    const minVal = Math.min(0, ...vals);
    const maxVal = Math.max(0, ...vals);
    const range = Math.max(1, maxVal - minVal);

    const toX = (i) => padL + (i / (curve.length - 1)) * plotW;
    const toY = (v) => padT + plotH - ((v - minVal) / range) * plotH;

    const isLight = document.body.classList.contains('light-theme');
    const zeroColor = isLight ? '#8c959f' : '#30363d';
    const labelColor = isLight ? '#57606a' : '#8b949e';

    // Zero baseline
    const zeroY = toY(0);
    ctx.strokeStyle = zeroColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(w - padR, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Equity line
    const finalVal = vals[vals.length - 1];
    ctx.strokeStyle = finalVal >= 0 ? '#2ea043' : '#f85149';
    ctx.lineWidth = 2;
    ctx.beginPath();
    curve.forEach((pt, i) => {
      const x = toX(i);
      const y = toY(pt.equity);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Y-axis labels
    ctx.fillStyle = labelColor;
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`₹${Math.round(maxVal).toLocaleString('en-IN')}`, padL - 6, padT + 8);
    ctx.fillText('₹0', padL - 6, zeroY + 3);
    ctx.fillText(`₹${Math.round(minVal).toLocaleString('en-IN')}`, padL - 6, h - padB);

    // X-axis Date labels
    ctx.textAlign = 'center';
    ctx.font = '10px JetBrains Mono, monospace';
    const xCount = Math.min(curve.length, w < 460 ? 3 : 5);
    for (let k = 0; k < xCount; k++) {
      const idx = xCount === 1 ? 0 : Math.round((k / (xCount - 1)) * (curve.length - 1));
      const x = Math.max(padL + 24, Math.min(w - padR - 24, toX(idx)));
      const d = String(curve[idx].date || '');
      const segs = d.split('-');
      const lbl = segs.length === 3 ? `${segs[2]}/${segs[1]}/${segs[0].slice(2)}` : d;
      ctx.fillText(lbl, x, h - 6);
    }
  }
}
