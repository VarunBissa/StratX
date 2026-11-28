/**
 * OI Buildup & PCR Dashboard
 * Renders Call vs Put Open Interest distribution, Change-in-OI diverging bars,
 * and rolling intraday PCR trend from live option chain snapshots.
 */

class OiDashboardManager {
  constructor() {
    this.oiCanvas = document.getElementById('oiDistCanvas');
    this.chgCanvas = document.getElementById('oiChgCanvas');
    this.pcrCanvas = document.getElementById('pcrTrendCanvas');
    this.chainData = null;
    this.pcrHistory = [];
    this.lastSymbol = null;

    window.addEventListener('resize', () => this.renderAll());
  }

  update(chainData) {
    if (!chainData || !Array.isArray(chainData.chain)) return;
    if (this.lastSymbol && this.lastSymbol !== chainData.symbol) {
      this.pcrHistory = [];
    }
    this.lastSymbol = chainData.symbol;
    this.chainData = chainData;

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const hm = now.toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit' });
    const nowLabel = `${dd}/${mm} ${hm}`;
    this.pcrHistory.push({ ts: nowLabel, pcr: Number(chainData.pcr) || 1 });
    if (this.pcrHistory.length > 60) this.pcrHistory.shift();

    this.updateSummaryStats();
    this.renderAll();
  }

  updateSummaryStats() {
    if (!this.chainData) return;
    const d = this.chainData;
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set('oiDashPcr', d.pcr);
    set('oiDashMaxPain', `₹${(d.maxPainStrike || 0).toLocaleString('en-IN')}`);
    set('oiDashCeOi', (d.totalCeOi || 0).toLocaleString('en-IN'));
    set('oiDashPeOi', (d.totalPeOi || 0).toLocaleString('en-IN'));

    let topCe = { strike: '-', oi: 0 };
    let topPe = { strike: '-', oi: 0 };
    d.chain.forEach(r => {
      if ((r.ce?.oi || 0) > topCe.oi) topCe = { strike: r.strike, oi: r.ce.oi };
      if ((r.pe?.oi || 0) > topPe.oi) topPe = { strike: r.strike, oi: r.pe.oi };
    });
    set('oiDashResistance', topCe.strike !== '-' ? `₹${topCe.strike.toLocaleString('en-IN')}` : '--');
    set('oiDashSupport', topPe.strike !== '-' ? `₹${topPe.strike.toLocaleString('en-IN')}` : '--');
  }

  prepCanvas(canvas, minH = 220) {
    if (!canvas || !canvas.parentElement) return null;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 50) return null;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.floor(rect.width);
    const h = Math.max(minH, Math.floor(rect.height || minH));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.resetTransform?.();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  renderAll() {
    if (!this.chainData) return;
    this.renderOiDistribution();
    this.renderChgOi();
    this.renderPcrTrend();
  }

  renderOiDistribution() {
    const prep = this.prepCanvas(this.oiCanvas, 240);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const rows = this.chainData.chain;
    if (!rows.length) return;

    const isLight = document.body.classList.contains('light-theme');
    const textCol = isLight ? '#57606a' : '#8b949e';
    const gridCol = isLight ? '#e1e4e8' : '#21262d';

    const padL = 50, padR = 16, padT = 18, padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxOi = Math.max(1, ...rows.map(r => Math.max(r.ce?.oi || 0, r.pe?.oi || 0)));

    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      const val = Math.round((maxOi * (4 - i)) / 4 / 100000);
      ctx.fillStyle = textCol;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${val}L`, padL - 6, y + 3);
    }

    const groupW = plotW / rows.length;
    const barW = Math.max(3, Math.min(14, groupW * 0.36));

    rows.forEach((r, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const ceH = ((r.ce?.oi || 0) / maxOi) * plotH;
      const peH = ((r.pe?.oi || 0) / maxOi) * plotH;

      ctx.fillStyle = 'rgba(248, 81, 73, 0.85)'; // CE OI (Resistance)
      ctx.fillRect(cx - barW - 1, padT + plotH - ceH, barW, ceH);

      ctx.fillStyle = 'rgba(46, 160, 67, 0.85)'; // PE OI (Support)
      ctx.fillRect(cx + 1, padT + plotH - peH, barW, peH);

      if (r.strike === this.chainData.maxPainStrike) {
        ctx.strokeStyle = '#d29922';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + plotH); ctx.stroke();
        ctx.setLineDash([]);
      }

      if (idx % Math.max(1, Math.floor(rows.length / 7)) === 0 || r.strike === this.chainData.atmStrike) {
        ctx.fillStyle = r.strike === this.chainData.atmStrike ? '#388bfd' : textCol;
        ctx.font = r.strike === this.chainData.atmStrike ? 'bold 10px "JetBrains Mono", monospace' : '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(r.strike), cx, h - 10);
      }
    });
  }

  renderChgOi() {
    const prep = this.prepCanvas(this.chgCanvas, 220);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const rows = this.chainData.chain;
    if (!rows.length) return;

    const isLight = document.body.classList.contains('light-theme');
    const textCol = isLight ? '#57606a' : '#8b949e';
    const zeroCol = isLight ? '#8c959f' : '#30363d';

    const padL = 50, padR = 16, padT = 16, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const midY = padT + plotH / 2;
    const maxAbs = Math.max(0, ...rows.map(r => Math.max(Math.abs(r.ce?.chgOi || 0), Math.abs(r.pe?.chgOi || 0))));

    ctx.strokeStyle = zeroCol;
    ctx.beginPath(); ctx.moveTo(padL, midY); ctx.lineTo(w - padR, midY); ctx.stroke();

    if (maxAbs === 0) {
      ctx.fillStyle = textCol;
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No intraday OI change yet (updates as live ticks arrive)', w / 2, midY - 12);
      return;
    }

    const groupW = plotW / rows.length;
    const barW = Math.max(3, Math.min(12, groupW * 0.36));

    rows.forEach((r, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const drawBar = (val, x, color) => {
        const bh = (Math.abs(val) / maxAbs) * (plotH / 2 - 4);
        ctx.fillStyle = color;
        if (val >= 0) ctx.fillRect(x, midY - bh, barW, bh);
        else ctx.fillRect(x, midY, barW, bh);
      };
      drawBar(r.ce?.chgOi || 0, cx - barW - 1, 'rgba(248, 81, 73, 0.85)');
      drawBar(r.pe?.chgOi || 0, cx + 1, 'rgba(46, 160, 67, 0.85)');

      if (idx % Math.max(1, Math.floor(rows.length / 7)) === 0) {
        ctx.fillStyle = textCol;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(r.strike), cx, h - 8);
      }
    });
  }

  renderPcrTrend() {
    const prep = this.prepCanvas(this.pcrCanvas, 180);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pts = this.pcrHistory;
    if (pts.length < 1) return;

    const isLight = document.body.classList.contains('light-theme');
    const textCol = isLight ? '#57606a' : '#8b949e';
    const gridCol = isLight ? '#e1e4e8' : '#21262d';

    const padL = 44, padR = 18, padT = 16, padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const vals = pts.map(p => p.pcr);
    const minV = Math.min(0.6, ...vals) - 0.05;
    const maxV = Math.max(1.4, ...vals) + 0.05;
    const toX = (i) => pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
    const toY = (v) => padT + plotH - ((v - minV) / Math.max(0.1, maxV - minV)) * plotH;

    // 1.0 reference line
    const y1 = toY(1.0);
    ctx.strokeStyle = gridCol;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(padL, y1); ctx.lineTo(w - padR, y1); ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = textCol;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(maxV.toFixed(2), padL - 6, padT + 8);
    ctx.fillText('1.00', padL - 6, y1 + 3);
    ctx.fillText(minV.toFixed(2), padL - 6, h - padB);

    ctx.strokeStyle = '#388bfd';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(i);
      const y = toY(p.pcr);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    const last = pts[pts.length - 1];
    ctx.fillStyle = last.pcr >= 1 ? '#2ea043' : '#f85149';
    ctx.beginPath();
    ctx.arc(toX(pts.length - 1), toY(last.pcr), 4, 0, Math.PI * 2);
    ctx.fill();

    // X-axis Date & Time labels
    ctx.fillStyle = textCol;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const xCount = Math.min(pts.length, 4);
    for (let k = 0; k < xCount; k++) {
      const idx = xCount === 1 ? 0 : Math.round((k / (xCount - 1)) * (pts.length - 1));
      const lx = Math.max(padL + 24, Math.min(w - padR - 24, toX(idx)));
      ctx.fillText(pts[idx].ts, lx, h - 6);
    }
  }
}
