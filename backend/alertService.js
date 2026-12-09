const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_DATA_DIR = path.join(DATA_DIR, 'users');

class AlertService {
  constructor(emailService = null) {
    this.emailService = emailService;
    if (!fs.existsSync(USERS_DATA_DIR)) {
      fs.mkdirSync(USERS_DATA_DIR, { recursive: true });
    }
  }

  getAlertFile(userId) {
    const safeUserId = String(userId || 'global').replace(/[^a-zA-Z0-9_-]/g, '');
    const userDir = path.join(USERS_DATA_DIR, safeUserId);
    if (!fs.existsSync(userDir)) fs.mkdirSync(userDir, { recursive: true });
    const filePath = path.join(userDir, 'alerts.json');
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '[]', 'utf8');
    return filePath;
  }

  readAlerts(userId) {
    try {
      const raw = fs.readFileSync(this.getAlertFile(userId), 'utf8');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  writeAlerts(userId, alerts) {
    fs.writeFileSync(this.getAlertFile(userId), JSON.stringify(alerts, null, 2), 'utf8');
  }

  getAlerts(userId) {
    return this.readAlerts(userId);
  }

  createAlert(userId, { symbol = 'NIFTY', type, value, deltaThreshold = null, autoAction = 'NOTIFY_CONFIRM', autoExecute = false, sendEmail = false, note = '' } = {}) {
    const validTypes = [
      'SPOT_CROSS_ABOVE', 'SPOT_CROSS_BELOW',
      'MTM_LOSS_EXCEEDS', 'MTM_PROFIT_EXCEEDS',
      'PCR_ABOVE', 'PCR_BELOW',
      'IV_ABOVE', 'IV_BELOW',
      'PORTFOLIO_TARGET', 'PORTFOLIO_SL', 'SPOT_AND_DELTA'
    ];
    if (!validTypes.includes(type)) {
      throw new Error('Invalid alert type');
    }
    const numVal = Number(value);
    if (!Number.isFinite(numVal)) {
      throw new Error('Alert threshold value must be a valid number');
    }

    const alerts = this.readAlerts(userId);
    const alert = {
      id: 'ALT_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5).toUpperCase(),
      symbol: String(symbol).toUpperCase(),
      type,
      value: numVal,
      deltaThreshold: deltaThreshold !== null && deltaThreshold !== undefined ? Number(deltaThreshold) : null,
      autoAction: String(autoAction || 'NOTIFY_CONFIRM'),
      autoExecute: Boolean(autoExecute),
      sendEmail: Boolean(sendEmail),
      note: String(note || '').slice(0, 160),
      active: true,
      triggeredAt: null,
      createdAt: new Date().toISOString()
    };
    alerts.unshift(alert);
    this.writeAlerts(userId, alerts.slice(0, 100));
    return alert;
  }

  deleteAlert(userId, alertId) {
    const alerts = this.readAlerts(userId);
    const filtered = alerts.filter(a => a.id !== alertId);
    this.writeAlerts(userId, filtered);
    return { deleted: alerts.length !== filtered.length, alerts: filtered };
  }

  checkAlerts(userId, { symbol = 'NIFTY', spotPrice = 0, positions = [], pcr = 1, atmIv = 14.5, netDelta = null, userEmail = null } = {}) {
    const alerts = this.readAlerts(userId);
    const active = alerts.filter(a => a.active);
    if (active.length === 0) return [];

    const totalMtm = (positions || []).reduce((s, p) => s + (Number(p.unrealizedPnl) || 0), 0);
    const triggered = [];
    let changed = false;

    for (const a of active) {
      if ((a.type.startsWith('SPOT_') || a.type.startsWith('PCR_') || a.type.startsWith('IV_')) && a.symbol !== String(symbol).toUpperCase()) {
        continue;
      }

      let hit = false;
      let actual = 0;
      switch (a.type) {
        case 'SPOT_CROSS_ABOVE': hit = spotPrice > 0 && spotPrice >= a.value; actual = spotPrice; break;
        case 'SPOT_CROSS_BELOW': hit = spotPrice > 0 && spotPrice <= a.value; actual = spotPrice; break;
        case 'MTM_PROFIT_EXCEEDS':
        case 'PORTFOLIO_TARGET':
          hit = totalMtm >= a.value; actual = totalMtm; break;
        case 'MTM_LOSS_EXCEEDS':
        case 'PORTFOLIO_SL':
          hit = totalMtm <= -Math.abs(a.value); actual = totalMtm; break;
        case 'PCR_ABOVE': hit = pcr >= a.value; actual = pcr; break;
        case 'PCR_BELOW': hit = pcr <= a.value; actual = pcr; break;
        case 'IV_ABOVE': hit = atmIv >= a.value; actual = atmIv; break;
        case 'IV_BELOW': hit = atmIv <= a.value; actual = atmIv; break;
        case 'SPOT_AND_DELTA': {
          const spotOk = spotPrice > 0 && spotPrice >= a.value;
          const deltaOk = a.deltaThreshold === null || (netDelta !== null && Math.abs(Number(netDelta)) >= Math.abs(a.deltaThreshold));
          hit = spotOk && deltaOk;
          actual = spotPrice;
          break;
        }
      }

      if (hit) {
        a.active = false;
        a.triggeredAt = new Date().toISOString();
        a.triggeredValue = actual;
        changed = true;
        triggered.push({ ...a });

        if (a.sendEmail && userEmail && this.emailService?.sendAlertEmail) {
          this.emailService.sendAlertEmail(userEmail, a, actual).catch(() => {});
        }
      }
    }

    if (changed) {
      this.writeAlerts(userId, alerts);
    }
    return triggered;
  }
}

module.exports = AlertService;
