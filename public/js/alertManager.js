/**
 * Price, MTM, IV & PCR Alert Manager (Frontend)
 * Manages virtual market/portfolio alerts and displays real-time SSE alert toasts.
 */

class AlertManager {
  constructor(app) {
    this.app = app;
    this.alerts = [];
    this.initEvents();
    this.fetchAlerts();
  }

  initEvents() {
    const btnOpen = document.getElementById('btnOpenAlerts');
    const modal = document.getElementById('alertsModal');
    const btnClose = document.getElementById('btnCloseAlertsModal');
    const form = document.getElementById('alertCreateForm');

    if (btnOpen && modal) {
      btnOpen.addEventListener('click', () => {
        modal.classList.add('active');
        this.fetchAlerts();
      });
    }
    if (btnClose && modal) {
      btnClose.addEventListener('click', () => modal.classList.remove('active'));
    }
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.createAlert();
      });
    }
  }

  async fetchAlerts() {
    try {
      const res = await StratXAuth.authFetch('/api/alerts');
      const data = await res.json();
      if (Array.isArray(data.alerts)) {
        this.alerts = data.alerts;
        this.render();
      }
    } catch { /* ignore */ }
  }

  async createAlert() {
    const type = document.getElementById('alertTypeSelect')?.value;
    const value = Number(document.getElementById('alertThresholdInput')?.value);
    const sendEmail = Boolean(document.getElementById('alertSendEmail')?.checked);
    const symbol = this.app.currentUnderlying || 'NIFTY';

    if (!Number.isFinite(value)) {
      this.app.showToast('Enter a valid threshold value', 'error');
      return;
    }

    try {
      const res = await StratXAuth.authFetch('/api/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, type, value, sendEmail })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create alert');
      document.getElementById('alertThresholdInput').value = '';
      await this.fetchAlerts();
      this.app.showToast(`Alert created: ${symbol} ${type.replace(/_/g, ' ')} ${value}`, 'success');
    } catch (err) {
      this.app.showToast(err.message, 'error');
    }
  }

  async deleteAlert(id) {
    try {
      await StratXAuth.authFetch(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await this.fetchAlerts();
    } catch { /* ignore */ }
  }

  handleTriggeredAlerts(triggered = []) {
    if (!Array.isArray(triggered) || triggered.length === 0) return;
    triggered.forEach(a => {
      this.app.showToast(
        `[ALERT] ${a.symbol} ${a.type.replace(/_/g, ' ')} ${a.value} (Actual: ${a.triggeredValue})`,
        'success'
      );
    });
    this.fetchAlerts();
  }

  render() {
    const badge = document.getElementById('alertBadgeCount');
    const activeCount = this.alerts.filter(a => a.active).length;
    if (badge) {
      badge.textContent = String(activeCount);
      badge.style.display = activeCount > 0 ? 'inline-flex' : 'none';
    }

    const tbody = document.getElementById('alertsTableBody');
    if (!tbody) return;
    if (this.alerts.length === 0) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="5">No alerts configured. Add one above.</td></tr>';
      return;
    }

    tbody.innerHTML = this.alerts.map(a => `
      <tr>
        <td><strong>${a.symbol}</strong></td>
        <td>${a.type.replace(/_/g, ' ')}</td>
        <td>${a.value}</td>
        <td>${a.active ? '<span class="badge-buy">ACTIVE</span>' : '<span class="paper-pill">TRIGGERED</span>'}</td>
        <td><button class="btn-sm btn-danger-outline" onclick="window.app.alertManager.deleteAlert('${a.id}')">Del</button></td>
      </tr>
    `).join('');
  }
}
