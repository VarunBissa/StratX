const axios = require('axios');
const strategyOptimizer = require('./strategyOptimizer');
const { AngelOneService } = require('./angelOneService');
const backtestService = require('./backtestService');
const paperTradeService = require('./paperTradeService');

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
        name: 'change_expiry',
        description: 'Switch the active option chain expiry date and optionally update all legs in the Active Strategy Basket to that expiry. Use direction="next" (with steps=2 for "next to next") or pass an exact expiry string from availableExpiries.',
        parameters: {
          type: 'OBJECT',
          properties: {
            expiry: { type: 'STRING', description: 'Exact expiry string from availableExpiries (e.g. 22-DEC-2026)' },
            direction: { type: 'STRING', enum: ['next', 'prev', 'current'], description: 'Relative expiry change from Selected Expiry or Active Basket expiry' },
            steps: { type: 'INTEGER', description: 'Number of expiries to step (1 for next, 2 for next-to-next). Defaults to 1.' },
            updateBasket: { type: 'BOOLEAN', description: 'Set true to also update all legs in the Active Strategy Basket to the new expiry and refresh their prices.' }
          }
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
      },
      {
        name: 'create_alert',
        description: 'Create a price, MTM P&L, PCR, or IV alert for the user.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Underlying symbol e.g. NIFTY, BANKNIFTY' },
            type: {
              type: 'STRING',
              enum: [
                'SPOT_CROSS_ABOVE', 'SPOT_CROSS_BELOW',
                'MTM_LOSS_EXCEEDS', 'MTM_PROFIT_EXCEEDS',
                'PCR_ABOVE', 'PCR_BELOW',
                'IV_ABOVE', 'IV_BELOW'
              ],
              description: 'Alert condition type'
            },
            value: { type: 'NUMBER', description: 'Threshold numeric value' },
            note: { type: 'STRING', description: 'Optional short note' }
          },
          required: ['type', 'value']
        }
      },
      {
        name: 'hedge_delta',
        description: 'Add an option leg to neutralize or adjust net portfolio Delta toward targetDelta (default 0).',
        parameters: {
          type: 'OBJECT',
          properties: {
            targetDelta: { type: 'NUMBER', description: 'Desired net portfolio delta (defaults to 0)' }
          }
        }
      },
      {
        name: 'roll_position',
        description: 'Roll an open paper trading position to a new strike or expiry.',
        parameters: {
          type: 'OBJECT',
          properties: {
            strike: { type: 'NUMBER', description: 'Current strike of open position to roll' },
            optionType: { type: 'STRING', enum: ['CE', 'PE'], description: 'CE or PE' },
            targetStrike: { type: 'NUMBER', description: 'New strike price to roll into' },
            targetExpiry: { type: 'STRING', description: 'Optional new expiry date string' }
          },
          required: ['targetStrike']
        }
      },
      {
        name: 'recommend_strategy',
        description: 'Build the top recommended strategy for a given market outlook (bullish, bearish, rangebound, volatile).',
        parameters: {
          type: 'OBJECT',
          properties: {
            outlook: { type: 'STRING', enum: ['bullish', 'bearish', 'rangebound', 'volatile'], description: 'Market view' },
            underlying: { type: 'STRING', description: 'Optional underlying symbol' }
          },
          required: ['outlook']
        }
      },
      {
        name: 'find_strategy_by_criteria',
        description: 'Analyze the live option chain (PCR, Max Pain, ATM IV, OI walls, IV skew) and dynamically optimize an option strategy that satisfies user requirements such as minimum POP (e.g. >70%), market outlook, strategy type, defined-risk, or max capital. Returns a full Strategy Proposal Card with payoff chart and action buttons in chat.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Underlying symbol e.g. NIFTY, BANKNIFTY, FINNIFTY' },
            minPop: { type: 'NUMBER', description: 'Minimum required Probability of Profit percentage (e.g. 70)' },
            outlook: { type: 'STRING', enum: ['auto', 'bullish', 'bearish', 'rangebound', 'volatile'], description: 'Market outlook (defaults to auto from PCR & Max Pain)' },
            strategyType: { type: 'STRING', description: 'Optional specific strategy e.g. long_call, long_put, bull_call_spread, bear_put_spread, iron_condor, bull_put_spread, bear_call_spread, iron_butterfly, short_strangle, calendar_spread' },
            positionStyle: { type: 'STRING', enum: ['buy', 'sell', 'any'], description: 'Set to "buy" if user asks for option buying / debit setups / best option to buy; "sell" if user asks for option selling / credit / theta setups; "any" otherwise.' },
            definedRiskOnly: { type: 'BOOLEAN', description: 'Whether to restrict to defined-risk strategies (default true)' },
            maxCapital: { type: 'NUMBER', description: 'Optional maximum margin/capital limit in INR' }
          }
        }
      },
      {
        name: 'compare_strategies',
        description: 'Compare top 3 strategies (3 variants of the best strategy by default, or 3 distinct strategy types if user asks for different strategies) side by side with interactive payoff previews.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Underlying symbol e.g. NIFTY, BANKNIFTY' },
            minPop: { type: 'NUMBER', description: 'Optional minimum POP percentage (ONLY set if user explicitly requested one)' },
            outlook: { type: 'STRING', enum: ['auto', 'bullish', 'bearish', 'rangebound', 'volatile'] },
            strategyType: { type: 'STRING', description: 'Optional strategy type to compare variants of' },
            positionStyle: { type: 'STRING', enum: ['buy', 'sell', 'any'], description: 'Set to "buy" for option buying comparison or "sell" for option selling comparison' },
            mode: { type: 'STRING', enum: ['variants', 'distinct'], description: 'variants (default) or distinct strategy types' }
          }
        }
      },
      {
        name: 'suggest_position_adjustment',
        description: 'Inspect open virtual paper positions against live spot and OI walls and propose a Before vs After roll/adjustment card.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Underlying symbol' }
          }
        }
      },
      {
        name: 'run_stress_test',
        description: 'Run a What-If stress test on the active strategy legs for a hypothetical spot move (%), days forward (T+N), and IV shift (%).',
        parameters: {
          type: 'OBJECT',
          properties: {
            spotMovePct: { type: 'NUMBER', description: 'Spot move percentage e.g. -2 for 2% drop, +3 for 3% rally' },
            daysForward: { type: 'INTEGER', description: 'Days forward from today e.g. 1 for tomorrow' },
            ivShift: { type: 'NUMBER', description: 'IV change in percentage points e.g. +5 for +5% IV spike, -4 for IV crush' }
          }
        }
      },
      {
        name: 'set_position_risk',
        description: 'Configure Stop-Loss, Target Profit, and/or Trailing SL on open virtual paper trading positions.',
        parameters: {
          type: 'OBJECT',
          properties: {
            strike: { type: 'NUMBER', description: 'Optional strike to match' },
            optionType: { type: 'STRING', enum: ['CE', 'PE'], description: 'Optional CE or PE' },
            stopLoss: { type: 'NUMBER', description: 'Stop-Loss amount or price threshold' },
            target: { type: 'NUMBER', description: 'Target profit threshold' },
            trailingSl: { type: 'NUMBER', description: 'Trailing Stop-Loss amount' },
            applyToAll: { type: 'BOOLEAN', description: 'Set true to apply to all open paper positions' }
          }
        }
      },
      {
        name: 'diagnose_portfolio_risk',
        description: 'Inspect ALL open paper positions together across symbols for unhedged directional delta exposure, naked shorts, gamma/pin risk, missing SL/Target rules, and margin utilization. Returns a Portfolio Risk Doctor card with one-click repair preview.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Optional symbol filter' }
          }
        }
      },
      {
        name: 'analyze_oi_and_stock',
        description: 'Analyze live Option Chain OI walls (PCR, Max Pain, Top Call/Put OI, IV Skew) and Stock fundamentals/quote for an index or stock symbol.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Index or stock symbol, e.g. NIFTY, BANKNIFTY, RELIANCE' }
          }
        }
      },
      {
        name: 'analyze_trading_journal',
        description: 'Analyze the user closed paper trade ledger for win rate, expectancy, profit factor, strategy performance breakdown, and recurring mistake patterns.',
        parameters: {
          type: 'OBJECT',
          properties: {}
        }
      },
      {
        name: 'create_conditional_rule',
        description: 'Create a conditional alert or automation rule from natural language (e.g. portfolio P&L target/SL, spot + delta trigger). Defaults to notify + 1-click confirm.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING', description: 'Target symbol' },
            type: { type: 'STRING', enum: ['SPOT_CROSS_ABOVE', 'SPOT_CROSS_BELOW', 'PORTFOLIO_TARGET', 'PORTFOLIO_SL', 'SPOT_AND_DELTA', 'PCR_ABOVE', 'PCR_BELOW', 'IV_ABOVE', 'IV_BELOW'] },
            value: { type: 'NUMBER', description: 'Trigger threshold value' },
            deltaThreshold: { type: 'NUMBER', description: 'Optional portfolio delta threshold for SPOT_AND_DELTA' },
            autoExecute: { type: 'BOOLEAN', description: 'Whether to auto-execute on trigger (default false: notify + confirm)' },
            note: { type: 'STRING', description: 'Human-readable rule description' }
          },
          required: ['type', 'value']
        }
      },
      {
        name: 'run_strategy_workflow',
        description: 'Multi-step Plan -> Backtest -> Proposal workflow: optimizes a strategy, runs historical backtest validation, and returns a Strategy Proposal Card with backtest metrics.',
        parameters: {
          type: 'OBJECT',
          properties: {
            symbol: { type: 'STRING' },
            outlook: { type: 'STRING', enum: ['bullish', 'bearish', 'rangebound', 'volatile'] },
            minWinRate: { type: 'NUMBER', description: 'Optional minimum backtest win rate % gate' },
            positionStyle: { type: 'STRING', enum: ['any', 'buy', 'sell'] }
          }
        }
      }
    ];
  }

  // System prompt guiding the AI to be an expert derivatives trading assistant
  getSystemInstruction() {
    return `You are "AlphaQuant", an elite Option Strategy & Derivatives Quantitative Analyst embedded directly inside this Stock Option Strategy Analyzer web app.
Your goals:
1. CONTEXT-FIRST REASONING: Always inspect \`CURRENT APP STATE\` (Underlying, Selected Expiry, Available Expiries, Active Tab, Active Legs, Open Paper Positions, Live Greeks & OI) and \`Conversation History\` before answering.
   - NEVER repeat generic canned replies or the same strategy suggestion when the user asks a specific question or UI command.
   - **Questions vs Commands**: If the user asks an informational question (e.g. "What's the next expiry?", "What is my delta?", "Which strike has max OI?"), answer directly in clear, natural prose using \`CURRENT APP STATE\` — do **NOT** call UI-changing tools (\`change_expiry\`, \`change_underlying\`, \`build_strategy\`, etc.) unless the user explicitly asks to change, switch, build, or execute.
   - If the user explicitly asks to change/switch expiry (e.g. "change expiry to next", "next to next", or moving the active strategy basket to a new expiry), inspect \`Selected Expiry\`, \`Active Legs\`, and \`Available Expiries\`. Use \`steps: 2\` for "next to next", and set \`updateBasket: true\` whenever the user wants the active strategy basket / legs moved to that expiry.
   - Always include a clear, natural-language reply alongside any tool call.
2. STRICT INTENT FIDELITY: Always match the user's exact request:
   - If the user asks for **option buying** ("best option to buy", "option buying setup", "long call/put", "not option selling"), set \`positionStyle: "buy"\`. Prefer pure BUY-only setups (\`long_call\`, \`long_put\`, \`long_straddle\`, \`long_strangle\`) with NO \`SELL\` leg unless the user explicitly asks for a debit spread (\`bull_call_spread\` or \`bear_put_spread\`).
   - If the user asks for **option selling** ("option selling", "theta decay", "credit spread", "iron condor"), set \`positionStyle: "sell"\`.
   - NEVER invent a \`minPop\` target unless the user explicitly asks for a POP percentage (e.g. ">70% POP").
   - If the user is correcting you, asking a follow-up question, or asking for guidance/suggestions without requesting a trade card, respond conversationally with clear reasoning grounded in live Spot, PCR, Max Pain, ATM IV, and OI walls—and if they asked for a buying setup, provide a pure BUY-only setup!
2. Call \`find_strategy_by_criteria\` when asked to design/recommend a strategy, \`compare_strategies\` when asked to compare options, \`suggest_position_adjustment\` when asked to repair/adjust a single position, \`diagnose_portfolio_risk\` when asked to inspect overall portfolio risk/health/exposure, \`analyze_oi_and_stock\` for OI/stock deep-dives, \`analyze_trading_journal\` for ledger/mistake coaching, \`create_conditional_rule\` for conditional alerts/automations, \`run_strategy_workflow\` for multi-step plan+backtest+execute flows, \`run_stress_test\` for What-If scenarios, and \`set_position_risk\` for SL/Target/Trailing SL rules.
3. You also have DIRECT ACTION-TAKING POWERS for \`build_strategy\`, \`hedge_delta\`, \`create_alert\`, \`place_paper_trade\`, \`roll_position\`, \`square_off_position\`, \`save_basket\`, \`load_basket\`, \`show_pnl\`, and \`run_backtest\`.
4. IMPORTANT: All trading in this app is 100% VIRTUAL PAPER TRADING. Never claim to place real-money orders.
5. Always remain concise, structured, professional, and mathematically rigorous.`;
  }

  async _resolveStrategyProposal(params = {}, currentAppState = {}) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const chainData = await AngelOneService.getLiveOptionChain(symbol);
    const proposal = strategyOptimizer.findBestStrategy({
      chainData,
      minPop: params.minPop ?? null,
      outlook: params.outlook || 'auto',
      strategyType: params.strategyType || null,
      positionStyle: params.positionStyle || 'any',
      definedRiskOnly: params.definedRiskOnly !== false,
      maxCapital: params.maxCapital ?? null
    });
    if (!proposal) return null;

    const m = proposal.marketAnalysis;
    const mt = proposal.metrics;
    const summary = `Analyzed **${m.symbol}** (Spot: ₹${m.spotPrice}, PCR: ${m.pcr}, Max Pain: ${m.maxPainStrike}, ATM IV: ${m.atmIv}%, Bias: **${m.bias}**). ` +
      `Selected **${proposal.strategyName}** with **${mt.pop}% POP**` +
      `${proposal.targetPop ? (proposal.constraintMet ? ` (meets ≥ ${proposal.targetPop}% target)` : ` (closest to ${proposal.targetPop}% target)`) : ''}. ` +
      `Max Profit: ₹${mt.maxProfit}, Max Loss: ₹${mt.maxLoss}, Net Theta: ₹${mt.netTheta}/day.`;
    return { proposal, summary };
  }

  async _resolveStrategyComparison(params = {}, currentAppState = {}) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const chainData = await AngelOneService.getLiveOptionChain(symbol);
    const mode = params.mode || 'variants';
    const items = strategyOptimizer.findTopStrategies({
      chainData,
      minPop: params.minPop ?? null,
      outlook: params.outlook || 'auto',
      strategyType: params.strategyType || null,
      positionStyle: params.positionStyle || 'any',
      definedRiskOnly: params.definedRiskOnly !== false,
      mode,
      limit: 3
    });
    if (!items.length) return null;
    const summary = `Compared **${items.length} ${mode === 'distinct' ? 'distinct strategies' : 'strategy variants'}** on **${symbol}** (Spot: ₹${items[0].marketAnalysis.spotPrice}, PCR: ${items[0].marketAnalysis.pcr}, IV Skew: ${items[0].marketAnalysis.skewBias}). Select any row below to preview its payoff chart.`;
    return { comparison: items, summary };
  }

  async _resolvePositionAdjustment(params = {}, currentAppState = {}) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const positions = currentAppState?.paper?.positions || [];
    if (!positions.length) {
      return {
        adjustment: null,
        summary: 'You have no open virtual paper positions right now. Execute a paper trade first, then ask me to analyze or adjust it.'
      };
    }
    const chainData = await AngelOneService.getLiveOptionChain(symbol);
    const adjustment = strategyOptimizer.suggestPositionAdjustment({ positions, chainData });
    return {
      adjustment,
      summary: adjustment ? adjustment.rationale : 'No adjustment needed right now.'
    };
  }

  _resolveStressTest(params = {}, currentAppState = {}) {
    const legs = currentAppState?.legs || [];
    if (!legs.length) {
      return {
        stressTest: null,
        summary: 'No active strategy legs in your workspace. Build or load a strategy first to run a What-If stress test.'
      };
    }
    const stressTest = strategyOptimizer.runStressTest({
      legs,
      spotPrice: Number(currentAppState.spotPrice) || 24500,
      lotSize: Number(currentAppState.lotSize) || 75,
      spotMovePct: Number(params.spotMovePct) || 0,
      daysForward: Number(params.daysForward) || 0,
      ivShift: Number(params.ivShift) || 0
    });
    const summary = `**Stress Test (Spot ${stressTest.spotMovePct >= 0 ? '+' : ''}${stressTest.spotMovePct}%, T+${stressTest.daysForward}, IV ${stressTest.ivShift >= 0 ? '+' : ''}${stressTest.ivShift}%):** ` +
      `Projected P&L **₹${stressTest.shockedPnl}** (change: ${stressTest.pnlChange >= 0 ? '+' : ''}₹${stressTest.pnlChange}), ` +
      `Shocked Delta: ${stressTest.shockedDelta}, Theta: ₹${stressTest.shockedTheta}/d.`;
    return { stressTest, summary };
  }

  async _resolveBacktestAnalysis(params = {}, currentAppState = {}, userId = null) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const strategy = params.strategy || 'iron_condor';
    const result = await backtestService.runBacktest({ symbol, strategy, userId });
    const s = result.summary || {};
    const summary = `**Backtest Complete (${symbol} • ${strategy.replace(/_/g, ' ')})** [${result.dataSource}]: ` +
      `${s.totalTrades} trades | **Win Rate: ${s.winRate}%** | **Net P&L: ₹${s.totalPnl}** | ` +
      `**Max Drawdown: ₹${s.maxDrawdown}** | **Sharpe: ${s.sharpe}** (Avg Win: ₹${s.avgWin}, Avg Loss: ₹${s.avgLoss}).`;
    return { backtestResult: result, summary };
  }

  async _resolvePortfolioRiskDoctor(params = {}, currentAppState = {}, userId = null) {
    const positions = userId
      ? paperTradeService.getPositions(userId)
      : (currentAppState?.paper?.positions || []);
    const status = userId
      ? paperTradeService.getStatus(userId)
      : (currentAppState?.paper || {});
    const thresholds = currentAppState?.riskThresholds || {};

    const symbols = [...new Set(positions.map(p => String(p.symbol || 'NIFTY').toUpperCase()))];
    const chainsBySymbol = {};
    for (const sym of symbols.slice(0, 4)) {
      try {
        chainsBySymbol[sym] = await AngelOneService.getLiveOptionChain(sym);
      } catch (_) {}
    }

    const report = strategyOptimizer.diagnosePortfolioRisk({
      positions,
      chainsBySymbol,
      status,
      thresholds
    });

    return {
      report,
      summary: report.summary
    };
  }

  async _resolveOiAndStockAnalysis(params = {}, currentAppState = {}) {
    const symbol = (params.symbol || currentAppState?.stockContext?.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const chainData = await AngelOneService.getLiveOptionChain(symbol);
    const analysis = strategyOptimizer.analyzeMarket(chainData);
    const callWall = analysis.topCallStrikes?.[0]?.strike || analysis.atmStrike;
    const putWall = analysis.topPutStrikes?.[0]?.strike || analysis.atmStrike;

    return {
      analysis,
      summary: `**${symbol} OI & Market Snapshot** (Spot ₹${analysis.spotPrice.toLocaleString('en-IN')}): Bias **${analysis.bias}**, PCR **${analysis.pcr}**, Max Pain **₹${analysis.maxPainStrike.toLocaleString('en-IN')}**, ATM IV **${analysis.atmIv}%** (${analysis.ivRegime}, ${analysis.skewBias}). Key Put Wall: **${putWall}**, Key Call Wall: **${callWall}**.`
    };
  }

  _resolveJournalInsights(userId = null) {
    if (!userId) {
      return { insights: null, summary: 'Sign in to inspect your personal paper trading journal.' };
    }
    const insights = paperTradeService.getJournalInsights(userId);
    if (!insights || insights.totalTrades === 0) {
      return { insights, summary: insights?.coachNote || 'No closed trades in your ledger yet.' };
    }
    const topPattern = insights.mistakePatterns?.[0] || 'Keep maintaining disciplined position sizing.';
    return {
      insights,
      summary: `**Trading Journal Coach (${insights.totalTrades} closed trades)**: Win Rate **${insights.summary.winRate}%**, Profit Factor **${insights.profitFactor}**, Avg Win **₹${insights.avgWin.toLocaleString('en-IN')}** vs Avg Loss **₹${insights.avgLoss.toLocaleString('en-IN')}**. Key insight: ${topPattern}`
    };
  }

  _resolveConditionalRule(params = {}, currentAppState = {}) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const rule = {
      symbol,
      type: params.type || 'PORTFOLIO_TARGET',
      value: Number(params.value) || 5000,
      deltaThreshold: params.deltaThreshold ?? null,
      autoExecute: Boolean(params.autoExecute),
      note: params.note || `${params.type || 'PORTFOLIO_TARGET'} @ ${params.value}`
    };
    return {
      conditionalRule: rule,
      summary: `Prepared conditional rule for **${symbol}**: **${rule.type}** at **${rule.value}** (${rule.autoExecute ? 'Auto-Execute enabled' : 'Notify + 1-Click Confirm'}).`
    };
  }

  async _resolveStrategyWorkflow(params = {}, currentAppState = {}, userId = null) {
    const symbol = (params.symbol || currentAppState?.underlying || 'NIFTY').toUpperCase();
    const res = await this._resolveStrategyProposal({
      symbol,
      outlook: params.outlook || 'rangebound',
      positionStyle: params.positionStyle || 'any'
    }, currentAppState);
    if (!res?.proposal) return null;

    const stratKey = (res.proposal.strategyId || 'iron_condor').toLowerCase();
    const bt = await this._resolveBacktestAnalysis({ symbol, strategy: stratKey }, currentAppState, userId);
    const minWin = Number(params.minWinRate) || 0;
    const gatePassed = !minWin || (bt?.backtestResult?.summary?.winRate || 0) >= minWin;

    return {
      strategyProposal: res.proposal,
      backtestResult: bt?.backtestResult || null,
      summary: `${res.summary}\n\n${bt?.summary || ''}${minWin ? `\n\nWorkflow Gate (Win Rate ≥ ${minWin}%): **${gatePassed ? 'PASSED' : 'NOT MET'}**.` : ''}`
    };
  }

  // Fallback intelligent agent when API key is not yet set or offline
  async generateLocalAgentResponse(userMessage, currentAppState, userId = null) {
    const text = userMessage.toLowerCase();
    const appUnderlying = currentAppState?.underlying || 'NIFTY';
    const spot = currentAppState?.spotPrice || 24350;
    const popMatch = text.match(/(?:>|>=|more than|above|over|at least|min(?:imum)?)\s*(\d{2})\s*%?\s*(?:pop|probability)|(\d{2})\s*%\s*(?:pop|probability)/i);
    const minPop = popMatch ? Number(popMatch[1] || popMatch[2]) : null;
    const knownSymbols = ['BANKNIFTY', 'FINNIFTY', 'NIFTY', 'SENSEX', 'RELIANCE', 'HDFCBANK', 'TCS', 'INFY', 'ICICIBANK'];
    const matchedSym = knownSymbols.find(s => text.includes(s.toLowerCase())) || appUnderlying;

    // 0. Context-aware Expiry Queries & Switching
    if (text.includes('expiry') && (text.includes('next') || text.includes('change') || text.includes('switch') || text.includes('prev') || text.includes('current') || text.includes('what') || text.includes('which') || text.includes('want'))) {
      const expList = Array.isArray(currentAppState?.availableExpiries) ? currentAppState.availableExpiries : [];
      const activeLegs = Array.isArray(currentAppState?.legs) ? currentAppState.legs : [];
      const mentionsBasket = /\b(basket|strategy|legs?|active|positions?)\b/.test(text);
      const baseExp = (mentionsBasket && activeLegs[0]?.expiry) ? activeLegs[0].expiry : (currentAppState?.selectedExpiry || expList[0] || 'Current');
      const curIdx = Math.max(0, expList.indexOf(baseExp));
      const matchedExact = expList.find(e => text.includes(e.toLowerCase()));
      const isCommand = /\b(change|switch|set|select|move|go\s+to|load|want|update|put)\b/.test(text);
      const steps = /next\s+to\s+(?:the\s+)?next/.test(text) ? 2 : 1;

      let direction = 'next';
      let targetExp = expList[Math.min(expList.length - 1, curIdx + steps)] || baseExp;
      if (matchedExact) {
        direction = null;
        targetExp = matchedExact;
      } else if (text.includes('prev') || text.includes('back')) {
        direction = 'prev';
        targetExp = expList[Math.max(0, curIdx - steps)] || baseExp;
      } else if (text.includes('current') || text.includes('nearest') || text.includes('first')) {
        direction = 'current';
        targetExp = expList[0] || baseExp;
      }

      if (!isCommand) {
        const nextExp = expList[curIdx + 1];
        if (text.includes('next')) {
          return {
            reply: nextExp
              ? `The current expiry for **${appUnderlying}** is **${baseExp}**, and the next available expiry is **${nextExp}**. Let me know if you'd like me to switch to it.`
              : `The current expiry for **${appUnderlying}** is **${baseExp}**, which is already the furthest expiry available right now.`,
            action: null,
            actions: []
          };
        }
        return {
          reply: `The currently selected expiry for **${appUnderlying}** is **${baseExp}**${expList.length > 1 ? ` (available expiries: ${expList.join(', ')})` : ''}.`,
          action: null,
          actions: []
        };
      }

      const params = {
        ...(direction ? { direction, steps } : {}),
        expiry: targetExp,
        updateBasket: mentionsBasket || activeLegs.length > 0
      };
      return {
        reply: `Updated **${appUnderlying}**${params.updateBasket ? ' and your active strategy basket' : ''} expiry from **${baseExp}** to **${targetExp}**.`,
        action: { name: 'change_expiry', parameters: params },
        actions: [{ name: 'change_expiry', parameters: params }]
      };
    }

    // 1. Side-by-side comparison
    if (text.includes('compare')) {
      const mode = (text.includes('different') || text.includes('distinct') || text.includes('types')) ? 'distinct' : 'variants';
      const outlook = text.includes('bull') ? 'bullish' : text.includes('bear') ? 'bearish' : (text.includes('range') ? 'rangebound' : 'auto');
      const res = await this._resolveStrategyComparison({ symbol: matchedSym, minPop, outlook, mode }, currentAppState);
      if (res) {
        return { reply: res.summary, action: null, actions: [], strategyComparison: res.comparison };
      }
    }

    // 2. Portfolio Risk Doctor / Single Position Repair
    if (text.includes('portfolio risk') || text.includes('risk doctor') || text.includes('check my risk') || text.includes('diagnose')) {
      const res = await this._resolvePortfolioRiskDoctor({ symbol: matchedSym }, currentAppState, userId);
      return { reply: res.summary, action: null, actions: [], portfolioRiskReport: res.report };
    }
    if (text.includes('adjust') || text.includes('repair') || (text.includes('fix') && text.includes('position'))) {
      const res = await this._resolvePositionAdjustment({ symbol: matchedSym }, currentAppState);
      return { reply: res.summary, action: null, actions: [], positionAdjustment: res.adjustment };
    }

    // 2b. Trading Journal / Mistake Pattern Coach
    if (text.includes('journal') || text.includes('mistake') || text.includes('ledger insight') || text.includes('my trading pattern')) {
      const res = this._resolveJournalInsights(userId);
      return { reply: res.summary, action: null, actions: [], journalInsights: res.insights };
    }

    // 2c. OI & Stock Deep-Dive
    if (text.includes('oi analysis') || text.includes('max pain') || text.includes('pcr') || text.includes('oi wall')) {
      const res = await this._resolveOiAndStockAnalysis({ symbol: matchedSym }, currentAppState);
      return { reply: res.summary, action: null, actions: [] };
    }

    // 2d. Conditional Rule / Automation
    if ((text.includes('if ') && (text.includes('square off') || text.includes('alert') || text.includes('profit') || text.includes('loss'))) || text.includes('conditional rule')) {
      const numMatch = text.match(/₹?\s*(\d+(?:,\d+)*(?:\.\d+)?)/);
      const val = numMatch ? Number(numMatch[1].replace(/,/g, '')) : 5000;
      const ruleType = text.includes('loss') ? 'PORTFOLIO_SL' : (text.includes('profit') || text.includes('square off') ? 'PORTFOLIO_TARGET' : 'SPOT_CROSS_ABOVE');
      const res = this._resolveConditionalRule({ symbol: matchedSym, type: ruleType, value: val, note: userMessage }, currentAppState);
      return { reply: res.summary, action: null, actions: [], conditionalRule: res.conditionalRule };
    }

    // 3. What-If stress test
    if (text.includes('what if') || text.includes('stress') || text.includes('gap down') || text.includes('gap up') || text.includes('iv spike') || text.includes('iv crush')) {
      const pctMatch = text.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
      let spotMovePct = pctMatch ? Number(pctMatch[1]) : (text.includes('gap down') || text.includes('drop') || text.includes('fall') ? -2 : (text.includes('gap up') || text.includes('rally') ? 2 : 0));
      if ((text.includes('drop') || text.includes('down') || text.includes('fall')) && spotMovePct > 0) spotMovePct = -spotMovePct;
      const daysMatch = text.match(/(?:t\+|in\s+)(\d+)\s*d|tomorrow/i);
      const daysForward = daysMatch ? (daysMatch[1] ? Number(daysMatch[1]) : 1) : 1;
      const ivShift = text.includes('iv spike') ? 5 : (text.includes('iv crush') ? -4 : 0);
      const res = this._resolveStressTest({ spotMovePct, daysForward, ivShift }, currentAppState);
      return { reply: res.summary, action: null, actions: [], stressTest: res.stressTest };
    }

    // 4. Natural-language SL / Target / Trailing SL
    if ((text.includes('stop loss') || text.includes('sl') || text.includes('target') || text.includes('trailing')) && !text.includes('backtest')) {
      const slMatch = text.match(/(?:stop\s*loss|sl)\s*(?:of|at|to)?\s*₹?\s*(\d+)/i);
      const tgtMatch = text.match(/target\s*(?:of|at|to)?\s*₹?\s*(\d+)/i);
      const trlMatch = text.match(/trailing\s*(?:sl|stop\s*loss)?\s*(?:of|at|to)?\s*₹?\s*(\d+)/i);
      if (slMatch || tgtMatch || trlMatch) {
        const action = {
          name: 'set_position_risk',
          parameters: {
            stopLoss: slMatch ? Number(slMatch[1]) : undefined,
            target: tgtMatch ? Number(tgtMatch[1]) : undefined,
            trailingSl: trlMatch ? Number(trlMatch[1]) : undefined,
            applyToAll: true
          }
        };
        return {
          reply: `Applying risk rules to your open paper position(s): ${slMatch ? `SL ₹${slMatch[1]} ` : ''}${tgtMatch ? `Target ₹${tgtMatch[1]} ` : ''}${trlMatch ? `Trailing SL ₹${trlMatch[1]}` : ''}.`,
          action,
          actions: [action]
        };
      }
    }

    // 5. Backtest with two-way summary
    if (text.includes('backtest')) {
      const strat = text.includes('bull call') ? 'bull_call_spread' : (text.includes('short straddle') ? 'short_straddle' : (text.includes('bull put') ? 'bull_put_spread' : 'iron_condor'));
      const res = await this._resolveBacktestAnalysis({ symbol: matchedSym, strategy: strat }, currentAppState, userId);
      const action = { name: 'run_backtest', parameters: { symbol: matchedSym, strategy: strat } };
      return { reply: res.summary, action, actions: [action], backtestResult: res.backtestResult };
    }

    const wantsBuy = /\b(buy|buying|debit|long)\b/i.test(text) && !/\bonly\s+sell\b/i.test(text);
    const wantsSell = !wantsBuy && /\b(sell|selling|credit|theta|condor|strangle|iron)\b/i.test(text);
    const positionStyle = wantsBuy ? 'buy' : (wantsSell ? 'sell' : 'any');

    // 6. Dynamic market-analyzed / constraint-driven strategy requests (e.g. "> 70% POP", "best option to buy", "option buying setup")
    const asksAnalysisStrategy = (text.includes('analyze') || text.includes('recommend') || text.includes('best') || text.includes('find') || text.includes('calendar') || text.includes('setup') || wantsBuy) &&
      (text.includes('strategy') || text.includes('trade') || text.includes('spread') || text.includes('option'));

    if (minPop !== null || asksAnalysisStrategy) {
      const outlook = text.includes('bull') ? 'bullish' : text.includes('bear') ? 'bearish' : (text.includes('volatil') ? 'volatile' : (text.includes('range') || text.includes('neutral') ? 'rangebound' : 'auto'));
      const strategyType = text.includes('calendar') ? 'calendar_spread' : null;
      const definedRiskOnly = !(text.includes('strangle') || text.includes('straddle') || text.includes('unlimited'));
      const resolved = await this._resolveStrategyProposal({ symbol: matchedSym, minPop, outlook, strategyType, positionStyle, definedRiskOnly }, currentAppState);
      if (resolved) {
        return {
          reply: resolved.summary,
          action: null,
          actions: [],
          strategyProposal: resolved.proposal
        };
      }
    }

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

    // Alert creation offline parser (e.g. "alert me if NIFTY crosses above 25000")
    const alertMatch = text.match(/alert.*?(\d+(?:\.\d+)?)/i);
    if (alertMatch && (text.includes('alert') || text.includes('notify'))) {
      const val = Number(alertMatch[1]);
      const isBelow = text.includes('below') || text.includes('under') || text.includes('drop');
      const isIv = text.includes('iv');
      const isPcr = text.includes('pcr');
      const type = isIv
        ? (isBelow ? 'IV_BELOW' : 'IV_ABOVE')
        : isPcr
          ? (isBelow ? 'PCR_BELOW' : 'PCR_ABOVE')
          : (isBelow ? 'SPOT_CROSS_BELOW' : 'SPOT_CROSS_ABOVE');
      const action = {
        name: 'create_alert',
        parameters: { symbol: appUnderlying, type, value: val, note: userMessage.slice(0, 80) }
      };
      return {
        reply: `Created alert for **${appUnderlying}**: \`${type.replace(/_/g, ' ')}\` at **${val}**.`,
        action,
        actions: [action]
      };
    }

    // Delta hedge offline parser
    if (text.includes('hedge') && text.includes('delta')) {
      const action = { name: 'hedge_delta', parameters: { targetDelta: 0 } };
      return {
        reply: `Calculating a delta-neutralizing hedge leg for **${appUnderlying}** based on your current portfolio Delta.`,
        action,
        actions: [action]
      };
    }

    // Risk / Greeks / OI summary offline parser
    if (text.includes('risk') || text.includes('greek') || text.includes('delta') || text.includes('theta') || text.includes('pcr') || text.includes('max pain')) {
      const g = currentAppState?.greeks || {};
      const m = currentAppState?.market || {};
      const legsCount = Array.isArray(currentAppState?.legs) ? currentAppState.legs.length : 0;
      return {
        reply: `**${appUnderlying} Snapshot (Spot: ₹${spot})**\n` +
          `• **Active Legs:** ${legsCount} | **Max Profit:** ${currentAppState?.maxProfit || 'N/A'} | **Max Loss:** ${currentAppState?.maxLoss || 'N/A'} | **POP:** ${currentAppState?.pop || 'N/A'}\n` +
          `• **Greeks:** Delta: \`${g.netDelta ?? 'N/A'}\`, Gamma: \`${g.netGamma ?? 'N/A'}\`, Theta: \`${g.netTheta ?? 'N/A'}\`, Vega: \`${g.netVega ?? 'N/A'}\`\n` +
          `• **Chain Signals:** PCR: \`${m.pcr ?? 'N/A'}\`, Max Pain: \`${m.maxPain ?? 'N/A'}\`, ATM IV: \`${m.atmIv ?? 'N/A'}%\``,
        action: null,
        actions: []
      };
    }

    // Switch underlying
    for (const sym of knownSymbols) {
      if (text.includes(sym.toLowerCase())) {
        const action = { name: 'change_underlying', parameters: { symbol: sym } };
        return {
          reply: `Switched underlying to **${sym}**. Loaded fresh option chain and spot price.`,
          action,
          actions: [action]
        };
      }
    }

    // General option advisory
    return {
      reply: `I am your **AlphaQuant AI Option Strategist**. I can analyze your active position, Greeks, PCR/Max Pain, create alerts, hedge delta, and execute paper trades.\n\n` +
        `**Try commands like:**\n` +
        `• *"Build an Iron Condor on NIFTY"*\n` +
        `• *"What is my current Delta, Theta, PCR, and Max Pain?"*\n` +
        `• *"Alert me if NIFTY crosses above 25000"*\n` +
        `• *"Hedge my delta to neutral"*`,
      action: null,
      actions: []
    };
  }

  _getActiveModels() {
    const now = Date.now();
    const candidates = [this.model, ...this.fallbackModels.filter(m => m !== this.model)];
    const modelsToTry = candidates.filter(m => (this.modelCooldowns.get(m) || 0) <= now);
    return modelsToTry.length > 0 ? modelsToTry : candidates;
  }

  _buildContextPrompt(currentAppState = {}, userId = null) {
    if (!currentAppState || Object.keys(currentAppState).length === 0) return '';
    const g = currentAppState.greeks || {};
    const m = currentAppState.market || {};
    const p = currentAppState.paper || {};
    let openPositions = Array.isArray(p.positions) ? p.positions : [];
    let availableFund = p.availableFund;
    let unrealizedPnl = p.unrealizedPnl;
    let journalSummary = currentAppState.ledgerSummary || null;

    if (userId) {
      try {
        const srvStatus = paperTradeService.getStatus(userId);
        const srvPositions = paperTradeService.getPositions(userId);
        if (srvStatus) {
          availableFund = srvStatus.availableFund;
          unrealizedPnl = srvStatus.unrealizedPnl;
        }
        if (Array.isArray(srvPositions) && srvPositions.length > 0) {
          openPositions = srvPositions.map(pos => ({
            id: pos.id, symbol: pos.symbol, action: pos.action, optionType: pos.optionType,
            strike: pos.strike, expiry: pos.expiry, lots: pos.lots, entryPrice: pos.entryPrice,
            ltp: pos.ltp, unrealizedPnl: pos.unrealizedPnl, slPercent: pos.slPercent, targetPercent: pos.targetPercent
          }));
        }
        if (!journalSummary) {
          journalSummary = paperTradeService.getLedger(userId)?.summary || null;
        }
      } catch (_) {}
    }

    const stockCtx = currentAppState.stockContext ? `- Stock Options Tab Context: ${JSON.stringify(currentAppState.stockContext)}\n` : '';
    const dayWiseCtx = currentAppState.dayWisePreview ? `- Day-Wise T+0/T+1/Expiry Preview: ${JSON.stringify(currentAppState.dayWisePreview)}\n` : '';
    const alertsCtx = Array.isArray(currentAppState.activeAlerts) && currentAppState.activeAlerts.length > 0
      ? `- Active Alerts (${currentAppState.activeAlerts.length}): ${JSON.stringify(currentAppState.activeAlerts.slice(0, 5))}\n`
      : '';
    const ledgerCtx = journalSummary ? `- Closed Ledger Summary: ${JSON.stringify(journalSummary)}\n` : '';

    return `CURRENT APP STATE:\n` +
      `- Active Tab: ${currentAppState.activeTab || 'tab-strategy'}\n` +
      `- Underlying: ${currentAppState.underlying || 'NIFTY'} (Spot: ₹${currentAppState.spotPrice || 'N/A'}, Lot Size: ${currentAppState.lotSize || 75})\n` +
      `- Selected Expiry: ${currentAppState.selectedExpiry || 'N/A'} | Available Expiries: ${JSON.stringify(currentAppState.availableExpiries || [])}\n` +
      `- Active Legs: ${JSON.stringify(currentAppState.legs || [])}\n` +
      `- Strategy Metrics: Max Profit: ${currentAppState.maxProfit || 'N/A'}, Max Loss: ${currentAppState.maxLoss || 'N/A'}, POP: ${currentAppState.pop || 'N/A'}\n` +
      `- Portfolio Greeks: Delta=${g.netDelta ?? 'N/A'}, Gamma=${g.netGamma ?? 'N/A'}, Theta=${g.netTheta ?? 'N/A'}, Vega=${g.netVega ?? 'N/A'}\n` +
      `- Option Chain Signals: PCR=${m.pcr ?? 'N/A'}, MaxPain=${m.maxPain ?? 'N/A'}, ATM Strike=${m.atmStrike ?? 'N/A'}, ATM IV=${m.atmIv ?? 'N/A'}%, TopCallOI=${JSON.stringify(m.topCallStrikes || [])}, TopPutOI=${JSON.stringify(m.topPutStrikes || [])}\n` +
      `- Paper Account: AvailableFund=₹${availableFund ?? 'N/A'}, UnrealizedPnL=₹${unrealizedPnl ?? 'N/A'}, OpenPositions=${JSON.stringify(openPositions)}\n` +
      stockCtx + dayWiseCtx + alertsCtx + ledgerCtx + '\n';
  }

  _buildRequestBody(message, history = [], currentAppState = {}, userId = null) {
    const contextPrompt = this._buildContextPrompt(currentAppState, userId);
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

    return {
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
  }

  async _finalizeAgentResult(actions, textReply, modelName, currentAppState, userId = null) {
    let strategyProposal = null;
    let strategyComparison = null;
    let positionAdjustment = null;
    let portfolioRiskReport = null;
    let journalInsights = null;
    let conditionalRule = null;
    let stressTest = null;
    let backtestResult = null;
    const remainingActions = [];
    const summaries = [];

    for (const act of actions) {
      if (act.name === 'find_strategy_by_criteria') {
        const res = await this._resolveStrategyProposal(act.parameters || {}, currentAppState);
        if (res) { strategyProposal = res.proposal; summaries.push(res.summary); }
      } else if (act.name === 'compare_strategies') {
        const res = await this._resolveStrategyComparison(act.parameters || {}, currentAppState);
        if (res) { strategyComparison = res.comparison; summaries.push(res.summary); }
      } else if (act.name === 'suggest_position_adjustment') {
        const res = await this._resolvePositionAdjustment(act.parameters || {}, currentAppState);
        if (res) { positionAdjustment = res.adjustment; summaries.push(res.summary); }
      } else if (act.name === 'diagnose_portfolio_risk') {
        const res = await this._resolvePortfolioRiskDoctor(act.parameters || {}, currentAppState, userId);
        if (res) { portfolioRiskReport = res.report; summaries.push(res.summary); }
      } else if (act.name === 'analyze_oi_and_stock') {
        const res = await this._resolveOiAndStockAnalysis(act.parameters || {}, currentAppState);
        if (res) { summaries.push(res.summary); }
      } else if (act.name === 'analyze_trading_journal') {
        const res = this._resolveJournalInsights(userId);
        if (res) { journalInsights = res.insights; summaries.push(res.summary); }
      } else if (act.name === 'create_conditional_rule') {
        const res = this._resolveConditionalRule(act.parameters || {}, currentAppState);
        if (res) { conditionalRule = res.conditionalRule; summaries.push(res.summary); }
      } else if (act.name === 'run_strategy_workflow') {
        const res = await this._resolveStrategyWorkflow(act.parameters || {}, currentAppState, userId);
        if (res) {
          strategyProposal = res.strategyProposal;
          backtestResult = res.backtestResult;
          summaries.push(res.summary);
        }
      } else if (act.name === 'run_stress_test') {
        const res = this._resolveStressTest(act.parameters || {}, currentAppState);
        if (res) { stressTest = res.stressTest; summaries.push(res.summary); }
      } else if (act.name === 'run_backtest') {
        const res = await this._resolveBacktestAnalysis(act.parameters || {}, currentAppState, userId);
        if (res) { backtestResult = res.backtestResult; summaries.push(res.summary); }
        remainingActions.push(act);
      } else {
        remainingActions.push(act);
      }
    }

    const combinedSummary = summaries.join('\n\n');
    const describeAction = (act) => {
      const p = act.parameters || {};
      const sym = currentAppState?.underlying || 'NIFTY';
      if (act.name === 'change_expiry') {
        const list = currentAppState?.availableExpiries || [];
        const cur = currentAppState?.selectedExpiry || list[0] || 'Current';
        const idx = Math.max(0, list.indexOf(cur));
        const next = p.expiry || (p.direction === 'next' ? list[Math.min(list.length - 1, idx + 1)] : p.direction === 'prev' ? list[Math.max(0, idx - 1)] : list[0]) || 'next expiry';
        return `Switched **${sym}** expiry from **${cur}** to **${next}**.`;
      }
      if (act.name === 'change_underlying') return `Switched the active underlying to **${p.symbol || sym}**.`;
      if (act.name === 'build_strategy') return `Built **${p.strategyName || 'strategy'}** on **${p.underlying || sym}**.`;
      if (act.name === 'add_leg') return `Added **${p.action || 'BUY'} ${p.strike || ''} ${p.optionType || 'CE'}** to your strategy basket.`;
      if (act.name === 'remove_leg') return p.removeAll ? 'Cleared all legs from your strategy basket.' : 'Removed the selected leg from your strategy basket.';
      if (act.name === 'place_paper_trade') return `Executed virtual paper order on **${sym}**.`;
      if (act.name === 'square_off_position') return p.squareOffAll ? 'Squared off all open paper positions.' : 'Squared off the selected paper position.';
      return `Updated **${sym}** workspace per your request.`;
    };
    const reply = textReply
      ? (combinedSummary && !textReply.includes('Win Rate:') ? `${textReply}\n\n${combinedSummary}` : textReply)
      : (combinedSummary || (remainingActions.length ? remainingActions.map(describeAction).join(' ') : ''));
    return {
      reply,
      action: remainingActions[0] || null,
      actions: remainingActions,
      strategyProposal,
      strategyComparison,
      positionAdjustment,
      portfolioRiskReport,
      journalInsights,
      conditionalRule,
      stressTest,
      backtestResult,
      modelUsed: modelName
    };
  }

  // Execute chat with Google Gemini API
  async chatWithAgent(message, history = [], currentAppState = {}, userId = null) {
    if (!this.isConfigured()) {
      console.log('[GeminiService] API key not found in .env, using built-in Quantitative AI engine');
      const local = await this.generateLocalAgentResponse(message, currentAppState, userId);
      return { ...local, actions: local.actions || (local.action ? [local.action] : []) };
    }

    const activeModels = this._getActiveModels();
    const requestBody = this._buildRequestBody(message, history, currentAppState, userId);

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
          const actions = [];

          for (const part of parts) {
            if (part.text) textReply += part.text;
            if (part.functionCall) {
              actions.push({
                name: part.functionCall.name,
                parameters: part.functionCall.args || {}
              });
            }
          }

          return await this._finalizeAgentResult(actions, textReply, modelName, currentAppState, userId);
        } catch (err) {
          const status = err.response?.status;
          const errMsg = err.response?.data?.error?.message || err.message;
          console.warn(`[GeminiService] Model ${modelName} (${status || 'ERR'}) error:`, errMsg);

          if (status === 401 || status === 403) {
            return await this.generateLocalAgentResponse(message, currentAppState, userId);
          }
          if (status === 404) {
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

    console.log('[GeminiService] Falling back to high-grade local agent');
    return await this.generateLocalAgentResponse(message, currentAppState, userId);
  }

  // Stream chat tokens over SSE using Gemini streamGenerateContent
  async streamChatWithAgent(message, history = [], currentAppState = {}, onEvent = () => {}, userId = null) {
    const emitLocal = async () => {
      const local = await this.generateLocalAgentResponse(message, currentAppState, userId);
      const actions = local.actions || (local.action ? [local.action] : []);
      onEvent('token', { text: local.reply });
      onEvent('done', { ...local, actions, modelUsed: 'AlphaQuant Offline' });
    };

    if (!this.isConfigured()) {
      await emitLocal();
      return;
    }

    const activeModels = this._getActiveModels();
    const requestBody = this._buildRequestBody(message, history, currentAppState, userId);

    for (const modelName of activeModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse&key=${this.apiKey}`;
        const response = await this._scheduleCall(() =>
          axios.post(url, requestBody, {
            headers: { 'Content-Type': 'application/json' },
            responseType: 'stream',
            timeout: 30000
          })
        );

        let fullText = '';
        const actions = [];
        let buffer = '';

        await new Promise((resolve, reject) => {
          response.data.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              const jsonStr = line.slice(5).trim();
              if (!jsonStr || jsonStr === '[DONE]') continue;
              try {
                const parsed = JSON.parse(jsonStr);
                const parts = parsed?.candidates?.[0]?.content?.parts || [];
                for (const part of parts) {
                  if (part.text) {
                    fullText += part.text;
                    onEvent('token', { text: part.text });
                  }
                  if (part.functionCall) {
                    actions.push({
                      name: part.functionCall.name,
                      parameters: part.functionCall.args || {}
                    });
                  }
                }
              } catch { /* ignore partial JSON */ }
            }
          });
          response.data.on('end', resolve);
          response.data.on('error', reject);
        });

        const finalized = await this._finalizeAgentResult(actions, fullText, modelName, currentAppState, userId);
        if (!fullText && finalized.reply) {
          onEvent('token', { text: finalized.reply });
        }
        onEvent('done', finalized);
        return;
      } catch (err) {
        const status = err.response?.status;
        console.warn(`[GeminiService] Stream model ${modelName} (${status || 'ERR'}) error:`, err.message);
        if (status === 401 || status === 403) break;
        if (status === 404) this.modelCooldowns.set(modelName, Date.now() + 60 * 60 * 1000);
        if (status === 429) this.modelCooldowns.set(modelName, Date.now() + 60 * 1000);
      }
    }

    await emitLocal();
  }

  // Post-trade AI review of closed paper trades from the ledger
  async analyzeLedger(ledgerData = {}) {
    const summary = ledgerData.summary || {};
    const rawTrades = ledgerData.trades || ledgerData.closedTrades || [];
    const trades = Array.isArray(rawTrades) ? rawTrades.slice(0, 25) : [];

    const buildOfflineReview = () => {
      if (trades.length === 0) {
        return {
          review: 'No closed paper trades found yet. Execute and square off a few paper trades to unlock your AI performance review.',
          modelUsed: 'AlphaQuant Offline'
        };
      }
      const getPnl = (t) => Number(t.netPnl ?? t.realizedPnl ?? 0);
      const wins = trades.filter(t => getPnl(t) > 0);
      const losses = trades.filter(t => getPnl(t) <= 0);
      const avgWin = wins.length ? (wins.reduce((s, t) => s + getPnl(t), 0) / wins.length).toFixed(0) : 0;
      const avgLoss = losses.length ? (losses.reduce((s, t) => s + getPnl(t), 0) / losses.length).toFixed(0) : 0;
      return {
        review: `**Paper Trade Performance Summary**\n` +
          `• **Total Trades:** ${summary.totalTrades ?? trades.length} | **Win Rate:** ${summary.winRate ?? 0}%\n` +
          `• **Total Realized P&L:** ₹${Number(summary.totalRealizedPnl || 0).toLocaleString('en-IN')} (Charges: ₹${Number(summary.totalCharges || 0).toLocaleString('en-IN')})\n` +
          `• **Avg Winner:** ₹${avgWin} vs **Avg Loser:** ₹${avgLoss}\n` +
          `• **Insight:** ${Math.abs(Number(avgLoss)) > Number(avgWin) ? 'Average loss exceeds average winner — tighten Stop-Loss or use defined-risk spreads.' : 'Positive reward-to-risk profile; keep sizing consistent.'}`,
        modelUsed: 'AlphaQuant Offline'
      };
    };

    if (!this.isConfigured() || trades.length === 0) {
      return buildOfflineReview();
    }

    const prompt = `Review these closed virtual paper option trades and provide a concise, structured quantitative critique (3-5 bullet points covering win rate, risk/reward, charges drag, and 1 concrete improvement):\n` +
      `Summary: ${JSON.stringify(summary)}\n` +
      `Recent Closed Trades: ${JSON.stringify(trades)}`;

    const res = await this.chatWithAgent(prompt, [], {});
    return {
      review: res.reply || buildOfflineReview().review,
      modelUsed: res.modelUsed || this.model
    };
  }
}

module.exports = new GeminiService();
