/**
 * Interactive Position Chart & Visual SL/Target Selector
 * Supports Pan/Move (X & Y), Hover OHLC readout, Touch-and-Hold dotted crosshair,
 * Pinch-to-Zoom (thumbs), and Click/Drag Stop-Loss & Target levels.
 */

class PositionChartManager {
  constructor(app) {
    this.app = app;
    this.modal = document.getElementById('positionChartModal');
    this.canvas = document.getElementById('positionChartCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.pos = null;
    this.indexSymbol = null;
    this.candles = [];
    this.slPrice = null;
    this.targetPrice = null;
    this.trailPercent = null;

    // View transform state
    this.zoomScale = 1.0;     // Y-axis zoom (>1 zooms out)
    this.visibleCount = 60;   // X-axis visible candles
    this.panOffsetX = 0;      // Candle offset from right edge
    this.panOffsetY = 0;      // Price shift in ₹

    // Interaction state
    this.activeTool = 'pan';  // 'pan' | 'target' | 'sl'
    this.dragging = null;     // 'pan' | 'target' | 'sl' | null
    this.dragStart = null;
    this.hoverPos = null;
    this.touchCrosshair = false;
    this.holdTimer = null;
    this.pinchStartDist = null;
    this.pinchStartZoom = null;
    this.pinchStartVisible = null;
    this.plotBounds = null;

    this.initEvents();
  }

  initEvents() {
    document.getElementById('btnClosePosChartModal')?.addEventListener('click', () => this.close(true));
    document.getElementById('btnApplyPosChartRisk')?.addEventListener('click', () => this.applyRisk());

    document.getElementById('btnChartToolPan')?.addEventListener('click', () => this.setTool('pan'));
    document.getElementById('btnChartToolTarget')?.addEventListener('click', () => this.setTool('target'));
    document.getElementById('btnChartToolSl')?.addEventListener('click', () => this.setTool('sl'));
    document.getElementById('btnChartClearLevels')?.addEventListener('click', () => {
      this.slPrice = null;
      this.targetPrice = null;
      this.trailPercent = null;
      const trlIn = document.getElementById('posChartTrlPctInput');
      if (trlIn) trlIn.value = '';
      this.updateSummary();
      this.render();
    });

    document.getElementById('btnPosChartZoomOut')?.addEventListener('click', () => {
      this.zoomScale = Math.min(8, parseFloat((this.zoomScale * 1.35).toFixed(2)));
      this.visibleCount = Math.min(Math.max(15, this.candles.length), Math.round(this.visibleCount * 1.25));
      this.render();
    });
    document.getElementById('btnPosChartZoomIn')?.addEventListener('click', () => {
      this.zoomScale = Math.max(0.35, parseFloat((this.zoomScale / 1.35).toFixed(2)));
      this.visibleCount = Math.max(15, Math.round(this.visibleCount / 1.25));
      this.render();
    });
    document.getElementById('btnPosChartZoomReset')?.addEventListener('click', () => {
      this.zoomScale = 1.0;
      this.visibleCount = Math.min(60, Math.max(20, this.candles.length));
      this.panOffsetX = 0;
      this.panOffsetY = 0;
      this.render();
    });

    // Sync manual price & % inputs inside the chart modal
    const tgtPriceIn = document.getElementById('posChartTgtPriceInput');
    const tgtPctIn = document.getElementById('posChartTgtPctInput');
    const slPriceIn = document.getElementById('posChartSlPriceInput');
    const slPctIn = document.getElementById('posChartSlPctInput');
    const trlPctIn = document.getElementById('posChartTrlPctInput');

    tgtPriceIn?.addEventListener('input', () => {
      const v = Number(tgtPriceIn.value);
      this.targetPrice = Number.isFinite(v) && v > 0 ? v : null;
      this.updateSummary('tgtPrice');
      this.render();
    });
    tgtPctIn?.addEventListener('input', () => {
      const pct = Number(tgtPctIn.value);
      if (this.pos && Number.isFinite(pct) && pct > 0) {
        const entry = Number(this.pos.entryPrice);
        this.targetPrice = parseFloat((this.pos.action === 'BUY' ? entry * (1 + pct / 100) : Math.max(0.05, entry * (1 - pct / 100))).toFixed(2));
      } else {
        this.targetPrice = null;
      }
      this.updateSummary('tgtPct');
      this.render();
    });
    slPriceIn?.addEventListener('input', () => {
      const v = Number(slPriceIn.value);
      this.slPrice = Number.isFinite(v) && v > 0 ? v : null;
      this.updateSummary('slPrice');
      this.render();
    });
    slPctIn?.addEventListener('input', () => {
      const pct = Number(slPctIn.value);
      if (this.pos && Number.isFinite(pct) && pct > 0) {
        const entry = Number(this.pos.entryPrice);
        this.slPrice = parseFloat((this.pos.action === 'BUY' ? Math.max(0.05, entry * (1 - pct / 100)) : entry * (1 + pct / 100)).toFixed(2));
      } else {
        this.slPrice = null;
      }
      this.updateSummary('slPct');
      this.render();
    });
    trlPctIn?.addEventListener('input', () => {
      const pct = Number(trlPctIn.value);
      this.trailPercent = Number.isFinite(pct) && pct > 0 ? pct : null;
    });

    document.getElementById('posChartInterval')?.addEventListener('change', () => {
      if (this.pos || this.indexSymbol) this.loadCandles();
    });

    if (this.canvas) {
      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
        this.visibleCount = Math.max(15, Math.min(Math.max(20, this.candles.length), Math.round(this.visibleCount * factor)));
        this.render();
      }, { passive: false });

      // Mouse events
      this.canvas.addEventListener('mousedown', (e) => this.onMouseDown(e));
      this.canvas.addEventListener('mousemove', (e) => this.onMouseMove(e));
      this.canvas.addEventListener('mouseleave', () => {
        this.hoverPos = null;
        if (!this.dragging) this.render();
      });
      window.addEventListener('mousemove', (e) => {
        if (this.dragging) this.onDragMove(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', () => {
        if (this.dragging) {
          this.dragging = null;
          this.dragStart = null;
          this.updateCursor();
          this.render();
        }
      });

      // Touch events (1-finger pan / drag SL/TGT, touch-and-hold crosshair, 2-finger pinch zoom)
      this.canvas.addEventListener('touchstart', (e) => this.onTouchStart(e), { passive: false });
      this.canvas.addEventListener('touchmove', (e) => this.onTouchMove(e), { passive: false });
      this.canvas.addEventListener('touchend', (e) => this.onTouchEnd(e));
      this.canvas.addEventListener('touchcancel', (e) => this.onTouchEnd(e));
    }

    window.addEventListener('resize', () => {
      if (this.modal?.classList.contains('active')) this.render();
    });
  }

  setTool(tool) {
    this.activeTool = tool;
    document.getElementById('btnChartToolPan')?.classList.toggle('active', tool === 'pan');
    document.getElementById('btnChartToolTarget')?.classList.toggle('active', tool === 'target');
    document.getElementById('btnChartToolSl')?.classList.toggle('active', tool === 'sl');
    this.updateCursor();
  }

  updateCursor() {
    if (!this.canvas) return;
    if (this.dragging === 'pan') this.canvas.style.cursor = 'grabbing';
    else if (this.activeTool === 'pan') this.canvas.style.cursor = 'grab';
    else this.canvas.style.cursor = 'crosshair';
  }

  setChartUiMode(isIndex) {
    const showRisk = isIndex ? 'none' : '';
    document.getElementById('btnChartToolTarget')?.style && (document.getElementById('btnChartToolTarget').style.display = showRisk);
    document.getElementById('btnChartToolSl')?.style && (document.getElementById('btnChartToolSl').style.display = showRisk);
    document.getElementById('btnChartClearLevels')?.style && (document.getElementById('btnChartClearLevels').style.display = showRisk);
    const inputsGrid = document.querySelector('#positionChartModal .pos-chart-inputs-grid');
    if (inputsGrid) inputsGrid.style.display = showRisk;
    const applyBtn = document.getElementById('btnApplyPosChartRisk');
    if (applyBtn) applyBtn.style.display = showRisk;
    const pill = document.querySelector('#positionChartModal .paper-pill');
    if (pill) pill.textContent = isIndex ? 'LIVE INDEX CHART' : 'DRAG OR CLICK TO SET SL / TARGET';
  }

  async openIndex(symbol, spotPrice) {
    this.openedFromChain = Boolean(this.app?.quickChainDrawer?.isOpen);
    this.app?.quickChainDrawer?.close();
    this.pos = null;
    this.indexSymbol = String(symbol || 'NIFTY').toUpperCase();
    this.indexSpot = Number(spotPrice) || 25000;
    this.dragging = null;
    this.zoomScale = 1.0;
    this.panOffsetX = 0;
    this.panOffsetY = 0;
    this.visibleCount = 60;
    this.hoverPos = null;
    this.touchCrosshair = false;
    this.slPrice = null;
    this.targetPrice = null;

    const titleEl = document.getElementById('posChartTitle');
    if (titleEl) titleEl.textContent = `${this.indexSymbol} Spot Index`;
    this.setChartUiMode(true);
    this.setTool('pan');
    this.modal?.classList.add('active');
    await this.loadCandles();
  }

  async open(pos) {
    this.openedFromChain = Boolean(this.app?.quickChainDrawer?.isOpen);
    this.app?.quickChainDrawer?.close();
    this.indexSymbol = null;
    this.pos = pos;
    this.setChartUiMode(false);
    this.dragging = null;
    this.zoomScale = 1.0;
    this.panOffsetX = 0;
    this.panOffsetY = 0;
    this.visibleCount = 60;
    this.hoverPos = null;
    this.touchCrosshair = false;

    const entry = Number(pos.entryPrice);
    const isBuy = pos.action === 'BUY';

    this.slPrice = pos.slPercent > 0
      ? parseFloat((isBuy ? entry * (1 - pos.slPercent / 100) : entry * (1 + pos.slPercent / 100)).toFixed(2))
      : null;
    this.targetPrice = pos.targetPercent > 0
      ? parseFloat((isBuy ? entry * (1 + pos.targetPercent / 100) : Math.max(0.05, entry * (1 - pos.targetPercent / 100))).toFixed(2))
      : null;
    this.trailPercent = pos.trailPercent > 0 ? Number(pos.trailPercent) : null;
    const trlIn = document.getElementById('posChartTrlPctInput');
    if (trlIn) trlIn.value = this.trailPercent ?? '';

    const titleEl = document.getElementById('posChartTitle');
    if (titleEl) {
      titleEl.textContent = `${pos.symbol} ${pos.strike} ${pos.optionType} (${pos.action} ${pos.lots} Lot)`;
    }

    this.setTool('pan');
    this.modal?.classList.add('active');
    this.updateSummary();
    await this.loadCandles();
  }

  close(reopenChain = false) {
    this.modal?.classList.remove('active');
    this.dragging = null;
    this.touchCrosshair = false;
    clearTimeout(this.holdTimer);
    if (reopenChain && (this.openedFromChain || this.indexSymbol)) {
      this.app?.quickChainDrawer?.open();
    }
  }

  async loadCandles() {
    if (!this.pos && !this.indexSymbol) return;
    const interval = document.getElementById('posChartInterval')?.value || 'FIVE_MINUTE';
    const srcEl = document.getElementById('posChartSource');
    if (srcEl) srcEl.textContent = 'Loading candles...';

    try {
      let url;
      if (this.indexSymbol) {
        const qs = new URLSearchParams({ symbol: this.indexSymbol, interval });
        url = `/api/index-candles?${qs.toString()}`;
      } else {
        const qs = new URLSearchParams({
          symbol: this.pos.symbol,
          expiry: this.pos.expiry || '',
          strike: String(this.pos.strike),
          optionType: this.pos.optionType,
          interval,
          ltp: String(this.pos.ltp || this.pos.entryPrice)
        });
        url = `/api/option-candles?${qs.toString()}`;
      }
      const res = await StratXAuth.authFetch(url);
      const data = await res.json();
      this.candles = Array.isArray(data.candles) ? data.candles : [];
      this.visibleCount = Math.min(60, Math.max(20, this.candles.length));
      this.panOffsetX = 0;
      if (srcEl) srcEl.textContent = data.source || 'Intraday Candles';
      this.render();
    } catch (e) {
      if (srcEl) srcEl.textContent = 'Failed to load candles';
    }
  }

  priceToY(price) {
    const b = this.plotBounds;
    if (!b) return 0;
    return b.padT + b.plotH - ((price - b.minP) / Math.max(0.1, b.maxP - b.minP)) * b.plotH;
  }

  yToPrice(y) {
    const b = this.plotBounds;
    if (!b) return 0;
    const clampedY = Math.max(b.padT, Math.min(b.padT + b.plotH, y));
    const frac = 1 - (clampedY - b.padT) / b.plotH;
    return Math.max(0.05, parseFloat((b.minP + frac * (b.maxP - b.minP)).toFixed(2)));
  }

  onMouseDown(e) {
    if (!this.canvas || !this.plotBounds) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Dragging on the right-side price axis squeezes/expands the Y-axis
    if (x >= this.plotBounds.padL + this.plotBounds.plotW) {
      this.dragging = 'yscale';
      this.dragStart = { y: e.clientY, zoomScale: this.zoomScale };
      this.canvas.style.cursor = 'ns-resize';
      return;
    }

    // Grab existing Target or SL line within 12px regardless of tool
    if (this.targetPrice !== null && Math.abs(y - this.priceToY(this.targetPrice)) <= 12) {
      this.dragging = 'target';
      return;
    }
    if (this.slPrice !== null && Math.abs(y - this.priceToY(this.slPrice)) <= 12) {
      this.dragging = 'sl';
      return;
    }

    if (this.activeTool === 'pan') {
      this.dragging = 'pan';
      this.dragStart = { x: e.clientX, y: e.clientY, panX: this.panOffsetX, panY: this.panOffsetY };
      this.updateCursor();
      return;
    }

    const clickedPrice = this.yToPrice(y);
    if (this.activeTool === 'target') {
      this.targetPrice = clickedPrice;
      this.dragging = 'target';
    } else if (this.activeTool === 'sl') {
      this.slPrice = clickedPrice;
      this.dragging = 'sl';
    }
    this.hoverPos = { x, y };
    this.updateSummary();
    this.render();
  }

  onMouseMove(e) {
    if (!this.canvas || this.dragging) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (this.plotBounds && x >= this.plotBounds.padL + this.plotBounds.plotW) {
      this.canvas.style.cursor = 'ns-resize';
      this.hoverPos = null;
    } else {
      this.updateCursor();
      this.hoverPos = { x, y };
    }
    this.render();
  }

  onDragMove(clientX, clientY) {
    if (!this.dragging || !this.canvas || !this.plotBounds) return;
    const rect = this.canvas.getBoundingClientRect();

    if (this.dragging === 'yscale' && this.dragStart) {
      const dy = clientY - this.dragStart.y;
      this.zoomScale = Math.max(0.25, Math.min(10, parseFloat((this.dragStart.zoomScale * Math.exp(dy * 0.008)).toFixed(2))));
      this.render();
      return;
    }

    if (this.dragging === 'pan' && this.dragStart) {
      const dx = clientX - this.dragStart.x;
      const dy = clientY - this.dragStart.y;
      const b = this.plotBounds;
      const candlesPerPx = b.visLen / Math.max(1, b.plotW);
      const maxPanX = Math.max(0, this.candles.length - b.visLen);
      this.panOffsetX = Math.max(0, Math.min(maxPanX, Math.round(this.dragStart.panX + dx * candlesPerPx)));

      const pricePerPx = (b.maxP - b.minP) / Math.max(1, b.plotH);
      const maxShift = Math.max(20, (b.maxP - b.minP) * 0.8);
      this.panOffsetY = Math.max(-maxShift, Math.min(maxShift, this.dragStart.panY + dy * pricePerPx));
      this.render();
      return;
    }

    const y = clientY - rect.top;
    const price = this.yToPrice(y);
    if (this.dragging === 'target') this.targetPrice = price;
    else if (this.dragging === 'sl') this.slPrice = price;
    this.updateSummary();
    this.render();
  }

  onTouchStart(e) {
    if (!this.canvas || !this.plotBounds) return;
    e.preventDefault();

    if (e.touches.length === 2) {
      clearTimeout(this.holdTimer);
      this.touchCrosshair = false;
      this.dragging = null;
      const t1 = e.touches[0], t2 = e.touches[1];
      this.pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      this.pinchStartZoom = this.zoomScale;
      this.pinchStartVisible = this.visibleCount;
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const rect = this.canvas.getBoundingClientRect();
      const x = t.clientX - rect.left;
      const y = t.clientY - rect.top;

      // Dragging right-side price axis squeezes/expands Y-axis on touch too
      if (x >= this.plotBounds.padL + this.plotBounds.plotW) {
        this.dragging = 'yscale';
        this.dragStart = { y: t.clientY, zoomScale: this.zoomScale };
        return;
      }

      // Check grabbing SL/TGT line
      if (this.targetPrice !== null && Math.abs(y - this.priceToY(this.targetPrice)) <= 16) {
        this.dragging = 'target';
        return;
      }
      if (this.slPrice !== null && Math.abs(y - this.priceToY(this.slPrice)) <= 16) {
        this.dragging = 'sl';
        return;
      }

      if (this.activeTool !== 'pan') {
        const p = this.yToPrice(y);
        if (this.activeTool === 'target') { this.targetPrice = p; this.dragging = 'target'; }
        else { this.slPrice = p; this.dragging = 'sl'; }
        this.updateSummary();
        this.render();
        return;
      }

      // Start touch-and-hold timer (350ms) for dotted crosshair + OHLC
      this.dragStart = { x: t.clientX, y: t.clientY, panX: this.panOffsetX, panY: this.panOffsetY };
      this.touchCrosshair = false;
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => {
        this.touchCrosshair = true;
        this.dragging = null;
        this.hoverPos = { x, y };
        this.render();
      }, 350);
    }
  }

  onTouchMove(e) {
    if (!this.canvas || !this.plotBounds) return;
    e.preventDefault();

    if (e.touches.length === 2 && this.pinchStartDist) {
      const t1 = e.touches[0], t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const ratio = this.pinchStartDist / Math.max(10, dist);
      this.zoomScale = Math.max(0.35, Math.min(8, parseFloat((this.pinchStartZoom * ratio).toFixed(2))));
      this.visibleCount = Math.max(15, Math.min(Math.max(20, this.candles.length), Math.round(this.pinchStartVisible * ratio)));
      this.render();
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const rect = this.canvas.getBoundingClientRect();
      const x = t.clientX - rect.left;
      const y = t.clientY - rect.top;

      if (this.touchCrosshair) {
        this.hoverPos = { x, y };
        this.render();
        return;
      }

      if (this.dragging === 'target' || this.dragging === 'sl' || this.dragging === 'yscale') {
        this.onDragMove(t.clientX, t.clientY);
        return;
      }

      if (this.dragStart) {
        const moved = Math.hypot(t.clientX - this.dragStart.x, t.clientY - this.dragStart.y);
        if (moved > 8) {
          clearTimeout(this.holdTimer);
          this.dragging = 'pan';
          this.onDragMove(t.clientX, t.clientY);
        }
      }
    }
  }

  onTouchEnd(e) {
    clearTimeout(this.holdTimer);
    if (e.touches.length < 2) this.pinchStartDist = null;
    if (e.touches.length === 0) {
      this.dragging = null;
      this.dragStart = null;
      if (this.touchCrosshair) {
        this.touchCrosshair = false;
        this.hoverPos = null;
        this.render();
      }
    }
  }

  computePercents() {
    if (!this.pos) return { slPct: null, targetPct: null, slPnl: null, targetPnl: null };
    const entry = Math.max(0.05, Number(this.pos.entryPrice));
    const qty = Number(this.pos.qty) || 75;
    const mult = this.pos.action === 'BUY' ? 1 : -1;

    let slPct = null, slPnl = null;
    if (this.slPrice !== null) {
      const rawPct = this.pos.action === 'BUY'
        ? ((entry - this.slPrice) / entry) * 100
        : ((this.slPrice - entry) / entry) * 100;
      slPct = rawPct > 0 ? parseFloat(rawPct.toFixed(2)) : null;
      slPnl = Math.round((this.slPrice - entry) * mult * qty);
    }

    let targetPct = null, targetPnl = null;
    if (this.targetPrice !== null) {
      const rawPct = this.pos.action === 'BUY'
        ? ((this.targetPrice - entry) / entry) * 100
        : ((entry - this.targetPrice) / entry) * 100;
      targetPct = rawPct > 0 ? parseFloat(rawPct.toFixed(2)) : null;
      targetPnl = Math.round((this.targetPrice - entry) * mult * qty);
    }

    return { slPct, targetPct, slPnl, targetPnl };
  }

  updateSummary(source = null) {
    if (!this.pos) return;
    const { slPct, targetPct, slPnl, targetPnl } = this.computePercents();
    const tgtEl = document.getElementById('posChartTargetReadout');
    const slEl = document.getElementById('posChartSlReadout');
    const tgtPriceIn = document.getElementById('posChartTgtPriceInput');
    const tgtPctIn = document.getElementById('posChartTgtPctInput');
    const slPriceIn = document.getElementById('posChartSlPriceInput');
    const slPctIn = document.getElementById('posChartSlPctInput');

    if (source !== 'tgtPrice' && tgtPriceIn) tgtPriceIn.value = this.targetPrice !== null ? this.targetPrice : '';
    if (source !== 'tgtPct' && tgtPctIn) tgtPctIn.value = targetPct !== null ? targetPct : '';
    if (source !== 'slPrice' && slPriceIn) slPriceIn.value = this.slPrice !== null ? this.slPrice : '';
    if (source !== 'slPct' && slPctIn) slPctIn.value = slPct !== null ? slPct : '';

    if (tgtEl) {
      tgtEl.textContent = this.targetPrice !== null
        ? `₹${this.targetPrice} (${targetPct ? `+${targetPct}%` : 'Invalid side'} | ${targetPnl >= 0 ? '+' : ''}₹${(targetPnl || 0).toLocaleString('en-IN')})`
        : 'Not Set (Click/Drag or type)';
    }
    if (slEl) {
      slEl.textContent = this.slPrice !== null
        ? `₹${this.slPrice} (${slPct ? `-${slPct}%` : 'Invalid side'} | ${slPnl >= 0 ? '+' : ''}₹${(slPnl || 0).toLocaleString('en-IN')})`
        : 'Not Set (Click/Drag or type)';
    }
  }

  async applyRisk() {
    if (!this.pos) return;
    const { slPct, targetPct } = this.computePercents();
    try {
      const res = await StratXAuth.authFetch(`/api/paper/positions/${encodeURIComponent(this.pos.id)}/risk-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slPercent: slPct,
          targetPercent: targetPct,
          trailPercent: this.trailPercent ?? null
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save SL/Target');
      if (Array.isArray(data.positions)) this.app.paperTrading.positions = data.positions;
      this.app.paperTrading.renderPositions();
      this.close();
      this.app.showToast(`[Paper] Chart SL/Target applied to ${this.pos.symbol} ${this.pos.strike} ${this.pos.optionType}`, 'success');
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }

  render() {
    if (!this.canvas || !this.canvas.parentElement || !this.ctx) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (rect.width < 50) return;

    const dpr = window.devicePixelRatio || 1;
    const w = Math.floor(rect.width);
    const h = Math.max(280, Math.floor(rect.height || 280));
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;

    const ctx = this.ctx;
    ctx.resetTransform?.();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const isLight = document.body.classList.contains('light-theme');
    const gridCol = isLight ? '#e1e4e8' : '#21262d';
    const textCol = isLight ? '#57606a' : '#8b949e';

    const padL = 16, padR = 84, padT = 26, padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    // Slice visible candles based on panOffsetX and visibleCount
    const totalLen = this.candles.length;
    const visLen = Math.min(totalLen, Math.max(10, this.visibleCount));
    const endIdx = Math.max(visLen, totalLen - Math.max(0, Math.min(totalLen - visLen, this.panOffsetX)));
    const startIdx = Math.max(0, endIdx - visLen);
    const visibleCandles = this.candles.slice(startIdx, endIdx);

    const isIndex = Boolean(this.indexSymbol);
    const entry = isIndex ? (this.indexSpot || 25000) : (Number(this.pos?.entryPrice) || 100);
    const ltp = isIndex ? (this.app.spotPrice || entry) : (Number(this.pos?.ltp ?? entry));
    // Use full candle set for stable base Y-range so horizontal/vertical panning never squeezes candles
    const rangeSource = this.candles.length > 0 ? this.candles : visibleCandles;
    const prices = isIndex && rangeSource.length > 0 ? [ltp] : [entry, ltp];
    rangeSource.forEach(c => {
      if (Number.isFinite(c.high) && c.high > 0) prices.push(c.high);
      if (Number.isFinite(c.low) && c.low > 0) prices.push(c.low);
    });

    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const baseSpan = Math.max(10, rawMax - rawMin);
    const midP = (rawMin + rawMax) / 2 + (this.panOffsetY || 0);
    const halfSpan = (baseSpan * 0.7) * (this.zoomScale || 1.0);
    let minP = midP - halfSpan;
    let maxP = midP + halfSpan;

    this.plotBounds = { padL, padR, padT, padB, plotW, plotH, minP, maxP, visLen: Math.max(1, visibleCandles.length) };

    // Price grid
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const p = minP + ((maxP - minP) * i) / 5;
      if (p < 0) continue;
      const y = this.priceToY(p);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`₹${p.toFixed(1)}`, w - padR + 6, y + 3);
    }

    // Clip to plot area so panned candles/lines don't bleed into axis
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Candlesticks
    const step = plotW / Math.max(1, visibleCandles.length);
    if (visibleCandles.length > 0) {
      const bodyW = Math.max(3, Math.min(12, step * 0.62));
      visibleCandles.forEach((c, i) => {
        const cx = padL + i * step + step / 2;
        const yO = this.priceToY(c.open);
        const yC = this.priceToY(c.close);
        const yH = this.priceToY(c.high);
        const yL = this.priceToY(c.low);
        const bull = c.close >= c.open;
        const col = bull ? '#2ea043' : '#f85149';

        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx, yH); ctx.lineTo(cx, yL); ctx.stroke();

        ctx.fillStyle = col;
        const top = Math.min(yO, yC);
        const bh = Math.max(2, Math.abs(yC - yO));
        ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
      });
    }

    ctx.restore();

    // X-axis Date & Time labels
    if (visibleCandles.length > 0) {
      const labelCount = w < 460 ? 4 : 6;
      const fmtCandleAxis = (c) => {
        const raw = c.ts || c.date || '';
        const dPart = raw.split('T')[0];
        const tPart = raw.includes('T') ? raw.split('T')[1].slice(0, 5) : '';
        const segs = dPart.split('-');
        const shortDate = segs.length === 3 ? `${segs[2]}/${segs[1]}` : dPart;
        return tPart ? `${shortDate} ${tPart}` : shortDate;
      };
      ctx.fillStyle = textCol;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      for (let k = 0; k < labelCount; k++) {
        const idx = Math.min(visibleCandles.length - 1, Math.round((k / Math.max(1, labelCount - 1)) * (visibleCandles.length - 1)));
        const cx = padL + idx * step + step / 2;
        if (cx < padL + 22 || cx > w - padR - 22) continue;
        ctx.fillText(fmtCandleAxis(visibleCandles[idx]), cx, h - 8);
      }
    }

    const drawLevelLine = (price, label, color, dashed = true) => {
      const y = this.priceToY(price);
      if (y < padT - 10 || y > padT + plotH + 10) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = color;
      ctx.fillRect(w - padR + 2, y - 9, padR - 4, 18);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${label} ${price.toFixed(1)}`, w - padR / 2, y + 3);
      ctx.restore();
    };

    if (!this.indexSymbol) drawLevelLine(entry, 'ENT', '#388bfd', true);
    drawLevelLine(ltp, 'LTP', '#d29922', true);
    if (this.targetPrice !== null) drawLevelLine(this.targetPrice, 'TGT', '#2ea043', false);
    if (this.slPrice !== null) drawLevelLine(this.slPrice, 'SL', '#f85149', false);

    // Dotted crosshair + OHLC readout on mouse hover or touch-and-hold
    if (this.hoverPos && visibleCandles.length > 0 &&
        this.hoverPos.x >= padL && this.hoverPos.x <= w - padR &&
        this.hoverPos.y >= padT && this.hoverPos.y <= padT + plotH) {
      const idx = Math.max(0, Math.min(visibleCandles.length - 1, Math.floor((this.hoverPos.x - padL) / step)));
      const c = visibleCandles[idx];
      const cx = padL + idx * step + step / 2;
      const cy = this.hoverPos.y;
      const cursorPrice = this.yToPrice(cy);

      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(31, 35, 40, 0.55)' : 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + plotH);
      ctx.moveTo(padL, cy); ctx.lineTo(w - padR, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Price badge on Y-axis
      ctx.fillStyle = isLight ? '#1f2328' : '#30363d';
      ctx.fillRect(w - padR + 2, cy - 9, padR - 4, 18);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`₹${cursorPrice.toFixed(1)}`, w - padR / 2, cy + 3);

      // OHLC HUD bar at top-left
      const timeLabel = c.ts && c.ts.includes('T') ? c.ts.split('T')[1].slice(0, 5) : (c.date || '');
      const bull = c.close >= c.open;
      ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,17,23,0.92)';
      ctx.fillRect(padL, 2, Math.min(plotW, 380), 19);
      ctx.fillStyle = bull ? '#2ea043' : '#f85149';
      ctx.font = 'bold 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`${timeLabel}  O:${c.open}  H:${c.high}  L:${c.low}  C:${c.close}`, padL + 6, 15);
      ctx.restore();
    }
  }
}
