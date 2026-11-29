require('dotenv').config();
const { spawn } = require('child_process');
const http = require('http');
const dns = require('dns').promises;
const axios = require('axios');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || process.env.TG_BOT_TOKEN || process.env.BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || process.env.TG_CHAT_ID || process.env.CHAT_ID || '';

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
  console.log('\n[StratX Tunnel] Shutting down server and tunnel...');
  try { tunnelProc?.kill('SIGTERM'); } catch (_) {}
  try { serverProc?.kill('SIGTERM'); } catch (_) {}
  setTimeout(() => process.exit(code), 300);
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
  console.log('[StratX Tunnel] Waiting for internet connection...');
  while (!shuttingDown) {
    await sleep(5000);
    if (await isOnline()) {
      console.log('[StratX Tunnel] Internet connection restored.');
      return;
    }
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

async function sendTelegramLink(tunnelUrl, isReconnect = false) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.warn('[Telegram] TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not found in env; skipping Telegram notification.');
    return;
  }
  const chatIds = String(CHAT_ID).split(',').map(s => s.trim()).filter(Boolean);
  const title = isReconnect ? '🔄 <b>StratX Terminal Reconnected</b>' : '🚀 <b>StratX Terminal is Live</b>';
  const text = `${title}\n\n🔗 <a href="${tunnelUrl}">${tunnelUrl}</a>`;
  for (const id of chatIds) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          chat_id: id,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        }, { timeout: 10000 });
        console.log(`[Telegram] Sent live Cloudflare link to chat ${id}!`);
        break;
      } catch (err) {
        const desc = err.response?.data?.description || err.message;
        if (attempt < 3) {
          await sleep(3000);
        } else {
          console.error(`[Telegram] Failed for chat ${id}:`, desc);
        }
      }
    }
  }
}

function startServer() {
  if (shuttingDown) return;
  console.log(`[StratX Tunnel] Starting local server on port ${PORT}...`);
  serverProc = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    stdio: 'inherit',
    env: process.env
  });

  serverProc.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[StratX Tunnel] Local server exited (code ${code}). Restarting in 3s...`);
      setTimeout(startServer, 3000);
    }
  });
}

async function startTunnel() {
  if (shuttingDown) return;
  await waitForInternet();
  if (shuttingDown) return;

  currentTunnelUrl = null;
  console.log('[StratX Tunnel] Starting Cloudflare Quick Tunnel...');
  tunnelProc = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${PORT}`, '--no-autoupdate'], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  });

  let linkSent = false;
  const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

  const handleOutput = (chunk) => {
    const str = chunk.toString();
    process.stdout.write(str);
    if (!linkSent) {
      const match = str.match(urlRegex);
      if (match) {
        linkSent = true;
        currentTunnelUrl = match[0];
        const isReconnect = hasSentInitialLink;
        hasSentInitialLink = true;
        console.log(`\n[StratX Tunnel] Public URL: ${currentTunnelUrl}`);
        sendTelegramLink(currentTunnelUrl, isReconnect);
      }
    }
  };

  tunnelProc.stdout.on('data', handleOutput);
  tunnelProc.stderr.on('data', handleOutput);

  tunnelProc.on('error', (err) => {
    console.error('[StratX Tunnel] Failed to start cloudflared:', err.message);
    console.error('[StratX Tunnel] Make sure cloudflared is installed (pkg install cloudflared in Termux).');
    cleanup(1);
  });

  tunnelProc.on('exit', (code) => {
    currentTunnelUrl = null;
    if (!shuttingDown) {
      console.error(`[StratX Tunnel] cloudflared exited (code ${code}). Reconnecting in 5s...`);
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
          console.warn('[StratX Tunnel] Tunnel appears stale while online; restarting cloudflared...');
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
    console.log(`[StratX Tunnel] Local server is ready on http://localhost:${PORT}`);
  } catch (err) {
    console.error('[StratX Tunnel]', err.message);
    cleanup(1);
    return;
  }

  startWatchdog();
  startTunnel();
}

main();
