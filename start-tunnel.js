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

async function sendTelegramLink(tunnelUrl, isReconnect = false) {
  if (!BOT_TOKEN || !CHAT_ID) return;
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
        break;
      } catch (err) {
        if (attempt < 3) {
          await sleep(3000);
        } else {
          console.error(`[Telegram] Failed for chat ${id}:`, err.response?.data?.description || err.message);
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
