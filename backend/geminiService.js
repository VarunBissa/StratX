const axios = require('axios');

class GeminiService {
  constructor() {
    this.apiKey = process.env.GEMINI_API_KEY || '';
    // Recommended active free models on Google AI Studio
    this.model = process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';
    this.fallbackModels = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];
    this.modelCooldowns = new Map(); // modelName -> timestamp until which model is skipped
    this.lastCallMs = 0;
    this.callChain = Promise.resolve();
  }

  _scheduleCall(fn) {
    const run = this.callChain.then(async () => {
      const wait = Math.max(0, 1500 - (Date.now() - this.lastCallMs));
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        this.lastCallMs = Date.now();
      }
    });
    this.callChain = run.catch(() => {});
    return run;
  }

  isConfigured() {
    return Boolean(this.apiKey && this.apiKey.trim().length > 5);
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      model: this.model,
      activeProvider: this.isConfigured() ? `Gemini API (${this.model})` : 'Built-in Financial Strategy AI (Offline mode)'
    };
  }

  // Define tools for the Gemini model to execute actions on the Option Strategy Analyzer
  getToolDeclarations() {
    return [
      {
        name: 'build_strategy',
        description: 'Build a standard or popular option trading strategy automatically (e.g. Bull Call Spread, Bear Put Spread, Long Straddle, Short Straddle, Iron Condor, Iron Butterfly, Strangle, Covered Call).',
        parameters: {
          type: 'OBJECT',
          properties: {
            strategyName: {
              type: 'STRING',
              description: 'The strategy name (e.g., "Bull Call Spread", "Bear Put Spread", "Iron Condor", "Long Straddle", "Short Straddle", "Strangle", "Iron Butterfly", "Covered Call", "Protective Put")'
            },
            underlying: {
              type: 'STRING',
              description: 'The symbol such as NIFTY, BANKNIFTY, FINNIFTY, SENSEX, RELIANCE, HDFCBANK'
            },
            strikeAdjustment: {
              type: 'STRING',
              description: 'Optional width: "ATM", "OTM", "ITM", or width in points like "200"'
            }
          },
          required: ['strategyName']
        }
      },
      {
        name: 'add_leg',
        description: 'Add an individual option or equity leg to the active strategy.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', enum: ['BUY', 'SELL'], description: 'BUY or SELL' },
            optionType: { type: 'STRING', enum: ['CE', 'PE', 'FUT'], description: 'CE (Call), PE (Put), or FUT (Future)' },
            strike: { type: 'NUMBER', description: 'Strike price of the option contract' },
            expiry: { type: 'STRING', description: 'Expiry date string' },
            lots: { type: 'INTEGER', description: 'Number of lots (defaults to 1)' },
            price: { type: 'NUMBER', description: 'Execution/entry premium price' }
          },
          required: ['action', 'optionType', 'strike']
        }
      },
      {
        name: 'remove_leg',
        description: 'Remove a specific leg by index or clear all legs.',
        parameters: {
          type: 'OBJECT',
          properties: {
            index: { type: 'INTEGER', description: 'The zero-based index of the leg to remove' },
            removeAll: { type: 'BOOLEAN', description: 'Set to true to clear all legs' }
          }
        }
      },
      {
        name: 'change_underlying',
        description: 'Change the underlying stock or index in the analyzer.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Symbol such as NIFTY, BANKNIFTY, FINNIFTY, SENSEX, RELIANCE, HDFCBANK, TCS' }
          },
          required: ['symbol']
        }
      },
      {
        name: 'adjust_target_view',
        description: 'Adjust target date or target underlying price for the payoff simulator.',
        parameters: {
          type: 'OBJECT',
          properties: {
            targetPrice: { type: 'NUMBER', description: 'Target spot price to simulate' },
            daysForward: { type: 'INTEGER', description: 'Days forward from today' },
            ivShift: { type: 'NUMBER', description: 'Percentage shift in IV (+5 for +5% IV rise, -5 for IV crush)' }
          }
        }
      },
      {
        name: 'place_paper_trade',
        description: 'Execute a virtual PAPER TRADE order (never real money). Can place the active strategy basket or a single option leg.',
        parameters: {
          type: 'OBJECT',
          properties: {
            executeCurrentBasket: { type: 'BOOLEAN', description: 'Set true to paper-trade all currently loaded strategy legs' },
            action: { type: 'STRING', enum: ['BUY', 'SELL'], description: 'BUY or SELL (for single leg)' },
            optionType: { type: 'STRING', enum: ['CE', 'PE'], description: 'CE or PE (for single leg)' },
            strike: { type: 'NUMBER', description: 'Strike price (for single leg)' },
            lots: { type: 'INTEGER', description: 'Number of lots (defaults to 1)' }
          }
        }
      },
      {
        name: 'square_off_position',
        description: 'Square off / close open paper trading positions and record realized P&L in the ledger.',
        parameters: {
          type: 'OBJECT',
          properties: {
            squareOffAll: { type: 'BOOLEAN', description: 'Set true to square off all open paper positions' },
            strike: { type: 'NUMBER', description: 'Optional strike to match a specific open position' },
            optionType: { type: 'STRING', enum: ['CE', 'PE'], description: 'Optional option type to match' }
          }
        }
      },
      {
        name: 'save_basket',
        description: 'Save the current active strategy legs as a named reusable basket.',
        parameters: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING', description: 'Name for the saved basket' }
          },
          required: ['name']
        }
      },
      {
        name: 'load_basket',
        description: 'Load a previously saved strategy basket by name.',
        parameters: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING', description: 'Name of the saved basket to load' }
          },
          required: ['name']
        }
      },
      {
        name: 'show_pnl',
        description: 'Open the Paper Trade Statement & Ledger modal to show day-wise and month-wise P&L.',
        parameters: {
          type: 'OBJECT',
          properties: {
            period: { type: 'STRING', enum: ['daily', 'monthly'], description: 'daily or monthly view' }
          }
        }
      },
      {
        name: 'run_backtest',
        description: 'Switch to the Trade Backtest tab and run a historical strategy backtest.',
        parameters: {
          type: 'OBJECT',
          properties: {
            strategy: { type: 'STRING', description: 'Strategy name such as iron_condor, bull_call_spread, short_straddle' },
            symbol: { type: 'STRING', description: 'Underlying symbol e.g. NIFTY, BANKNIFTY' }
          }
        }
      }
    ];
  }

  // System prompt guiding the AI to be an expert derivatives trading assistant
  getSystemInstruction() {
    return `You are "AlphaQuant", an elite Option Strategy & Derivatives Quantitative Analyst embedded directly inside this Stock Option Strategy Analyzer web app.
Your goals:
1. Help users analyze, optimize, and hedge option strategies on Indian equities & indices (NIFTY 50, BANKNIFTY, FINNIFTY, SENSEX, stocks).
2. You have DIRECT ACTION-TAKING POWERS: Whenever the user asks to build a strategy, place a PAPER TRADE, square off positions, save/load a basket, open the P&L ledger, or run a backtest, you MUST invoke the appropriate function/tool call!
3. IMPORTANT: All trading in this app is 100% VIRTUAL PAPER TRADING using the user's configured paper trade funds. Never claim to place real-money orders.
4. Provide precise, actionable insights: Max Profit, Max Loss, Breakevens, Risk/Reward, POP (Probability of Profit), and Greeks (Delta neutrality, Theta decay, Vega exposure).
5. Always remain concise, structured, professional, and mathematically rigorous.`;
  }

  // Fallback intelligent agent when API key is not yet set or offline
  generateLocalAgentResponse(userMessage, currentAppState) {
    const text = userMessage.toLowerCase();
    const appUnderlying = currentAppState?.underlying || 'NIFTY';
    const spot = currentAppState?.spotPrice || 24350;

    // Check for build strategy requests
    if (text.includes('iron condor')) {
      return {
        reply: `I've constructed an **Iron Condor** for **${appUnderlying}** around current spot **${spot}**.\n\n` +
          `• **Structure:** Sell OTM Call + Buy further OTM Call, Sell OTM Put + Buy further OTM Put.\n` +
          `• **Objective:** Profit from time decay (positive Theta) and rangebound trading within the wings.\n` +
          `• **Greeks:** Near Delta-neutral, negative Vega (profits from IV crush).\n` +
          `The payoff curve and Greeks have been updated directly in your dashboard.`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: 'Iron Condor', underlying: appUnderlying }
        }
      };
    }

    if (text.includes('bull call') || text.includes('bullish spread')) {
      return {
        reply: `Built a **Bull Call Spread** on **${appUnderlying}** (Spot: **${spot}**).\n\n` +
          `• **Structure:** Buy ATM/ITM Call + Sell higher OTM Call.\n` +
          `• **Objective:** Capped risk bullish view with reduced cost basis.\n` +
          `• **Advantage:** Lowers Theta drag compared to naked long calls.`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: 'Bull Call Spread', underlying: appUnderlying }
        }
      };
    }

    if (text.includes('bear put') || text.includes('bearish spread')) {
      return {
        reply: `Constructed a **Bear Put Spread** on **${appUnderlying}** (Spot: **${spot}**).\n\n` +
          `• **Structure:** Buy ATM/ITM Put + Sell lower OTM Put.\n` +
          `• **Objective:** Capitalize on downward momentum with strictly capped maximum risk.`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: 'Bear Put Spread', underlying: appUnderlying }
        }
      };
    }

    if (text.includes('straddle')) {
      const isShort = text.includes('short') || text.includes('sell');
      const stratName = isShort ? 'Short Straddle' : 'Long Straddle';
      return {
        reply: `Constructed a **${stratName}** on **${appUnderlying}** at ATM strike.\n\n` +
          `• **Direction:** Non-directional.\n` +
          `• **${isShort ? 'Key Edge: High positive Theta, benefits from low realized volatility.' : 'Key Edge: Unlimited payoff if huge breakout happens, negative Theta.'}**`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: stratName, underlying: appUnderlying }
        }
      };
    }

    if (text.includes('strangle')) {
      return {
        reply: `Built a **Strangle** on **${appUnderlying}**.\n` +
          `• OTM Call + OTM Put combination.\n` +
          `Check the payoff diagram for exact breakeven markers.`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: 'Strangle', underlying: appUnderlying }
        }
      };
    }

    if (text.includes('iron butterfly') || text.includes('fly')) {
      return {
        reply: `Set up an **Iron Butterfly** on **${appUnderlying}** centered at ATM strike **${spot}**.\n` +
          `Max profit is realized if the underlying closes right at the ATM strike on expiry.`,
        action: {
          name: 'build_strategy',
          parameters: { strategyName: 'Iron Butterfly', underlying: appUnderlying }
        }
      };
    }

    if (text.includes('clear') || text.includes('reset') || text.includes('remove all')) {
      return {
        reply: `All legs have been cleared from your strategy workspace. You can start fresh or pick a new strategy template.`,
        action: {
          name: 'remove_leg',
          parameters: { removeAll: true }
        }
      };
    }

    // Switch underlying
    const knownSymbols = ['BANKNIFTY', 'FINNIFTY', 'NIFTY', 'SENSEX', 'RELIANCE', 'HDFCBANK', 'TCS', 'INFY', 'ICICIBANK'];
    for (const sym of knownSymbols) {
      if (text.includes(sym.toLowerCase())) {
        return {
          reply: `Switched underlying to **${sym}**. Loaded fresh option chain and spot price.`,
          action: {
            name: 'change_underlying',
            parameters: { symbol: sym }
          }
        };
      }
    }

    // General option advisory
    return {
      reply: `I am your **AI Option Strategist**. I can analyze your active position, evaluate Greeks (Delta, Theta, Vega), compute Probability of Profit (POP), and execute actions on the dashboard.\n\n` +
        `**Try commands like:**\n` +
        `• *"Build an Iron Condor on NIFTY"*\n` +
        `• *"Create a Bull Call Spread on BankNifty"*\n` +
        `• *"Switch to RELIANCE"*\n` +
        `• *"What is the risk and theta on my current strategy?"*\n` +
        `• *"Clear all legs"*`,
      action: null
    };
  }

  // Execute chat with Google Gemini API
  async chatWithAgent(message, history = [], currentAppState = {}) {
    if (!this.isConfigured()) {
      console.log('[GeminiService] API key not found in .env, using built-in Quantitative AI engine');
      return this.generateLocalAgentResponse(message, currentAppState);
    }

    // Try primary model and healthy fallbacks (skipping models in cooldown)
    const now = Date.now();
    const candidates = [this.model, ...this.fallbackModels.filter(m => m !== this.model)];
    const modelsToTry = candidates.filter(m => (this.modelCooldowns.get(m) || 0) <= now);
    const activeModels = modelsToTry.length > 0 ? modelsToTry : candidates;

    // Prepare context once
    const contextPrompt = `CURRENT APP STATE:\n` +
      `- Underlying: ${currentAppState.underlying || 'NIFTY'}\n` +
      `- Spot Price: ₹${currentAppState.spotPrice || 24350}\n` +
      `- Active Legs: ${JSON.stringify(currentAppState.legs || [])}\n` +
      `- Strategy Metrics: Max Profit: ${currentAppState.maxProfit || 'N/A'}, Max Loss: ${currentAppState.maxLoss || 'N/A'}, POP: ${currentAppState.pop || 'N/A'}%\n\n`;

    const contents = [];
    if (Array.isArray(history)) {
      for (const item of history.slice(-6)) {
        contents.push({
          role: item.role === 'user' ? 'user' : 'model',
          parts: [{ text: item.text }]
        });
      }
    }
    contents.push({
      role: 'user',
      parts: [{ text: `${contextPrompt}USER REQUEST: ${message}` }]
    });

    const requestBody = {
      contents,
      systemInstruction: {
        parts: [{ text: this.getSystemInstruction() }]
      },
      tools: [{
        functionDeclarations: this.getToolDeclarations()
      }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 1000
      }
    };

    for (const modelName of activeModels) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${this.apiKey}`;
          const response = await this._scheduleCall(() =>
            axios.post(url, requestBody, {
              headers: { 'Content-Type': 'application/json' },
              timeout: 25000
            })
          );

          const candidate = response.data?.candidates?.[0];
          if (!candidate) {
            throw new Error('Empty response from Gemini API');
          }

          const parts = candidate.content?.parts || [];
          let textReply = '';
          let toolCall = null;

          for (const part of parts) {
            if (part.text) textReply += part.text;
            if (part.functionCall) {
              toolCall = {
                name: part.functionCall.name,
                parameters: part.functionCall.args || {}
              };
            }
          }

          return {
            reply: textReply || 'Strategy action dispatched.',
            action: toolCall,
            modelUsed: modelName
          };
        } catch (err) {
          const status = err.response?.status;
          const errMsg = err.response?.data?.error?.message || err.message;
          console.warn(`[GeminiService] Model ${modelName} (${status || 'ERR'}) error:`, errMsg);

          if (status === 401 || status === 403) {
            // Invalid or unauthorized API key: fall back immediately instead of burning all models
            return this.generateLocalAgentResponse(message, currentAppState);
          }
          if (status === 404) {
            // Model deprecated or unavailable: cool down for 1 hour
            this.modelCooldowns.set(modelName, Date.now() + 60 * 60 * 1000);
            break;
          }
          if (status === 429) {
            const retryAfterSec = Number(err.response?.headers?.['retry-after']) || 60;
            this.modelCooldowns.set(modelName, Date.now() + retryAfterSec * 1000);
            break;
          }
          if (status === 503 && attempt === 0) {
            await new Promise(r => setTimeout(r, 800 + Math.floor(Math.random() * 400)));
            continue;
          }
          break;
        }
      }
    }

    // If all models failed or network issue, fallback cleanly to local agent
    console.log('[GeminiService] Falling back to high-grade local agent');
    return this.generateLocalAgentResponse(message, currentAppState);
  }
}

module.exports = new GeminiService();
