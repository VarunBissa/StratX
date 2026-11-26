(function () {
  const canvas = document.getElementById('authBgCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = null;

  const gridStep = () => (width < 600 ? 44 : 58);

  // Drifting subtle candlesticks
  const candles = Array.from({ length: 24 }, (_, i) => ({
    xNorm: (i + 0.5) / 24,
    phase: Math.random() * Math.PI * 2,
    speed: 0.35 + Math.random() * 0.45,
    bodyH: 14 + Math.random() * 34,
    wickH: 26 + Math.random() * 44,
    bullish: Math.random() > 0.42
  }));

  // Constellation / order-flow network nodes
  const particles = Array.from({ length: 34 }, () => ({
    x: Math.random(),
    y: Math.random(),
    vx: (Math.random() - 0.5) * 0.00024,
    vy: -0.00014 - Math.random() * 0.00022,
    r: 1.3 + Math.random() * 2.0,
    alpha: 0.28 + Math.random() * 0.42
  }));

  // Floating Market & Greeks Badges
  const badgeSpecs = [
    { label: 'NIFTY ▲ +0.64%', tone: 'bull', x: 0.12, y: 0.22, speed: 0.00012, phase: 0.2 },
    { label: 'BANKNIFTY ▲ +0.48%', tone: 'bull', x: 0.82, y: 0.26, speed: 0.00010, phase: 1.4 },
    { label: 'Δ 0.52', tone: 'accent', x: 0.16, y: 0.78, speed: 0.00014, phase: 2.3 },
    { label: 'Θ -14.2', tone: 'bear', x: 0.84, y: 0.74, speed: 0.00011, phase: 3.1 },
    { label: 'IV 13.8%', tone: 'accent', x: 0.52, y: 0.14, speed: 0.00009, phase: 4.0 },
    { label: 'PCR 1.12', tone: 'bull', x: 0.46, y: 0.88, speed: 0.00013, phase: 5.1 }
  ];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function isDark() {
    return document.body.classList.contains('dark-theme');
  }

  function drawGrid(dark) {
    const step = gridStep();
    ctx.strokeStyle = dark ? 'rgba(56, 189, 248, 0.05)' : 'rgba(37, 99, 235, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = 0; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  function drawAurora(t, dark) {
    const cx1 = width * (0.25 + 0.08 * Math.sin(t * 0.25));
    const cy1 = height * (0.28 + 0.06 * Math.cos(t * 0.22));
    const r1 = Math.max(width, height) * 0.48;
    const g1 = ctx.createRadialGradient(cx1, cy1, 0, cx1, cy1, r1);
    g1.addColorStop(0, dark ? 'rgba(37, 99, 235, 0.26)' : 'rgba(59, 130, 246, 0.16)');
    g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, width, height);

    const cx2 = width * (0.78 + 0.07 * Math.cos(t * 0.2));
    const cy2 = height * (0.72 + 0.07 * Math.sin(t * 0.27));
    const r2 = Math.max(width, height) * 0.45;
    const g2 = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, r2);
    g2.addColorStop(0, dark ? 'rgba(16, 185, 129, 0.20)' : 'rgba(16, 185, 129, 0.13)');
    g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, width, height);
  }

  function getWaveY(p, t, cfg) {
    const baseY = height * cfg.yFrac;
    return (
      baseY +
      Math.sin(p * cfg.freq + t * cfg.speed + cfg.offset) * cfg.amp +
      Math.cos(p * cfg.freq * 0.55 - t * cfg.speed * 0.7) * (cfg.amp * 0.45)
    );
  }

  function drawWaveAndCrosshairs(t, dark, cfg, showMarkers) {
    const baseY = height * cfg.yFrac;
    const points = 90;
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const p = i / points;
      const x = p * width;
      const y = getWaveY(p, t, cfg);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.strokeStyle = dark ? cfg.strokeDark : cfg.strokeLight;
    ctx.lineWidth = cfg.width;
    ctx.stroke();

    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, baseY - cfg.amp, 0, height);
    grad.addColorStop(0, dark ? cfg.fillDark : cfg.fillLight);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Pulsing Breakeven & Payoff Crosshairs
    if (showMarkers) {
      const markerFracs = [0.22, 0.78];
      markerFracs.forEach((p, idx) => {
        const mx = p * width;
        const my = getWaveY(p, t, cfg);
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.4 + idx * 1.5);

        ctx.save();
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.20)' : 'rgba(71, 85, 105, 0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(mx, my - 38);
        ctx.lineTo(mx, my + 38);
        ctx.moveTo(mx - 38, my);
        ctx.lineTo(mx + 38, my);
        ctx.stroke();
        ctx.restore();

        // Outer pulse ring
        ctx.beginPath();
        ctx.arc(mx, my, 6 + pulse * 7, 0, Math.PI * 2);
        ctx.strokeStyle = dark
          ? `rgba(56, 189, 248, ${0.32 - pulse * 0.22})`
          : `rgba(37, 99, 235, ${0.28 - pulse * 0.18})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Core dot
        ctx.beginPath();
        ctx.arc(mx, my, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = dark ? '#38bdf8' : '#2563eb';
        ctx.fill();
      });
    }
  }

  function drawCandles(t, dark) {
    const candleW = width < 600 ? 6 : 9;
    candles.forEach(c => {
      const x = c.xNorm * width;
      const y = height * 0.52 + Math.sin(t * c.speed + c.phase) * (height * 0.14);
      const col = c.bullish
        ? (dark ? 'rgba(16, 185, 129, 0.16)' : 'rgba(16, 185, 129, 0.14)')
        : (dark ? 'rgba(239, 68, 68, 0.14)' : 'rgba(239, 68, 68, 0.11)');

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y - c.wickH / 2);
      ctx.lineTo(x, y + c.wickH / 2);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.fillRect(x - candleW / 2, y - c.bodyH / 2, candleW, c.bodyH);
    });
  }

  function drawConstellation(dark) {
    const maxDist = width < 600 ? 95 : 130;
    const maxDistSq = maxDist * maxDist;

    particles.forEach(p => {
      if (!reducedMotion) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -0.02) {
          p.y = 1.02;
          p.x = Math.random();
        }
        if (p.x < 0) p.x = 1;
        if (p.x > 1) p.x = 0;
      }
    });

    // Connecting lines
    for (let i = 0; i < particles.length; i++) {
      const a = particles[i];
      const ax = a.x * width;
      const ay = a.y * height;
      for (let j = i + 1; j < particles.length; j++) {
        const b = particles[j];
        const bx = b.x * width;
        const by = b.y * height;
        const dx = ax - bx;
        const dy = ay - by;
        const dSq = dx * dx + dy * dy;
        if (dSq < maxDistSq) {
          const strength = 1 - Math.sqrt(dSq) / maxDist;
          ctx.strokeStyle = dark
            ? `rgba(56, 189, 248, ${(strength * 0.22).toFixed(3)})`
            : `rgba(37, 99, 235, ${(strength * 0.16).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
        }
      }
    }

    // Particle dots
    particles.forEach(p => {
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, p.r, 0, Math.PI * 2);
      ctx.fillStyle = dark
        ? `rgba(56, 189, 248, ${p.alpha})`
        : `rgba(37, 99, 235, ${p.alpha * 0.65})`;
      ctx.fill();
    });
  }

  function drawBadges(t, dark) {
    const visibleBadges = width < 520 ? badgeSpecs.slice(0, 4) : badgeSpecs;
    ctx.save();
    ctx.font = width < 520
      ? '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    visibleBadges.forEach(b => {
      const x = b.x * width + Math.sin(t * 0.45 + b.phase) * 14;
      const y = b.y * height + Math.cos(t * 0.38 + b.phase) * 10;
      const padX = 10;
      const boxH = 26;
      const textW = ctx.measureText(b.label).width;
      const boxW = textW + padX * 2;
      const left = x - boxW / 2;
      const top = y - boxH / 2;
      const radius = 8;

      ctx.beginPath();
      ctx.roundRect(left, top, boxW, boxH, radius);
      ctx.fillStyle = dark ? 'rgba(15, 23, 42, 0.55)' : 'rgba(255, 255, 255, 0.65)';
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(51, 65, 85, 0.55)' : 'rgba(203, 213, 225, 0.75)';
      ctx.lineWidth = 1;
      ctx.stroke();

      if (b.tone === 'bull') {
        ctx.fillStyle = dark ? 'rgba(52, 211, 153, 0.85)' : 'rgba(5, 150, 105, 0.85)';
      } else if (b.tone === 'bear') {
        ctx.fillStyle = dark ? 'rgba(248, 113, 113, 0.85)' : 'rgba(220, 38, 38, 0.82)';
      } else {
        ctx.fillStyle = dark ? 'rgba(56, 189, 248, 0.88)' : 'rgba(37, 99, 235, 0.85)';
      }
      ctx.fillText(b.label, left + padX, y + 0.5);
    });
    ctx.restore();
  }

  function render(nowMs) {
    const t = nowMs * 0.001;
    const dark = isDark();

    ctx.clearRect(0, 0, width, height);
    drawAurora(t, dark);
    drawGrid(dark);
    drawCandles(t, dark);

    drawWaveAndCrosshairs(t, dark, {
      yFrac: 0.62,
      freq: 5.2,
      speed: 0.85,
      offset: 0,
      amp: 42,
      width: 2.2,
      strokeDark: 'rgba(56, 189, 248, 0.45)',
      strokeLight: 'rgba(37, 99, 235, 0.35)',
      fillDark: 'rgba(56, 189, 248, 0.12)',
      fillLight: 'rgba(37, 99, 235, 0.08)'
    }, true);

    drawWaveAndCrosshairs(t, dark, {
      yFrac: 0.70,
      freq: 4.0,
      speed: 0.65,
      offset: 1.8,
      amp: 34,
      width: 1.8,
      strokeDark: 'rgba(16, 185, 129, 0.42)',
      strokeLight: 'rgba(16, 185, 129, 0.32)',
      fillDark: 'rgba(16, 185, 129, 0.10)',
      fillLight: 'rgba(16, 185, 129, 0.07)'
    }, false);

    drawConstellation(dark);
    drawBadges(t, dark);

    if (!reducedMotion && !document.hidden) {
      rafId = requestAnimationFrame(render);
    }
  }

  resize();
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !reducedMotion && !rafId) {
      rafId = requestAnimationFrame(render);
    } else if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  });

  rafId = requestAnimationFrame(render);
})();
