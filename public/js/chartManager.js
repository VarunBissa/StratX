/**
 * Interactive Payoff Curve Visualizer (HTML5 Canvas)
 * Zero-dependency, ultra high performance, Retina/4K sharp.
 */

class PayoffChartManager {
  constructor(canvasId, tooltipId) {
    this.canvas = document.getElementById(canvasId);
    this.tooltip = document.getElementById(tooltipId);
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this.points = [];
    this.spotPrice = 0;
    this.breakevens = [];
    this.mousePos = null;

    this.initEventListeners();
    this.resizeCanvas();
  }

  resizeCanvas() {
    if (!this.canvas) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.resetTransform?.();
    this.ctx.scale(dpr, dpr);
    this.width = rect.width;
    this.height = rect.height;
    this.render();
  }

  initEventListeners() {
    window.addEventListener('resize', () => this.resizeCanvas());

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mousePos = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      };
      this.render();
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.mousePos = null;
      if (this.tooltip) this.tooltip.style.display = 'none';
      this.render();
    });
  }

  setData(points, spotPrice, breakevens = []) {
    this.points = points || [];
    this.spotPrice = spotPrice || 0;
    this.breakevens = breakevens || [];
    this.render();
  }

  render() {
    if (!this.ctx || !this.width || !this.height) return;
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.clearRect(0, 0, w, h);

    const hasCurves = Array.isArray(this.points) && this.points.length >= 2;

    const padLeft = w < 460 ? 68 : 64;
    const padRight = 24;
    const padTop = 22;
    const padBottom = 35;
    const plotW = w - padLeft - padRight;
    const plotH = h - padTop - padBottom;

    // Determine min/max ranges (spot-centered grid even when no legs are added)
    const fallbackSpot = this.spotPrice > 0 ? this.spotPrice : 24350;
    const minX = hasCurves ? this.points[0].price : Math.floor(fallbackSpot * 0.88);
    const maxX = hasCurves ? this.points[this.points.length - 1].price : Math.ceil(fallbackSpot * 1.12);

    let minY = -3000;
    let maxY = 3000;

    if (hasCurves) {
      minY = Infinity;
      maxY = -Infinity;
      this.points.forEach(pt => {
        if (pt.pnlExpiry < minY) minY = pt.pnlExpiry;
        if (pt.pnlExpiry > maxY) maxY = pt.pnlExpiry;
        if (pt.pnlTarget < minY) minY = pt.pnlTarget;
        if (pt.pnlTarget > maxY) maxY = pt.pnlTarget;
      });
      // Ensure zero is in view and add 15% margin
      minY = Math.min(minY, 0);
      maxY = Math.max(maxY, 0);
      const yMargin = Math.max(500, (maxY - minY) * 0.15);
      minY -= yMargin;
      maxY += yMargin;
    }

    // Coordinate mapping functions
    const mapX = (price) => padLeft + ((price - minX) / (maxX - minX)) * plotW;
    const mapY = (pnl) => padTop + plotH - ((pnl - minY) / (maxY - minY)) * plotH;

    const zeroY = mapY(0);

    // 1. Draw Profit / Loss Background Shading
    ctx.save();
    // Profit zone above zero
    ctx.fillStyle = 'rgba(46, 160, 67, 0.05)';
    ctx.fillRect(padLeft, padTop, plotW, Math.max(0, zeroY - padTop));
    // Loss zone below zero
    ctx.fillStyle = 'rgba(248, 81, 73, 0.05)';
    ctx.fillRect(padLeft, zeroY, plotW, Math.max(0, padTop + plotH - zeroY));
    ctx.restore();

    // 2. Draw Grid Lines
    const isLight = document.body.classList.contains('light-theme');
    const gridColor = isLight ? '#e1e4e8' : '#21262d';
    const zeroColor = isLight ? '#8c959f' : '#30363d';
    const axisTextColor = isLight ? '#57606a' : '#8b949e';
    const spotLineColor = isLight ? '#1f2328' : '#ffffff';
    const spotTagBg = isLight ? '#1f2328' : '#ffffff';
    const spotTagText = isLight ? '#ffffff' : '#000000';
    const crosshairColor = isLight ? 'rgba(31, 35, 40, 0.35)' : 'rgba(255, 255, 255, 0.3)';

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = axisTextColor;

    // Horizontal Y Grid (5 steps)
    const yStep = (maxY - minY) / 6;
    for (let i = 0; i <= 6; i++) {
      const val = Math.round(minY + i * yStep);
      const yPos = mapY(val);
      ctx.beginPath();
      ctx.moveTo(padLeft, yPos);
      ctx.lineTo(w - padRight, yPos);
      ctx.stroke();

      ctx.textAlign = 'right';
      const signPrefix = val > 0 ? '+' : (val < 0 ? '-' : '');
      const absVal = Math.abs(val);
      const yLbl = (w < 460 && absVal >= 100000)
        ? `${signPrefix}₹${(absVal / 100000).toFixed(1)}L`
        : `${signPrefix}₹${absVal.toLocaleString('en-IN')}`;
      ctx.fillText(yLbl, padLeft - 8, yPos + 3);
    }

    // Zero PnL Reference Line (Strong)
    ctx.strokeStyle = zeroColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padLeft, zeroY);
    ctx.lineTo(w - padRight, zeroY);
    ctx.stroke();

    // Vertical X Grid (fewer steps on narrow mobile screens to avoid label crowding)
    const xSteps = w < 460 ? 4 : 6;
    const xStep = (maxX - minX) / xSteps;
    for (let i = 0; i <= xSteps; i++) {
      const val = Math.round(minX + i * xStep);
      const xPos = mapX(val);
      ctx.beginPath();
      ctx.moveTo(xPos, padTop);
      ctx.lineTo(xPos, h - padBottom);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillText(val.toLocaleString('en-IN'), xPos, h - padBottom + 16);
    }

    // 3. Draw Target Date Payoff Curve (Dashed Amber)
    if (hasCurves) {
      ctx.save();
      ctx.strokeStyle = '#d29922';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      this.points.forEach((pt, i) => {
        const x = mapX(pt.price);
        const y = mapY(pt.pnlTarget);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      // 4. Draw Expiry Payoff Curve (Solid Blue / Gradient)
      ctx.save();
      ctx.strokeStyle = '#388bfd';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      this.points.forEach((pt, i) => {
        const x = mapX(pt.price);
        const y = mapY(pt.pnlExpiry);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 5. Draw Current Spot Price Line
    if (this.spotPrice >= minX && this.spotPrice <= maxX) {
      const spotX = mapX(this.spotPrice);
      ctx.save();
      ctx.strokeStyle = spotLineColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(spotX, padTop);
      ctx.lineTo(spotX, h - padBottom);
      ctx.stroke();

      // Spot Marker Tag
      ctx.fillStyle = spotTagBg;
      ctx.fillRect(spotX - 28, padTop - 15, 56, 15);
      ctx.fillStyle = spotTagText;
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(this.spotPrice.toLocaleString('en-IN'), spotX, padTop - 4);
      ctx.restore();
    }

    // 6. Draw Breakeven Point Markers (collision-aware on narrow screens)
    const visibleBes = this.breakevens
      .filter(be => be >= minX && be <= maxX)
      .sort((a, b) => a - b);

    visibleBes.forEach((be, idx) => {
      const beX = mapX(be);
      ctx.fillStyle = '#f0883e';
      ctx.beginPath();
      ctx.arc(beX, zeroY, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#f0883e';
      ctx.font = 'bold 9px "JetBrains Mono", monospace';

      let align = 'center';
      let labelX = beX;
      let labelY = zeroY - 8;

      if (visibleBes.length >= 2) {
        const prevX = idx > 0 ? mapX(visibleBes[idx - 1]) : -Infinity;
        const nextX = idx < visibleBes.length - 1 ? mapX(visibleBes[idx + 1]) : Infinity;
        if ((nextX - beX) < 76) {
          align = 'right';
          labelX = beX - 6;
        } else if ((beX - prevX) < 76) {
          align = 'left';
          labelX = beX + 6;
        }
      }

      ctx.textAlign = align;
      ctx.fillText(`BE ${be}`, labelX, labelY);
    });

    // 7. Interactive Mouse Crosshair & Tooltip
    if (hasCurves && this.mousePos && this.mousePos.x >= padLeft && this.mousePos.x <= w - padRight) {
      const cursorX = this.mousePos.x;
      const hoveredPrice = minX + ((cursorX - padLeft) / plotW) * (maxX - minX);

      // Find closest data point
      let closestPt = this.points[0];
      let minDiff = Infinity;
      this.points.forEach(pt => {
        const diff = Math.abs(pt.price - hoveredPrice);
        if (diff < minDiff) {
          minDiff = diff;
          closestPt = pt;
        }
      });

      const ptX = mapX(closestPt.price);
      const ptYExpiry = mapY(closestPt.pnlExpiry);
      const ptYTarget = mapY(closestPt.pnlTarget);

      // Draw vertical crosshair line
      ctx.save();
      ctx.strokeStyle = crosshairColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(ptX, padTop);
      ctx.lineTo(ptX, h - padBottom);
      ctx.stroke();

      // Dots on curves
      ctx.setLineDash([]);
      ctx.fillStyle = '#388bfd';
      ctx.beginPath();
      ctx.arc(ptX, ptYExpiry, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#d29922';
      ctx.beginPath();
      ctx.arc(ptX, ptYTarget, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Position Tooltip
      if (this.tooltip) {
        this.tooltip.style.display = 'block';
        const pnlExpSign = closestPt.pnlExpiry >= 0 ? '+' : '';
        const pnlTarSign = closestPt.pnlTarget >= 0 ? '+' : '';
        const expClass = closestPt.pnlExpiry >= 0 ? 'text-success' : 'text-danger';
        const tarClass = closestPt.pnlTarget >= 0 ? 'text-success' : 'text-danger';

        this.tooltip.innerHTML = `
          <div><strong>Price: ₹${closestPt.price.toLocaleString('en-IN')}</strong></div>
          <div class="${expClass}">Expiry P&L: ${pnlExpSign}₹${closestPt.pnlExpiry.toLocaleString('en-IN')}</div>
          <div class="${tarClass}">Target P&L: ${pnlTarSign}₹${closestPt.pnlTarget.toLocaleString('en-IN')}</div>
        `;

        const tooltipX = Math.min(w - 180, Math.max(10, cursorX + 15));
        const tooltipY = Math.max(10, this.mousePos.y - 40);
        this.tooltip.style.left = `${tooltipX}px`;
        this.tooltip.style.top = `${tooltipY}px`;
      }
    } else {
      if (this.tooltip) this.tooltip.style.display = 'none';
    }
  }
}
