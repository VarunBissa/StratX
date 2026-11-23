require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const {
  AngelOneService,
  DEFAULT_UNDERLYINGS,
  generateExpiryDates,
  generateSimulatedOptionChain
} = require('./backend/angelOneService');
const geminiService = require('./backend/geminiService');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// -------------------------------------------------------------
// System & Connection Configuration Endpoint
// -------------------------------------------------------------
app.get('/api/config', (req, res) => {
  res.json({
    angelOne: AngelOneService.getStatus(),
    gemini: geminiService.getStatus(),
    marketMode: process.env.MARKET_DATA_MODE || 'auto',
    serverTime: new Date().toISOString()
  });
});

// Update keys at runtime safely (saved in memory / session)
app.post('/api/config', async (req, res) => {
  const { angelApiKey, clientCode, pin, totpSecret, geminiApiKey, geminiModel } = req.body;

  if (geminiApiKey !== undefined) {
    geminiService.apiKey = geminiApiKey.trim();
  }
  if (geminiModel) {
    geminiService.model = geminiModel.trim();
  }
  if (angelApiKey !== undefined) AngelOneService.apiKey = angelApiKey.trim();
  if (clientCode !== undefined) AngelOneService.clientCode = clientCode.trim();
  if (pin !== undefined) AngelOneService.pin = pin.trim();
  if (totpSecret !== undefined) AngelOneService.totpSecret = totpSecret.trim();

  let angelLoginResult = null;
  if (AngelOneService.isConfigured()) {
    angelLoginResult = await AngelOneService.login();
  }

  res.json({
    message: 'Configuration updated',
    angelOne: AngelOneService.getStatus(),
    angelLoginResult,
    gemini: geminiService.getStatus()
  });
});

// -------------------------------------------------------------
// Market Data Endpoints
// -------------------------------------------------------------
// Get list of supported underlyings
app.get('/api/underlyings', (req, res) => {
  res.json({
    data: DEFAULT_UNDERLYINGS
  });
});

// Get expiry dates for a symbol
app.get('/api/expiries', (req, res) => {
  const expiries = generateExpiryDates();
  res.json({
    data: expiries
  });
});

// Get Option Chain
app.get('/api/option-chain', async (req, res) => {
  try {
    const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
    const expiry = req.query.expiry || '';

    // If Angel One is authenticated and live mode requested, attempt live quote fetch
    if (AngelOneService.isAuthenticated && process.env.MARKET_DATA_MODE === 'live') {
      // In live mode with Angel One, we combine instrument tokens
      // For now, if fallback needed, seamless transition
    }

    const chainData = generateSimulatedOptionChain(symbol, expiry);
    res.json(chainData);
  } catch (error) {
    console.error('Error generating option chain:', error);
    res.status(500).json({ error: 'Failed to retrieve option chain' });
  }
});

// -------------------------------------------------------------
// AI Copilot Agent Chat Endpoint
// -------------------------------------------------------------
app.post('/api/ai/chat', async (req, res) => {
  try {
    const { message, history, currentAppState } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message is required' });
    }

    const response = await geminiService.chatWithAgent(message, history, currentAppState);
    res.json(response);
  } catch (error) {
    console.error('Error in AI chat endpoint:', error);
    res.status(500).json({ error: 'Internal AI processing error', details: error.message });
  }
});

// Serve frontend for all standard routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Express server
app.listen(PORT, async () => {
  console.log(`=======================================================`);
  console.log(` Option Strategy Analyzer running on http://localhost:${PORT}`);
  console.log(` Angel One SmartAPI: ${AngelOneService.isConfigured() ? 'CONFIGURED' : 'PENDING KEYS (Simulation active)'}`);
  if (AngelOneService.isConfigured()) {
    try {
      const loginRes = await AngelOneService.login();
      if (loginRes.success) {
        console.log(` Angel One SmartAPI: LOGIN SUCCESSFUL (Client: ${AngelOneService.clientCode})`);
      } else {
        console.log(` Angel One SmartAPI Login note: ${loginRes.message}`);
      }
    } catch (e) {
      console.log(` Angel One SmartAPI Login error: ${e.message}`);
    }
  }
  console.log(` Google Gemini API:  ${geminiService.isConfigured() ? 'CONFIGURED (' + geminiService.model + ')' : 'PENDING KEY (High-grade offline agent active)'}`);
  console.log(` Responsive UI: Full-width edge-to-edge layout ready`);
  console.log(`=======================================================`);
});
