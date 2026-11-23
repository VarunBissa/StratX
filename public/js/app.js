/**
 * Main Application Orchestrator
 * Coordinates Market Data, Black-Scholes Greeks, Interactive Payoff Chart,
 * Option Chain, Strategy Templates, and AI Copilot Agent.
 */

class OptionAnalyzerApp {
  constructor() {
    this.underlyings = [];
    this.currentUnderlying = 'NIFTY';
    this.spotPrice = 24350.50;
    this.lotSize = 75;
    this.strikeGap = 50;
    this.currentExpiry = '';
    this.availableExpiries = [];
    this.chainData = null;

    // Active Strategy Legs
    this.legs = [];
    this.targetDaysForward = 0;
    this.ivShiftPercent = 0;

    // Sub-components
    this.chartManager = null;
    this.chainManager = null;
    this.aiCopilot = null;

    this.init();
  }

  async init() {
    this.chartManager = new PayoffChartManager('payoffCanvas', 'chartTooltip');
    this.chainManager = new OptionChainManager('optionChainTableBody');
    this.aiCopilot = new AiCopilotClient('chatMessages', 'chatInput', 'chatForm');

    this.initUiEvents();
    await this.fetchSystemConfig();
    await this.fetchUnderlyings();
    await this.loadOptionChain();

    // Default to Bull Call Spread on start
    this.applyStrategyTemplate('bull_call_spread');

    // Start live spot price micro-simulation ticks
    this.startSpotSimulation();
  }

  initUiEvents() {
    // Tab switching
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const tabId = btn.getAttribute('data-tab');
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        btn.classList.add('active');
        const content = document.getElementById(tabId);
        if (content) content.classList.add('active');

        // Resize canvas if switching to strategy tab
        if (tabId === 'tab-strategy' && this.chartManager) {
          setTimeout(() => this.chartManager.resizeCanvas(), 50);
        }
      });
    });

    // Underlying change
    const underlyingSelect = document.getElementById('underlyingSelect');
    if (underlyingSelect) {
      underlyingSelect.addEventListener('change', (e) => {
        this.selectUnderlying(e.target.value);
      });
    }

    // Expiry change
    const expirySelect = document.getElementById('expirySelect');
    if (expirySelect) {
      expirySelect.addEventListener('change', (e) => {
        this.currentExpiry = e.target.value;
        this.loadOptionChain();
      });
    }

    // Strategy Template Preset change
    const quickStrategySelect = document.getElementById('quickStrategySelect');
    if (quickStrategySelect) {
      // Populate strategy dropdown
      const strats = StrategyTemplates.getStrategyList();
      strats.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.name} (${s.type})`;
        quickStrategySelect.appendChild(opt);
      });

      quickStrategySelect.addEventListener('change', (e) => {
        if (e.target.value) {
          this.applyStrategyTemplate(e.target.value);
          e.target.value = '';
        }
      });
    }

    // Simulation Sliders
    const sliderDays = document.getElementById('sliderDays');
    const lblSliderDays = document.getElementById('lblSliderDays');
    const targetDayNum = document.getElementById('targetDayNum');
    if (sliderDays) {
      sliderDays.addEventListener('input', (e) => {
        this.targetDaysForward = parseInt(e.target.value);
        if (lblSliderDays) lblSliderDays.textContent = `T + ${this.targetDaysForward} Days`;
        if (targetDayNum) targetDayNum.textContent = this.targetDaysForward;
        this.recalculateStrategy();
      });
    }

    const sliderIv = document.getElementById('sliderIv');
    const lblSliderIv = document.getElementById('lblSliderIv');
    if (sliderIv) {
      sliderIv.addEventListener('input', (e) => {
        this.ivShiftPercent = parseFloat(e.target.value);
        if (lblSliderIv) lblSliderIv.textContent = `${this.ivShiftPercent >= 0 ? '+' : ''}${this.ivShiftPercent}%`;
        this.recalculateStrategy();
      });
    }

    const btnResetSimulation = document.getElementById('btnResetSimulation');
    if (btnResetSimulation) {
      btnResetSimulation.addEventListener('click', () => {
        this.targetDaysForward = 0;
        this.ivShiftPercent = 0;
        if (sliderDays) sliderDays.value = 0;
        if (sliderIv) sliderIv.value = 0;
        if (lblSliderDays) lblSliderDays.textContent = 'T + 0 Days';
        if (lblSliderIv) lblSliderIv.textContent = '0%';
        if (targetDayNum) targetDayNum.textContent = '0';
        this.recalculateStrategy();
      });
    }

    // Clear All Legs button
    const btnClearAll = document.getElementById('btnClearAllLegs');
    if (btnClearAll) {
      btnClearAll.addEventListener('click', () => {
        this.legs = [];
        this.recalculateStrategy();
        this.showToast('All strategy legs cleared', 'info');
      });
    }

    // Quick Add Leg Bar
    const btnQuickAdd = document.getElementById('btnQuickAddLeg');
    if (btnQuickAdd) {
      btnQuickAdd.addEventListener('click', () => {
        const action = document.getElementById('quickLegAction').value;
        const type = document.getElementById('quickLegType').value;
        const strike = parseFloat(document.getElementById('quickLegStrike').value);
        const price = parseFloat(document.getElementById('quickLegPrice').value);
        const lots = parseInt(document.getElementById('quickLegLots').value) || 1;

        if (!strike || isNaN(strike)) {
          this.showToast('Please enter a valid strike price', 'error');
          return;
        }

        const estPrice = price && !isNaN(price) ? price : (type === 'CE' ? Math.max(15, this.spotPrice - strike + 50) : Math.max(15, strike - this.spotPrice + 50));

        this.addLeg({
          action,
          optionType: type,
          strike,
          expiry: this.currentExpiry,
          lots,
          price: estPrice,
          iv: 14.5,
          daysToExpiry: this.chainData?.daysToExpiry || 7
        });

        // Reset inputs
        document.getElementById('quickLegStrike').value = '';
        document.getElementById('quickLegPrice').value = '';
      });
    }

    // AI Panel Toggle
    const btnToggleAi = document.getElementById('btnToggleAiPanel');
    const btnCloseAi = document.getElementById('btnCloseAiPane');
    const aiPane = document.getElementById('aiCopilotPane');
    if (btnToggleAi && aiPane) {
      btnToggleAi.addEventListener('click', () => {
        aiPane.classList.toggle('collapsed');
        if (this.chartManager) {
          setTimeout(() => this.chartManager.resizeCanvas(), 300);
        }
      });
    }
    if (btnCloseAi && aiPane) {
      btnCloseAi.addEventListener('click', () => {
        aiPane.classList.add('collapsed');
        if (this.chartManager) {
          setTimeout(() => this.chartManager.resizeCanvas(), 300);
        }
      });
    }

    // Settings Modal
    const btnSettings = document.getElementById('btnSettingsModal');
    const modal = document.getElementById('settingsModal');
    const btnCloseModal = document.getElementById('btnCloseSettingsModal');
    const btnCancelModal = document.getElementById('btnCancelSettings');
    const settingsForm = document.getElementById('settingsForm');

    if (btnSettings && modal) {
      btnSettings.addEventListener('click', () => modal.classList.add('active'));
    }
    const closeModal = () => modal && modal.classList.remove('active');
    if (btnCloseModal) btnCloseModal.addEventListener('click', closeModal);
    if (btnCancelModal) btnCancelModal.addEventListener('click', closeModal);

    // Save Settings
    if (settingsForm) {
      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const geminiKey = document.getElementById('cfgGeminiKey').value.trim();
        const geminiModel = document.getElementById('cfgGeminiModel').value;
        const angelKey = document.getElementById('cfgAngelKey').value.trim();
        const clientCode = document.getElementById('cfgAngelClient').value.trim();
        const pin = document.getElementById('cfgAngelPin').value.trim();
        const totp = document.getElementById('cfgAngelTotp').value.trim();

        try {
          const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              geminiApiKey: geminiKey || undefined,
              geminiModel: geminiModel,
              angelApiKey: angelKey || undefined,
              clientCode: clientCode || undefined,
              pin: pin || undefined,
              totpSecret: totp || undefined
            })
          });
          const result = await res.json();
          closeModal();
          this.showToast('Credentials saved successfully!', 'success');
          await this.fetchSystemConfig();
        } catch (err) {
          this.showToast('Failed to save settings: ' + err.message, 'error');
        }
      });
    }

    // Refresh option chain button
    const btnRefreshChain = document.getElementById('btnRefreshChain');
    if (btnRefreshChain) {
      btnRefreshChain.addEventListener('click', () => {
        this.loadOptionChain();
        this.showToast('Option chain updated', 'info');
      });
    }

    // Show/hide greeks in chain
    const chkShowGreeks = document.getElementById('chkShowGreeks');
    if (chkShowGreeks) {
      chkShowGreeks.addEventListener('change', (e) => {
        document.querySelectorAll('.col-greek').forEach(el => {
          el.style.display = e.target.checked ? '' : 'none';
        });
      });
    }
  }

  // Fetch System & Connection status
  async fetchSystemConfig() {
    try {
      const res = await fetch('/api/config');
      const data = await res.json();

      const angelBadge = document.getElementById('angelStatusBadge');
      const angelText = document.getElementById('angelStatusText');
      if (angelText) {
        if (data.angelOne.authenticated) {
          angelText.textContent = 'Live Connected';
          if (angelBadge) angelBadge.classList.add('connected');
        } else if (data.angelOne.configured) {
          angelText.textContent = 'Ready (Offline)';
        } else {
          angelText.textContent = 'Simulated Feed';
        }
      }

      const geminiBadge = document.getElementById('geminiStatusBadge');
      const geminiText = document.getElementById('geminiStatusText');
      if (geminiText) {
        if (data.gemini.configured) {
          geminiText.textContent = `${data.gemini.model}`;
          if (geminiBadge) geminiBadge.classList.add('connected');
        } else {
          geminiText.textContent = 'Built-in Quant Engine';
        }
      }
    } catch (e) {
      console.warn('Config fetch error:', e);
    }
  }

  // Fetch list of underlyings
  async fetchUnderlyings() {
    try {
      const res = await fetch('/api/underlyings');
      const json = await res.json();
      this.underlyings = json.data || [];

      const select = document.getElementById('underlyingSelect');
      if (select) {
        select.innerHTML = '';
        this.underlyings.forEach(u => {
          const opt = document.createElement('option');
          opt.value = u.symbol;
          opt.textContent = `${u.name} (${u.symbol})`;
          select.appendChild(opt);
        });
        select.value = this.currentUnderlying;
      }
      this.updateSpotMetrics();
    } catch (e) {
      console.error('Error fetching underlyings:', e);
    }
  }

  selectUnderlying(symbol) {
    this.currentUnderlying = symbol.toUpperCase();
    const item = this.underlyings.find(u => u.symbol === this.currentUnderlying);
    if (item) {
      this.spotPrice = item.spot;
      this.lotSize = item.lotSize;
      this.strikeGap = item.strikeGap;
    }
    const select = document.getElementById('underlyingSelect');
    if (select) select.value = this.currentUnderlying;

    this.updateSpotMetrics();
    this.loadOptionChain();
    this.applyStrategyTemplate('bull_call_spread');
  }

  // Check if current time is within Indian Market Hours (NSE/BSE)
  // Monday to Friday, 09:15 AM to 03:30 PM IST (UTC+5:30)
  isMarketOpen() {
    const now = new Date();
    // Convert current UTC time to IST
    const utcTime = now.getTime() + (now.getTimezoneOffset() * 60000);
    const ist = new Date(utcTime + (3600000 * 5.5));

    const day = ist.getDay();
    if (day === 0 || day === 6) return false; // Weekend (Sun/Sat)

    const minutes = ist.getHours() * 60 + ist.getMinutes();
    // 09:15 AM is 555 mins, 03:30 PM is 930 mins
    return minutes >= 555 && minutes <= 930;
  }

  updateSpotMetrics() {
    const spotDisplay = document.getElementById('spotPriceDisplay');
    const spotChange = document.getElementById('spotChangeDisplay');
    const badge = document.getElementById('marketStatusBadge');
    const text = document.getElementById('marketStatusText');

    const isOpen = this.isMarketOpen();

    if (badge && text) {
      if (isOpen) {
        badge.className = 'market-status-badge open';
        text.textContent = 'Market Live';
      } else {
        badge.className = 'market-status-badge closed';
        text.textContent = 'Market Closed';
      }
    }

    if (spotDisplay) {
      spotDisplay.textContent = `₹${this.spotPrice.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
    }
    if (spotChange) {
      spotChange.textContent = '+0.45%';
      spotChange.className = 'spot-change up';
    }
  }

  // Load live/simulated option chain
  async loadOptionChain() {
    try {
      const res = await fetch(`/api/option-chain?symbol=${this.currentUnderlying}&expiry=${this.currentExpiry}`);
      const data = await res.json();
      this.chainData = data;
      this.spotPrice = data.spotPrice;
      this.lotSize = data.lotSize;
      this.strikeGap = data.strikeGap;

      // Populate Expiries if not done
      if (data.availableExpiries && Array.isArray(data.availableExpiries)) {
        this.availableExpiries = data.availableExpiries;
        const expirySelect = document.getElementById('expirySelect');
        if (expirySelect && expirySelect.options.length === 0) {
          expirySelect.innerHTML = '';
          this.availableExpiries.forEach(exp => {
            const opt = document.createElement('option');
            opt.value = exp.formatted;
            opt.textContent = `${exp.formatted} (${exp.daysToExpiry}d)`;
            expirySelect.appendChild(opt);
          });
          this.currentExpiry = data.selectedExpiry;
          expirySelect.value = this.currentExpiry;
        }
      }

      // Update Option Chain Header stats
      const pcrDisplay = document.getElementById('chainPcrDisplay');
      const maxPainDisplay = document.getElementById('chainMaxPainDisplay');
      const ceOiDisplay = document.getElementById('chainTotalCeOi');
      const peOiDisplay = document.getElementById('chainTotalPeOi');

      if (pcrDisplay) pcrDisplay.textContent = data.pcr;
      if (maxPainDisplay) maxPainDisplay.textContent = `₹${data.maxPainStrike.toLocaleString('en-IN')}`;
      if (ceOiDisplay) ceOiDisplay.textContent = data.totalCeOi.toLocaleString('en-IN');
      if (peOiDisplay) peOiDisplay.textContent = data.totalPeOi.toLocaleString('en-IN');

      // Render chain table
      this.chainManager.render(data, true);

      // Re-evaluate strategy with new market prices
      this.recalculateStrategy();
    } catch (e) {
      console.error('Failed to load option chain:', e);
    }
  }

  // Apply a Strategy Template Preset
  applyStrategyTemplate(strategyId) {
    const legs = StrategyTemplates.createStrategy(
      strategyId,
      this.spotPrice,
      this.strikeGap,
      this.chainData,
      this.currentExpiry
    );

    this.legs = legs;
    this.recalculateStrategy();
    this.showToast(`Applied preset: ${strategyId.replace(/_/g, ' ').toUpperCase()}`, 'info');
  }

  // Add a leg
  addLeg(legConfig) {
    const newLeg = {
      id: 'leg_' + Date.now(),
      action: legConfig.action || 'BUY',
      optionType: legConfig.optionType || 'CE',
      strike: legConfig.strike,
      expiry: legConfig.expiry || this.currentExpiry,
      lots: legConfig.lots || 1,
      price: legConfig.price || 50,
      iv: legConfig.iv || 14.5,
      daysToExpiry: legConfig.daysToExpiry || 7
    };
    this.legs.push(newLeg);
    this.recalculateStrategy();
    this.showToast(`Added ${newLeg.action} ${newLeg.strike} ${newLeg.optionType}`, 'success');
  }

  // Quick add directly from option chain click
  quickAddLegFromChain(action, type, strike, price, iv) {
    this.addLeg({
      action,
      optionType: type,
      strike,
      expiry: this.currentExpiry,
      lots: 1,
      price,
      iv,
      daysToExpiry: this.chainData?.daysToExpiry || 7
    });
  }

  // Remove leg
  removeLeg(index) {
    if (this.legs[index]) {
      this.legs.splice(index, 1);
      this.recalculateStrategy();
      this.showToast('Leg removed', 'info');
    }
  }

  // Toggle leg action (BUY <-> SELL)
  toggleLegAction(index) {
    if (this.legs[index]) {
      this.legs[index].action = this.legs[index].action === 'BUY' ? 'SELL' : 'BUY';
      this.recalculateStrategy();
    }
  }

  // Update leg lot size
  updateLegLots(index, lots) {
    if (this.legs[index]) {
      this.legs[index].lots = Math.max(1, parseInt(lots) || 1);
      this.recalculateStrategy();
    }
  }

  // Recalculate Greeks, Metrics, Payoff curve, and Scenario table
  recalculateStrategy() {
    const evalResult = GreeksEngine.evaluateStrategy(
      this.legs,
      this.spotPrice,
      this.lotSize,
      this.targetDaysForward,
      this.ivShiftPercent
    );

    // Update KPI Displays
    const kpiMaxProfit = document.getElementById('kpiMaxProfit');
    const kpiMaxLoss = document.getElementById('kpiMaxLoss');
    const kpiRiskReward = document.getElementById('kpiRiskReward');
    const kpiPop = document.getElementById('kpiPop');
    const kpiNetPremium = document.getElementById('kpiNetPremium');
    const kpiNetType = document.getElementById('kpiNetType');
    const kpiBreakevens = document.getElementById('kpiBreakevens');
    const kpiNetTheta = document.getElementById('kpiNetTheta');
    const kpiMargin = document.getElementById('kpiMargin');

    if (kpiMaxProfit) {
      kpiMaxProfit.textContent = typeof evalResult.maxProfit === 'number' ? `+₹${evalResult.maxProfit.toLocaleString('en-IN')}` : evalResult.maxProfit;
    }
    if (kpiMaxLoss) {
      kpiMaxLoss.textContent = typeof evalResult.maxLoss === 'number' ? `-₹${evalResult.maxLoss.toLocaleString('en-IN')}` : evalResult.maxLoss;
    }
    if (kpiRiskReward) kpiRiskReward.textContent = evalResult.riskRewardRatio;
    if (kpiPop) kpiPop.textContent = `${evalResult.pop}%`;
    if (kpiNetPremium) kpiNetPremium.textContent = `${evalResult.netPremium >= 0 ? '+' : ''}₹${evalResult.netPremium.toLocaleString('en-IN')}`;
    if (kpiNetType) kpiNetType.textContent = evalResult.netType;
    if (kpiBreakevens) {
      kpiBreakevens.textContent = evalResult.breakevens.length > 0 ? evalResult.breakevens.map(b => '₹' + b.toLocaleString('en-IN')).join(', ') : 'None';
    }
    if (kpiNetTheta) {
      kpiNetTheta.textContent = `${evalResult.netTheta >= 0 ? '+' : ''}₹${evalResult.netTheta.toLocaleString('en-IN')}`;
      kpiNetTheta.className = 'metric-value ' + (evalResult.netTheta >= 0 ? 'text-success' : 'text-danger');
    }
    if (kpiMargin) kpiMargin.textContent = `₹${evalResult.marginRequired.toLocaleString('en-IN')}`;

    // Update Greeks Tab
    const netDeltaVal = document.getElementById('netDeltaVal');
    const netGammaVal = document.getElementById('netGammaVal');
    const netThetaVal = document.getElementById('netThetaVal');
    const netVegaVal = document.getElementById('netVegaVal');

    if (netDeltaVal) {
      netDeltaVal.textContent = evalResult.netDelta;
      netDeltaVal.className = 'greek-val ' + (evalResult.netDelta >= 0 ? 'text-success' : 'text-danger');
    }
    if (netGammaVal) netGammaVal.textContent = evalResult.netGamma;
    if (netThetaVal) netThetaVal.textContent = `₹${evalResult.netTheta}`;
    if (netVegaVal) netVegaVal.textContent = `₹${evalResult.netVega}`;

    // Update Chart
    if (this.chartManager) {
      this.chartManager.setData(evalResult.points, this.spotPrice, evalResult.breakevens);
    }

    // Render Legs Table
    this.renderLegsTable();

    // Render Scenario Matrix
    this.renderScenarioTable(evalResult);
  }

  // Render Legs Table
  renderLegsTable() {
    const tbody = document.getElementById('legsTableBody');
    const count = document.getElementById('legsCount');
    if (count) count.textContent = this.legs.length;
    if (!tbody) return;

    if (this.legs.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row">
          <td colspan="13">No strategy legs added. Select a template above, pick from the Option Chain, or ask the AI Copilot.</td>
        </tr>
      `;
      return;
    }

    let html = '';
    this.legs.forEach((leg, idx) => {
      const greeks = GreeksEngine.calculateGreeks(
        this.spotPrice,
        leg.strike,
        Math.max(0.001, (leg.daysToExpiry || 7) / 365),
        GreeksEngine.RISK_FREE_RATE,
        (leg.iv || 14) / 100,
        leg.optionType
      );

      const isBuy = leg.action === 'BUY';
      const actionClass = isBuy ? 'badge-buy' : 'badge-sell';
      const totalQty = (leg.lots || 1) * this.lotSize;

      html += `
        <tr>
          <td>
            <input type="checkbox" checked title="Include in calculation">
          </td>
          <td>
            <span class="${actionClass}" style="cursor:pointer;" onclick="window.app.toggleLegAction(${idx})">
              ${leg.action} ⇄
            </span>
          </td>
          <td><strong>${leg.optionType}</strong></td>
          <td><strong>₹${leg.strike.toLocaleString('en-IN')}</strong></td>
          <td>${leg.expiry || 'Current'}</td>
          <td>
            <input type="number" min="1" max="100" value="${leg.lots || 1}" class="styled-input-sm" style="width:50px;" onchange="window.app.updateLegLots(${idx}, this.value)">
          </td>
          <td>${totalQty}</td>
          <td>₹${leg.price}</td>
          <td>${leg.iv}%</td>
          <td class="${greeks.delta >= 0 ? 'text-success' : 'text-danger'}">${greeks.delta}</td>
          <td>${greeks.theta}</td>
          <td>${greeks.vega}</td>
          <td>
            <button class="btn-table-action" onclick="window.app.removeLeg(${idx})" title="Delete Leg">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    });

    tbody.innerHTML = html;
  }

  // Render Scenario Analysis Matrix Table
  renderScenarioTable(evalResult) {
    const tbody = document.getElementById('scenarioTableBody');
    if (!tbody) return;

    const movePercents = [-5, -3, -2, -1, 0, 1, 2, 3, 5];
    let html = '';

    movePercents.forEach(pct => {
      const targetPrice = Math.round(this.spotPrice * (1 + pct / 100));

      // Calculate P&L at target price
      let pnlExpiry = 0;
      let pnlT0 = 0;
      let pnlT3 = 0;

      this.legs.forEach(leg => {
        const mult = leg.action === 'BUY' ? 1 : -1;
        const qty = (leg.lots || 1) * this.lotSize;
        const sigma = (leg.iv || 14) / 100;
        const r = GreeksEngine.RISK_FREE_RATE;

        // Expiry
        const intrinsic = leg.optionType === 'CE' ? Math.max(0, targetPrice - leg.strike) : Math.max(0, leg.strike - targetPrice);
        pnlExpiry += (intrinsic - leg.price) * mult * qty;

        // T+0
        const t0 = Math.max(0.001, (leg.daysToExpiry || 7) / 365);
        const priceT0 = GreeksEngine.blackScholesPrice(targetPrice, leg.strike, t0, r, sigma, leg.optionType);
        pnlT0 += (priceT0 - leg.price) * mult * qty;

        // T+3
        const t3 = Math.max(0.001, ((leg.daysToExpiry || 7) - 3) / 365);
        const priceT3 = GreeksEngine.blackScholesPrice(targetPrice, leg.strike, t3, r, sigma, leg.optionType);
        pnlT3 += (priceT3 - leg.price) * mult * qty;
      });

      const pnlExpClass = pnlExpiry >= 0 ? 'text-success' : 'text-danger';
      const pnlT0Class = pnlT0 >= 0 ? 'text-success' : 'text-danger';
      const pnlT3Class = pnlT3 >= 0 ? 'text-success' : 'text-danger';

      html += `
        <tr class="${pct === 0 ? 'atm-row' : ''}">
          <td><strong>${pct >= 0 ? '+' : ''}${pct}%</strong></td>
          <td>₹${targetPrice.toLocaleString('en-IN')}</td>
          <td class="${pnlT0Class}">${pnlT0 >= 0 ? '+' : ''}₹${Math.round(pnlT0).toLocaleString('en-IN')}</td>
          <td class="${pnlT3Class}">${pnlT3 >= 0 ? '+' : ''}₹${Math.round(pnlT3).toLocaleString('en-IN')}</td>
          <td class="${pnlExpClass}">${pnlExpiry >= 0 ? '+' : ''}₹${Math.round(pnlExpiry).toLocaleString('en-IN')}</td>
          <td>${(evalResult.netDelta * (targetPrice - this.spotPrice)).toFixed(0)} pts</td>
        </tr>
      `;
    });

    tbody.innerHTML = html;
  }

  // Get current state snapshot for the AI agent context
  getCurrentStateSummary() {
    return {
      underlying: this.currentUnderlying,
      spotPrice: this.spotPrice,
      lotSize: this.lotSize,
      legs: this.legs.map(l => ({
        action: l.action,
        type: l.optionType,
        strike: l.strike,
        lots: l.lots,
        price: l.price
      })),
      maxProfit: document.getElementById('kpiMaxProfit')?.textContent,
      maxLoss: document.getElementById('kpiMaxLoss')?.textContent,
      pop: document.getElementById('kpiPop')?.textContent
    };
  }

  // Execute function calls dispatched by the AI Copilot Agent
  executeAgentAction(action) {
    if (!action || !action.name) return;
    const params = action.parameters || {};

    switch (action.name) {
      case 'build_strategy': {
        const stratKey = (params.strategyName || '').toLowerCase().replace(/\s+/g, '_');
        if (params.underlying && params.underlying.toUpperCase() !== this.currentUnderlying) {
          this.selectUnderlying(params.underlying);
        }
        this.applyStrategyTemplate(stratKey);
        break;
      }

      case 'add_leg': {
        this.addLeg({
          action: params.action || 'BUY',
          optionType: params.optionType || 'CE',
          strike: params.strike,
          expiry: params.expiry || this.currentExpiry,
          lots: params.lots || 1,
          price: params.price
        });
        break;
      }

      case 'remove_leg': {
        if (params.removeAll) {
          this.legs = [];
          this.recalculateStrategy();
        } else if (params.index !== undefined) {
          this.removeLeg(params.index);
        }
        break;
      }

      case 'change_underlying': {
        if (params.symbol) {
          this.selectUnderlying(params.symbol);
        }
        break;
      }

      case 'adjust_target_view': {
        if (params.daysForward !== undefined) {
          this.targetDaysForward = params.daysForward;
          const slider = document.getElementById('sliderDays');
          if (slider) slider.value = params.daysForward;
        }
        if (params.ivShift !== undefined) {
          this.ivShiftPercent = params.ivShift;
          const slider = document.getElementById('sliderIv');
          if (slider) slider.value = params.ivShift;
        }
        this.recalculateStrategy();
        break;
      }

      default:
        console.warn('Unknown agent action:', action.name);
        break;
    }
  }

  // Real-time tick simulation:
  // When market is closed (after 3:30 PM IST or weekends), spot price stays frozen at the official closing level.
  startSpotSimulation() {
    // Stop any existing interval
    if (this.simInterval) clearInterval(this.simInterval);

    // Only emulate live tick noise during market open hours (09:15 to 15:30 IST)
    if (!this.isMarketOpen()) {
      console.log('[MarketStatus] Indian markets (NSE/BSE) are closed. Spot price frozen at last closing price.');
      return;
    }

    this.simInterval = setInterval(() => {
      if (!this.isMarketOpen()) {
        clearInterval(this.simInterval);
        this.updateSpotMetrics();
        return;
      }
      const delta = (Math.random() - 0.49) * 1.5;
      this.spotPrice = parseFloat((this.spotPrice + delta).toFixed(2));
      const spotDisplay = document.getElementById('spotPriceDisplay');
      if (spotDisplay) {
        spotDisplay.textContent = `₹${this.spotPrice.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
      }
    }, 2500);
  }

  showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
  }
}

// Instantiate global app on load
window.addEventListener('DOMContentLoaded', () => {
  window.app = new OptionAnalyzerApp();
});
