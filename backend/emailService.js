const dns = require('dns');
const fs = require('fs');
const net = require('net');
const path = require('path');
const nodemailer = require('nodemailer');

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const LOGO_PNG_PATH = path.join(__dirname, '..', 'public', 'images', 'stratx-logo.png');

class EmailService {
  constructor() {
    this.transporter = null;
    this.transporterKey = '';
    this.resolvedHostIp = null;
    this.resolvedAt = 0;
  }

  isConfigured() {
    return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
  }

  async resolveIpv4Host(hostname) {
    if (net.isIP(hostname)) return hostname;
    if (this.resolvedHostIp && (Date.now() - this.resolvedAt) < 5 * 60 * 1000) {
      return this.resolvedHostIp;
    }
    try {
      const addrs = await dns.promises.resolve4(hostname);
      if (addrs && addrs.length > 0) {
        this.resolvedHostIp = addrs[0];
        this.resolvedAt = Date.now();
        return this.resolvedHostIp;
      }
    } catch (_) {
      const res = await dns.promises.lookup(hostname, { family: 4 });
      if (res && res.address) {
        this.resolvedHostIp = res.address;
        this.resolvedAt = Date.now();
        return this.resolvedHostIp;
      }
    }
    return hostname;
  }

  async getTransporter() {
    const originalHost = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
    const port = Number(process.env.SMTP_PORT || 587);
    const targetHost = await this.resolveIpv4Host(originalHost);
    const smtpUser = (process.env.SMTP_USER || '').trim();
    const smtpPass = (process.env.SMTP_PASS || '').trim();
    const key = `${targetHost}:${port}:${smtpUser}:${smtpPass.length}`;

    if (this.transporter && this.transporterKey === key) {
      return this.transporter;
    }

    if (this.transporter && typeof this.transporter.close === 'function') {
      try { this.transporter.close(); } catch (_) {}
    }

    this.transporterKey = key;
    this.transporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 3,
      maxMessages: 50,
      host: targetHost,
      port,
      secure: port === 465,
      tls: {
        servername: originalHost
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
      auth: {
        user: smtpUser,
        pass: smtpPass
      }
    });
    return this.transporter;
  }

  buildOtpEmailHtml(otp, purpose, firstName) {
    const isReset = purpose === 'reset';
    const heading = isReset ? 'Password Reset Verification' : 'Verify Your Email Address';
    const subtitle = isReset
      ? 'Use the one-time verification code below to reset your StratX Options Terminal password.'
      : 'Use the one-time verification code below to complete your StratX Options Terminal registration.';

    const digits = String(otp).padStart(6, '0').slice(0, 6).split('');
    const digitCells = digits
      .map(
        d => `
          <td align="center" style="padding: 0 4px;">
            <div style="width: 44px; height: 52px; line-height: 52px; background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: 24px; font-weight: 700; color: #1d4ed8; text-align: center;">
              ${d}
            </div>
          </td>
        `
      )
      .join('');

    const hasLogo = fs.existsSync(LOGO_PNG_PATH);
    const logoImg = hasLogo
      ? `<img src="cid:stratxlogo" alt="StratX" width="34" height="34" style="display: block; width: 34px; height: 34px; border: 0;" />`
      : '';

    return `
      <!DOCTYPE html>
      <html>
      <body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f1f5f9; padding: 32px 16px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 500px; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);">
                <!-- Branded Dark Navy Header -->
                <tr>
                  <td style="background-color: #0f172a; padding: 20px 28px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        ${hasLogo ? `<td style="padding-right: 12px; vertical-align: middle;">${logoImg}</td>` : ''}
                        <td style="vertical-align: middle;">
                          <div style="font-size: 18px; font-weight: 800; letter-spacing: 0.6px; color: #ffffff; line-height: 1.1;">
                            STRAT<span style="color: #3b82f6;">X</span>
                          </div>
                          <div style="font-size: 10px; font-weight: 700; letter-spacing: 1.6px; color: #94a3b8; margin-top: 2px;">
                            OPTIONS TERMINAL
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Main Body -->
                <tr>
                  <td style="padding: 28px 28px 24px;">
                    <h1 style="margin: 0 0 10px; font-size: 20px; font-weight: 700; color: #0f172a;">
                      ${heading}
                    </h1>
                    <p style="margin: 0 0 24px; font-size: 14.5px; line-height: 1.6; color: #475569;">
                      Hi <strong style="color: #0f172a;">${firstName}</strong>,<br>
                      ${subtitle}
                    </p>

                    <!-- 6-Digit OTP Boxes -->
                    <table role="presentation" align="center" cellspacing="0" cellpadding="0" border="0" style="margin: 0 auto 24px;">
                      <tr>
                        ${digitCells}
                      </tr>
                    </table>

                    <!-- Security Notice Pill -->
                    <div style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px 14px; font-size: 12.5px; color: #92400e; text-align: center;">
                      Expires in <strong>10 minutes</strong> &bull; Never share this code with anyone.
                    </div>
                  </td>
                </tr>

                <!-- Footer -->
                <tr>
                  <td style="padding: 16px 28px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center;">
                    <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5;">
                      StratX Options Terminal &bull; Automated Security Notice<br>
                      If you didn't request this verification code, you can safely ignore this email.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `;
  }

  async sendOtpEmail(toEmail, otp, purpose = 'register', firstName = 'Trader') {
    const isReset = purpose === 'reset';
    const subject = isReset
      ? 'StratX Terminal — Password Reset OTP'
      : 'StratX Terminal — Verify Your Email (OTP)';
    const subtitle = isReset
      ? 'Use the one-time verification code below to reset your StratX Options Terminal password.'
      : 'Use the one-time verification code below to complete your StratX Options Terminal registration.';

    const text = `Hi ${firstName},\n\n${subtitle}\n\nYour OTP: ${otp}\n\nThis OTP expires in 10 minutes. Never share this code with anyone.`;

    if (!this.isConfigured()) {
      console.warn(`[EmailService] SMTP_USER/SMTP_PASS not set in .env. [DEV OTP FALLBACK] (${purpose}) for ${toEmail}: ${otp}`);
      return { delivered: false, devFallback: true };
    }

    const from = process.env.SMTP_FROM || `"StratX Terminal" <${process.env.SMTP_USER}>`;
    const transporter = await this.getTransporter();
    const attachments = fs.existsSync(LOGO_PNG_PATH)
      ? [{ filename: 'stratx-logo.png', path: LOGO_PNG_PATH, cid: 'stratxlogo' }]
      : [];

    await transporter.sendMail({
      from,
      to: toEmail,
      subject,
      text,
      html: this.buildOtpEmailHtml(otp, purpose, firstName),
      attachments
    });
    return { delivered: true, devFallback: false };
  }

  async sendAlertEmail(toEmail, alert, actualValue) {
    if (!this.isConfigured() || !toEmail) return { delivered: false };
    const from = process.env.SMTP_FROM || `"StratX Terminal" <${process.env.SMTP_USER}>`;
    const transporter = await this.getTransporter();
    const cond = String(alert.type || '').replace(/_/g, ' ');
    const subject = `StratX Alert: ${alert.symbol} ${cond} ${alert.value}`;
    const text = `StratX Market/Paper Alert Triggered\n\nSymbol: ${alert.symbol}\nCondition: ${cond} ${alert.value}\nActual Value: ${actualValue}\nTriggered At: ${alert.triggeredAt}\n\n(Virtual Paper Trading Terminal - No Real Money)`;
    await transporter.sendMail({ from, to: toEmail, subject, text });
    return { delivered: true };
  }
}

module.exports = new EmailService();
