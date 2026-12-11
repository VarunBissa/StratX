/**
 * Dedicated Stock Search, Stock Detail (Live Chart, Fundamentals, Technicals),
 * Integrated Stock Option Chain, and Ready-to-Go Payoff Manager.
 */
class StockDetailManager {
  constructor(app) {
    this.app = app;
    this.currentSymbol = null;
    this.currentOverview = null;
    this.currentChain = null;
    this.currentExpiry = '';
    this.currentTab = 'overview';
    this.currentInterval = 'FIVE_MINUTE';
    this.stockLegs = [];
    this.eventSource = null;
    this.searchTimer = null;
    this.chainManager = typeof OptionChainManager !== 'undefined'
      ? new OptionChainManager('sdOptionChainBody', {
          tableId: 'sdOptionChainTable',
          handler: 'window.app.stockDetail.handleChainAction',
          detailsChkId: 'sdChkShowChainDetails'
        })
      : null;
    this.mobileChain = typeof QuickChainDrawer !== 'undefined'
      ? new QuickChainDrawer(app, {
          inline: true,
          bodyId: 'sdMobileChainBody',
          actionBarId: 'sdQcActionBar',
          greeksBtnId: 'sdBtnMobileGreeks',
          instanceRef: 'window.app.stockDetail.mobileChain',
          getChainData: () => this.currentChain,
          onExpiryChange: (exp) => {
            const sel = document.getElementById('sdExpirySelect');
            if (sel) sel.value = exp;
            this.currentExpiry = exp;
            if (this.chainManager) this.chainManager.renderedKey = null;
            if (this.mobileChain) this.mobileChain.renderedKey = null;
            this.loadStockChain().then(() => this.connectStockStream());
          },
          onExecute: (sel, chainData) => {
            this._syncAppContextForStock();
            this.app?.addLeg({
              action: sel.action,
              optionType: sel.optionType,
              strike: sel.strike,
              expiry: this.currentExpiry || chainData?.selectedExpiry || 'Current',
              lots: sel.lots,
              price: sel.price,
              iv: sel.iv || 20,
              daysToExpiry: chainData?.daysToExpiry || 7
            });
            this.app?.showToast?.(`${sel.action} ${sel.lots} lot ${this.currentSymbol} ${sel.strike} ${sel.optionType} @ ₹${sel.price}`, 'success');
          }
        })
      : null;
    this.initEvents();
  }

  initEvents() {
    const input = document.getElementById('stockSearchInput');
    const clearBtn = document.getElementById('btnClearStockSearch');
    const dropdown = document.getElementById('stockSearchDropdown');

    if (input) {
      input.addEventListener('input', () => {
        const val = input.value.trim();
        if (clearBtn) clearBtn.style.display = val ? 'block' : 'none';
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => this.runSearch(val), 120);
      });
      input.addEventListener('focus', () => {
        this.runSearch(input.value.trim());
      });
    }

    if (clearBtn && input) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        clearBtn.style.display = 'none';
        if (dropdown) dropdown.style.display = 'none';
      });
    }

    document.addEventListener('click', (e) => {
      const wrap = document.getElementById('stockSearchWrap');
      if (wrap && !wrap.contains(e.target) && dropdown) {
        dropdown.style.display = 'none';
      }
    });

    document.getElementById('btnStockChainToggle')?.addEventListener('click', () => this.switchSubTab('chain'));

    document.querySelectorAll('.sd-quick-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const sym = btn.getAttribute('data-sym');
        const inp = document.getElementById('stockSearchInput');
        if (inp) inp.value = sym;
        const dd = document.getElementById('stockSearchDropdown');
        if (dd) dd.style.display = 'none';
        this.openStock(sym);
      });
    });

    document.querySelectorAll('.stock-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => this.switchSubTab(btn.getAttribute('data-sd-tab')));
    });

    document.querySelectorAll('.sd-interval-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.sd-interval-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.currentInterval = btn.getAttribute('data-int') || 'FIVE_MINUTE';
        this.loadCandles();
      });
    });

    document.getElementById('sdExpirySelect')?.addEventListener('change', (e) => {
      this.currentExpiry = e.target.value;
      if (this.chainManager) this.chainManager.renderedKey = null;
      this.loadStockChain().then(() => this.connectStockStream());
    });

    document.getElementById('sdChkShowGreeks')?.addEventListener('change', () => {
      if (this.currentChain) this.applyStockChain(this.currentChain);
    });
    document.getElementById('sdChkShowChainDetails')?.addEventListener('change', () => {
      if (this.currentChain) {
        if (this.chainManager) this.chainManager.renderedKey = null;
        this.applyStockChain(this.currentChain);
      }
    });
    document.getElementById('sdBtnRefreshChain')?.addEventListener('click', () => {
      this.loadStockChain();
    });
  }

  async runSearch(query) {
    const dropdown = document.getElementById('stockSearchDropdown');
    if (!dropdown) return;
    try {
      const res = await StratXAuth.authFetch(`/api/stocks/search?q=${encodeURIComponent(query)}&limit=14`);
      if (!res.ok) return;
      const json = await res.json();
      const items = Array.isArray(json.data) ? json.data : [];
      if (items.length === 0) {
        dropdown.innerHTML = '<div class="stock-search-item" style="color:var(--text-muted);cursor:default;">No matching NSE stocks found</div>';
        dropdown.style.display = 'block';
        return;
      }
      dropdown.innerHTML = items.map(s => `
        <div class="stock-search-item" data-symbol="${s.symbol}">
          <div>
            <strong>${s.symbol}</strong>
            <div style="font-size:11px; color:var(--text-muted);">${s.name || s.symbol}</div>
          </div>
          <div>
            ${s.hasOptions ? `<span class="paper-pill" style="background:rgba(56,139,253,0.16); color:#58a6ff;">F&amp;O • Lot ${s.lotSize}</span>` : '<span class="paper-pill">EQ</span>'}
          </div>
        </div>
      `).join('');
      dropdown.querySelectorAll('.stock-search-item[data-symbol]').forEach(el => {
        el.addEventListener('click', () => {
          const sym = el.getAttribute('data-symbol');
          dropdown.style.display = 'none';
          const inp = document.getElementById('stockSearchInput');
          if (inp) inp.value = sym;
          this.openStock(sym);
        });
      });
      dropdown.style.display = 'block';
    } catch (e) { /* ignore */ }
  }

  async openStock(symbol) {
    const sym = String(symbol || '').toUpperCase();
    if (!sym) return;
    this.currentSymbol = sym;
    this.currentExpiry = '';
    this.currentChain = null;
    this.renderedChainKey = null;
    if (this.mobileChain) {
      this.mobileChain.selected = null;
      this.mobileChain.renderedKey = null;
    }

    const emptyPrompt = document.getElementById('stockEmptyPrompt');
    const view = document.getElementById('stockDetailView');
    if (emptyPrompt) emptyPrompt.style.display = 'none';
    if (view) view.style.display = 'block';

    this.switchSubTab('overview');

    await Promise.all([
      this.loadOverview(),
      this.loadCandles(),
      this.loadFundamentals(),
      this.loadTechnicals()
    ]);

    if (this.currentOverview?.hasOptions) {
      await this.loadStockChain();
    }
    this.connectStockStream();
  }

  close() {
    this.closeStream();
    const view = document.getElementById('stockDetailView');
    const nav = document.querySelector('.main-tabs');
    if (view) view.style.display = 'none';
    if (nav) nav.style.display = '';
    document.querySelectorAll('.tab-content').forEach(el => { el.style.display = ''; });
    const fab = document.getElementById('mobileChainFab');
    if (fab) fab.style.display = '';
    this.app?.chartManager?.resizeCanvas();
  }

  async switchSubTab(tabName) {
    this.app?.quickChainDrawer?.close();

    this.currentTab = tabName;
    document.querySelectorAll('.stock-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-sd-tab') === tabName);
    });
    const panes = {
      overview: 'sdPaneOverview',
      fundamentals: 'sdPaneFundamentals',
      technicals: 'sdPaneTechnicals',
      chain: 'sdPaneChain'
    };
    Object.entries(panes).forEach(([k, id]) => {
      const el = document.getElementById(id);
      if (el) el.style.display = k === tabName ? 'block' : 'none';
    });
    if (tabName === 'overview') {
      setTimeout(() => this.drawCandlesChart(this._lastCandles || []), 30);
    } else if (tabName === 'chain' && this.currentOverview?.hasOptions) {
      if (!this.currentChain) await this.loadStockChain();
      if (window.innerWidth <= 768 && this.mobileChain) {
        this.mobileChain.render(this.currentChain);
        setTimeout(() => {
          const body = document.getElementById('sdMobileChainBody');
          const target = body?.querySelector('.qc-spot-divider') || body?.querySelector('.qc-atm-cell');
          target?.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, 40);
      } else {
        setTimeout(() => {
          const target = document.querySelector('#sdOptionChainBody .chain-spot-divider-row')
            || document.querySelector('#sdOptionChainBody .atm-row');
          target?.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, 40);
      }
    }
  }

  _syncAppContextForStock() {
    if (!this.app || !this.currentSymbol) return;
    const ch = this.currentChain;
    const ov = this.currentOverview;
    const exp = this.currentExpiry || ch?.selectedExpiry || this.app.currentExpiry;
    if (this.app.currentUnderlying !== this.currentSymbol) {
      this.app.legs = [];
    }
    if (typeof this.app.setAnalyzerContext === 'function') {
      this.app.setAnalyzerContext(this.currentSymbol, {
        expiry: exp,
        chainData: ch || null,
        spotPrice: ch?.spotPrice || ov?.ltp || this.app.spotPrice,
        lotSize: ch?.lotSize || ov?.lotSize || this.app.lotSize,
        strikeGap: ch?.strikeGap || ov?.strikeGap || this.app.strikeGap,
        reloadChain: !ch,
        reconnectStream: true
      });
    } else {
      this.app.currentUnderlying = this.currentSymbol;
      this.app.spotPrice = ch?.spotPrice || ov?.ltp || this.app.spotPrice;
      this.app.lotSize = ch?.lotSize || ov?.lotSize || this.app.lotSize;
      this.app.strikeGap = ch?.strikeGap || ov?.strikeGap || this.app.strikeGap;
      this.app.currentExpiry = exp;
      if (ch) {
        this.app.chainData = ch;
        this.app.availableExpiries = ch.availableExpiries || this.app.availableExpiries;
      }
      this.app.updateSpotMetrics?.();
    }
  }

  _renderOverviewQuote(d) {
    if (!d) return;
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('sdLtp', `₹${Number(d.ltp || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    const chgEl = document.getElementById('sdChange');
    if (chgEl) {
      const chg = Number(d.change || 0);
      const pct = Number(d.changePct || 0);
      chgEl.textContent = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      chgEl.className = chg >= 0 ? 'text-success' : 'text-danger';
    }
    set('sdOpen', `₹${Number(d.open || 0).toFixed(2)}`);
    set('sdHigh', `₹${Number(d.high || 0).toFixed(2)}`);
    set('sdLow', `₹${Number(d.low || 0).toFixed(2)}`);
    set('sdClose', `₹${Number(d.close || 0).toFixed(2)}`);
    set('sdVolume', Number(d.volume || 0).toLocaleString('en-IN'));
  }

  async loadOverview() {
    try {
      const res = await StratXAuth.authFetch(`/api/stocks/${encodeURIComponent(this.currentSymbol)}/overview`);
      if (!res.ok) return;
      const d = await res.json();
      this.currentOverview = d;

      const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      set('sdSymbol', d.symbol);
      set('sdName', d.name || d.symbol);
      const lotBadge = document.getElementById('sdLotBadge');
      if (lotBadge) {
        lotBadge.style.display = d.hasOptions ? 'inline-block' : 'none';
        lotBadge.textContent = `F&O Lot: ${d.lotSize}`;
      }
      const chainBtn = document.getElementById('btnStockChainToggle');
      if (chainBtn) chainBtn.style.display = d.hasOptions ? 'inline-flex' : 'none';
      const noOpt = document.getElementById('sdNoOptionsMsg');
      const ws = document.getElementById('sdChainWorkspace');
      if (noOpt) noOpt.style.display = d.hasOptions ? 'none' : 'block';
      if (ws) ws.style.display = d.hasOptions ? 'grid' : 'none';

      this._renderOverviewQuote(d);
    } catch (e) { /* ignore */ }
  }

  async loadCandles() {
    try {
      const res = await StratXAuth.authFetch(`/api/stocks/${encodeURIComponent(this.currentSymbol)}/candles?interval=${encodeURIComponent(this.currentInterval)}`);
      if (!res.ok) return;
      const data = await res.json();
      const srcEl = document.getElementById('sdChartSource');
      const intLabels = { FIVE_MINUTE: '5m', FIFTEEN_MINUTE: '15m', ONE_HOUR: '1h', ONE_DAY: '1D' };
      if (srcEl) srcEl.textContent = `${data.source || 'Live Candles'} (${intLabels[this.currentInterval] || this.currentInterval})`;
      this._lastCandles = Array.isArray(data.candles) ? data.candles : [];
      this.drawCandlesChart(this._lastCandles);
    } catch (e) { /* ignore */ }
  }

  drawCandlesChart(candles) {
    const canvas = document.getElementById('stockOverviewCanvas');
    if (!canvas || !Array.isArray(candles) || candles.length === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.parentElement?.clientWidth - 16 || 320;
    const h = 260;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const vis = candles.slice(-70);
    const highs = vis.map(c => c.high);
    const lows = vis.map(c => c.low);
    const maxP = Math.max(...highs);
    const minP = Math.min(...lows);
    const padL = 8, padR = 54, padT = 12, padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const span = Math.max(0.5, maxP - minP);
    const yOf = (p) => padT + ((maxP - p) / span) * plotH;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)';
    ctx.fillStyle = isLight ? '#57606a' : '#8b949e';
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let i = 0; i <= 4; i++) {
      const p = minP + (span * i) / 4;
      const y = yOf(p);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(`₹${p.toFixed(1)}`, w - padR + 4, y + 3);
    }

    const step = plotW / Math.max(1, vis.length);
    const bodyW = Math.max(2, Math.min(9, step * 0.62));
    vis.forEach((c, i) => {
      const cx = padL + i * step + step / 2;
      const bull = c.close >= c.open;
      const col = bull ? '#2ea043' : '#f85149';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(cx, yOf(c.high));
      ctx.lineTo(cx, yOf(c.low));
      ctx.stroke();
      const yO = yOf(c.open);
      const yC = yOf(c.close);
      ctx.fillRect(cx - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.5, Math.abs(yC - yO)));
    });
  }

  async loadFundamentals() {
    const box = document.getElementById('sdFundamentalsContent');
    if (!box) return;
    box.innerHTML = '<div style="grid-column:1/-1; color:var(--text-muted); padding:12px;">Loading fundamentals...</div>';
    try {
      const res = await StratXAuth.authFetch(`/api/stocks/${encodeURIComponent(this.currentSymbol)}/fundamentals`);
      const d = await res.json();
      const fmtCr = (v) => v ? `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr` : '--';
      const fmtNum = (v, suffix = '') => (v !== null && v !== undefined) ? `${v}${suffix}` : '--';
      const cards = [
        ['Sector', d.sector || '--'],
        ['Industry', d.industry || '--'],
        ['Market Cap', fmtCr(d.marketCap)],
        ['P/E Ratio', fmtNum(d.peRatio)],
        ['Forward P/E', fmtNum(d.forwardPe)],
        ['P/B Ratio', fmtNum(d.pbRatio)],
        ['EPS (TTM)', d.eps !== null ? `₹${d.eps}` : '--'],
        ['ROE', fmtNum(d.roe, '%')],
        ['Dividend Yield', fmtNum(d.dividendYield, '%')],
        ['52W High', d.week52High !== null ? `₹${d.week52High}` : '--'],
        ['52W Low', d.week52Low !== null ? `₹${d.week52Low}` : '--'],
        ['Book Value / Beta', `${d.bookValue !== null ? `₹${d.bookValue}` : '--'} / ${fmtNum(d.beta)}`]
      ];
      box.innerHTML = cards.map(([k, v]) => `<div class="stock-fund-card"><span>${k}</span><strong>${v}</strong></div>`).join('');
    } catch (e) {
      box.innerHTML = '<div style="grid-column:1/-1; color:var(--text-muted); padding:12px;">Fundamentals unavailable right now.</div>';
    }
  }

  async loadTechnicals() {
    const box = document.getElementById('sdTechnicalsContent');
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted); padding:12px;">Computing technical indicators...</div>';
    try {
      const res = await StratXAuth.authFetch(`/api/stocks/${encodeURIComponent(this.currentSymbol)}/technicals`);
      const d = await res.json();
      const sigCls = (d.signal || '').includes('Buy') || d.signal === 'Bullish'
        ? 'text-success'
        : ((d.signal || '').includes('Sell') || d.signal === 'Bearish' ? 'text-danger' : '');
      const pv = d.pivots || {};
      box.innerHTML = `
        <div class="stock-tech-grid">
          <div class="stock-tech-card">
            <div style="font-size:11px; color:var(--text-muted); margin-bottom:4px;">OVERALL SIGNAL (${d.source || 'Daily'})</div>
            <strong class="${sigCls}" style="font-size:20px;">${d.signal || 'Neutral'}</strong>
            <div style="font-size:11px; color:var(--text-muted); margin-top:6px;">Bullish: ${d.bullishCount || 0} • Bearish: ${d.bearishCount || 0}</div>
          </div>
          <div class="stock-tech-card">
            <div style="font-size:11px; color:var(--text-muted); margin-bottom:6px;">MOMENTUM &amp; MOVING AVERAGES</div>
            <div style="font-size:12px; display:grid; grid-template-columns:1fr 1fr; gap:4px;">
              <span>RSI (14): <strong>${d.rsi14 ?? '--'}</strong></span>
              <span>EMA 20: <strong>${d.ema20 ? `₹${d.ema20}` : '--'}</strong></span>
              <span>EMA 50: <strong>${d.ema50 ? `₹${d.ema50}` : '--'}</strong></span>
              <span>EMA 200: <strong>${d.ema200 ? `₹${d.ema200}` : '--'}</strong></span>
              <span>MACD: <strong>${d.macd ?? '--'}</strong></span>
              <span>Signal: <strong>${d.macdSignal ?? '--'}</strong></span>
            </div>
          </div>
          <div class="stock-tech-card">
            <div style="font-size:11px; color:var(--text-muted); margin-bottom:6px;">CLASSIC PIVOT LEVELS</div>
            <div style="font-size:12px; display:grid; grid-template-columns:1fr 1fr; gap:4px;">
              <span>R2: <strong class="text-danger">₹${pv.r2 ?? '--'}</strong></span>
              <span>R1: <strong class="text-danger">₹${pv.r1 ?? '--'}</strong></span>
              <span>Pivot: <strong>₹${pv.p ?? '--'}</strong></span>
              <span>S1: <strong class="text-success">₹${pv.s1 ?? '--'}</strong></span>
              <span>S2: <strong class="text-success">₹${pv.s2 ?? '--'}</strong></span>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      box.innerHTML = '<div style="color:var(--text-muted); padding:12px;">Technical indicators unavailable right now.</div>';
    }
  }

  async loadStockChain() {
    if (!this.currentSymbol) return;
    try {
      const res = await StratXAuth.authFetch(`/api/option-chain?symbol=${encodeURIComponent(this.currentSymbol)}&expiry=${encodeURIComponent(this.currentExpiry || '')}`);
      if (!res.ok) return;
      const data = await res.json();
      this.applyStockChain(data);
    } catch (e) { /* ignore */ }
  }

  connectStockStream() {
    this.closeStream();
    if (!this.app?.isMarketOpen?.() || !this.currentSymbol) return;
    const token = StratXAuth.getToken();
    if (!token) return;
    const hasOptions = Boolean(this.currentOverview?.hasOptions);
    const url = hasOptions
      ? `/api/market-stream?symbol=${encodeURIComponent(this.currentSymbol)}&expiry=${encodeURIComponent(this.currentExpiry || '')}&token=${encodeURIComponent(token)}`
      : `/api/stocks/${encodeURIComponent(this.currentSymbol)}/stream?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    this.eventSource = es;
    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (hasOptions) {
          this.applyStockChain(data);
        } else if (data?.symbol === this.currentSymbol) {
          this.currentOverview = { ...(this.currentOverview || {}), ...data };
          this._renderOverviewQuote(data);
        }
      } catch (e) { /* ignore */ }
    };
    es.onerror = () => {
      if (this.eventSource === es) {
        es.close();
        this.eventSource = null;
      }
    };
  }

  closeStream() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  applyStockChain(data) {
    if (!data || data.symbol !== this.currentSymbol) return;
    this.currentChain = data;

    // Update live stock header LTP & chain stats
    const ltpEl = document.getElementById('sdLtp');
    if (ltpEl && data.spotPrice) {
      ltpEl.textContent = `₹${Number(data.spotPrice).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('sdChainPcr', data.pcr ?? '--');
    set('sdChainMaxPain', data.maxPainStrike ? `₹${Number(data.maxPainStrike).toLocaleString('en-IN')}` : '--');
    set('sdChainTotalCeOi', Number(data.totalCeOi || 0).toLocaleString('en-IN'));
    set('sdChainTotalPeOi', Number(data.totalPeOi || 0).toLocaleString('en-IN'));

    const expSel = document.getElementById('sdExpirySelect');
    if (expSel && Array.isArray(data.availableExpiries) && expSel.options.length === 0) {
      expSel.innerHTML = data.availableExpiries.map(e => `<option value="${e.formatted}">${e.formatted} (${e.daysToExpiry} DTE)</option>`).join('');
      this.currentExpiry = data.selectedExpiry;
      expSel.value = this.currentExpiry;
    }

    const showGreeks = Boolean(document.getElementById('sdChkShowGreeks')?.checked);
    if (this.chainManager) {
      this.chainManager.render(data, showGreeks);
    }
    if (window.innerWidth <= 768 && this.mobileChain) {
      this.mobileChain.render(data);
    }
  }

  async handleChainAction(mode, optionType, strike) {
    const row = this.currentChain?.chain?.find(r => Number(r.strike) === Number(strike));
    if (!row) return;
    const optType = (optionType || 'CE').toUpperCase();
    const side = optType === 'PE' ? row.pe : row.ce;
    const price = parseFloat(Number(side?.ltp || 0).toFixed(2));
    const iv = parseFloat(Number(side?.iv || 20).toFixed(1));
    const exp = this.currentExpiry || this.currentChain?.selectedExpiry || 'Current';
    const lotSize = this.currentChain?.lotSize || this.currentOverview?.lotSize || 1;
    const spotPrice = this.currentChain?.spotPrice || this.currentOverview?.ltp || 1000;

    if (mode === 'PAPER') {
      await this.app?.paperTrading?.placeSingleOrder({
        symbol: this.currentSymbol,
        expiry: exp,
        strike: Number(strike),
        optionType: optType,
        action: 'BUY',
        lots: 1,
        lotSize,
        price,
        iv,
        strategyName: `${this.currentSymbol} Stock Option`
      });
      return;
    }

    // Sync main Payoff Analyzer context to this Stock and add the option leg directly to the Payoff Chart
    if (this.app) {
      if (this.app.currentUnderlying !== this.currentSymbol) {
        this.app.legs = [];
      }
      if (typeof this.app.setAnalyzerContext === 'function') {
        await this.app.setAnalyzerContext(this.currentSymbol, {
          expiry: exp,
          chainData: this.currentChain || null,
          spotPrice,
          lotSize,
          strikeGap: this.currentChain?.strikeGap || this.currentOverview?.strikeGap || 10,
          reloadChain: !this.currentChain,
          reconnectStream: true
        });
      }

      this.app.addLeg({
        action: mode === 'SELL' ? 'SELL' : 'BUY',
        optionType: optType,
        strike: Number(strike),
        expiry: exp,
        lots: 1,
        price,
        iv,
        daysToExpiry: this.currentChain?.daysToExpiry || 7
      });
    }
  }
}
