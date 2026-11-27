/**
 * IV Skew / Volatility Smile Chart (HTML5 Canvas)
 * Plots CE and PE Implied Volatility across strikes with ATM & Mean IV markers.
 */

class IvSkewChartManager {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.chainData = null;
    this.mousePos = null;
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    window.addEventListener('resize', () => this.render());
    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mousePos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.render();
    });
    this.canvas.addEventListener('mouseleave', () => {
      this.mousePos = null;
      this.render();
    });
  }

  update(chainData) {
    this.chainData = chainData;
    this.render();
  }

  render() {
    if (!this.canvas || !this.canvas.parentElement || !this.chainData?.chain?.length) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (rect.width < 50) return;

    const dpr = window.devicePixelRatio || 1;
    const w = rect.width;
    const h = Math.max(220, rect.height || 220);
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    const ctx = this.ctx;
    ctx.resetTransform?.();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const rows = this.chainData.chain;
    const isLight = document.body.classList.contains('light-theme');
    const gridCol = isLight ? '#e1e4e8' : '#21262d';
    const textCol = isLight ? '#57606a' : '#8b949e';

    const padL = 48, padR = 20, padT = 20, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const ivs = [];
    rows.forEach(r => {
      if (r.ce?.iv > 0) ivs.push(r.ce.iv);
      if (r.pe?.iv > 0) ivs.push(r.pe.iv);
    });
    if (!ivs.length) return;

    const minIv = Math.max(0, Math.min(...ivs) - 2);
    const maxIv = Math.max(...ivs) + 2;
    const meanIv = ivs.reduce((a, b) => a + b, 0) / ivs.length;

    const toX = (i) => padL + (i / Math.max(1, rows.length - 1)) * plotW;
    const toY = (iv) => padT + plotH - ((iv - minIv) / Math.max(1, maxIv - minIv)) * plotH;

    // Horizontal grid
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      const val = maxIv - ((maxIv - minIv) * i) / 4;
      ctx.fillStyle = textCol;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${val.toFixed(1)}%`, padL - 6, y + 3);
    }

    // Mean IV line
    const meanY = toY(meanIv);
    ctx.strokeStyle = 'rgba(210, 153, 34, 0.55)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(padL, meanY); ctx.lineTo(w - padR, meanY); ctx.stroke();
    ctx.setLineDash([]);

    // ATM marker
    const atmIdx = rows.findIndex(r => r.strike === this.chainData.atmStrike);
    if (atmIdx >= 0) {
      const ax = toX(atmIdx);
      ctx.strokeStyle = isLight ? '#1f2328' : '#8b949e';
      ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(ax, padT); ctx.lineTo(ax, padT + plotH); ctx.stroke();
      ctx.setLineDash([]);
    }

    const drawCurve = (getter, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      rows.forEach((r, i) => {
        const x = toX(i);
        const y = toY(getter(r));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawCurve(r => r.ce?.iv || meanIv, '#388bfd');
    drawCurve(r => r.pe?.iv || meanIv, '#f0883e');

    // X-axis strike labels
    rows.forEach((r, i) => {
      if (i % Math.max(1, Math.floor(rows.length / 7)) === 0 || i === atmIdx) {
        ctx.fillStyle = i === atmIdx ? '#388bfd' : textCol;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(r.strike), toX(i), h - 8);
      }
    });

    // Hover crosshair
    if (this.mousePos && this.mousePos.x >= padL && this.mousePos.x <= w - padR) {
      const frac = (this.mousePos.x - padL) / plotW;
      const idx = Math.max(0, Math.min(rows.length - 1, Math.round(frac * (rows.length - 1))));
      const r = rows[idx];
      const hx = toX(idx);
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + plotH); ctx.stroke();

      ctx.fillStyle = isLight ? '#1f2328' : '#e6edf3';
      ctx.font = 'bold 11px "JetBrains Mono", monospace';
      ctx.textAlign = idx > rows.length / 2 ? 'right' : 'left';
      const labelX = idx > rows.length / 2 ? hx - 8 : hx + 8;
      ctx.fillText(`${r.strike} | CE ${r.ce?.iv}% | PE ${r.pe?.iv}%`, labelX, padT + 14);
    }
  }
}
