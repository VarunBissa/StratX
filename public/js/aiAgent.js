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

    // Show typing loader
    const loadingId = this.showLoadingIndicator();

    try {
      // Gather current state for contextual quantitative advice
      const currentAppState = window.app ? window.app.getCurrentStateSummary() : {};

      const response = await StratXAuth.authFetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: this.chatHistory.slice(-8),
          currentAppState: currentAppState
        })
      });

      const data = await response.json();
      this.removeLoadingIndicator(loadingId);

      if (data && data.reply) {
        this.appendMessage('assistant', data.reply, data.action);
        this.chatHistory.push({ role: 'user', text: text });
        this.chatHistory.push({ role: 'assistant', text: data.reply });

        // Update model tag if supplied
        if (data.modelUsed) {
          const tag = document.getElementById('copilotModelTag');
          if (tag) tag.textContent = data.modelUsed;
        }

        // Execute action on the web app if returned
        if (data.action && window.app) {
          window.app.executeAgentAction(data.action);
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

  appendMessage(role, text, action = null) {
    if (!this.container) return;
    const msgDiv = document.createElement('div');
    msgDiv.className = `chat-message ${role}`;

    // Clean formatting
    let formattedText = this.formatMarkdown(text);

    let actionHtml = '';
    if (action) {
      actionHtml = `
        <div class="action-pill">
          ⚡ Action Executed: <strong>${action.name}</strong> (${JSON.stringify(action.parameters || {})})
        </div>
      `;
    }

    msgDiv.innerHTML = `
      <div class="message-bubble">
        ${formattedText}
        ${actionHtml}
      </div>
    `;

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
