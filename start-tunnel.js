require('dotenv').config();
const { spawn } = require('child_process');
const http = require('http');
const axios = require('axios');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || process.env.TG_BOT_TOKEN || process.env.BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || process.env.TG_CHAT_ID || process.env.CHAT_ID || '';

let serverProc = null;
let tunnelProc = null;
let shuttingDown = false;

function cleanup(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[StratX Tunnel] Shutting down server and tunnel...');
  try { tunnelProc?.kill('SIGTERM'); } catch (_) {}
  try { serverProc?.kill('SIGTERM'); } catch (_) {}
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));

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

async function sendTelegramLink(tunnelUrl) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.warn('[Telegram] TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not found in env; skipping Telegram notification.');
    return;
  }
  const chatIds = String(CHAT_ID).split(',').map(s => s.trim()).filter(Boolean);
  const text = `🚀 <b>StratX Terminal is Live</b>\n\n🔗 <a href="${tunnelUrl}">${tunnelUrl}</a>`;
  for (const id of chatIds) {
    try {
      await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        chat_id: id,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      }, { timeout: 10000 });
      console.log(`[Telegram] Sent live Cloudflare link to chat ${id}!`);
    } catch (err) {
      console.error(`[Telegram] Failed for chat ${id}:`, err.response?.data?.description || err.message);
    }
  }
}

async function main() {
  console.log(`[StratX Tunnel] Starting local server on port ${PORT}...`);
  serverProc = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    stdio: 'inherit',
    env: process.env
  });

  serverProc.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[StratX Tunnel] Local server exited unexpectedly (code ${code}).`);
      cleanup(code || 1);
    }
  });

  try {
    await waitForLocalServer();
    console.log(`[StratX Tunnel] Local server is ready on http://localhost:${PORT}`);
  } catch (err) {
    console.error('[StratX Tunnel]', err.message);
    cleanup(1);
    return;
  }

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
        const tunnelUrl = match[0];
        console.log(`\n[StratX Tunnel] Public URL: ${tunnelUrl}`);
        sendTelegramLink(tunnelUrl);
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
    if (!shuttingDown) {
      console.error(`[StratX Tunnel] cloudflared exited (code ${code}).`);
      cleanup(code || 1);
    }
  });
}

main();
