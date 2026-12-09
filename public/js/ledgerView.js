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
    this.adminUsers = [];
    this.selectedUserId = null;
    this.initEvents();
  }

  isAdmin() {
    return StratXAuth.getUser()?.role === 'admin';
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
      const box = document.getElementById('ledgerAiReviewBox');
      if (box) { box.style.display = 'none'; box.innerHTML = ''; }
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

    const adminUserSel = document.getElementById('adminLedgerUserSelect');
    if (adminUserSel) {
      adminUserSel.addEventListener('change', (e) => {
        this.selectedUserId = e.target.value || null;
        if (this.currentView === 'all-users') {
          this.currentView = 'daily';
          document.querySelectorAll('.ledger-view-btn').forEach(b => {
            b.classList.toggle('active', b.getAttribute('data-view') === 'daily');
          });
        }
        this.fetchAndRender();
      });
    }

    const btnClearLedger = document.getElementById('btnAdminClearLedger');
    if (btnClearLedger) {
      btnClearLedger.addEventListener('click', () => {
        const uid = this.selectedUserId || StratXAuth.getUser()?.id;
        const u = this.adminUsers.find(x => x.id === uid);
        this.clearUserLedger(uid, u?.username || 'selected user');
      });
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
    const admin = this.isAdmin();
    const adminBar = document.getElementById('adminLedgerBar');
    const allUsersTab = document.getElementById('btnLedgerAllUsersTab');
    if (adminBar) adminBar.style.display = admin ? 'flex' : 'none';
    if (allUsersTab) allUsersTab.style.display = admin ? 'inline-block' : 'none';

    try {
      if (admin) {
        await this.loadAdminUsers();
        const targetId = this.selectedUserId || StratXAuth.getUser()?.id;
        this.selectedUserId = targetId;
        const res = await StratXAuth.authFetch(`/api/admin/users/${encodeURIComponent(targetId)}/ledger${qs}`);
        this.ledgerData = await res.json();
      } else {
        const res = await StratXAuth.authFetch(`/api/paper/ledger${qs}`);
        this.ledgerData = await res.json();
      }
      this.renderSummary();
      this.renderTable();
    } catch (err) {
      this.app.showToast('Failed to load paper trade ledger', 'error');
    }
  }

  async loadAdminUsers() {
    const res = await StratXAuth.authFetch('/api/admin/users');
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      this.app.showToast(errData.error || 'Failed to load user accounts', 'error');
      return;
    }
    const data = await res.json();
    this.adminUsers = Array.isArray(data.users) ? data.users : [];
    const sel = document.getElementById('adminLedgerUserSelect');
    const myId = StratXAuth.getUser()?.id;
    if (sel) {
      const prev = this.selectedUserId || myId;
      sel.innerHTML = this.adminUsers.map(u => {
        const net = Number(u.status?.netPnl || 0);
        const sign = net >= 0 ? '+' : '';
        const youTag = u.id === myId ? ' (You)' : '';
        return `<option value="${u.id}">${u.username}${youTag} [${u.role}] — Net: ${sign}₹${net.toLocaleString('en-IN')} (${u.totalTrades} trades)</option>`;
      }).join('');
      if (prev && this.adminUsers.some(u => u.id === prev)) {
        sel.value = prev;
        this.selectedUserId = prev;
      }
    }
  }

  async clearUserLedger(userId, username) {
    if (!this.isAdmin() || !userId) return;
    if (!confirm(`Clear ALL closed trades in "${username}"'s ledger? This cannot be undone.`)) return;
    try {
      const res = await StratXAuth.authFetch(`/api/admin/users/${encodeURIComponent(userId)}/ledger`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to clear ledger');
      this.app.showToast(data.message || `Cleared ledger for ${username}`, 'success');
      if (userId === StratXAuth.getUser()?.id) {
        this.app.paperTrading?.refreshAll();
      }
      await this.fetchAndRender();
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }

  renderSummary() {
    if (!this.ledgerData) return;
    const s = this.ledgerData.summary;
    const tEl = document.getElementById('ldgTotalTrades');
    const wEl = document.getElementById('ldgWinRate');
    const pfEl = document.getElementById('ldgProfitFactor');
    const cEl = document.getElementById('ldgTotalCharges');
    const pEl = document.getElementById('ldgTotalPnl');

    const trades = this.ledgerData.trades || [];
    const grossWin = trades.filter(t => t.netPnl > 0).reduce((a, b) => a + b.netPnl, 0);
    const grossLoss = Math.abs(trades.filter(t => t.netPnl < 0).reduce((a, b) => a + b.netPnl, 0));
    const pf = grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? '∞' : '--');

    if (tEl) tEl.textContent = s.totalTrades;
    if (wEl) wEl.textContent = `${s.winRate}%`;
    if (pfEl) pfEl.textContent = pf;
    if (cEl) cEl.textContent = `₹${(s.totalCharges || 0).toLocaleString('en-IN')}`;
    if (pEl) {
      pEl.textContent = `${s.totalRealizedPnl >= 0 ? '+' : ''}₹${s.totalRealizedPnl.toLocaleString('en-IN')}`;
      pEl.className = s.totalRealizedPnl >= 0 ? 'text-success' : 'text-danger';
    }
  }

  renderEquityCurve() {
    const wrap = document.getElementById('ledgerEquityWrap');
    const canvas = document.getElementById('ledgerEquityCanvas');
    const ddEl = document.getElementById('ledgerMaxDdText');
    if (!wrap || !canvas || !this.ledgerData) return;

    const daily = [...(this.ledgerData.daily || [])].sort((a, b) => a.date.localeCompare(b.date));
    if (daily.length === 0 || this.currentView === 'all-users') {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'block';

    let cum = 0, peak = 0, maxDd = 0;
    const pts = daily.map(d => {
      cum += Number(d.netPnl || 0);
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      if (dd > maxDd) maxDd = dd;
      return { date: d.date, val: cum };
    });
    if (ddEl) ddEl.textContent = `Max DD: -₹${Math.round(maxDd).toLocaleString('en-IN')}`;

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 320;
    const h = 110;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const vals = [0, ...pts.map(p => p.val)];
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(100, maxV - minV);
    const pad = 10;
    const yOf = (v) => pad + ((maxV - v) / span) * (h - pad * 2);

    // Zero baseline
    const y0 = yOf(0);
    ctx.strokeStyle = 'rgba(139, 148, 158, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, y0);
    ctx.lineTo(w, y0);
    ctx.stroke();
    ctx.setLineDash([]);

    const stepX = pts.length > 1 ? (w - 12) / (pts.length - 1) : 0;
    const lastVal = pts[pts.length - 1].val;
    const lineCol = lastVal >= 0 ? '#2ea043' : '#f85149';

    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = pts.length === 1 ? w / 2 : 6 + i * stepX;
      const y = yOf(p.val);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    pts.forEach((p, i) => {
      const x = pts.length === 1 ? w / 2 : 6 + i * stepX;
      const y = yOf(p.val);
      ctx.fillStyle = p.val >= 0 ? '#2ea043' : '#f85149';
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  renderCalendarHeatmap() {
    const grid = document.getElementById('ledgerCalendarGrid');
    const detailEl = document.getElementById('ledgerCalendarDetail');
    if (!grid || !this.ledgerData) return;

    const filterMonth = document.getElementById('ledgerMonthFilter')?.value;
    const firstTradeMonth = this.ledgerData.daily?.[0]?.date?.slice(0, 7);
    const targetMonth = filterMonth || firstTradeMonth || new Date().toISOString().slice(0, 7);
    const [yr, mo] = targetMonth.split('-').map(Number);
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const firstDayIdx = (new Date(yr, mo - 1, 1).getDay() + 6) % 7; // Mon=0..Sun=6

    const dayMap = new Map();
    (this.ledgerData.daily || []).forEach(d => {
      if (d.date.startsWith(targetMonth)) dayMap.set(d.date, d);
    });

    const maxAbs = Math.max(1, ...Array.from(dayMap.values()).map(d => Math.abs(d.netPnl || 0)));
    const headers = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    let html = headers.map(h => `<div class="ledger-cal-hdr">${h}</div>`).join('');

    for (let i = 0; i < firstDayIdx; i++) {
      html += '<div class="ledger-cal-tile empty"></div>';
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dd = String(day).padStart(2, '0');
      const dateStr = `${targetMonth}-${dd}`;
      const info = dayMap.get(dateStr);
      let cls = '';
      let pnlText = '--';
      if (info) {
        const net = Number(info.netPnl || 0);
        const ratio = Math.abs(net) / maxAbs;
        cls = net >= 0 ? (ratio > 0.5 ? 'win-2' : 'win-1') : (ratio > 0.5 ? 'loss-2' : 'loss-1');
        const k = Math.abs(net) >= 1000 ? `${(net / 1000).toFixed(1)}k` : `${net}`;
        pnlText = `${net >= 0 ? '+' : ''}${k}`;
      }
      html += `
        <div class="ledger-cal-tile ${cls}" data-date="${dateStr}">
          <span class="ledger-cal-day">${day}</span>
          <span class="ledger-cal-pnl ${info ? (info.netPnl >= 0 ? 'text-success' : 'text-danger') : ''}">${pnlText}</span>
        </div>
      `;
    }
    grid.innerHTML = html;

    const showDay = (dateStr, tileEl) => {
      grid.querySelectorAll('.ledger-cal-tile.active').forEach(el => el.classList.remove('active'));
      tileEl?.classList.add('active');
      const info = dayMap.get(dateStr);
      if (!detailEl) return;
      if (!info) {
        detailEl.innerHTML = `<span><strong>${dateStr}</strong></span><span style="color:var(--text-muted);">No closed trades on this day</span>`;
        return;
      }
      const sign = info.netPnl >= 0 ? '+' : '';
      const cls = info.netPnl >= 0 ? 'text-success' : 'text-danger';
      detailEl.innerHTML = `
        <span><strong>${dateStr}</strong> • ${info.trades} trade(s) (${info.wins}W / ${info.losses}L)</span>
        <span>Charges: ₹${(info.charges || 0).toLocaleString('en-IN')} • Net: <strong class="${cls}">${sign}₹${info.netPnl.toLocaleString('en-IN')}</strong></span>
      `;
    };

    grid.querySelectorAll('.ledger-cal-tile[data-date]').forEach(tile => {
      const dateStr = tile.getAttribute('data-date');
      tile.addEventListener('mouseenter', () => showDay(dateStr, tile));
      tile.addEventListener('click', () => showDay(dateStr, tile));
    });

    const latestInMonth = Array.from(dayMap.keys()).sort().pop();
    if (latestInMonth) {
      showDay(latestInMonth, grid.querySelector(`.ledger-cal-tile[data-date="${latestInMonth}"]`));
    } else if (detailEl) {
      detailEl.innerHTML = `<span><strong>${targetMonth}</strong></span><span style="color:var(--text-muted);">Hover/click (PC) or tap (Mobile) any day tile</span>`;
    }
  }

  renderTable() {
    const thead = document.getElementById('ledgerTableHead');
    const tbody = document.getElementById('ledgerTableBody');
    const calWrap = document.getElementById('ledgerCalendarWrap');
    const tblWrap = document.getElementById('ledgerTableWrap');
    const cardsWrap = document.getElementById('ledgerAdminCards');
    if (!thead || !tbody || !this.ledgerData) return;

    this.renderEquityCurve();

    const isCal = this.currentView === 'calendar';
    if (calWrap) calWrap.style.display = isCal ? 'block' : 'none';
    if (tblWrap) tblWrap.style.display = isCal ? 'none' : 'block';
    if (cardsWrap) cardsWrap.style.display = 'none';

    if (isCal) {
      this.renderCalendarHeatmap();
      return;
    }

    if (this.currentView === 'all-users' && this.isAdmin()) {
      const myId = StratXAuth.getUser()?.id;
      const isMobile = window.innerWidth <= 768;
      if (isMobile && cardsWrap) {
        if (tblWrap) tblWrap.style.display = 'none';
        cardsWrap.style.display = 'flex';
        if (this.adminUsers.length === 0) {
          cardsWrap.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:12px;">No registered users found.</div>';
          return;
        }
        cardsWrap.innerHTML = this.adminUsers.map(u => {
          const s = u.status || {};
          const rPnl = Number(s.realizedPnl || 0);
          const uPnl = Number(s.unrealizedPnl || 0);
          const nPnl = Number(s.netPnl || 0);
          const wr = Number(u.winRate || 0);
          const fmt = (v) => `${v >= 0 ? '+' : ''}₹${v.toLocaleString('en-IN')}`;
          return `
            <div class="admin-user-card">
              <div class="admin-user-card-top">
                <div>
                  <strong>${u.username}</strong>${u.id === myId ? ' <span class="paper-pill">YOU</span>' : ''}
                  <div style="font-size:11px; color:var(--text-muted);">${u.email || ''} • ${u.role}</div>
                </div>
                <strong class="${nPnl >= 0 ? 'text-success' : 'text-danger'}" style="font-family:var(--font-mono);">${fmt(nPnl)}</strong>
              </div>
              <div class="admin-user-card-metrics">
                <div><span style="color:var(--text-muted);">Realized:</span><br><strong class="${rPnl >= 0 ? 'text-success' : 'text-danger'}">${fmt(rPnl)}</strong></div>
                <div><span style="color:var(--text-muted);">Unrealized:</span><br><strong class="${uPnl >= 0 ? 'text-success' : 'text-danger'}">${fmt(uPnl)}</strong></div>
                <div><span style="color:var(--text-muted);">Win Rate:</span><br><strong>${wr}% (${u.totalTrades || 0})</strong></div>
              </div>
              <div class="admin-win-bar"><span style="width:${Math.min(100, Math.max(0, wr))}%"></span></div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn-sm btn-secondary-outline" style="flex:1;" onclick="window.app.ledgerView.selectAdminUser('${u.id}')">View Ledger</button>
                <button type="button" class="btn-sm btn-danger-outline" style="flex:1;" onclick="window.app.ledgerView.clearUserLedger('${u.id}','${u.username}')">Clear Ledger</button>
              </div>
            </div>
          `;
        }).join('');
        return;
      }
      thead.innerHTML = `
        <tr>
          <th>USER</th>
          <th>ROLE</th>
          <th>AVAILABLE FUND</th>
          <th>OPEN POS</th>
          <th>REALIZED P&amp;L</th>
          <th>UNREALIZED P&amp;L</th>
          <th>NET P&amp;L</th>
          <th>TRADES</th>
          <th>ACTION</th>
        </tr>
      `;
      if (this.adminUsers.length === 0) {
        tbody.innerHTML = '<tr class="empty-row"><td colspan="9">No registered users found.</td></tr>';
        return;
      }
      tbody.innerHTML = this.adminUsers.map(u => {
        const s = u.status || {};
        const rPnl = Number(s.realizedPnl || 0);
        const uPnl = Number(s.unrealizedPnl || 0);
        const nPnl = Number(s.netPnl || 0);
        const fmt = (v) => `${v >= 0 ? '+' : ''}₹${v.toLocaleString('en-IN')}`;
        return `
          <tr>
            <td><strong>${u.username}</strong>${u.id === myId ? ' <span class="paper-pill">YOU</span>' : ''}<div style="font-size:11px; color:var(--text-muted);">${u.email || ''}</div></td>
            <td>${u.role}</td>
            <td>₹${Number(s.availableFund || 0).toLocaleString('en-IN')}</td>
            <td>${s.openPositionsCount || 0}</td>
            <td class="${rPnl >= 0 ? 'text-success' : 'text-danger'}">${fmt(rPnl)}</td>
            <td class="${uPnl >= 0 ? 'text-success' : 'text-danger'}">${fmt(uPnl)}</td>
            <td class="${nPnl >= 0 ? 'text-success' : 'text-danger'}"><strong>${fmt(nPnl)}</strong></td>
            <td>${u.totalTrades || 0}</td>
            <td>
              <div style="display:flex; gap:4px;">
                <button type="button" class="btn-sm btn-secondary-outline" onclick="window.app.ledgerView.selectAdminUser('${u.id}')">Ledger</button>
                <button type="button" class="btn-sm btn-danger-outline" onclick="window.app.ledgerView.clearUserLedger('${u.id}','${u.username}')">Clear</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
      return;
    }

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
      const formatter = window.app?.aiCopilot?.formatMarkdown || window.app?.aiAgent?.formatMarkdown;
      const html = formatter
        ? formatter.call(window.app?.aiCopilot || window.app?.aiAgent, data.review)
        : (data.review || '').replace(/\n/g, '<br>');
      box.innerHTML = `<div style="margin-bottom:6px; font-weight:600; color:var(--accent-color, #58a6ff);">AlphaQuant Trade Review (${data.modelUsed || 'AI'})</div>${html}`;
    } catch (err) {
      box.innerHTML = `<span class="text-danger">Review error: ${err.message}</span>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  selectAdminUser(userId) {
    this.selectedUserId = userId;
    this.currentView = 'daily';
    document.querySelectorAll('.ledger-view-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-view') === 'daily');
    });
    this.fetchAndRender();
  }
}
