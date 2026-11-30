require('dotenv').config();
const { spawn, execSync } = require('child_process');
const http = require('http');
const os = require('os');
const dns = require('dns').promises;
const axios = require('axios');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || process.env.TG_BOT_TOKEN || process.env.BOT_TOKEN || '';
const CHAT_IDS = Array.from(new Set(
  [
    process.env.TELEGRAM_CHAT_ID,
    process.env.TG_CHAT_ID,
    process.env.CHAT_ID,
    process.env.TELEGRAM_GROUP_ID,
    process.env.TELEGRAM_GROUP_CHAT_ID,
    process.env.GROUP_CHAT_ID
  ]
    .filter(Boolean)
    .flatMap(v => String(v).split(','))
    .map(s => s.trim())
    .filter(Boolean)
));

let serverProc = null;
let tunnelProc = null;
let shuttingDown = false;
let currentTunnelUrl = null;
let hasSentInitialLink = false;
let watchdogTimer = null;

function cleanup(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (watchdogTimer) clearInterval(watchdogTimer);
  try { tunnelProc?.kill('SIGTERM'); } catch (_) {}
  try { serverProc?.kill('SIGTERM'); } catch (_) {}
  setTimeout(() => {
    try { tunnelProc?.kill('SIGKILL'); } catch (_) {}
    try { serverProc?.kill('SIGKILL'); } catch (_) {}
    process.exit(code);
  }, 250);
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function isOnline() {
  try {
    await dns.lookup('api.telegram.org');
    return true;
  } catch {
    return false;
  }
}

async function waitForInternet() {
  if (await isOnline()) return;
  while (!shuttingDown) {
    await sleep(5000);
    if (await isOnline()) return;
  }
}

function waitForLocalServer(timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.get(`http://127.0.0.1:${PORT}/login.html`, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Local server did not respond on port ${PORT} within ${timeoutMs / 1000}s`));
        } else {
          setTimeout(ping, 400);
        }
      });
      req.setTimeout(1500, () => req.destroy());
    };
    ping();
  });
}

function isPrivateLanIp(ip) {
  if (!ip) return false;
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function getLocalNetworkUrls() {
  const candidates = [];
  const seen = new Set();

  const addCandidate = (name, ip) => {
    if (!ip || ip === '127.0.0.1' || seen.has(ip)) return;
    seen.add(ip);
    const lower = String(name || '').toLowerCase();
    const isLanIface = /^(wlan|wl|ap|eth|en|wi-fi|wifi)/.test(lower);
    const isVirtualOrCell = /^(rmnet|ccmni|tun|tap|ppp|docker|veth|br-|virbr)/.test(lower);
    const score = (isLanIface ? 4 : 0) + (isPrivateLanIp(ip) ? 2 : 0) - (isVirtualOrCell ? 3 : 0);
    candidates.push({ name, ip, score });
  };

  try {
    const nets = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(nets || {})) {
      for (const addr of addrs || []) {
        const isV4 = addr.family === 'IPv4' || addr.family === 4;
        if (isV4 && !addr.internal) {
          addCandidate(name, addr.address);
        }
      }
    }
  } catch (_) {
    // Some Android/Termux builds restrict os.networkInterfaces(); fall back below
  }

  if (candidates.length === 0) {
    try {
      const out = execSync('ip -4 -o addr show 2>/dev/null || ifconfig 2>/dev/null', {
        encoding: 'utf8',
        timeout: 2000
      });
      for (const line of out.split('\n')) {
        const ipMatch = line.match(/inet\s+(?:addr:)?(\d+\.\d+\.\d+\.\d+)/);
        if (ipMatch && ipMatch[1] !== '127.0.0.1') {
          const ifaceMatch = line.match(/^\d+:\s+([^\s:]+)|^([^\s:]+):/);
          const ifaceName = ifaceMatch ? (ifaceMatch[1] || ifaceMatch[2]) : 'lan';
          addCandidate(ifaceName, ipMatch[1]);
        }
      }
    } catch (_) { /* ignore */ }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map(c => `http://${c.ip}:${PORT}`);
}

async function sendTelegramLink(tunnelUrl, isReconnect = false) {
  if (!BOT_TOKEN || CHAT_IDS.length === 0) return;
  const title = isReconnect ? '🔄 <b>StratX Terminal Reconnected</b>' : '🚀 <b>StratX Terminal is Live</b>';
  const localUrls = getLocalNetworkUrls();
  const localSection = localUrls.length > 0
    ? `\n🏠 <b>Local Network:</b>\n${localUrls.map(u => `• <a href="${u}">${u}</a>`).join('\n')}`
    : `\n🏠 <b>Local:</b> http://localhost:${PORT}`;
  const text = `${title}\n\n🔗 <b>Public Tunnel:</b>\n<a href="${tunnelUrl}">${tunnelUrl}</a>\n${localSection}`;
  for (let i = 0; i < CHAT_IDS.length; i++) {
    let targetId = CHAT_IDS[i];
    if (i > 0) await sleep(1050); // Respect Telegram 1 msg/sec per-chat / burst pacing
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          chat_id: targetId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        }, { timeout: 10000 });
        break;
      } catch (err) {
        const migratedId = err.response?.data?.parameters?.migrate_to_chat_id;
        if (migratedId) {
          targetId = String(migratedId);
          continue;
        }
        const retryAfterSec = Number(err.response?.data?.parameters?.retry_after);
        const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 3000;
        if (attempt < 3) {
          await sleep(waitMs);
        } else {
          console.error(`[Telegram] Failed for chat ${targetId}:`, err.response?.data?.description || err.message);
        }
      }
    }
  }
}

function startServer() {
  if (shuttingDown) return;
  serverProc = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: process.env
  });

  serverProc.stderr.on('data', (chunk) => {
    if (!shuttingDown) process.stderr.write(chunk);
  });

  serverProc.on('exit', (code) => {
    if (!shuttingDown) {
      setTimeout(startServer, 3000);
    }
  });
}

async function startTunnel() {
  if (shuttingDown) return;
  await waitForInternet();
  if (shuttingDown) return;

  currentTunnelUrl = null;
  tunnelProc = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${PORT}`, '--no-autoupdate'], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  });

  let linkSent = false;
  const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

  const handleOutput = (chunk) => {
    if (linkSent) return;
    const match = chunk.toString().match(urlRegex);
    if (match) {
      linkSent = true;
      currentTunnelUrl = match[0];
      const isReconnect = hasSentInitialLink;
      hasSentInitialLink = true;
      console.log(currentTunnelUrl);
      sendTelegramLink(currentTunnelUrl, isReconnect);
    }
  };

  tunnelProc.stdout.on('data', handleOutput);
  tunnelProc.stderr.on('data', handleOutput);

  tunnelProc.on('error', (err) => {
    console.error('[StratX Tunnel] Failed to start cloudflared:', err.message);
    cleanup(1);
  });

  tunnelProc.on('exit', () => {
    currentTunnelUrl = null;
    if (!shuttingDown) {
      setTimeout(startTunnel, 5000);
    }
  });
}

function startWatchdog() {
  let failCount = 0;
  watchdogTimer = setInterval(async () => {
    if (shuttingDown || !currentTunnelUrl || !tunnelProc) {
      failCount = 0;
      return;
    }
    try {
      await axios.get(`${currentTunnelUrl}/login.html`, { timeout: 8000 });
      failCount = 0;
    } catch {
      if (await isOnline()) {
        failCount++;
        if (failCount >= 2) {
          failCount = 0;
          try { tunnelProc.kill('SIGTERM'); } catch (_) {}
        }
      } else {
        failCount = 0;
      }
    }
  }, 30000);
}

async function main() {
  startServer();

  try {
    await waitForLocalServer();
  } catch (err) {
    console.error('[StratX Tunnel]', err.message);
    cleanup(1);
    return;
  }

  startWatchdog();
  startTunnel();
}

main();
