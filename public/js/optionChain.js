/**
 * Option Chain Component (Groww-Style Desktop Mirrored Layout)
 * Symmetric Call & Put columns around Strike with dual OI bars,
 * % change sub-labels, floating Spot divider pill, and hover trade actions.
 */

class OptionChainManager {
  constructor(tableBodyId) {
    this.tableBody = document.getElementById(tableBodyId);
    this.chainData = null;
    this.showGreeks = true;
    this.onAddLegCallback = null;
  }

  render(chainData, showGreeks = false) {
    this.chainData = chainData;
    this.showGreeks = showGreeks;
    const isMobile = window.innerWidth <= 768;
    const showDetails = !isMobile || Boolean(document.getElementById('chkShowChainDetails')?.checked);

    document.querySelectorAll('#optionChainTable .col-greek').forEach(el => {
      el.style.display = showGreeks ? '' : 'none';
    });
    document.querySelectorAll('#optionChainTable .col-detail').forEach(el => {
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

    let html = '';

    chainData.chain.forEach((row, idx) => {
      if (idx === spotInsertIdx) {
        const chgPct = Number(chainData.changePct) || 0;
        const chgPts = spot > 0 ? ((spot * chgPct) / 100).toFixed(2) : '0.00';
        const pillText = `${spot.toLocaleString('en-IN')} | ${chgPct >= 0 ? '+' : ''}${chgPts} (${chgPct >= 0 ? '+' : ''}${chgPct}%)`;
        html += `
          <tr class="chain-spot-divider-row">
            <td colspan="${sideCols}" class="chain-spot-divider-cell"><div class="chain-spot-divider-line"></div></td>
            <td class="chain-spot-divider-cell chain-spot-center-cell">
              <div class="chain-spot-divider-line">
                <span class="qc-spot-pill">${pillText}</span>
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
        <tr class="gd-chain-row ${isAtm ? 'atm-row' : ''}">
          <!-- CALL SIDE (Mirrored) -->
          <td class="${callRowClass} col-greek" style="${greekStyle}">${ce.gamma}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}">${ce.iv}</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}">${ce.theta}</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}">${ce.delta}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}">
            <div class="gd-stack-cell">
              <span>${ce.oi.toLocaleString('en-IN')}</span>
              <span class="gd-sub ${ceChgClass}">${ce.chgOi >= 0 ? '+' : ''}${ce.chgOi.toLocaleString('en-IN')}</span>
            </div>
          </td>
          <td class="${callRowClass}">
            <div class="gd-ltp-cell">
              <div class="gd-hover-actions">
                <button class="btn-mini-trade btn-buy-mini" title="Add BUY CE" onclick="window.app.quickAddLegFromChain('BUY','CE',${strike},${ce.ltp},${ce.iv})">B</button>
                <button class="btn-mini-trade btn-sell-mini" title="Add SELL CE" onclick="window.app.quickAddLegFromChain('SELL','CE',${strike},${ce.ltp},${ce.iv})">S</button>
                <button class="btn-mini-trade btn-paper-mini" title="Paper BUY CE" onclick="window.app.paperTrading.placeSingleOrder({action:'BUY',optionType:'CE',strike:${strike},price:${ce.ltp},iv:${ce.iv}})">P</button>
              </div>
              <div class="gd-stack-cell">
                <strong>₹${ce.ltp.toFixed(2)}</strong>
                <span class="gd-sub ${cePct.cls}">${cePct.text}</span>
              </div>
            </div>
          </td>

          <!-- CENTER STRIKE + DUAL OI BAR -->
          <td class="gd-strike-cell ${isAtm ? 'atm' : ''}">
            <div class="gd-strike-wrap">
              <span>${strike.toLocaleString('en-IN')}</span>
              <div class="qc-oi-dual">
                <div class="qc-oi-left"><span style="width:${ceOiPct}%"></span></div>
                <div class="qc-oi-right"><span style="width:${peOiPct}%"></span></div>
              </div>
            </div>
          </td>

          <!-- PUT SIDE -->
          <td class="${putRowClass}" style="text-align:left;">
            <div class="gd-ltp-cell gd-ltp-left">
              <div class="gd-stack-cell" style="align-items:flex-start;">
                <strong>₹${pe.ltp.toFixed(2)}</strong>
                <span class="gd-sub ${pePct.cls}">${pePct.text}</span>
              </div>
              <div class="gd-hover-actions">
                <button class="btn-mini-trade btn-buy-mini" title="Add BUY PE" onclick="window.app.quickAddLegFromChain('BUY','PE',${strike},${pe.ltp},${pe.iv})">B</button>
                <button class="btn-mini-trade btn-sell-mini" title="Add SELL PE" onclick="window.app.quickAddLegFromChain('SELL','PE',${strike},${pe.ltp},${pe.iv})">S</button>
                <button class="btn-mini-trade btn-paper-mini" title="Paper BUY PE" onclick="window.app.paperTrading.placeSingleOrder({action:'BUY',optionType:'PE',strike:${strike},price:${pe.ltp},iv:${pe.iv}})">P</button>
              </div>
            </div>
          </td>
          <td class="${putRowClass} col-detail" style="${detailStyle} text-align:left;">
            <div class="gd-stack-cell" style="align-items:flex-start;">
              <span>${pe.oi.toLocaleString('en-IN')}</span>
              <span class="gd-sub ${peChgClass}">${pe.chgOi >= 0 ? '+' : ''}${pe.chgOi.toLocaleString('en-IN')}</span>
            </div>
          </td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;">${pe.delta}</td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;">${pe.theta}</td>
          <td class="${putRowClass} col-detail" style="${detailStyle} text-align:left;">${pe.iv}</td>
          <td class="${putRowClass} col-greek" style="${greekStyle} text-align:left;">${pe.gamma}</td>
        </tr>
      `;
    });

    this.tableBody.innerHTML = html;
  }
}
