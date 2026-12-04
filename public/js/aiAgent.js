/**
 * AI Copilot Agent Frontend Client
 * Handles chat interaction, streaming/render, action dispatching, and feedback.
 */

class AiCopilotClient {
  constructor(messagesContainerId, inputId, formId) {
    this.container = document.getElementById(messagesContainerId);
    this.input = document.getElementById(inputId);
    this.form = document.getElementById(formId);
    this.chatHistory = [];
    this.isProcessing = false;

    this.initEventListeners();
  }

  initEventListeners() {
    if (this.form) {
      this.form.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handleUserSubmit();
      });
    }

    if (this.input) {
      this.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.handleUserSubmit();
        }
      });
    }

    // Quick prompt buttons
    document.querySelectorAll('.quick-prompt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt');
        if (prompt && this.input) {
          this.input.value = prompt;
          this.handleUserSubmit();
        }
      });
    });

    const btnClear = document.getElementById('btnClearChat');
    if (btnClear) {
      btnClear.addEventListener('click', () => this.clearChat());
    }

    // Allow vertical mouse wheel to scroll quick-prompt pills horizontally
    const tray = document.querySelector('.quick-prompts-tray');
    if (tray) {
      tray.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          tray.scrollLeft += e.deltaY;
        }
      }, { passive: false });
    }
  }

  clearChat() {
    this.chatHistory = [];
    if (this.container) {
      this.container.innerHTML = `
        <div class="chat-message assistant">
          <div class="message-bubble">
            <strong>Chat history cleared.</strong> How can I assist with your options strategy?
          </div>
        </div>
      `;
    }
  }

  async handleUserSubmit() {
    const text = this.input.value.trim();
    if (!text || this.isProcessing) return;

    this.input.value = '';
    this.appendMessage('user', text);
    this.isProcessing = true;

    const loadingId = this.showLoadingIndicator();
    const currentAppState = window.app ? window.app.getCurrentStateSummary() : {};
    const payload = {
      message: text,
      history: this.chatHistory.slice(-8),
      currentAppState
    };

    try {
      const data = await this._streamOrFallback(payload, loadingId);
      this.removeLoadingIndicator(loadingId);

      if (data && data.reply) {
        const actions = Array.isArray(data.actions) && data.actions.length > 0
          ? data.actions
          : (data.action ? [data.action] : []);

        if (data._streamBubble) {
          this._finalizeStreamBubble(data._streamBubble, data.reply, actions, data);
        } else {
          this.appendMessage('assistant', data.reply, actions, data);
        }

        this.chatHistory.push({ role: 'user', text: text });
        this.chatHistory.push({ role: 'assistant', text: data.reply });

        if (data.modelUsed) {
          const tag = document.getElementById('copilotModelTag');
          if (tag) tag.textContent = data.modelUsed;
        }

        if (actions.length > 0 && window.app) {
          if (typeof window.app.executeAgentActions === 'function') {
            await window.app.executeAgentActions(actions);
          } else if (typeof window.app.executeAgentAction === 'function') {
            for (const act of actions) await window.app.executeAgentAction(act);
          }
        }
      } else {
        this.appendMessage('assistant', 'Sorry, I encountered an issue processing your request.');
      }
    } catch (err) {
      this.removeLoadingIndicator(loadingId);
      this.appendMessage('assistant', `Connection error: ${err.message}. Please check if the backend is running.`);
    } finally {
      this.isProcessing = false;
    }
  }

  async _streamOrFallback(payload, loadingId) {
    try {
      const response = await StratXAuth.authFetch('/api/ai/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (response.ok && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let streamedText = '';
        let streamBubble = null;
        let finalData = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';

          for (const frame of frames) {
            const eventMatch = frame.match(/^event:\s*(.+)$/m);
            const dataMatch = frame.match(/^data:\s*(.+)$/m);
            if (!dataMatch) continue;
            const evt = eventMatch ? eventMatch[1].trim() : 'message';
            let parsed = {};
            try { parsed = JSON.parse(dataMatch[1]); } catch { continue; }

            if (evt === 'token' && parsed.text) {
              if (!streamBubble) {
                this.removeLoadingIndicator(loadingId);
                streamBubble = this._createStreamBubble();
              }
              streamedText += parsed.text;
              streamBubble.innerHTML = this.formatMarkdown(streamedText);
              this.scrollToBottom();
            } else if (evt === 'done') {
              finalData = { ...parsed, _streamBubble: streamBubble };
            } else if (evt === 'error') {
              throw new Error(parsed.error || 'Stream error');
            }
          }
        }

        if (finalData) return finalData;
        if (streamedText) return { reply: streamedText, actions: [], _streamBubble: streamBubble };
      }
    } catch (streamErr) {
      console.warn('SSE stream failed, falling back to /api/ai/chat:', streamErr.message);
    }

    const res = await StratXAuth.authFetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  _createStreamBubble() {
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-message assistant';
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    msgDiv.appendChild(bubble);
    this.container.appendChild(msgDiv);
    this.scrollToBottom();
    return bubble;
  }

  _finalizeStreamBubble(bubble, text, actions = [], payload = null) {
    const pills = this._buildActionPillsHtml(actions);
    bubble.innerHTML = `${this.formatMarkdown(text)}${pills}`;
    this._attachRichCards(bubble, payload);
    this.scrollToBottom();
  }

  _attachRichCards(bubble, payload) {
    if (!bubble || !payload) return;
    if (payload.strategyProposal) this._attachStrategyCard(bubble, payload.strategyProposal);
    if (Array.isArray(payload.strategyComparison) && payload.strategyComparison.length > 0) {
      this._attachComparisonCard(bubble, payload.strategyComparison);
    }
    if (payload.positionAdjustment) this._attachAdjustmentCard(bubble, payload.positionAdjustment);
    if (payload.stressTest) this._attachStressTestCard(bubble, payload.stressTest);
    if (payload.backtestResult) this._attachBacktestCard(bubble, payload.backtestResult);
  }

  _attachComparisonCard(bubble, items) {
    let selectedIdx = 0;
    const card = document.createElement('div');
    card.className = 'ai-rich-card';
    const rowsHtml = items.map((it, idx) => `
      <tr class="ai-compare-row ${idx === 0 ? 'selected' : ''}" data-idx="${idx}">
        <td><strong>${it.variantLabel || it.strategyName}</strong></td>
        <td><span class="pop-badge">${it.metrics.pop}%</span></td>
        <td class="text-success">₹${it.metrics.maxProfit}</td>
        <td class="text-danger">₹${it.metrics.maxLoss}</td>
      </tr>
    `).join('');

    card.innerHTML = `
      <div class="proposal-header">
        <strong>Strategy Comparison (${items[0]?.marketAnalysis?.symbol || 'NIFTY'})</strong>
        <span style="font-size:10px; color:var(--text-muted);">Click row to preview</span>
      </div>
      <table class="proposal-legs-table">
        <thead><tr><th>Strategy</th><th>POP</th><th>Profit</th><th>Loss</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="proposal-canvas-wrap">
        <canvas class="proposal-payoff-canvas"></canvas>
      </div>
      <div class="proposal-actions">
        <button type="button" class="btn-proposal-add">Add to Payoff Analysis</button>
        <button type="button" class="btn-proposal-exec">Execute Paper Trade</button>
      </div>
    `;
    bubble.appendChild(card);

    const canvas = card.querySelector('.proposal-payoff-canvas');
    const drawSelected = () => {
      const sel = items[selectedIdx];
      if (canvas && sel?.points?.length > 1) {
        this._renderMiniPayoffChart(canvas, sel.points, sel.marketAnalysis?.spotPrice, sel.metrics?.breakevens || []);
      }
    };
    drawSelected();

    card.querySelectorAll('.ai-compare-row').forEach(tr => {
      tr.addEventListener('click', () => {
        selectedIdx = Number(tr.getAttribute('data-idx'));
        card.querySelectorAll('.ai-compare-row').forEach(r => r.classList.remove('selected'));
        tr.classList.add('selected');
        drawSelected();
      });
    });

    const btnAdd = card.querySelector('.btn-proposal-add');
    const btnExec = card.querySelector('.btn-proposal-exec');
    if (btnAdd) {
      btnAdd.addEventListener('click', async () => {
        const sel = items[selectedIdx];
        if (sel && window.app?.loadProposedStrategy) {
          await window.app.loadProposedStrategy(sel.legs, sel.marketAnalysis?.symbol);
        }
      });
    }
    if (btnExec) {
      btnExec.addEventListener('click', async () => {
        const sel = items[selectedIdx];
        if (sel && window.app?.executeProposedStrategy) {
          btnExec.disabled = true;
          await window.app.executeProposedStrategy(sel.legs, sel.marketAnalysis?.symbol);
          btnExec.textContent = 'Executed ✓';
        }
      });
    }
  }

  _attachAdjustmentCard(bubble, adj) {
    const card = document.createElement('div');
    card.className = 'ai-rich-card';
    card.innerHTML = `
      <div class="proposal-header">
        <strong>Position Repair: Roll ${adj.position.strike} ${adj.position.optionType} → ${adj.targetStrike}</strong>
      </div>
      <div class="ai-compare-grid">
        <div class="ai-compare-col">
          <h5>Current</h5>
          <div>POP: <strong>${adj.before.pop}%</strong></div>
          <div>Delta: <strong>${adj.before.netDelta}</strong></div>
          <div>Theta: <strong>₹${adj.before.netTheta}/d</strong></div>
        </div>
        <div class="ai-compare-col">
          <h5>After Repair</h5>
          <div>POP: <strong class="text-success">${adj.after.pop}%</strong></div>
          <div>Delta: <strong>${adj.after.netDelta}</strong></div>
          <div>Theta: <strong>₹${adj.after.netTheta}/d</strong></div>
        </div>
      </div>
      <div class="proposal-actions">
        <button type="button" class="btn-proposal-add">Preview in Payoff Analysis</button>
        <button type="button" class="btn-proposal-exec">Apply Roll</button>
      </div>
    `;
    bubble.appendChild(card);

    const btnPreview = card.querySelector('.btn-proposal-add');
    const btnRoll = card.querySelector('.btn-proposal-exec');
    if (btnPreview) {
      btnPreview.addEventListener('click', async () => {
        if (window.app?.loadProposedStrategy) {
          await window.app.loadProposedStrategy(adj.proposedLegs, adj.symbol);
          btnPreview.textContent = 'Previewed in Payoff ✓';
        }
      });
    }
    if (btnRoll) {
      btnRoll.addEventListener('click', async () => {
        if (window.app?.executeAgentAction) {
          btnRoll.disabled = true;
          await window.app.executeAgentAction({
            name: 'roll_position',
            parameters: {
              strike: adj.position.strike,
              optionType: adj.position.optionType,
              targetStrike: adj.targetStrike,
              targetExpiry: adj.targetExpiry
            }
          });
          btnRoll.textContent = 'Rolled ✓';
        }
      });
    }
  }

  _attachStressTestCard(bubble, st) {
    const card = document.createElement('div');
    card.className = 'ai-rich-card';
    card.innerHTML = `
      <div class="proposal-header">
        <strong>What-If Stress Test</strong>
        <span class="pop-badge ${st.breakevenBreached ? 'pop-warn' : ''}">${st.breakevenBreached ? 'Breakeven Breached' : 'Within Range'}</span>
      </div>
      <div class="proposal-market-strip">
        <span>Spot: <strong>₹${st.spotPrice} → ₹${st.shockedSpot}</strong> (${st.spotMovePct >= 0 ? '+' : ''}${st.spotMovePct}%)</span>
        <span>Horizon: <strong>T+${st.daysForward}d</strong></span>
        <span>IV: <strong>${st.ivShift >= 0 ? '+' : ''}${st.ivShift}%</strong></span>
      </div>
      <div class="proposal-metrics-grid">
        <div><span>Projected P&amp;L</span><strong class="${st.shockedPnl >= 0 ? 'text-success' : 'text-danger'}">₹${st.shockedPnl}</strong></div>
        <div><span>P&amp;L Change</span><strong class="${st.pnlChange >= 0 ? 'text-success' : 'text-danger'}">${st.pnlChange >= 0 ? '+' : ''}₹${st.pnlChange}</strong></div>
        <div><span>Shocked Delta</span><strong>${st.shockedDelta}</strong></div>
      </div>
    `;
    bubble.appendChild(card);
  }

  _attachBacktestCard(bubble, bt) {
    const s = bt.summary || {};
    const card = document.createElement('div');
    card.className = 'ai-rich-card';
    card.innerHTML = `
      <div class="proposal-header">
        <strong>Backtest: ${bt.symbol} • ${(bt.strategy || '').replace(/_/g, ' ')}</strong>
        <span style="font-size:10px; color:var(--text-muted);">${bt.dataSource || 'Backtest'}</span>
      </div>
      <div class="proposal-metrics-grid">
        <div><span>Win Rate</span><strong>${s.winRate ?? 0}%</strong></div>
        <div><span>Net P&amp;L</span><strong class="${(s.totalPnl || 0) >= 0 ? 'text-success' : 'text-danger'}">₹${s.totalPnl ?? 0}</strong></div>
        <div><span>Max Drawdown</span><strong class="text-danger">₹${s.maxDrawdown ?? 0}</strong></div>
        <div><span>Sharpe</span><strong>${s.sharpe ?? 0}</strong></div>
        <div><span>Avg Win</span><strong class="text-success">₹${s.avgWin ?? 0}</strong></div>
        <div><span>Avg Loss</span><strong class="text-danger">₹${s.avgLoss ?? 0}</strong></div>
      </div>
    `;
    bubble.appendChild(card);
  }

  _buildActionPillsHtml(actions) {
    const list = Array.isArray(actions) ? actions : (actions ? [actions] : []);
    const formatPill = (a) => {
      const p = a.parameters || {};
      switch (a.name) {
        case 'change_expiry': return `Expiry switched${p.expiry ? ` to <strong>${p.expiry}</strong>` : ` (${p.direction || 'next'})`}`;
        case 'change_underlying': return `Underlying: <strong>${p.symbol || ''}</strong>`;
        case 'build_strategy': return `Built <strong>${p.strategyName || 'Strategy'}</strong>`;
        case 'add_leg': return `Added <strong>${p.action || 'BUY'} ${p.strike || ''} ${p.optionType || 'CE'}</strong>`;
        case 'remove_leg': return p.removeAll ? 'Basket cleared' : 'Leg removed';
        case 'adjust_target_view': return 'Payoff view updated';
        case 'place_paper_trade': return 'Paper order executed';
        case 'square_off_position': return p.squareOffAll ? 'All positions squared off' : 'Position squared off';
        case 'save_basket': return `Saved basket${p.name ? `: <strong>${p.name}</strong>` : ''}`;
        case 'load_basket': return `Loaded basket${p.name ? `: <strong>${p.name}</strong>` : ''}`;
        case 'create_alert': return 'Alert created';
        case 'set_position_risk': return 'SL / Target updated';
        default: return a.name.replace(/_/g, ' ');
      }
    };
    return list
      .filter(Boolean)
      .map(a => `
        <div class="action-pill">
          ✓ ${formatPill(a)}
        </div>
      `)
      .join('');
  }

  _attachStrategyCard(bubble, proposal) {
    const m = proposal.marketAnalysis || {};
    const mt = proposal.metrics || {};
    const legs = Array.isArray(proposal.legs) ? proposal.legs : [];
    const sup = m.topPutStrikes?.[0]?.strike ?? '-';
    const res = m.topCallStrikes?.[0]?.strike ?? '-';
    const popBadgeText = proposal.targetPop
      ? `${mt.pop}% POP (Target ≥ ${proposal.targetPop}%)`
      : `${mt.pop}% POP`;

    const legsRows = legs.map(l => `
      <tr>
        <td><span class="leg-side ${l.action === 'BUY' ? 'side-buy' : 'side-sell'}">${l.action}</span></td>
        <td>${l.strike} ${l.optionType}</td>
        <td>${l.lots || 1}L</td>
        <td>₹${l.price}</td>
      </tr>
    `).join('');

    const card = document.createElement('div');
    card.className = 'strategy-proposal-card';
    card.innerHTML = `
      <div class="proposal-header">
        <strong>${proposal.strategyName} (${m.symbol || 'NIFTY'})</strong>
        <span class="pop-badge ${proposal.constraintMet === false ? 'pop-warn' : ''}">${popBadgeText}</span>
      </div>
      <div class="proposal-market-strip">
        <span>Spot: <strong>₹${m.spotPrice}</strong></span>
        <span>PCR: <strong>${m.pcr}</strong> (${m.bias})</span>
        <span>MaxPain: <strong>${m.maxPainStrike}</strong></span>
        <span>IV: <strong>${m.atmIv}%</strong></span>
        <span>OI Sup/Res: <strong>${sup} / ${res}</strong></span>
      </div>
      <table class="proposal-legs-table">
        <thead><tr><th>Side</th><th>Contract</th><th>Qty</th><th>LTP</th></tr></thead>
        <tbody>${legsRows}</tbody>
      </table>
      <div class="proposal-metrics-grid">
        <div><span>Max Profit</span><strong class="text-success">₹${mt.maxProfit}</strong></div>
        <div><span>Max Loss</span><strong class="text-danger">₹${mt.maxLoss}</strong></div>
        <div><span>Breakevens</span><strong>${(mt.breakevens || []).join(' / ') || '-'}</strong></div>
        <div><span>Est. Margin</span><strong>₹${Number(mt.marginRequired || 0).toLocaleString('en-IN')}</strong></div>
        <div><span>Net Delta</span><strong>${mt.netDelta}</strong></div>
        <div><span>Net Theta</span><strong>₹${mt.netTheta}/d</strong></div>
      </div>
      <div class="proposal-canvas-wrap">
        <canvas class="proposal-payoff-canvas"></canvas>
      </div>
      <div class="proposal-actions">
        <button type="button" class="btn-proposal-add">Add to Payoff Analysis</button>
        <button type="button" class="btn-proposal-exec">Execute Paper Trade</button>
      </div>
    `;

    bubble.appendChild(card);

    const canvas = card.querySelector('.proposal-payoff-canvas');
    if (canvas && Array.isArray(proposal.points) && proposal.points.length > 1) {
      this._renderMiniPayoffChart(canvas, proposal.points, m.spotPrice, mt.breakevens || []);
    }

    const btnAdd = card.querySelector('.btn-proposal-add');
    const btnExec = card.querySelector('.btn-proposal-exec');
    if (btnAdd) {
      btnAdd.addEventListener('click', async () => {
        if (window.app?.loadProposedStrategy) {
          btnAdd.disabled = true;
          await window.app.loadProposedStrategy(legs, m.symbol);
          btnAdd.textContent = 'Added to Payoff ✓';
        }
      });
    }
    if (btnExec) {
      btnExec.addEventListener('click', async () => {
        if (window.app?.executeProposedStrategy) {
          btnExec.disabled = true;
          await window.app.executeProposedStrategy(legs, m.symbol);
          btnExec.textContent = 'Executed Paper Trade ✓';
        }
      });
    }
  }

  _renderMiniPayoffChart(canvas, points, spotPrice, breakevens = []) {
    const dpr = window.devicePixelRatio || 1;
    const width = 320;
    const height = 115;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = '100%';
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const pad = { top: 10, right: 10, bottom: 18, left: 10 };
    const w = width - pad.left - pad.right;
    const h = height - pad.top - pad.bottom;

    const minP = points[0].price;
    const maxP = points[points.length - 1].price;
    const pnls = points.map(p => p.pnlExpiry);
    const maxY = Math.max(100, ...pnls);
    const minY = Math.min(-100, ...pnls);
    const rangeY = maxY - minY || 1;

    const toX = (price) => pad.left + ((price - minP) / ((maxP - minP) || 1)) * w;
    const toY = (pnl) => pad.top + ((maxY - pnl) / rangeY) * h;
    const zeroY = toY(0);

    // Zero baseline
    ctx.strokeStyle = 'rgba(139, 148, 158, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, zeroY);
    ctx.lineTo(width - pad.right, zeroY);
    ctx.stroke();

    // Spot vertical dashed line
    if (spotPrice >= minP && spotPrice <= maxP) {
      const sx = toX(spotPrice);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(88, 166, 255, 0.75)';
      ctx.beginPath();
      ctx.moveTo(sx, pad.top);
      ctx.lineTo(sx, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
    }

    // Payoff line & green/red fills
    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const x1 = toX(p1.price);
      const y1 = toY(p1.pnlExpiry);
      const x2 = toX(p2.price);
      const y2 = toY(p2.pnlExpiry);
      const avg = (p1.pnlExpiry + p2.pnlExpiry) / 2;

      ctx.fillStyle = avg >= 0 ? 'rgba(46, 160, 67, 0.22)' : 'rgba(248, 81, 73, 0.22)';
      ctx.beginPath();
      ctx.moveTo(x1, zeroY);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x2, zeroY);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = avg >= 0 ? '#3fb950' : '#f85149';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Breakeven markers
    ctx.fillStyle = '#d29922';
    breakevens.forEach(be => {
      if (be >= minP && be <= maxP) {
        ctx.beginPath();
        ctx.arc(toX(be), zeroY, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Bottom axis labels
    ctx.fillStyle = '#8b949e';
    ctx.font = '9px monospace';
    ctx.fillText(String(Math.round(minP)), pad.left, height - 4);
    ctx.fillText(`Spot ${Math.round(spotPrice)}`, Math.max(pad.left + 40, toX(spotPrice) - 22), height - 4);
    ctx.fillText(String(Math.round(maxP)), width - pad.right - 32, height - 4);
  }

  showLoadingIndicator() {
    const id = 'loader_' + Date.now();
    const div = document.createElement('div');
    div.id = id;
    div.className = 'chat-message assistant';
    div.innerHTML = `
      <div class="message-bubble" style="color:var(--text-dim); display:flex; align-items:center; gap:6px;">
        <span class="status-dot" style="background:#58a6ff; animation: pulse 1s infinite;"></span>
        AlphaQuant is calculating...
      </div>
    `;
    this.container.appendChild(div);
    this.scrollToBottom();
    return id;
  }

  removeLoadingIndicator(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  appendMessage(role, text, actions = null, payload = null) {
    if (!this.container) return;
    const msgDiv = document.createElement('div');
    msgDiv.className = `chat-message ${role}`;

    const formattedText = this.formatMarkdown(text);
    const actionHtml = this._buildActionPillsHtml(actions);

    msgDiv.innerHTML = `
      <div class="message-bubble">
        ${formattedText}
        ${actionHtml}
      </div>
    `;

    const bubble = msgDiv.querySelector('.message-bubble');
    this._attachRichCards(bubble, payload);

    this.container.appendChild(msgDiv);
    this.scrollToBottom();
  }

  formatMarkdown(text) {
    if (!text) return '';
    return text
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\n\n/g, '<br><br>')
      .replace(/\n/g, '<br>')
      .replace(/• /g, '&bull; ');
  }

  scrollToBottom() {
    if (this.container) {
      this.container.scrollTop = this.container.scrollHeight;
    }
  }
}
