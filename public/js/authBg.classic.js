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

  // Floating subtle candlesticks & market particles
  const candles = Array.from({ length: 24 }, (_, i) => ({
    xNorm: (i + 0.5) / 24,
    phase: Math.random() * Math.PI * 2,
    speed: 0.35 + Math.random() * 0.45,
    bodyH: 14 + Math.random() * 34,
    wickH: 26 + Math.random() * 44,
    bullish: Math.random() > 0.42
  }));

  const particles = Array.from({ length: 28 }, () => ({
    x: Math.random(),
    y: Math.random(),
    vx: (Math.random() - 0.5) * 0.00022,
    vy: -0.00018 - Math.random() * 0.00025,
    r: 1.2 + Math.random() * 2.2,
    alpha: 0.25 + Math.random() * 0.45
  }));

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
    const step = width < 600 ? 44 : 58;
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

  function drawWave(t, dark, cfg) {
    const baseY = height * cfg.yFrac;
    const points = 90;
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const p = i / points;
      const x = p * width;
      const y =
        baseY +
        Math.sin(p * cfg.freq + t * cfg.speed + cfg.offset) * cfg.amp +
        Math.cos(p * cfg.freq * 0.55 - t * cfg.speed * 0.7) * (cfg.amp * 0.45);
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

  function drawParticles(dark) {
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
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, p.r, 0, Math.PI * 2);
      ctx.fillStyle = dark
        ? `rgba(56, 189, 248, ${p.alpha})`
        : `rgba(37, 99, 235, ${p.alpha * 0.65})`;
      ctx.fill();
    });
  }

  function render(nowMs) {
    const t = nowMs * 0.001;
    const dark = isDark();

    ctx.clearRect(0, 0, width, height);
    drawAurora(t, dark);
    drawGrid(dark);
    drawCandles(t, dark);

    drawWave(t, dark, {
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
    });

    drawWave(t, dark, {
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
    });

    drawParticles(dark);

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
