/**
 * Quick Chain Drawer — Groww-Style Option Chain
 * - Clean 3-column layout: Call Price (+% chg) | Strike + Dual OI Bar | Put Price (+% chg)
 * - Floating Spot Price pill divider between ITM/OTM strikes
 * - Independent horizontal scroll for Call/Put Greeks when Greeks toggle is enabled (anchored on Price)
 * - Bottom trade card with Lot stepper, Paper Balance, Approx Margin, and Buy / Sell action
 */

class QuickChainDrawer {
  constructor(app) {
    this.app = app;
    this.drawer = document.getElementById('quickChainDrawer');
    this.backdrop = document.getElementById('quickChainBackdrop');
    this.body = document.getElementById('quickChainDrawerBody');
    this.isOpen = false;
    this.showGreeks = false;
    this.selected = null; // { strike, optionType, price, iv, lots, action }
    this.renderedKey = null;
    this.initEvents();
  }

  initEvents() {
    document.getElementById('btnOpenQuickChain')?.addEventListener('click', () => this.open());
    const fab = document.getElementById('mobileChainFab');
    if (fab) {
      this._initDraggableFab(fab);
    }
    document.getElementById('btnCloseQuickChain')?.addEventListener('click', () => this.close());
    this.backdrop?.addEventListener('click', () => this.close());

    const btnGreeks = document.getElementById('btnToggleQuickGreeks');
    if (btnGreeks) {
      btnGreeks.addEventListener('click', () => {
        this.showGreeks = !this.showGreeks;
        btnGreeks.classList.toggle('active', this.showGreeks);
        this.renderedKey = null;
        this.render(this.app.chainData);
      });
    }
  }

  _initDraggableFab(fab) {
    const STORAGE_KEY = 'stratx_chain_fab_pos';
    const margin = 8;
    let suppressNextClick = false;

    const applyPos = (left, top) => {
      const w = fab.offsetWidth || 84;
      const h = fab.offsetHeight || 44;
      const maxX = Math.max(margin, window.innerWidth - w - margin);
      const maxY = Math.max(margin, window.innerHeight - h - margin);
      const clampedX = Math.min(Math.max(margin, left), maxX);
      const clampedY = Math.min(Math.max(margin, top), maxY);
      fab.style.left = `${Math.round(clampedX)}px`;
      fab.style.top = `${Math.round(clampedY)}px`;
      fab.style.right = 'auto';
      fab.style.bottom = 'auto';
      return { left: Math.round(clampedX), top: Math.round(clampedY) };
    };

    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        applyPos(saved.left, saved.top);
      }
    } catch { /* ignore */ }

    let dragging = false;
    let didDrag = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const rect = fab.getBoundingClientRect();
      dragging = true;
      didDrag = false;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      fab.setPointerCapture?.(e.pointerId);
    });

    fab.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!didDrag && Math.hypot(dx, dy) > 6) {
        didDrag = true;
        fab.classList.add('dragging');
      }
      if (didDrag) {
        applyPos(origLeft + dx, origTop + dy);
      }
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      fab.classList.remove('dragging');
      if (fab.hasPointerCapture?.(e.pointerId)) {
        fab.releasePointerCapture(e.pointerId);
      }
      if (didDrag) {
        suppressNextClick = true;
        const rect = fab.getBoundingClientRect();
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
        } catch { /* ignore */ }
      }
    };

    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', endDrag);

    fab.addEventListener('click', (e) => {
      if (suppressNextClick) {
        suppressNextClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.toggle();
    });

    window.addEventListener('resize', () => {
      if (fab.style.left && fab.style.top) {
        applyPos(parseFloat(fab.style.left), parseFloat(fab.style.top));
      }
    });
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    if (!this.drawer || window.innerWidth > 768) return;
    this.isOpen = true;
    this.drawer.classList.add('open');
    this.backdrop?.classList.add('active');
    this.render(this.app.chainData);
    setTimeout(() => {
      const target = this.body?.querySelector('.qc-spot-divider') || this.body?.querySelector('.qc-atm-cell');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
  }

  close() {
    this.isOpen = false;
    this.drawer?.classList.remove('open');
    this.backdrop?.classList.remove('active');
  }

  selectOption(strike, optionType) {
    if (this.selected && this.selected.strike === strike && this.selected.optionType === optionType) {
      this.selected = null;
      this.body?.querySelectorAll('.qc-price-cell.selected').forEach(el => el.classList.remove('selected'));
      this.renderActionBar();
      return;
    }

    const row = this.app.chainData?.chain?.find(r => r.strike === strike);
    if (!row) return;
    const side = optionType === 'CE' ? row.ce : row.pe;
    this.selected = {
      strike,
      optionType,
      price: side.ltp,
      iv: side.iv,
      lots: this.selected?.lots || 1,
      action: this.selected?.action || 'BUY'
    };

    this.body?.querySelectorAll('.qc-price-cell.selected').forEach(el => el.classList.remove('selected'));
    this.body?.querySelector(`.qc-price-cell[data-strike="${strike}"][data-type="${optionType}"]`)?.classList.add('selected');
    this.renderActionBar();
  }

  setAction(action) {
    if (!this.selected) return;
    this.selected.action = action;
    this.renderActionBar();
  }

  stepLots(delta) {
    if (!this.selected) return;
    this.selected.lots = Math.max(1, Math.min(100, (this.selected.lots || 1) + delta));
    this.renderActionBar();
  }

  executeSelected() {
    if (!this.selected) return;
    const row = this.app.chainData?.chain?.find(r => r.strike === this.selected.strike);
    const liveSide = row ? (this.selected.optionType === 'CE' ? row.ce : row.pe) : null;
    const price = liveSide ? liveSide.ltp : this.selected.price;
    const iv = liveSide ? liveSide.iv : this.selected.iv;
    const lots = this.selected.lots || 1;
    for (let i = 0; i < 1; i++) {
      this.app.addLeg({
        action: this.selected.action,
        optionType: this.selected.optionType,
        strike: this.selected.strike,
        expiry: this.app.currentExpiry || this.app.chainData?.selectedExpiry,
        lots,
        price,
        iv: iv || 14.5,
        daysToExpiry: this.app.chainData?.daysToExpiry || 7
      });
    }
    this.app.showToast(`${this.selected.action} ${lots} lot ${this.app.currentUnderlying} ${this.selected.strike} ${this.selected.optionType} @ ₹${price}`, 'success');
    this.renderedKey = null;
    this.render(this.app.chainData);
  }

  renderActionBar() {
    const bar = document.getElementById('qcActionBar');
    if (!bar) return;
    if (!this.selected) {
      bar.style.display = 'none';
      return;
    }

    const lotSize = this.app.lotSize || this.app.chainData?.lotSize || 75;
    const qty = (this.selected.lots || 1) * lotSize;
    const isBuy = this.selected.action === 'BUY';
    const balance = this.app.paperTrading?.status?.availableFund ?? 1000000;
    const approxReq = isBuy
      ? Math.round(this.selected.price * qty)
      : Math.round((this.app.spotPrice || 25000) * qty * 0.12);

    bar.style.display = 'flex';
    bar.innerHTML = `
      <div class="qc-card-top">
        <div class="qc-card-contract">
          <strong>${this.selected.strike.toLocaleString('en-IN')} ${this.selected.optionType === 'CE' ? 'Call' : 'Put'}</strong>
          <span class="qc-card-ltp">₹${this.selected.price.toFixed(2)}</span>
        </div>
        <div class="qc-side-toggle">
          <button type="button" class="qc-side-btn ${isBuy ? 'active-buy' : ''}" onclick="window.app.quickChainDrawer.setAction('BUY')">Buy</button>
          <button type="button" class="qc-side-btn ${!isBuy ? 'active-sell' : ''}" onclick="window.app.quickChainDrawer.setAction('SELL')">Sell</button>
        </div>
      </div>
      <div class="qc-card-meta">
        <span>Paper Balance: <strong>₹${balance.toLocaleString('en-IN')}</strong></span>
        <span>Approx req: <strong>₹${approxReq.toLocaleString('en-IN')}</strong></span>
      </div>
      <div class="qc-card-actions">
        <div class="qc-qty-stepper">
          <button type="button" onclick="window.app.quickChainDrawer.stepLots(-1)">−</button>
          <span>${qty} (${this.selected.lots}L)</span>
          <button type="button" onclick="window.app.quickChainDrawer.stepLots(1)">+</button>
        </div>
        <button type="button" class="qc-submit-btn ${isBuy ? 'buy' : 'sell'}" onclick="window.app.quickChainDrawer.executeSelected()">
          ${isBuy ? 'Buy' : 'Sell'}
        </button>
      </div>
    `;
  }

  render(chainData) {
    if (!this.isOpen || !this.body) return;
    const titleEl = document.querySelector('#quickChainDrawer .qc-drawer-title');
    const subEl = document.getElementById('quickChainSub');
    if (titleEl && chainData) titleEl.textContent = chainData.underlyingName || chainData.symbol;
    if (subEl && chainData) subEl.textContent = `${chainData.selectedExpiry || ''} • Spot ₹${(chainData.spotPrice || 0).toLocaleString('en-IN')}`;

    if (!chainData || !Array.isArray(chainData.chain) || chainData.chain.length === 0) {
      this.body.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);">Loading option chain...</div>';
      return;
    }

    const fmtOi = (v) => {
      const n = Number(v) || 0;
      return n >= 100000 ? `${(n / 100000).toFixed(1)}L` : n.toLocaleString('en-IN');
    };
    const fmtPct = (side) => {
      const ltp = Number(side.ltp) || 0;
      const chg = Number(side.change) || 0;
      const prev = ltp - chg;
      const pct = prev > 0 ? (chg / prev) * 100 : 0;
      const cls = pct >= 0 ? 'text-success' : 'text-danger';
      return { text: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, cls };
    };

    const gOn = this.showGreeks;
    const spot = Number(chainData.spotPrice) || 0;
    const spotInsertIdx = chainData.chain.findIndex(r => r.strike > spot);
    const chgPct = Number(chainData.changePct) || 0;
    const chgPts = spot > 0 ? ((spot * chgPct) / 100).toFixed(2) : '0.00';
    const spotPill = `${spot.toLocaleString('en-IN')} | ${chgPct >= 0 ? '+' : ''}${chgPts} (${chgPct >= 0 ? '+' : ''}${chgPct}%)`;
    const structKey = `${chainData.symbol}|${chainData.selectedExpiry}|${chainData.chain.length}|${gOn ? 1 : 0}|${spotInsertIdx}`;

    if (this.renderedKey === structKey) {
      const spotPillEl = this.body.querySelector('.qc-spot-pill');
      if (spotPillEl) spotPillEl.textContent = spotPill;
      chainData.chain.forEach(r => {
        const ceCell = this.body.querySelector(`.qc-price-cell[data-strike="${r.strike}"][data-type="CE"]`);
        const peCell = this.body.querySelector(`.qc-price-cell[data-strike="${r.strike}"][data-type="PE"]`);
        if (ceCell) {
          const p = fmtPct(r.ce);
          ceCell.querySelector('.qc-ltp').textContent = `₹${r.ce.ltp.toFixed(2)}`;
          const pctEl = ceCell.querySelector('.qc-pct');
          if (pctEl) { pctEl.textContent = p.text; pctEl.className = `qc-pct ${p.cls}`; }
        }
        if (peCell) {
          const p = fmtPct(r.pe);
          peCell.querySelector('.qc-ltp').textContent = `₹${r.pe.ltp.toFixed(2)}`;
          const pctEl = peCell.querySelector('.qc-pct');
          if (pctEl) { pctEl.textContent = p.text; pctEl.className = `qc-pct ${p.cls}`; }
        }
        if (this.selected && this.selected.strike === r.strike) {
          this.selected.price = this.selected.optionType === 'CE' ? r.ce.ltp : r.pe.ltp;
          const barLtp = document.querySelector('#qcActionBar .qc-card-ltp');
          if (barLtp) barLtp.textContent = `₹${this.selected.price.toFixed(2)}`;
        }
      });
      return;
    }

    this.renderedKey = structKey;
    const prevScrollTop = this.body.querySelector('.qc-vertical-scroll')?.scrollTop ?? null;
    const maxOi = Math.max(1, ...chainData.chain.map(r => Math.max(r.ce.oi || 0, r.pe.oi || 0)));

    const ceHead = `
      <div class="qc-col-head qc-ce-grid ${gOn ? 'with-greeks' : ''}">
        ${gOn ? '<span>OI</span><span>IV%</span><span>VEGA</span><span>GAMMA</span><span>THETA</span><span>DELTA</span>' : ''}
        <span class="qc-head-ltp qc-ce-ltp-hdr">Call Price</span>
      </div>
    `;
    const peHead = `
      <div class="qc-col-head qc-pe-grid ${gOn ? 'with-greeks' : ''}">
        <span class="qc-head-ltp qc-pe-ltp-hdr">Put Price</span>
        ${gOn ? '<span>DELTA</span><span>THETA</span><span>GAMMA</span><span>VEGA</span><span>IV%</span><span>OI</span>' : ''}
      </div>
    `;

    let ceRows = '';
    let peRows = '';
    let strikeRows = '';

    chainData.chain.forEach((r, idx) => {
      if (idx === spotInsertIdx) {
        ceRows += `<div class="qc-spot-gap"></div>`;
        peRows += `<div class="qc-spot-gap"></div>`;
        strikeRows += `<div class="qc-spot-divider"><span class="qc-spot-pill">${spotPill}</span></div>`;
      }

      const cePct = fmtPct(r.ce);
      const pePct = fmtPct(r.pe);
      const isItmCe = r.strike < spot;
      const isItmPe = r.strike > spot;
      const isSelCe = this.selected?.strike === r.strike && this.selected?.optionType === 'CE';
      const isSelPe = this.selected?.strike === r.strike && this.selected?.optionType === 'PE';
      const ceOiPct = Math.min(100, Math.round(((r.ce.oi || 0) / maxOi) * 100));
      const peOiPct = Math.min(100, Math.round(((r.pe.oi || 0) / maxOi) * 100));

      ceRows += `
        <div class="qc-col-row qc-ce-grid ${gOn ? 'with-greeks' : ''} ${isItmCe ? 'qc-itm-bg' : ''}">
          ${gOn ? `
            <span class="qc-gval">${fmtOi(r.ce.oi)}</span>
            <span class="qc-gval">${r.ce.iv}%</span>
            <span class="qc-gval">${r.ce.vega}</span>
            <span class="qc-gval">${r.ce.gamma}</span>
            <span class="qc-gval">${r.ce.theta}</span>
            <span class="qc-gval">${r.ce.delta}</span>
          ` : ''}
          <div class="qc-price-cell qc-ce-price ${isSelCe ? 'selected' : ''}" data-strike="${r.strike}" data-type="CE" onclick="window.app.quickChainDrawer.selectOption(${r.strike},'CE')">
            <div class="qc-price-stack">
              <span class="qc-ltp">₹${r.ce.ltp.toFixed(2)}</span>
              <span class="qc-pct ${cePct.cls}">${cePct.text}</span>
            </div>
          </div>
        </div>
      `;

      peRows += `
        <div class="qc-col-row qc-pe-grid ${gOn ? 'with-greeks' : ''} ${isItmPe ? 'qc-itm-bg' : ''}">
          <div class="qc-price-cell qc-pe-price ${isSelPe ? 'selected' : ''}" data-strike="${r.strike}" data-type="PE" onclick="window.app.quickChainDrawer.selectOption(${r.strike},'PE')">
            <div class="qc-price-stack" style="align-items:flex-end;">
              <span class="qc-ltp">₹${r.pe.ltp.toFixed(2)}</span>
              <span class="qc-pct ${pePct.cls}">${pePct.text}</span>
            </div>
          </div>
          ${gOn ? `
            <span class="qc-gval">${r.pe.delta}</span>
            <span class="qc-gval">${r.pe.theta}</span>
            <span class="qc-gval">${r.pe.gamma}</span>
            <span class="qc-gval">${r.pe.vega}</span>
            <span class="qc-gval">${r.pe.iv}%</span>
            <span class="qc-gval">${fmtOi(r.pe.oi)}</span>
          ` : ''}
        </div>
      `;

      strikeRows += `
        <div class="qc-col-row qc-strike-row ${r.strike === chainData.atmStrike ? 'qc-atm-cell' : ''}">
          <span class="qc-strike-num">${r.strike.toLocaleString('en-IN')}</span>
          <div class="qc-oi-dual">
            <div class="qc-oi-left"><span style="width:${ceOiPct}%"></span></div>
            <div class="qc-oi-right"><span style="width:${peOiPct}%"></span></div>
          </div>
        </div>
      `;
    });

    this.body.innerHTML = `
      <div class="qc-fixed-header-row">
        <div class="qc-head-scroll" id="qcHeadCe">${ceHead}</div>
        <div class="qc-col-strike"><div class="qc-col-head">${chainData.selectedExpiry?.slice(0, 6) || 'STRIKE'}</div></div>
        <div class="qc-head-scroll" id="qcHeadPe">${peHead}</div>
      </div>
      <div class="qc-vertical-scroll">
        <div class="qc-groww-wrap">
          <div class="qc-col-scroll qc-col-ce" id="qcBodyCe">${ceRows}</div>
          <div class="qc-col-strike">${strikeRows}</div>
          <div class="qc-col-scroll qc-col-pe" id="qcBodyPe">${peRows}</div>
        </div>
      </div>
      <div class="qc-action-bar" id="qcActionBar" style="display:none;"></div>
    `;

    const hCe = document.getElementById('qcHeadCe');
    const bCe = document.getElementById('qcBodyCe');
    const hPe = document.getElementById('qcHeadPe');
    const bPe = document.getElementById('qcBodyPe');
    const vScroll = this.body.querySelector('.qc-vertical-scroll');

    if (vScroll && prevScrollTop !== null) {
      vScroll.scrollTop = prevScrollTop;
    }

    if (bCe && hCe) {
      bCe.addEventListener('scroll', () => { hCe.scrollLeft = bCe.scrollLeft; }, { passive: true });
      const anchorCe = () => { bCe.scrollLeft = bCe.scrollWidth; hCe.scrollLeft = bCe.scrollLeft; };
      anchorCe();
      requestAnimationFrame(anchorCe);
    }
    if (bPe && hPe) {
      bPe.addEventListener('scroll', () => { hPe.scrollLeft = bPe.scrollLeft; }, { passive: true });
      bPe.scrollLeft = 0;
      hPe.scrollLeft = 0;
    }
    this.renderActionBar();
  }
}
