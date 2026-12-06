/**
 * Option Chain Component (Groww-Style Desktop Mirrored Layout)
 * Symmetric Call & Put columns around Strike with dual OI bars,
 * % change sub-labels, floating Spot divider pill, and hover trade actions.
 */

class OptionChainManager {
  constructor(tableBodyId, opts = {}) {
    this.tableBody = document.getElementById(tableBodyId);
    this.tableId = opts.tableId || 'optionChainTable';
    this.handler = opts.handler || 'window.app.handleChainAction';
    this.detailsChkId = opts.detailsChkId || 'chkShowChainDetails';
    this.chainData = null;
    this.showGreeks = true;
    this.onAddLegCallback = null;
  }

  render(chainData, showGreeks = false) {
    this.chainData = chainData;
    this.showGreeks = showGreeks;
    const isMobile = window.innerWidth <= 768;
    const showDetails = !isMobile || Boolean(document.getElementById(this.detailsChkId)?.checked);

    document.querySelectorAll(`#${this.tableId} .col-greek`).forEach(el => {
      el.style.display = showGreeks ? '' : 'none';
    });
    document.querySelectorAll(`#${this.tableId} .col-detail`).forEach(el => {
      el.style.display = showDetails ? '' : 'none';
    });

    if (!this.tableBody || !chainData || !Array.isArray(chainData.chain)) return;

    const spot = Number(chainData.spotPrice) || 0;
    const atmStrike = chainData.atmStrike;
    const maxOi = Math.max(1, ...chainData.chain.map(r => Math.max(r.ce.oi || 0, r.pe.oi || 0)));
    const spotInsertIdx = chainData.chain.findIndex(r => r.strike > spot);
    const sideCols = 1 + (showDetails ? 2 : 0) + (showGreeks ? 3 : 0);

    const detailStyle = showDetails ? '' : 'display:none;';
    const greekStyle = this.showGreeks ? '' : 'display:none;';

    const fmtPct = (side) => {
      const ltp = Number(side.ltp) || 0;
      const chg = Number(side.change) || 0;
      const prev = ltp - chg;
      const pct = prev > 0 ? (chg / prev) * 100 : 0;
      return {
        text: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
        cls: pct >= 0 ? 'text-success' : 'text-danger'
      };
    };

    const chgPct = Number(chainData.changePct) || 0;
    const chgPts = spot > 0 ? ((spot * chgPct) / 100).toFixed(2) : '0.00';
    const pillText = `${spot.toLocaleString('en-IN')} | ${chgPct >= 0 ? '+' : ''}${chgPts} (${chgPct >= 0 ? '+' : ''}${chgPct}%)`;

    const structKey = `${chainData.symbol}|${chainData.selectedExpiry}|${chainData.chain.length}|${showGreeks ? 1 : 0}|${showDetails ? 1 : 0}|${spotInsertIdx}`;
    if (this.renderedKey === structKey && this.tableBody.querySelector('tr.gd-chain-row')) {
      const spotPill = this.tableBody.querySelector('[data-spot-pill]');
      if (spotPill) spotPill.textContent = pillText;

      chainData.chain.forEach((row) => {
        const tr = this.tableBody.querySelector(`tr.gd-chain-row[data-strike="${row.strike}"]`);
        if (!tr) return;
        const ce = row.ce;
        const pe = row.pe;
        const cePct = fmtPct(ce);
        const pePct = fmtPct(pe);
        const ceOiPct = Math.min(100, Math.round(((ce.oi || 0) / maxOi) * 100));
        const peOiPct = Math.min(100, Math.round(((pe.oi || 0) / maxOi) * 100));
        const setTxt = (field, val) => {
          const el = tr.querySelector(`[data-field="${field}"]`);
          if (el && el.textContent !== String(val)) el.textContent = val;
        };
        setTxt('ce-gamma', ce.gamma);
        setTxt('ce-iv', ce.iv);
        setTxt('ce-theta', ce.theta);
        setTxt('ce-delta', ce.delta);
        setTxt('ce-oi', ce.oi.toLocaleString('en-IN'));
        setTxt('ce-chg-oi', `${ce.chgOi >= 0 ? '+' : ''}${ce.chgOi.toLocaleString('en-IN')}`);
        setTxt('ce-ltp', `₹${ce.ltp.toFixed(2)}`);
        const cePctEl = tr.querySelector('[data-field="ce-pct"]');
        if (cePctEl) {
          cePctEl.textContent = cePct.text;
          cePctEl.className = `gd-sub ${cePct.cls}`;
        }
        const ceBar = tr.querySelector('[data-field="ce-oi-bar"]');
        if (ceBar) ceBar.style.width = `${ceOiPct}%`;
        const peBar = tr.querySelector('[data-field="pe-oi-bar"]');
        if (peBar) peBar.style.width = `${peOiPct}%`;

        setTxt('pe-ltp', `₹${pe.ltp.toFixed(2)}`);
        const pePctEl = tr.querySelector('[data-field="pe-pct"]');
        if (pePctEl) {
          pePctEl.textContent = pePct.text;
          pePctEl.className = `gd-sub ${pePct.cls}`;
        }
        setTxt('pe-oi', pe.oi.toLocaleString('en-IN'));
        setTxt('pe-chg-oi', `${pe.chgOi >= 0 ? '+' : ''}${pe.chgOi.toLocaleString('en-IN')}`);
        setTxt('pe-delta', pe.delta);
        setTxt('pe-theta', pe.theta);
        setTxt('pe-iv', pe.iv);
        setTxt('pe-gamma', pe.gamma);
      });
      return;
    }

    let html = '';

    chainData.chain.forEach((row, idx) => {
      if (idx === spotInsertIdx) {
        html += `
          <tr class="chain-spot-divider-row">
            <td colspan="${sideCols}" class="chain-spot-divider-cell"><div class="chain-spot-divider-line"></div></td>
            <td class="chain-spot-divider-cell chain-spot-center-cell">
              <div class="chain-spot-divider-line">
                <span class="qc-spot-pill" data-spot-pill>${pillText}</span>
              </div>
            </td>
            <td colspan="${sideCols}" class="chain-spot-divider-cell"><div class="chain-spot-divider-line"></div></td>
          </tr>
        `;
      }

      const strike = row.strike;
      const isAtm = strike === atmStrike;
      const isItmCall = strike < spot;
      const isItmPut = strike > spot;
      const ce = row.ce;
      const pe = row.pe;

      const cePct = fmtPct(ce);
      const pePct = fmtPct(pe);
      const ceOiPct = Math.min(100, Math.round(((ce.oi || 0) / maxOi) * 100));
      const peOiPct = Math.min(100, Math.round(((pe.oi || 0) / maxOi) * 100));
      const ceChgClass = ce.chgOi >= 0 ? 'text-success' : 'text-danger';
      const peChgClass = pe.chgOi >= 0 ? 'text-success' : 'text-danger';

      const callRowClass = isItmCall ? 'itm-call' : '';
      const putRowClass = isItmPut ? 'itm-put' : '';

      html += `
        <tr class="gd-chain-row ${isAtm ? 'atm-row' : ''}" data-strike="${strike}">
          <!-- CALL SIDE (Mirrored) -->
          <td class="${callRowClass} col-greek" style="${greekStyle}" data-field="ce-gamma">${ce.gamma}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}" data-field="ce-iv">${ce.iv}</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}" data-field="ce-theta">${ce.theta}</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}" data-field="ce-delta">${ce.delta}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}">
            <div class="gd-stack-cell">
              <span data-field="ce-oi">${ce.oi.toLocaleString('en-IN')}</span>
              <span class="gd-sub ${ceChgClass}" data-field="ce-chg-oi">${ce.chgOi >= 0 ? '+' : ''}${ce.chgOi.toLocaleString('en-IN')}</span>
            </div>
          </td>
          <td class="${callRowClass}">
            <div class="gd-ltp-cell">
              <div class="gd-hover-actions">
                <button class="btn-mini-trade btn-buy-mini" title="Add BUY CE" onclick="${this.handler}('BUY','CE',${strike})">B</button>
                <button class="btn-mini-trade btn-sell-mini" title="Add SELL CE" onclick="${this.handler}('SELL','CE',${strike})">S</button>
                <button class="btn-mini-trade btn-paper-mini" title="Paper BUY CE" onclick="${this.handler}('PAPER','CE',${strike})">P</button>
              </div>
              <div class="gd-stack-cell">
                <strong data-field="ce-ltp">₹${ce.ltp.toFixed(2)}</strong>
                <span class="gd-sub ${cePct.cls}" data-field="ce-pct">${cePct.text}</span>
              </div>
            </div>
          </td>

          <!-- CENTER STRIKE + DUAL OI BAR -->
          <td class="gd-strike-cell ${isAtm ? 'atm' : ''}">
            <div class="gd-strike-wrap">
              <span>${strike.toLocaleString('en-IN')}</span>
              <div class="qc-oi-dual">
                <div class="qc-oi-left"><span data-field="ce-oi-bar" style="width:${ceOiPct}%"></span></div>
                <div class="qc-oi-right"><span data-field="pe-oi-bar" style="width:${peOiPct}%"></span></div>
              </div>
            </div>
          </td>

          <!-- PUT SIDE -->
          <td class="${putRowClass}" style="text-align:left;">
            <div class="gd-ltp-cell gd-ltp-left">
              <div class="gd-stack-cell" style="align-items:flex-start;">
                <strong data-field="pe-ltp">₹${pe.ltp.toFixed(2)}</strong>
                <span class="gd-sub ${pePct.cls}" data-field="pe-pct">${pePct.text}</span>
              </div>
              <div class="gd-hover-actions">
                <button class="btn-mini-trade btn-buy-mini" title="Add BUY PE" onclick="${this.handler}('BUY','PE',${strike})">B</button>
                <button class="btn-mini-trade btn-sell-mini" title="Add SELL PE" onclick="${this.handler}('SELL','PE',${strike})">S</button>
                <button class="btn-mini-trade btn-paper-mini" title="Paper BUY PE" onclick="${this.handler}('PAPER','PE',${strike})">P</button>
              </div>
            </div>
          </td>
          <td class="${putRowClass} col-detail" style="${detailStyle} text-align:left;">
            <div class="gd-stack-cell" style="align-items:flex-start;">
              <span data-field="pe-oi">${pe.oi.toLocaleString('en-IN')}</span>
              <span class="gd-sub ${peChgClass}" data-field="pe-chg-oi">${pe.chgOi >= 0 ? '+' : ''}${pe.chgOi.toLocaleString('en-IN')}</span>
            </div>
          </td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;" data-field="pe-delta">${pe.delta}</td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;" data-field="pe-theta">${pe.theta}</td>
          <td class="${putRowClass} col-detail" style="${detailStyle} text-align:left;" data-field="pe-iv">${pe.iv}</td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;" data-field="pe-gamma">${pe.gamma}</td>
        </tr>
      `;
    });

    this.renderedKey = structKey;
    this.tableBody.innerHTML = html;
  }
}
