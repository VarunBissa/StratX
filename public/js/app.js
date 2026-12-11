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
    this.spotChangePct = 0;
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
    this.basketManager = null;
    this.paperTrading = null;
    this.backtestEngine = null;
    this.ledgerView = null;

    // Real-Time Market Stream (SSE) & Simulation
    this.eventSource = null;

    this.init();
  }

  async init() {
    this.chartManager = new PayoffChartManager('payoffCanvas', 'chartTooltip');
    this.oiDashboard = new OiDashboardManager();
    this.ivSkewChart = new IvSkewChartManager('ivSkewCanvas');
    this.chainManager = new OptionChainManager('optionChainTableBody');
    this.quickChainDrawer = typeof QuickChainDrawer !== 'undefined' ? new QuickChainDrawer(this) : null;
    this.aiCopilot = new AiCopilotClient('chatMessages', 'chatInput', 'chatForm');
    this.basketManager = new BasketManager(this);
    this.paperTrading = new PaperTradingManager(this);
    this.backtestEngine = new BacktestEngine(this);
    this.ledgerView = new LedgerViewManager(this);
    this.alertManager = new AlertManager(this);
    this.stockDetail = typeof StockDetailManager !== 'undefined' ? new StockDetailManager(this) : null;

    this.initTheme();
    this.initUiEvents();

    const savedUnderlying = localStorage.getItem('stratx_underlying');
    if (savedUnderlying) this.currentUnderlying = savedUnderlying;

    await Promise.all([
      this.fetchSystemConfig(),
      this.fetchUnderlyings()
    ]);

    const indexList = this.underlyings.filter(u => u.isIndex !== false);
    const listToUse = indexList.length > 0 ? indexList : this.underlyings;
    const isSavedValidIndex = listToUse.some(u => u.symbol === this.currentUnderlying);
    let skipRestoreLegs = false;
    if (!isSavedValidIndex && listToUse.length > 0) {
      const fallback = listToUse.find(u => u.symbol === 'NIFTY') || listToUse[0];
      this.currentUnderlying = fallback.symbol;
      this.spotPrice = fallback.spot;
      this.spotChangePct = fallback.changePct || 0;
      this.lotSize = fallback.lotSize;
      this.strikeGap = fallback.strikeGap;
      const selEl = document.getElementById('underlyingSelect');
      if (selEl) selEl.value = this.currentUnderlying;
      skipRestoreLegs = true;
    }

    await this.loadOptionChain();

    // Start with an empty strategy basket on site open (no pre-added legs)
    this.legs = [];
    this.recalculateStrategy();

    // Start live spot price micro-simulation / polling ticks
    this.startSpotSimulation();
    if (this.isMarketOpen() && !this.eventSource) {
      this.connectMarketStream();
    }

    // Auto-reconnect when internet comes back online
    window.addEventListener('online', async () => {
      this.showToast('Internet reconnected — refreshing live market data...', 'info');
      await this.fetchSystemConfig();
      await this.loadOptionChain();
      this.connectMarketStream();
    });
    window.addEventListener('offline', () => {
      this.showToast('Internet disconnected — holding last real market data', 'error');
    });
  }

  initTheme() {
    const saved = localStorage.getItem('stratx_theme') || 'dark';
    this.applyTheme(saved);
  }

  applyTheme(theme) {
    const isLight = theme === 'light';
    document.documentElement.classList.toggle('light-theme', isLight);
    document.documentElement.classList.toggle('dark-theme', !isLight);
    document.body.classList.toggle('light-theme', isLight);
    document.body.classList.toggle('dark-theme', !isLight);
    localStorage.setItem('stratx_theme', isLight ? 'light' : 'dark');

    const sun = document.getElementById('themeIconSun');
    const moon = document.getElementById('themeIconMoon');
    if (sun) sun.style.display = isLight ? 'none' : 'block';
    if (moon) moon.style.display = isLight ? 'block' : 'none';

    if (this.chartManager) this.chartManager.render();
    if (this.backtestEngine?.lastResult) {
      this.backtestEngine.drawEquityCurve(this.backtestEngine.lastResult.equityCurve);
    }
  }

  toggleTheme() {
    const isCurrentlyLight = document.body.classList.contains('light-theme');
    this.applyTheme(isCurrentlyLight ? 'dark' : 'light');
  }

  switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === tabId));
    document.querySelectorAll('.mobile-nav-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === tabId));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === tabId));

    const fab = document.getElementById('mobileChainFab');
    if (fab) fab.style.display = tabId === 'tab-stock-options' ? 'none' : '';

    if (tabId === 'tab-strategy') {
      this.syncLegsWithChain(this.chainData);
      this.resolveOutOfWindowLegQuotes(true);
      this.recalculateStrategy();
      if (this.chartManager) {
        setTimeout(() => this.chartManager.resizeCanvas(), 50);
      }
    } else if (tabId === 'tab-option-chain') {
      setTimeout(() => {
        const target = document.querySelector('#optionChainTableBody .chain-spot-divider-row')
          || document.querySelector('#optionChainTableBody .atm-row');
        target?.scrollIntoView({ block: 'center', behavior: 'instant' });
      }, 40);
    } else if (tabId === 'tab-oi-dashboard' && this.oiDashboard) {
      setTimeout(() => this.oiDashboard.renderAll(), 50);
    } else if (tabId === 'tab-greeks' && this.ivSkewChart) {
      setTimeout(() => this.ivSkewChart.render(), 50);
    } else if (tabId === 'tab-backtest' && this.backtestEngine?.lastResult) {
      setTimeout(() => this.backtestEngine.drawEquityCurve(this.backtestEngine.lastResult.equityCurve), 50);
    }
  }

  initUiEvents() {
    // Tab switching (Desktop & Sticky Mobile Bottom Nav)
    document.querySelectorAll('.tab-btn, .mobile-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.getAttribute('data-tab');
        if (!tabId) return;
        if (window.innerWidth <= 768 && tabId === 'tab-option-chain' && this.quickChainDrawer) {
          document.querySelectorAll('.mobile-nav-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === 'tab-option-chain'));
          const selEl = document.getElementById('underlyingSelect');
          const isTempStock = selEl?.selectedOptions?.[0]?.dataset?.tempStock === 'true';
          const selectedIdx = isTempStock
            ? (this.lastIndexUnderlying || Array.from(selEl?.options || []).find(o => !o.dataset.tempStock)?.value || 'NIFTY')
            : selEl?.value;
          if (selectedIdx && this.currentUnderlying !== selectedIdx) {
            this.selectUnderlying(selectedIdx).then(() => this.quickChainDrawer.open());
          } else {
            this.quickChainDrawer.open();
          }
          return;
        }
        this.quickChainDrawer?.close();
        this.switchTab(tabId);
        if (window.innerWidth <= 768) window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // Mobile Left Slide-Out Menu (triggered by tapping App Logo on mobile)
    const brandTrigger = document.getElementById('appBrandTrigger');
    const mobileMenu = document.getElementById('mobileLeftMenu');
    const mobileMenuBackdrop = document.getElementById('mobileLeftMenuBackdrop');
    const closeMobileMenu = () => {
      mobileMenu?.classList.remove('open');
      mobileMenuBackdrop?.classList.remove('active');
    };
    const openMobileMenu = () => {
      const fundAmt = document.getElementById('fundAmount')?.textContent;
      const menuFund = document.getElementById('mobileMenuFundAmount');
      if (fundAmt && menuFund) menuFund.textContent = fundAmt;
      mobileMenu?.classList.add('open');
      mobileMenuBackdrop?.classList.add('active');
    };
    brandTrigger?.addEventListener('click', () => {
      if (window.innerWidth <= 768) openMobileMenu();
    });
    mobileMenuBackdrop?.addEventListener('click', closeMobileMenu);
    document.getElementById('btnCloseMobileMenu')?.addEventListener('click', closeMobileMenu);
    document.getElementById('mobileMenuFundsBtn')?.addEventListener('click', () => {
      closeMobileMenu();
      document.getElementById('btnSettingsModal')?.click();
    });
    document.getElementById('mmBtnLedger')?.addEventListener('click', () => {
      closeMobileMenu();
      document.getElementById('btnOpenLedger')?.click();
    });
    document.getElementById('mmBtnTheme')?.addEventListener('click', () => {
      closeMobileMenu();
      document.getElementById('btnThemeToggle')?.click();
    });
    document.getElementById('mmBtnSettings')?.addEventListener('click', () => {
      closeMobileMenu();
      document.getElementById('btnSettingsModal')?.click();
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
        this.loadOptionChain().then(() => this.connectMarketStream());
      });
    }

    // Strategy Template Preset change
    const quickStrategySelect = document.getElementById('quickStrategySelect');
    if (quickStrategySelect) {
      // Populate strategy dropdown with empty placeholder
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '-- Select Strategy --';
      quickStrategySelect.appendChild(placeholder);

      const strats = StrategyTemplates.getStrategyList();
      strats.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.name} (${s.type})`;
        quickStrategySelect.appendChild(opt);
      });
      quickStrategySelect.value = '';

      quickStrategySelect.addEventListener('change', (e) => {
        if (e.target.value) {
          this.applyStrategyTemplate(e.target.value);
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

    // Quick Add Strike Select & Auto-fill Premium
    const strikeSel = document.getElementById('quickLegStrikeSelect');
    const customStrikeIn = document.getElementById('quickLegStrike');
    const quickTypeSel = document.getElementById('quickLegType');
    const syncQuickPrice = () => {
      if (!strikeSel || strikeSel.value === 'custom' || !strikeSel.value) return;
      const strikeNum = Number(strikeSel.value);
      const row = this.chainData?.chain?.find(r => r.strike === strikeNum);
      const priceIn = document.getElementById('quickLegPrice');
      if (row && priceIn) {
        const t = quickTypeSel?.value || 'CE';
        priceIn.value = t === 'CE' ? row.ce.ltp : row.pe.ltp;
      }
    };
    if (strikeSel) {
      strikeSel.addEventListener('change', () => {
        if (customStrikeIn) {
          customStrikeIn.style.display = strikeSel.value === 'custom' ? 'inline-block' : 'none';
        }
        syncQuickPrice();
      });
    }
    if (quickTypeSel) {
      quickTypeSel.addEventListener('change', syncQuickPrice);
    }

    // Quick Add Leg Bar
    const btnQuickAdd = document.getElementById('btnQuickAddLeg');
    if (btnQuickAdd) {
      btnQuickAdd.addEventListener('click', () => {
        const action = document.getElementById('quickLegAction').value;
        const type = document.getElementById('quickLegType').value;
        const selVal = strikeSel?.value;
        const strike = (selVal && selVal !== 'custom')
          ? parseFloat(selVal)
          : parseFloat(document.getElementById('quickLegStrike').value);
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

    // Theme Toggle
    const btnThemeToggle = document.getElementById('btnThemeToggle');
    if (btnThemeToggle) {
      btnThemeToggle.addEventListener('click', () => this.toggleTheme());
    }

    // Status Badges open Settings Modal
    const angelBadge = document.getElementById('angelStatusBadge');
    const geminiBadge = document.getElementById('geminiStatusBadge');
    if (angelBadge) angelBadge.addEventListener('click', () => document.getElementById('settingsModal')?.classList.add('active'));
    if (geminiBadge) geminiBadge.addEventListener('click', () => document.getElementById('settingsModal')?.classList.add('active'));

    // Settings Modal
    const btnSettings = document.getElementById('btnSettingsModal');
    const modal = document.getElementById('settingsModal');
    const ledgerModal = document.getElementById('ledgerModal');
    const btnCloseModal = document.getElementById('btnCloseSettingsModal');
    const btnCancelModal = document.getElementById('btnCancelSettings');
    const settingsForm = document.getElementById('settingsForm');

    if (btnSettings && modal) {
      btnSettings.addEventListener('click', () => {
        const t = this.getRiskThresholds();
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setVal('cfgRiskDeltaRatio', t.deltaThresholdRatio);
        setVal('cfgRiskGammaDte', t.gammaDteThreshold);
        setVal('cfgRiskDefaultSl', t.defaultSlPercent);
        setVal('cfgRiskDefaultTarget', t.defaultTargetPercent);
        setVal('cfgRiskMaxUtil', t.maxMarginUtilPct);
        const chkSkip = document.getElementById('cfgSkipManualPreview');
        if (chkSkip) chkSkip.checked = Boolean(t.skipManualConsequencePreview);
        const adminFieldset = document.getElementById('adminAddUserFieldset');
        if (adminFieldset) {
          adminFieldset.style.display = StratXAuth.getUser()?.role === 'admin' ? '' : 'none';
        }
        modal.classList.add('active');
      });
    }

    const btnAdminCreateUser = document.getElementById('btnAdminCreateUser');
    if (btnAdminCreateUser) {
      btnAdminCreateUser.addEventListener('click', async () => {
        const firstName = document.getElementById('admNewFirstName')?.value.trim() || '';
        const lastName = document.getElementById('admNewLastName')?.value.trim() || '';
        const username = document.getElementById('admNewUsername')?.value.trim() || '';
        const password = document.getElementById('admNewPassword')?.value || '';
        const email = document.getElementById('admNewEmail')?.value.trim() || '';
        const role = document.getElementById('admNewRole')?.value || 'user';

        if (!username || password.length < 6) {
          this.showToast('Username and a password (min 6 chars) are required', 'error');
          return;
        }
        btnAdminCreateUser.disabled = true;
        const origTxt = btnAdminCreateUser.textContent;
        btnAdminCreateUser.textContent = 'Creating...';
        try {
          const res = await StratXAuth.authFetch('/api/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ firstName, lastName, username, email, password, role })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to create user');
          this.showToast(data.message || `Created user ${username}`, 'success');
          ['admNewFirstName', 'admNewLastName', 'admNewUsername', 'admNewPassword', 'admNewEmail'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
          });
        } catch (err) {
          this.showToast(err.message, 'error');
        } finally {
          btnAdminCreateUser.disabled = false;
          btnAdminCreateUser.textContent = origTxt;
        }
      });
    }
    const closeModal = () => modal && modal.classList.remove('active');
    if (btnCloseModal) btnCloseModal.addEventListener('click', closeModal);
    if (btnCancelModal) btnCancelModal.addEventListener('click', closeModal);

    // Close modals on backdrop click or Escape key
    [modal, ledgerModal].forEach(m => {
      if (m) {
        m.addEventListener('click', (e) => {
          if (e.target === m) m.classList.remove('active');
        });
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        modal?.classList.remove('active');
        ledgerModal?.classList.remove('active');
      }
    });

    // Save Settings
    if (settingsForm) {
      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btnSave = document.getElementById('btnSaveSettings');
        const origText = btnSave ? btnSave.textContent : 'Save & Test Connection';
        if (btnSave) {
          btnSave.disabled = true;
          btnSave.textContent = 'Saving & Testing...';
        }

        const geminiKey = document.getElementById('cfgGeminiKey').value.trim();
        const geminiModel = document.getElementById('cfgGeminiModel').value;
        const angelKey = document.getElementById('cfgAngelKey').value.trim();
        const clientCode = document.getElementById('cfgAngelClient').value.trim();
        const pin = document.getElementById('cfgAngelPin').value.trim();
        const totp = document.getElementById('cfgAngelTotp').value.trim();

        try {
          localStorage.setItem('stratx_risk_thresholds', JSON.stringify({
            deltaThresholdRatio: Number(document.getElementById('cfgRiskDeltaRatio')?.value) || 0.35,
            gammaDteThreshold: Number(document.getElementById('cfgRiskGammaDte')?.value) >= 0 ? Number(document.getElementById('cfgRiskGammaDte')?.value) : 2,
            defaultSlPercent: Number(document.getElementById('cfgRiskDefaultSl')?.value) || 30,
            defaultTargetPercent: Number(document.getElementById('cfgRiskDefaultTarget')?.value) || 50,
            maxMarginUtilPct: Number(document.getElementById('cfgRiskMaxUtil')?.value) || 60,
            skipManualConsequencePreview: Boolean(document.getElementById('cfgSkipManualPreview')?.checked)
          }));
        } catch (_) {}

        try {
          const res = await StratXAuth.authFetch('/api/config', {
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
          if (!res.ok) throw new Error(result.error || 'Failed to update settings');
          await this.fetchSystemConfig();

          if (result.angelLoginResult && !result.angelLoginResult.success) {
            this.showToast(`Angel One login note: ${result.angelLoginResult.message}`, 'error');
          } else {
            this.showToast('Settings saved & connection verified!', 'success');
            closeModal();
          }
        } catch (err) {
          this.showToast('Failed to save settings: ' + err.message, 'error');
        } finally {
          if (btnSave) {
            btnSave.disabled = false;
            btnSave.textContent = origText;
          }
        }
      });
    }

    // Logout button in Settings
    const btnLogout = document.getElementById('btnLogout');
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        if (this.eventSource) {
          this.eventSource.close();
          this.eventSource = null;
        }
        StratXAuth.logout();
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

    // Show/hide greeks & mobile detail columns in chain
    const chkShowGreeks = document.getElementById('chkShowGreeks');
    const chkShowDetails = document.getElementById('chkShowChainDetails');
    const syncChainColumns = () => {
      if (this.chainData && this.chainManager) {
        const showG = chkShowGreeks?.checked ?? false;
        this.chainManager.render(this.chainData, showG);
      }
    };
    if (chkShowGreeks) chkShowGreeks.addEventListener('change', syncChainColumns);
    if (chkShowDetails) chkShowDetails.addEventListener('change', syncChainColumns);
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(syncChainColumns, 150);
    });

    // Reconnect SSE & refresh stale market state when mobile/desktop tab wakes up or regains network
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.loadOptionChain();
        if (this.isMarketOpen() && this.chainData?.dataSource?.startsWith('Angel One')) {
          if (!this.eventSource || this.eventSource.readyState === EventSource.CLOSED) {
            this.connectMarketStream();
          }
        }
        if (this.paperTrading) this.paperTrading.loadPositions?.();
      }
    });
    window.addEventListener('online', () => {
      this.loadOptionChain();
      if (this.isMarketOpen() && this.chainData?.dataSource?.startsWith('Angel One')) {
        this.connectMarketStream();
      }
    });
  }

  // Fetch System & Connection status
  async fetchSystemConfig() {
    try {
      const res = await StratXAuth.authFetch('/api/config');
      const data = await res.json();

      // Sync Account & Session info in Settings
      const user = data.user || StratXAuth.getUser();
      if (user) {
        const nameEl = document.getElementById('acctFullName');
        const roleEl = document.getElementById('acctRolePill');
        const metaEl = document.getElementById('acctMeta');
        const adminWrap = document.getElementById('adminApiFieldsets');
        const btnSaveSettings = document.getElementById('btnSaveSettings');
        if (nameEl) nameEl.textContent = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.username;
        if (roleEl) roleEl.textContent = (user.role || 'user').toUpperCase();
        if (metaEl) metaEl.textContent = `@${user.username} • ${user.email}`;
        const isAdmin = user.role === 'admin';
        if (adminWrap) adminWrap.style.display = isAdmin ? '' : 'none';
        if (btnSaveSettings) btnSaveSettings.style.display = isAdmin ? '' : 'none';
      }

      const angelBadge = document.getElementById('angelStatusBadge');
      const angelText = document.getElementById('angelStatusText');
      if (angelText) {
        if (data.angelOne.authenticated) {
          angelText.textContent = 'Live';
          if (angelBadge) angelBadge.classList.add('connected');
        } else if (data.angelOne.configured) {
          angelText.textContent = 'Offline';
        } else {
          angelText.textContent = 'Simulated';
        }
      }

      const geminiBadge = document.getElementById('geminiStatusBadge');
      const geminiText = document.getElementById('geminiStatusText');
      if (geminiText) {
        if (data.gemini.configured) {
          geminiText.textContent = data.gemini.model.replace('gemini-', '');
          if (geminiBadge) geminiBadge.classList.add('connected');
        } else {
          geminiText.textContent = 'Offline AI';
        }
      }

      // Sync Settings form placeholders & active model
      const cfgModel = document.getElementById('cfgGeminiModel');
      if (cfgModel && data.gemini?.model) cfgModel.value = data.gemini.model;
      const cfgGeminiKey = document.getElementById('cfgGeminiKey');
      if (cfgGeminiKey && data.gemini?.configured) cfgGeminiKey.placeholder = 'Configured in .env (leave blank to keep)';
      const cfgAngelClient = document.getElementById('cfgAngelClient');
      if (cfgAngelClient && data.angelOne?.clientCode && !cfgAngelClient.value) {
        cfgAngelClient.placeholder = `Configured (${data.angelOne.clientCode})`;
      }
    } catch (e) {
      console.warn('Config fetch error:', e);
    }
  }

  // Fetch list of underlyings
  async fetchUnderlyings() {
    try {
      const res = await StratXAuth.authFetch('/api/underlyings');
      const json = await res.json();
      this.underlyings = json.data || [];

      const select = document.getElementById('underlyingSelect');
      if (select) {
        select.innerHTML = '';
        const indexList = this.underlyings.filter(u => u.isIndex !== false);
        const listToUse = indexList.length > 0 ? indexList : this.underlyings;
        listToUse.forEach(u => {
          const opt = document.createElement('option');
          opt.value = u.symbol;
          opt.textContent = `${u.name} (${u.symbol})`;
          select.appendChild(opt);
        });
        const matched = listToUse.find(u => u.symbol === this.currentUnderlying);
        if (matched) {
          this.lastIndexUnderlying = matched.symbol;
          this.spotPrice = matched.spot;
          this.spotChangePct = matched.changePct || 0;
          this.lotSize = matched.lotSize;
          this.strikeGap = matched.strikeGap;
          select.value = this.currentUnderlying;
        } else if (this.currentUnderlying) {
          const opt = document.createElement('option');
          opt.value = this.currentUnderlying;
          opt.textContent = `${this.currentUnderlying} (Stock)`;
          opt.dataset.tempStock = 'true';
          select.appendChild(opt);
          select.value = this.currentUnderlying;
        } else if (listToUse.length > 0) {
          this.currentUnderlying = listToUse[0].symbol;
          select.value = this.currentUnderlying;
        }
      }
      this.updateSpotMetrics();
    } catch (e) {
      console.error('Error fetching underlyings:', e);
    }
  }

  async setAnalyzerContext(symbol, opts = {}) {
    const sym = String(symbol || this.currentUnderlying || 'NIFTY').toUpperCase();
    const {
      expiry = '',
      chainData = null,
      spotPrice = null,
      lotSize = null,
      strikeGap = null,
      reloadChain = true,
      reconnectStream = true,
      skipRecalculate = false
    } = opts;

    if (!Array.isArray(this.underlyings) || this.underlyings.length === 0) {
      await this.fetchUnderlyings();
    }

    const select = document.getElementById('underlyingSelect');
    if (select) {
      select.querySelectorAll('option[data-temp-stock="true"]').forEach(o => o.remove());
      const hasOption = Array.from(select.options).some(o => o.value === sym);
      if (!hasOption) {
        const opt = document.createElement('option');
        opt.value = sym;
        opt.textContent = `${sym} (Stock)`;
        opt.dataset.tempStock = 'true';
        select.appendChild(opt);
      } else {
        this.lastIndexUnderlying = sym;
      }
      select.value = sym;
    }

    this.currentUnderlying = sym;
    this.currentExpiry = expiry || chainData?.selectedExpiry || '';
    const expirySelect = document.getElementById('expirySelect');
    if (expirySelect) expirySelect.innerHTML = '';

    const indexItem = this.underlyings.find(u => u.symbol === sym);
    if (spotPrice !== null && spotPrice !== undefined) {
      this.spotPrice = Number(spotPrice);
    } else if (indexItem && Number.isFinite(Number(indexItem.spot))) {
      this.spotPrice = Number(indexItem.spot);
      this.spotChangePct = Number(indexItem.changePct || 0);
    }
    if (lotSize !== null && lotSize !== undefined) {
      this.lotSize = Number(lotSize);
    } else if (indexItem && Number.isFinite(Number(indexItem.lotSize))) {
      this.lotSize = Number(indexItem.lotSize);
    }
    if (strikeGap !== null && strikeGap !== undefined) {
      this.strikeGap = Number(strikeGap);
    } else if (indexItem && Number.isFinite(Number(indexItem.strikeGap))) {
      this.strikeGap = Number(indexItem.strikeGap);
    }

    if (chainData) {
      this.applyChainPayload(chainData, { skipRecalculate });
    } else {
      this.updateSpotMetrics();
    }

    if (reloadChain) {
      await this.loadOptionChain({ skipRecalculate });
    }
    if (reconnectStream) {
      this.connectMarketStream();
    }
  }

  selectUnderlying(symbol) {
    const sym = symbol.toUpperCase();
    this.lastIndexUnderlying = sym;
    this.currentUnderlying = sym;
    const item = this.underlyings.find(u => u.symbol === this.currentUnderlying);
    if (item) {
      this.spotPrice = item.spot;
      this.spotChangePct = item.changePct || 0;
      this.lotSize = item.lotSize;
      this.strikeGap = item.strikeGap;
    }
    this.currentExpiry = '';
    const expirySelect = document.getElementById('expirySelect');
    if (expirySelect) expirySelect.innerHTML = '';
    const select = document.getElementById('underlyingSelect');
    if (select) {
      select.querySelectorAll('option[data-temp-stock="true"]').forEach(o => o.remove());
      select.value = this.currentUnderlying;
    }

    this.updateSpotMetrics();
    return this.loadOptionChain().then(() => {
      this.connectMarketStream();
      this.applyStrategyTemplate('bull_call_spread');
    });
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
      const pct = Number(this.spotChangePct || 0);
      spotChange.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
      spotChange.className = 'spot-change ' + (pct >= 0 ? 'up' : 'down');
    }
  }

  applyChainPayload(data, opts = {}) {
    if (!data) return;
    if (data.symbol && String(data.symbol).toUpperCase() !== this.currentUnderlying) return;
    this.chainData = data;
    this.spotPrice = data.spotPrice;
    this.spotChangePct = data.changePct ?? this.spotChangePct ?? 0;
    this.lotSize = data.lotSize;
    this.strikeGap = data.strikeGap;
    this.updateSpotMetrics();

    if (data.availableExpiries && Array.isArray(data.availableExpiries)) {
      this.availableExpiries = data.availableExpiries;
      const expirySelect = document.getElementById('expirySelect');
      if (expirySelect && expirySelect.options.length === 0) {
        expirySelect.innerHTML = '';
        this.availableExpiries.forEach(exp => {
          const opt = document.createElement('option');
          opt.value = exp.formatted;
          opt.textContent = `${exp.formatted} (${exp.daysToExpiry} DTE)`;
          expirySelect.appendChild(opt);
        });
        this.currentExpiry = data.selectedExpiry;
        expirySelect.value = this.currentExpiry;
      }
    }

    const pcrDisplay = document.getElementById('chainPcrDisplay');
    const maxPainDisplay = document.getElementById('chainMaxPainDisplay');
    const ceOiDisplay = document.getElementById('chainTotalCeOi');
    const peOiDisplay = document.getElementById('chainTotalPeOi');

    if (pcrDisplay) pcrDisplay.textContent = data.pcr;
    if (maxPainDisplay) maxPainDisplay.textContent = `₹${data.maxPainStrike.toLocaleString('en-IN')}`;
    if (ceOiDisplay) ceOiDisplay.textContent = data.totalCeOi.toLocaleString('en-IN');
    if (peOiDisplay) peOiDisplay.textContent = data.totalPeOi.toLocaleString('en-IN');

    const showGreeks = document.getElementById('chkShowGreeks')?.checked ?? true;
    this.chainManager.render(data, showGreeks);
    if (this.quickChainDrawer) this.quickChainDrawer.render(data);
    if (this.oiDashboard) this.oiDashboard.update(data);
    if (this.ivSkewChart) this.ivSkewChart.update(data);

    if (this.paperTrading && !data.stale) {
      this.paperTrading.syncLtpFromChain(data);
    }

    if (!opts.skipRecalculate) {
      this.syncLegsWithChain(data);
      this.resolveOutOfWindowLegQuotes(false);
      this.recalculateStrategy();
    }
  }

  syncLegsWithChain(data) {
    if (!data || !Array.isArray(data.chain) || !Array.isArray(this.legs) || this.legs.length === 0) return;
    const chainExp = data.selectedExpiry;
    for (const leg of this.legs) {
      if (leg.manualPrice || leg.customPrice) continue;
      if (leg.expiry && chainExp && leg.expiry !== chainExp) continue;
      const row = data.chain.find(r => Number(r.strike) === Number(leg.strike));
      if (!row) continue;
      const side = leg.optionType === 'PE' ? (row.pe || {}) : (row.ce || {});
      const ltp = Number(side.ltp ?? (leg.optionType === 'PE' ? row.putLTP : row.callLTP));
      const iv = Number(side.iv ?? (leg.optionType === 'PE' ? row.putIV : row.callIV));
      if (ltp > 0) leg.price = parseFloat(ltp.toFixed(2));
      if (iv > 0) leg.iv = parseFloat(iv.toFixed(1));
    }
  }

  async resolveOutOfWindowLegQuotes(force = true) {
    if (!Array.isArray(this.legs) || this.legs.length === 0) return;
    const chainRows = this.chainData?.chain || [];
    const chainExp = this.chainData?.selectedExpiry;
    const missing = this.legs.filter(leg => {
      if (leg.manualPrice || leg.customPrice) return false;
      const diffExpiry = Boolean(leg.expiry && chainExp && leg.expiry !== chainExp);
      const outOfWindow = !chainRows.some(r => Number(r.strike) === Number(leg.strike));
      return diffExpiry || outOfWindow;
    });
    if (missing.length === 0) return;

    const now = Date.now();
    if (!force && this._lastOutWindowLookup && (now - this._lastOutWindowLookup) < 3000) return;
    this._lastOutWindowLookup = now;

    try {
      const res = await StratXAuth.authFetch('/api/paper/quote-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: this.currentUnderlying,
          spotPrice: this.spotPrice,
          legs: missing.map(l => ({
            symbol: this.currentUnderlying,
            expiry: l.expiry || this.currentExpiry,
            strike: l.strike,
            optionType: l.optionType
          }))
        })
      });
      if (!res.ok) return;
      const data = await res.json();
      const quotesByExp = data.quotesByExpiry || {};
      const quotes = data.quotes || {};
      let updated = false;
      this.legs.forEach(leg => {
        if (leg.manualPrice || leg.customPrice) return;
        const diffExpiry = Boolean(leg.expiry && chainExp && leg.expiry !== chainExp);
        const outOfWindow = !chainRows.some(r => Number(r.strike) === Number(leg.strike));
        if (!diffExpiry && !outOfWindow) return;
        const exp = leg.expiry || this.currentExpiry || 'Current';
        const opt = String(leg.optionType || 'CE').toUpperCase();
        const expKey = `${this.currentUnderlying}|${exp}|${Number(leg.strike)}|${opt}`;
        const plainKey = `${this.currentUnderlying}|${Number(leg.strike)}|${opt}`;
        const liveLtp = Number(quotesByExp[expKey] ?? quotes[plainKey]);
        if (Number.isFinite(liveLtp) && liveLtp > 0 && leg.price !== liveLtp) {
          leg.price = parseFloat(liveLtp.toFixed(2));
          updated = true;
        }
      });
      if (updated) this.recalculateStrategy();
    } catch (e) { /* ignore transient */ }
  }

  populateQuickAddStrikes(data) {
    const sel = document.getElementById('quickLegStrikeSelect');
    if (!sel || !data || !Array.isArray(data.chain) || data.chain.length === 0) return;
    const prevVal = sel.value;
    if (prevVal === 'custom') return;

    const atm = data.atmStrike;
    const opts = data.chain.map(r => {
      const tag = r.strike === atm ? ' • ATM' : '';
      return `<option value="${r.strike}">${r.strike}${tag} (C ₹${r.ce.ltp} | P ₹${r.pe.ltp})</option>`;
    });
    opts.push('<option value="custom">Custom Strike...</option>');
    sel.innerHTML = opts.join('');

    if (prevVal && data.chain.some(r => String(r.strike) === prevVal)) {
      sel.value = prevVal;
    } else if (atm) {
      sel.value = String(atm);
      const row = data.chain.find(r => r.strike === atm);
      const priceIn = document.getElementById('quickLegPrice');
      const t = document.getElementById('quickLegType')?.value || 'CE';
      if (row && priceIn && !priceIn.value) {
        priceIn.value = t === 'CE' ? row.ce.ltp : row.pe.ltp;
      }
    }
  }

  scheduleRemoteMarginAndCharges(activeLegs) {
    clearTimeout(this._marginDebounce);
    const kpiMargin = document.getElementById('kpiMargin');
    const kpiMarginSub = document.getElementById('kpiMarginSub');
    const kpiNetType = document.getElementById('kpiNetType');
    if (!activeLegs || activeLegs.length === 0) {
      this._lastMarginFp = null;
      if (kpiMarginSub) kpiMarginSub.textContent = 'Span + Exp';
      return;
    }

    const fp = `${this.currentUnderlying}|${this.currentExpiry}|${this.lotSize}|${activeLegs.map(l => `${l.action}:${l.optionType}:${l.strike}:${l.lots}:${l.expiry || ''}`).join(',')}`;
    if (fp === this._lastMarginFp) return;

    this._marginDebounce = setTimeout(async () => {
      this._lastMarginFp = fp;
      try {
        const [mRes, cRes] = await Promise.all([
          StratXAuth.authFetch('/api/margin-estimate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              legs: activeLegs,
              symbol: this.currentUnderlying,
              expiry: this.currentExpiry,
              spotPrice: this.spotPrice,
              lotSize: this.lotSize
            })
          }),
          StratXAuth.authFetch('/api/charges-estimate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ legs: activeLegs, lotSize: this.lotSize })
          })
        ]);
        if (mRes.ok) {
          const m = await mRes.json();
          if (kpiMargin && m.totalMarginRequired > 0) {
            kpiMargin.textContent = `₹${m.totalMarginRequired.toLocaleString('en-IN')}`;
            kpiMargin.title = `SPAN: ₹${m.spanMargin.toLocaleString('en-IN')} | Exposure: ₹${m.exposureMargin.toLocaleString('en-IN')} (${m.source})`;
          }
          if (kpiMarginSub && m.totalMarginRequired > 0) {
            kpiMarginSub.textContent = `SPAN ₹${Math.round(m.spanMargin / 1000)}k + Exp ₹${Math.round(m.exposureMargin / 1000)}k`;
          }
        }
        if (cRes.ok) {
          const c = await cRes.json();
          if (kpiNetType && c.totalCharges > 0) {
            kpiNetType.title = `Est. Round-Trip Paper Charges: ₹${c.totalCharges} (Brok: ₹${c.brokerage}, STT: ₹${c.stt}, GST: ₹${c.gst})`;
            const baseLabel = kpiNetType.textContent.split('•')[0].trim();
            kpiNetType.textContent = `${baseLabel} • Chg ₹${c.totalCharges}`;
          }
        }
      } catch (e) { /* ignore transient */ }
    }, 800);
  }

  // Load live/simulated option chain
  async loadOptionChain(opts = {}) {
    try {
      const res = await StratXAuth.authFetch(`/api/option-chain?symbol=${this.currentUnderlying}&expiry=${this.currentExpiry}`);
      const data = await res.json();
      this.applyChainPayload(data, opts);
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
    this.syncLegsWithChain(this.chainData);
    const sel = document.getElementById('quickStrategySelect');
    if (sel && Array.from(sel.options).some(o => o.value === strategyId)) {
      sel.value = strategyId;
    }
    this.recalculateStrategy();
    this.resolveOutOfWindowLegQuotes();
    this.showToast(`Applied preset: ${strategyId.replace(/_/g, ' ').toUpperCase()}`, 'info');
  }

  // Add a leg
  addLeg(legConfig) {
    const optType = (legConfig.optionType || 'CE').toUpperCase();
    const legExp = legConfig.expiry || this.currentExpiry;
    const sameExp = !legExp || !this.chainData?.selectedExpiry || legExp === this.chainData.selectedExpiry;
    const row = sameExp ? this.chainData?.chain?.find(r => Number(r.strike) === Number(legConfig.strike)) : null;
    const side = row ? (optType === 'PE' ? row.pe : row.ce) : null;
    const liveLtp = Number(side?.ltp);
    const liveIv = Number(side?.iv);
    const resolvedPrice = (!legConfig.customPrice && Number.isFinite(liveLtp) && liveLtp > 0)
      ? parseFloat(liveLtp.toFixed(2))
      : (Number(legConfig.price) || 50);
    const resolvedIv = (Number.isFinite(liveIv) && liveIv > 0)
      ? parseFloat(liveIv.toFixed(1))
      : (legConfig.iv || 14.5);

    const newLeg = {
      id: 'leg_' + Date.now(),
      action: legConfig.action || 'BUY',
      optionType: optType,
      strike: legConfig.strike,
      expiry: legExp,
      lots: legConfig.lots || 1,
      price: resolvedPrice,
      iv: resolvedIv,
      daysToExpiry: legConfig.daysToExpiry || this.chainData?.daysToExpiry || 7,
      customPrice: Boolean(legConfig.customPrice)
    };
    this.legs.push(newLeg);
    this.recalculateStrategy();
    if (!row && !newLeg.customPrice) this.resolveOutOfWindowLegQuotes(true);
    this.showToast(`Added ${newLeg.action} ${newLeg.strike} ${newLeg.optionType}`, 'success');
  }

  // Quick add directly from option chain click (reads live chainData at click time)
  handleChainAction(mode, optionType, strike) {
    const row = this.chainData?.chain?.find(r => Number(r.strike) === Number(strike));
    const optType = (optionType || 'CE').toUpperCase();
    const side = row ? (optType === 'PE' ? row.pe : row.ce) : null;
    const price = Number(side?.ltp) || 0;
    const iv = Number(side?.iv) || 14.5;
    if (mode === 'PAPER') {
      this.paperTrading?.placeSingleOrder({ action: 'BUY', optionType: optType, strike, price, iv });
    } else {
      this.quickAddLegFromChain(mode === 'SELL' ? 'SELL' : 'BUY', optType, strike, price, iv);
    }
  }

  quickAddLegFromChain(action, type, strike, price, iv) {
    const optType = (type || 'CE').toUpperCase();
    const row = this.chainData?.chain?.find(r => Number(r.strike) === Number(strike));
    const side = row ? (optType === 'PE' ? row.pe : row.ce) : null;
    const livePrice = Number(side?.ltp) > 0 ? Number(side.ltp) : price;
    const liveIv = Number(side?.iv) > 0 ? Number(side.iv) : iv;
    this.addLeg({
      action,
      optionType: optType,
      strike,
      expiry: this.currentExpiry,
      lots: 1,
      price: livePrice,
      iv: liveIv,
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

  // Toggle leg enabled/disabled in calculations
  toggleLegEnabled(index) {
    if (this.legs[index]) {
      this.legs[index].enabled = this.legs[index].enabled === false ? true : false;
      this.recalculateStrategy();
    }
  }

  // Recalculate Greeks, Metrics, Payoff curve, and Scenario table
  recalculateStrategy() {
    try {
      const isIndex = this.underlyings.some(u => u.symbol === this.currentUnderlying && u.isIndex !== false);
      if (isIndex) {
        localStorage.setItem('stratx_underlying', this.currentUnderlying);
        localStorage.setItem('stratx_active_legs', JSON.stringify(this.legs));
      }
    } catch (e) { /* ignore */ }

    const activeLegs = this.legs.filter(l => l.enabled !== false);
    const maxDte = activeLegs.length > 0
      ? Math.max(1, Math.ceil(Math.max(...activeLegs.map(l => Number(l.daysToExpiry) || 7))))
      : Math.max(1, Math.ceil(Number(this.chainData?.daysToExpiry) || 30));
    const sliderDaysEl = document.getElementById('sliderDays');
    const lblSliderDays = document.getElementById('lblSliderDays');
    const targetDayNum = document.getElementById('targetDayNum');
    if (sliderDaysEl) {
      sliderDaysEl.max = String(maxDte);
      if (this.targetDaysForward > maxDte) {
        this.targetDaysForward = maxDte;
        sliderDaysEl.value = String(maxDte);
        if (lblSliderDays) lblSliderDays.textContent = `T + ${maxDte} Days`;
        if (targetDayNum) targetDayNum.textContent = String(maxDte);
      }
    }

    const evalResult = GreeksEngine.evaluateStrategy(
      activeLegs,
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
    const netPrem = Number(evalResult.netPremium || 0);
    if (kpiNetPremium) kpiNetPremium.textContent = `${netPrem >= 0 ? '+' : ''}₹${netPrem.toLocaleString('en-IN')}`;
    if (kpiNetType) kpiNetType.textContent = evalResult.netType || 'Debit / Credit';
    if (kpiBreakevens) {
      kpiBreakevens.textContent = evalResult.breakevens.length > 0 ? evalResult.breakevens.map(b => '₹' + b.toLocaleString('en-IN')).join(', ') : 'None';
    }
    if (kpiNetTheta) {
      kpiNetTheta.textContent = `${evalResult.netTheta >= 0 ? '+' : ''}₹${evalResult.netTheta.toLocaleString('en-IN')}`;
      kpiNetTheta.className = 'metric-value ' + (evalResult.netTheta >= 0 ? 'text-success' : 'text-danger');
    }
    if (kpiMargin) kpiMargin.textContent = `₹${evalResult.marginRequired.toLocaleString('en-IN')}`;

    // Update Active Strategy Basket Margin Required (matches spread-aware SPAN + Exposure margin)
    const basketMarginEl = document.getElementById('basketMarginReq');
    if (basketMarginEl) {
      basketMarginEl.textContent = `₹${evalResult.marginRequired.toLocaleString('en-IN')}`;
    }

    this.scheduleRemoteMarginAndCharges(activeLegs);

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

    // Render Day-wise P&L Breakdown
    if (this.basketManager) {
      this.basketManager.renderDayWiseBreakdown(activeLegs, this.spotPrice, this.lotSize, this.ivShiftPercent);
    }

    // Render Scenario Matrix
    this.renderScenarioTable(evalResult, activeLegs);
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
      const isEnabled = leg.enabled !== false;
      const actionClass = isBuy ? 'badge-buy' : 'badge-sell';
      const totalQty = (leg.lots || 1) * this.lotSize;

      html += `
        <tr style="${isEnabled ? '' : 'opacity:0.45;'}">
          <td>
            <input type="checkbox" id="legEnabled_${idx}" name="legEnabled_${idx}" ${isEnabled ? 'checked' : ''} onchange="window.app.toggleLegEnabled(${idx})" title="Include in calculation & execution">
          </td>
          <td>
            <span class="${actionClass}" style="cursor:pointer;" onclick="window.app.toggleLegAction(${idx})">
              ${leg.action} ⇄
            </span>
          </td>
          <td><strong>${leg.optionType}</strong></td>
          <td>
            <div class="leg-stepper">
              <strong>₹${leg.strike.toLocaleString('en-IN')}</strong>
              <span class="leg-step-btns">
                <button type="button" class="btn-leg-step" onclick="window.app.stepLegStrike(${idx}, 1)" title="Increase strike (+${this.strikeGap})">▲</button>
                <button type="button" class="btn-leg-step" onclick="window.app.stepLegStrike(${idx}, -1)" title="Decrease strike (-${this.strikeGap})">▼</button>
              </span>
            </div>
          </td>
          <td>
            <div class="leg-stepper">
              <span>${leg.expiry || 'Current'}</span>
              <span class="leg-step-btns">
                <button type="button" class="btn-leg-step" onclick="window.app.stepLegExpiry(${idx}, 1)" title="Next expiry">▲</button>
                <button type="button" class="btn-leg-step" onclick="window.app.stepLegExpiry(${idx}, -1)" title="Previous expiry">▼</button>
              </span>
            </div>
          </td>
          <td>
            <input type="number" id="legLots_${idx}" name="legLots_${idx}" min="1" max="100" value="${leg.lots || 1}" class="styled-input-sm" style="width:50px;" onchange="window.app.updateLegLots(${idx}, this.value)">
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

  // Step a leg's strike up/down by one strikeGap directly from the basket table
  stepLegStrike(idx, dir) {
    const leg = this.legs[idx];
    if (!leg) return;
    const step = Number(this.strikeGap) || 50;
    leg.strike = Math.max(step, Number(leg.strike) + dir * step);
    leg.manualPrice = false;
    leg.customPrice = false;

    const t = Math.max(0.001, (leg.daysToExpiry || 7) / 365);
    const theo = GreeksEngine.blackScholesPrice(this.spotPrice, leg.strike, t, GreeksEngine.RISK_FREE_RATE, (leg.iv || 14.5) / 100, leg.optionType);
    leg.price = parseFloat(Math.max(0.05, theo).toFixed(2));

    this.syncLegsWithChain(this.chainData);
    this.recalculateStrategy();
    this.resolveOutOfWindowLegQuotes(true);
  }

  // Step a leg's expiry up/down through availableExpiries directly from the basket table
  stepLegExpiry(idx, dir) {
    const leg = this.legs[idx];
    if (!leg || !Array.isArray(this.availableExpiries) || this.availableExpiries.length === 0) return;
    const curIdx = Math.max(0, this.availableExpiries.findIndex(e => e.formatted === (leg.expiry || this.currentExpiry)));
    const nextIdx = Math.max(0, Math.min(this.availableExpiries.length - 1, curIdx + dir));
    const targetExp = this.availableExpiries[nextIdx];
    if (!targetExp || targetExp.formatted === leg.expiry) return;

    leg.expiry = targetExp.formatted;
    leg.daysToExpiry = targetExp.daysToExpiry || 7;
    leg.manualPrice = false;
    leg.customPrice = false;

    const t = Math.max(0.001, leg.daysToExpiry / 365);
    const theo = GreeksEngine.blackScholesPrice(this.spotPrice, leg.strike, t, GreeksEngine.RISK_FREE_RATE, (leg.iv || 14.5) / 100, leg.optionType);
    leg.price = parseFloat(Math.max(0.05, theo).toFixed(2));

    this.syncLegsWithChain(this.chainData);
    this.recalculateStrategy();
    this.resolveOutOfWindowLegQuotes(true);
  }

  // Render Scenario Analysis Matrix Table
  renderScenarioTable(evalResult, activeLegs = null) {
    const tbody = document.getElementById('scenarioTableBody');
    if (!tbody) return;
    const legsToEval = activeLegs || this.legs.filter(l => l.enabled !== false);

    const movePercents = [-5, -3, -2, -1, 0, 1, 2, 3, 5];
    let html = '';

    movePercents.forEach(pct => {
      const targetPrice = Math.round(this.spotPrice * (1 + pct / 100));

      // Calculate P&L at target price
      let pnlExpiry = 0;
      let pnlT0 = 0;
      let pnlT3 = 0;

      legsToEval.forEach(leg => {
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

  getRiskThresholds() {
    const defaults = {
      deltaThresholdRatio: 0.35,
      gammaDteThreshold: 2,
      defaultSlPercent: 30,
      defaultTargetPercent: 50,
      maxMarginUtilPct: 60,
      skipManualConsequencePreview: false
    };
    try {
      const raw = localStorage.getItem('stratx_risk_thresholds');
      return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
    } catch {
      return defaults;
    }
  }

  // Get current state snapshot for the AI agent context
  getCurrentStateSummary() {
    const chainRows = Array.isArray(this.chainData?.chain) ? this.chainData.chain : [];
    const atmRow = chainRows.find(r => Number(r.strike) === Number(this.chainData?.atmStrike));
    const atmIv = atmRow
      ? Number((((Number(atmRow.ce?.iv ?? atmRow.callIV) || 0) + (Number(atmRow.pe?.iv ?? atmRow.putIV) || 0)) / 2).toFixed(2))
      : null;
    const topCallStrikes = [...chainRows]
      .sort((a, b) => (Number(b.ce?.oi ?? b.callOI) || 0) - (Number(a.ce?.oi ?? a.callOI) || 0))
      .slice(0, 3)
      .map(r => ({ strike: r.strike, callOI: r.ce?.oi ?? r.callOI ?? 0 }));
    const topPutStrikes = [...chainRows]
      .sort((a, b) => (Number(b.pe?.oi ?? b.putOI) || 0) - (Number(a.pe?.oi ?? a.putOI) || 0))
      .slice(0, 3)
      .map(r => ({ strike: r.strike, putOI: r.pe?.oi ?? r.putOI ?? 0 }));

    const dayWiseRows = Array.from(document.querySelectorAll('#daywiseTableBody tr:not(.empty-row)'));
    const dayWisePreview = dayWiseRows.length > 0
      ? [dayWiseRows[0], dayWiseRows[1], dayWiseRows[dayWiseRows.length - 1]]
          .filter(Boolean)
          .map(tr => ({
            day: tr.children[0]?.textContent?.trim(),
            dte: tr.children[1]?.textContent?.trim(),
            pnl: tr.children[2]?.textContent?.trim()
          }))
      : null;

    const stockContext = this.stockDetail?.currentSymbol ? {
      symbol: this.stockDetail.currentSymbol,
      ltp: this.stockDetail.currentChain?.spotPrice || this.stockDetail.currentOverview?.ltp || null,
      selectedExpiry: this.stockDetail.currentExpiry || this.stockDetail.currentChain?.selectedExpiry || null,
      pcr: this.stockDetail.currentChain?.pcr ?? null
    } : null;

    return {
      underlying: this.currentUnderlying,
      selectedExpiry: this.currentExpiry || this.chainData?.selectedExpiry || '',
      availableExpiries: (this.availableExpiries || []).map(e => e.formatted),
      activeTab: document.querySelector('.tab-btn.active')?.getAttribute('data-tab') || 'tab-strategy',
      spotPrice: this.spotPrice,
      lotSize: this.lotSize,
      legs: this.legs.map(l => ({
        action: l.action,
        type: l.optionType,
        strike: l.strike,
        expiry: l.expiry || this.currentExpiry,
        lots: l.lots,
        price: l.price
      })),
      maxProfit: document.getElementById('kpiMaxProfit')?.textContent,
      maxLoss: document.getElementById('kpiMaxLoss')?.textContent,
      pop: document.getElementById('kpiPop')?.textContent,
      greeks: {
        netDelta: document.getElementById('netDeltaVal')?.textContent || null,
        netGamma: document.getElementById('netGammaVal')?.textContent || null,
        netTheta: document.getElementById('netThetaVal')?.textContent || null,
        netVega: document.getElementById('netVegaVal')?.textContent || null
      },
      market: {
        pcr: this.chainData?.pcr ?? null,
        maxPain: this.chainData?.maxPainStrike ?? this.chainData?.maxPain ?? null,
        atmStrike: this.chainData?.atmStrike ?? null,
        atmIv,
        topCallStrikes,
        topPutStrikes
      },
      stockContext,
      dayWisePreview,
      activeAlerts: (this.alertManager?.alerts || []).filter(a => a.active).map(a => ({
        symbol: a.symbol, type: a.type, value: a.value, autoExecute: a.autoExecute
      })),
      ledgerSummary: this.ledgerView?.ledgerData?.summary || null,
      riskThresholds: this.getRiskThresholds(),
      paper: this.paperTrading ? {
        totalFund: this.paperTrading.status?.totalFund ?? null,
        usedMargin: this.paperTrading.status?.usedMargin ?? null,
        availableFund: this.paperTrading.status?.availableFund ?? null,
        unrealizedPnl: this.paperTrading.status?.unrealizedPnl ?? null,
        positions: (this.paperTrading.positions || []).map(p => ({
          id: p.id,
          symbol: p.symbol,
          action: p.action,
          optionType: p.optionType,
          strike: p.strike,
          expiry: p.expiry,
          lots: p.lots,
          entryPrice: p.entryPrice,
          ltp: p.ltp,
          unrealizedPnl: p.unrealizedPnl,
          slPercent: p.slPercent,
          targetPercent: p.targetPercent,
          trailPercent: p.trailPercent
        }))
      } : null
    };
  }

  // Execute one or more function calls dispatched by the AI Copilot Agent sequentially
  async executeAgentActions(actions) {
    if (!Array.isArray(actions)) return;
    for (const act of actions) {
      await this.executeAgentAction(act);
    }
  }

  // Load a proposed strategy from the in-chat Strategy Card into Payoff Analysis
  async loadProposedStrategy(legs, symbol) {
    const targetSym = symbol ? symbol.toUpperCase() : this.currentUnderlying;
    const sel = document.getElementById('underlyingSelect');
    const targetExp = legs?.[0]?.expiry || '';
    if (targetSym !== this.currentUnderlying || (sel && sel.value !== targetSym)) {
      await this.setAnalyzerContext(targetSym, {
        expiry: targetExp,
        reloadChain: true,
        reconnectStream: true,
        skipRecalculate: true
      });
    }
    const defaultDte = this.chainData?.daysToExpiry || 7;
    this.legs = (legs || []).map((l, idx) => ({
      id: l.id || `leg_${Date.now()}_${idx}`,
      action: l.action,
      optionType: l.optionType,
      strike: Number(l.strike),
      expiry: l.expiry || this.currentExpiry,
      lots: Number(l.lots) || 1,
      price: Number(l.price) || 0,
      iv: Number(l.iv) || 14.5,
      daysToExpiry: Number(l.daysToExpiry) || defaultDte
    }));
    this.syncLegsWithChain(this.chainData);
    this.recalculateStrategy();
    this.switchTab('tab-strategy');
    this.showToast(`Loaded ${this.legs.length}-leg strategy into Payoff Analysis`, 'success');
  }

  // Load into Payoff Analysis AND execute as a virtual paper trade basket
  async executeProposedStrategy(legs, symbol) {
    await this.loadProposedStrategy(legs, symbol);
    if (this.paperTrading) {
      await this.paperTrading.executeCurrentBasket();
    }
  }

  // Execute function calls dispatched by the AI Copilot Agent
  async executeAgentAction(action) {
    if (!action || !action.name) return;
    const params = action.parameters || {};

    switch (action.name) {
      case 'build_strategy': {
        const stratKey = (params.strategyName || '').toLowerCase().replace(/\s+/g, '_');
        if (params.underlying && params.underlying.toUpperCase() !== this.currentUnderlying) {
          await this.selectUnderlying(params.underlying);
        }
        this.applyStrategyTemplate(stratKey);
        break;
      }

      case 'recommend_strategy': {
        if (params.underlying && params.underlying.toUpperCase() !== this.currentUnderlying) {
          await this.selectUnderlying(params.underlying);
        }
        const outlookMap = {
          bullish: 'bull_call_spread',
          bearish: 'bear_put_spread',
          rangebound: 'iron_condor',
          volatile: 'long_straddle'
        };
        const stratKey = outlookMap[(params.outlook || 'rangebound').toLowerCase()] || 'iron_condor';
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
          await this.selectUnderlying(params.symbol);
        }
        break;
      }

      case 'change_expiry': {
        const list = (this.availableExpiries || []).map(e => e.formatted);
        if (list.length === 0) break;
        const steps = Math.max(1, parseInt(params.steps, 10) || 1);
        const baseExp = (params.updateBasket && this.legs[0]?.expiry) ? this.legs[0].expiry : this.currentExpiry;
        const curIdx = Math.max(0, list.indexOf(baseExp));
        let targetExp = params.expiry && list.includes(params.expiry) ? params.expiry : null;
        if (!targetExp) {
          if (params.direction === 'next') {
            targetExp = list[Math.min(list.length - 1, curIdx + steps)];
          } else if (params.direction === 'prev') {
            targetExp = list[Math.max(0, curIdx - steps)];
          } else if (params.direction === 'current') {
            targetExp = list[0];
          }
        }
        if (targetExp) {
          const expChanged = targetExp !== this.currentExpiry;
          this.currentExpiry = targetExp;
          const expSel = document.getElementById('expirySelect');
          if (expSel) expSel.value = targetExp;
          if (expChanged) {
            await this.loadOptionChain();
            this.connectMarketStream();
          }
          if ((params.updateBasket || this.legs.length > 0) && this.legs.length > 0) {
            const newDte = this.chainData?.daysToExpiry || 7;
            this.legs.forEach(l => {
              l.expiry = targetExp;
              l.daysToExpiry = newDte;
              l.customPrice = false;
              l.manualPrice = false;
            });
            this.syncLegsWithChain(this.chainData);
            this.resolveOutOfWindowLegQuotes(true);
            this.recalculateStrategy();
          }
          this.showToast(`Switched expiry to ${targetExp}`, 'info');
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

      case 'place_paper_trade': {
        if (!this.paperTrading) break;
        if (params.executeCurrentBasket) {
          await this.paperTrading.executeCurrentBasket();
        } else if (params.strike) {
          const row = this.chainData?.chain?.find(r => Number(r.strike) === Number(params.strike));
          const optType = params.optionType || 'CE';
          const livePrice = row
            ? (optType === 'PE' ? Number(row.pe?.ltp ?? row.putLTP) : Number(row.ce?.ltp ?? row.callLTP))
            : 0;
          await this.paperTrading.placeSingleOrder({
            action: params.action || 'BUY',
            optionType: optType,
            strike: params.strike,
            lots: params.lots || 1,
            price: livePrice > 0 ? livePrice : 100
          });
        }
        break;
      }

      case 'square_off_position': {
        if (!this.paperTrading) break;
        if (params.squareOffAll) {
          this.paperTrading.squareOffAll();
        } else {
          const match = this.paperTrading.positions.find(p =>
            (!params.strike || Number(p.strike) === Number(params.strike)) &&
            (!params.optionType || p.optionType === params.optionType)
          );
          if (match) this.paperTrading.squareOff(match.id);
        }
        break;
      }

      case 'save_basket': {
        if (this.basketManager && params.name) {
          this.basketManager.saveBasket(params.name);
        }
        break;
      }

      case 'load_basket': {
        if (this.basketManager && params.name) {
          this.basketManager.loadBasketByName(params.name);
        }
        break;
      }

      case 'show_pnl': {
        if (this.ledgerView) {
          this.ledgerView.open(params.period === 'monthly' ? 'monthly' : 'daily');
        }
        break;
      }

      case 'run_backtest': {
        const btTabBtn = document.querySelector('.tab-btn[data-tab="tab-backtest"]');
        if (btTabBtn) btTabBtn.click();
        if (this.backtestEngine) {
          this.backtestEngine.runBacktest({
            symbol: params.symbol || this.currentUnderlying,
            strategy: params.strategy || 'iron_condor'
          });
        }
        break;
      }

      case 'create_alert': {
        if (!params.type || params.value === undefined) break;
        try {
          const res = await StratXAuth.authFetch('/api/alerts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              symbol: (params.symbol || this.currentUnderlying || 'NIFTY').toUpperCase(),
              type: params.type,
              value: Number(params.value),
              note: params.note || 'Created by AlphaQuant AI'
            })
          });
          if (res.ok) {
            if (this.alertManager) await this.alertManager.fetchAlerts();
            this.showToast(`AI Alert set: ${params.type.replace(/_/g, ' ')} ${params.value}`, 'success');
          }
        } catch (err) {
          console.warn('AI create_alert failed:', err);
        }
        break;
      }

      case 'hedge_delta': {
        const currentDelta = parseFloat(document.getElementById('netDeltaVal')?.textContent || '0') || 0;
        const targetDelta = Number(params.targetDelta) || 0;
        const deltaGap = targetDelta - currentDelta;
        if (Math.abs(deltaGap) < 0.05) {
          this.showToast('Portfolio is already near delta-neutral', 'info');
          break;
        }
        const atmStrike = this.chainData?.atmStrike || Math.round(this.spotPrice / 50) * 50;
        const row = this.chainData?.chain?.find(r => Number(r.strike) === Number(atmStrike));
        const needPositiveDelta = deltaGap > 0;
        const optionType = needPositiveDelta ? 'CE' : 'PE';
        const price = row ? Number(optionType === 'CE' ? (row.ce?.ltp ?? row.callLTP) : (row.pe?.ltp ?? row.putLTP)) : undefined;
        const lots = Math.max(1, Math.round(Math.abs(deltaGap) / 0.5));
        this.addLeg({
          action: 'BUY',
          optionType,
          strike: atmStrike,
          expiry: this.currentExpiry,
          lots,
          price
        });
        this.showToast(`Added ${lots} lot(s) BUY ${atmStrike} ${optionType} to hedge Delta`, 'success');
        break;
      }

      case 'roll_position': {
        if (!this.paperTrading || !params.targetStrike) break;
        const match = this.paperTrading.positions.find(p =>
          (!params.strike || Number(p.strike) === Number(params.strike)) &&
          (!params.optionType || p.optionType === params.optionType)
        );
        if (!match) {
          this.showToast('No matching open paper position found to roll', 'error');
          break;
        }
        try {
          const res = await StratXAuth.authFetch(`/api/paper/positions/${encodeURIComponent(match.id)}/roll`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetStrike: Number(params.targetStrike),
              targetExpiry: params.targetExpiry || match.expiry
            })
          });
          if (res.ok) {
            await this.paperTrading.refreshAll();
            this.showToast(`Rolled ${match.strike} ${match.optionType} to ${params.targetStrike}`, 'success');
          }
        } catch (err) {
          console.warn('AI roll_position failed:', err);
        }
        break;
      }

      case 'set_position_risk': {
        if (!this.paperTrading || !this.paperTrading.positions?.length) {
          this.showToast('No open paper positions to apply risk rules to', 'info');
          break;
        }
        const targets = params.applyToAll
          ? this.paperTrading.positions
          : this.paperTrading.positions.filter(p =>
            (!params.strike || Number(p.strike) === Number(params.strike)) &&
            (!params.optionType || p.optionType === params.optionType)
          );
        let updatedCount = 0;
        for (const pos of targets) {
          try {
            const res = await StratXAuth.authFetch(`/api/paper/positions/${encodeURIComponent(pos.id)}/risk-config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                stopLoss: params.stopLoss !== undefined ? Number(params.stopLoss) : pos.stopLoss,
                target: params.target !== undefined ? Number(params.target) : pos.target,
                trailingSl: params.trailingSl !== undefined ? Number(params.trailingSl) : pos.trailingSl
              })
            });
            if (res.ok) updatedCount++;
          } catch (err) {
            console.warn('AI set_position_risk failed:', err);
          }
        }
        if (updatedCount > 0) {
          await this.paperTrading.refreshAll();
          this.showToast(`Updated SL/Target on ${updatedCount} paper position(s)`, 'success');
        }
        break;
      }

      default:
        console.warn('Unknown agent action:', action.name);
        break;
    }
  }

  // Connect SSE Real-Time Market Stream (WebSocketV2 -> SSE -> Browser)
  connectMarketStream() {
    if (this._sseReconnectTimer) {
      clearTimeout(this._sseReconnectTimer);
      this._sseReconnectTimer = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (!this.isMarketOpen()) return;

    const token = StratXAuth.getToken();
    if (!token) return;
    const url = `/api/market-stream?symbol=${encodeURIComponent(this.currentUnderlying)}&expiry=${encodeURIComponent(this.currentExpiry || '')}&token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    this.eventSource = es;

    es.onmessage = (event) => {
      this._sseRetryMs = 2000;
      try {
        const data = JSON.parse(event.data);
        this.applyChainPayload(data);
      } catch (e) { /* ignore malformed frame */ }
    };
    es.addEventListener('positions', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (this.paperTrading?.applyServerPositions) {
          this.paperTrading.applyServerPositions(payload);
        }
      } catch (e) { /* ignore */ }
    });
    es.addEventListener('alert', (event) => {
      try {
        const triggered = JSON.parse(event.data);
        if (this.alertManager) this.alertManager.handleTriggeredAlerts(triggered);
      } catch (e) { /* ignore */ }
    });
    es.onerror = () => {
      if (this.eventSource !== es) return;
      es.close();
      this.eventSource = null;
      if (!this.isMarketOpen() || document.visibilityState === 'hidden') return;
      const delay = Math.min(30000, this._sseRetryMs || 2000);
      this._sseRetryMs = Math.min(30000, delay * 2);
      this._sseReconnectTimer = setTimeout(() => {
        this.connectMarketStream();
      }, delay);
    };
  }

  // Real-time live streaming (WebSocketV2 + SSE) or tick simulation (when offline):
  // Outside market hours (09:15-15:30 IST), spot price stays frozen at closing level.
  startSpotSimulation() {
    if (this.simInterval) clearInterval(this.simInterval);

    if (!this.isMarketOpen()) {
      console.log('[MarketStatus] Indian markets (NSE/BSE) are closed. Spot price frozen at last closing price.');
      return;
    }

    if (this.chainData?.dataSource?.startsWith('Angel One')) {
      this.connectMarketStream();
      return;
    }

    this.simInterval = setInterval(() => {
      if (!this.isMarketOpen()) {
        clearInterval(this.simInterval);
        this.updateSpotMetrics();
        return;
      }
      if (!this.chainData?.dataSource?.startsWith('Angel One')) {
        const delta = (Math.random() - 0.49) * 1.5;
        this.spotPrice = parseFloat((this.spotPrice + delta).toFixed(2));
        this.updateSpotMetrics();
      }
    }, 15000);
  }

  async showConsequencePreview(simPayload, onConfirm, title = 'Pre-Execution Consequence & Impact Preview') {
    const modal = document.getElementById('consequencePreviewModal');
    const body = document.getElementById('consequenceModalBody');
    const titleEl = document.getElementById('consequenceModalTitle');
    const btnClose = document.getElementById('btnCloseConsequenceModal');
    const btnCancel = document.getElementById('btnCancelConsequence');
    const btnConfirm = document.getElementById('btnConfirmConsequence');
    if (!modal || !body || !btnConfirm) {
      return typeof onConfirm === 'function' ? await onConfirm() : null;
    }

    if (titleEl) titleEl.innerHTML = `${title} <span class="paper-pill">DRY RUN</span>`;
    body.innerHTML = '<p class="modal-intro">Simulating margin, statutory charges, Greeks, payoff, and stress-test consequences...</p>';
    btnConfirm.disabled = true;
    btnConfirm.textContent = 'Simulating...';
    modal.classList.add('active');

    const close = () => modal.classList.remove('active');
    if (btnClose) btnClose.onclick = close;
    if (btnCancel) btnCancel.onclick = close;

    try {
      const res = await StratXAuth.authFetch('/api/ai/simulate-consequences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(simPayload)
      });
      const c = await res.json();
      if (!res.ok) throw new Error(c.error || 'Simulation failed');

      const cap = c.capital || {};
      const b = c.before || {};
      const a = c.after || {};
      const fmtInr = (n) => `${Number(n) < 0 ? '-' : ''}₹${Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-IN')}`;
      const fmtSignedInr = (n) => `${Number(n) >= 0 ? '+' : '-'}₹${Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-IN')}`;

      const legsHtml = (c.legsAdded || []).map(l => `
        <span class="conseq-leg-pill ${l.action === 'BUY' ? 'buy' : 'sell'}">${l.action} ${l.lots}L ${l.strike} ${l.optionType} @ ₹${l.price}</span>
      `).join('');

      const closedHtml = (c.positionsClosed || []).map(p => `
        <span class="conseq-leg-pill sell">CLOSE ${p.action} ${p.lots}L ${p.strike} ${p.optionType} (Entry ₹${p.entryPrice} → ₹${p.ltp})</span>
      `).join('');

      const warningsHtml = (c.warnings || []).map(w => `
        <div class="conseq-warn conseq-warn-${String(w.severity || 'INFO').toLowerCase()}">
          <strong>[${w.severity}]</strong> ${w.message}
        </div>
      `).join('');

      const stressHtml = (c.stressScenarios || []).map(s => `
        <div class="conseq-stress-cell">
          <div class="conseq-stress-lbl">${s.label}</div>
          <div class="conseq-stress-val ${s.pnl >= 0 ? 'text-success' : 'text-danger'}">${fmtSignedInr(s.pnl)}</div>
        </div>
      `).join('');

      body.innerHTML = `
        <div class="conseq-section">
          <div class="conseq-section-title">Proposed Action (${c.symbol} • Spot ₹${Number(c.spotPrice).toLocaleString('en-IN')})</div>
          <div class="conseq-legs-wrap">${legsHtml || closedHtml || '<span class="field-hint">Risk / SL-Target rule update on existing positions</span>'}</div>
        </div>
        <div class="conseq-grid-2">
          <div class="conseq-card">
            <div class="conseq-card-hdr">Capital &amp; Charges Impact</div>
            <div class="conseq-row"><span>Available Funds (Now)</span><strong>${fmtInr(cap.currentAvailableFund)}</strong></div>
            <div class="conseq-row"><span>Margin Change</span><strong class="${cap.marginDelta > 0 ? 'text-danger' : 'text-success'}">${fmtSignedInr(cap.marginDelta)}</strong></div>
            <div class="conseq-row"><span>Est. Brokerage &amp; Taxes</span><strong>${fmtInr(cap.charges?.totalCharges || 0)}</strong></div>
            <div class="conseq-row"><span>Post-Trade Available</span><strong class="${cap.marginSufficient ? '' : 'text-danger'}">${fmtInr(cap.postTradeAvailableFund)}</strong></div>
            <div class="conseq-row"><span>Margin Utilization</span><strong>${cap.capitalUtilizationPct}%</strong></div>
          </div>
          <div class="conseq-card">
            <div class="conseq-card-hdr">Portfolio Greeks &amp; Risk (Before → After)</div>
            <div class="conseq-row"><span>Net Delta</span><strong>${b.netDelta ?? 0} → ${a.netDelta ?? 0}</strong></div>
            <div class="conseq-row"><span>Theta / Day</span><strong>₹${b.netTheta ?? 0} → ₹${a.netTheta ?? 0}</strong></div>
            <div class="conseq-row"><span>POP (%)</span><strong>${b.pop ?? 0}% → ${a.pop ?? 0}%</strong></div>
            <div class="conseq-row"><span>Max Profit</span><strong>${typeof a.maxProfit === 'number' ? fmtInr(a.maxProfit) : (a.maxProfit || '--')}</strong></div>
            <div class="conseq-row"><span>Max Loss</span><strong class="text-danger">${typeof a.maxLoss === 'number' ? fmtInr(a.maxLoss) : (a.maxLoss || '--')}</strong></div>
          </div>
        </div>
        ${stressHtml ? `
          <div class="conseq-section">
            <div class="conseq-section-title">Post-Trade Stress Consequences (What-If)</div>
            <div class="conseq-stress-grid">${stressHtml}</div>
          </div>
        ` : ''}
        ${warningsHtml ? `<div class="conseq-warnings">${warningsHtml}</div>` : ''}
      `;

      btnConfirm.disabled = cap.marginSufficient === false;
      btnConfirm.textContent = cap.marginSufficient === false ? 'Insufficient Margin' : 'Confirm & Execute';
      btnConfirm.onclick = async () => {
        btnConfirm.disabled = true;
        btnConfirm.textContent = 'Executing...';
        try {
          if (typeof onConfirm === 'function') await onConfirm(c);
          close();
        } catch (execErr) {
          this.showToast(execErr.message || 'Execution failed', 'error');
          btnConfirm.disabled = false;
          btnConfirm.textContent = 'Confirm & Execute';
        }
      };
    } catch (err) {
      body.innerHTML = `<div class="conseq-warn conseq-warn-high">${err.message}</div>`;
      btnConfirm.disabled = false;
      btnConfirm.textContent = 'Proceed Anyway';
      btnConfirm.onclick = async () => {
        if (typeof onConfirm === 'function') await onConfirm(null);
        close();
      };
    }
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
