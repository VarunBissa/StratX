/**
 * Option Chain Component
 * High density institutional option chain with strike ladder,
 * Call & Put Open Interest bars, Greeks, and One-Click trade action.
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
    const sideSpan = 1 + (showDetails ? 4 : 0) + (showGreeks ? 2 : 0);

    const callHdr = document.getElementById('callSuperHeader');
    const putHdr = document.getElementById('putSuperHeader');
    if (callHdr) callHdr.setAttribute('colspan', String(sideSpan));
    if (putHdr) putHdr.setAttribute('colspan', String(sideSpan));

    document.querySelectorAll('.col-greek').forEach(el => {
      el.style.display = showGreeks ? '' : 'none';
    });
    document.querySelectorAll('.col-detail').forEach(el => {
      el.style.display = showDetails ? '' : 'none';
    });

    if (!this.tableBody || !chainData || !Array.isArray(chainData.chain)) return;

    const spot = chainData.spotPrice;
    const atmStrike = chainData.atmStrike;
    const maxCeOi = Math.max(...chainData.chain.map(r => r.ce.oi || 1));
    const maxPeOi = Math.max(...chainData.chain.map(r => r.pe.oi || 1));

    let html = '';

    chainData.chain.forEach(row => {
      const strike = row.strike;
      const isAtm = strike === atmStrike;
      const isItmCall = strike < spot;
      const isItmPut = strike > spot;

      const ce = row.ce;
      const pe = row.pe;

      // OI Percentage bar widths
      const ceOiBarWidth = Math.min(100, Math.round((ce.oi / maxCeOi) * 100));
      const peOiBarWidth = Math.min(100, Math.round((pe.oi / maxPeOi) * 100));

      const ceChgClass = ce.chgOi >= 0 ? 'text-success' : 'text-danger';
      const peChgClass = pe.chgOi >= 0 ? 'text-success' : 'text-danger';

      const callRowClass = isItmCall ? 'itm-call' : '';
      const putRowClass = isItmPut ? 'itm-put' : '';

      const detailStyle = showDetails ? '' : 'display:none;';
      const greekStyle = this.showGreeks ? '' : 'display:none;';

      html += `
        <tr class="${isAtm ? 'atm-row' : ''}">
          <!-- CALL SIDE -->
          <td class="${callRowClass} col-detail" style="${detailStyle}">
            <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px;">
              <span>${ce.oi.toLocaleString('en-IN')}</span>
              <div style="width:${ceOiBarWidth * 0.4}px; height:4px; background:rgba(46,160,67,0.6); border-radius:1px;"></div>
            </div>
          </td>
          <td class="${callRowClass} ${ceChgClass} col-detail" style="${detailStyle}">${ce.chgOi >= 0 ? '+' : ''}${ce.chgOi.toLocaleString('en-IN')}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}">${ce.volume.toLocaleString('en-IN')}</td>
          <td class="${callRowClass} col-detail" style="${detailStyle}">${ce.iv}%</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}">${ce.delta}</td>
          <td class="${callRowClass} col-greek" style="${greekStyle}">${ce.theta}</td>
          <td class="${callRowClass}">
            <div class="ltp-trade-cell">
              <strong>₹${ce.ltp}</strong>
              <button class="btn-mini-trade btn-buy-mini" title="Add BUY CE leg to basket" onclick="window.app.quickAddLegFromChain('BUY', 'CE', ${strike}, ${ce.ltp}, ${ce.iv})">B</button>
              <button class="btn-mini-trade btn-sell-mini" title="Add SELL CE leg to basket" onclick="window.app.quickAddLegFromChain('SELL', 'CE', ${strike}, ${ce.ltp}, ${ce.iv})">S</button>
              <button class="btn-mini-trade btn-paper-mini" title="Instant 1-lot Paper BUY" onclick="window.app.paperTrading.placeSingleOrder({action:'BUY',optionType:'CE',strike:${strike},price:${ce.ltp},iv:${ce.iv}})">P</button>
            </div>
          </td>

          <!-- STRIKE LADDER -->
          <td class="strike-cell ${isAtm ? 'atm' : ''}">
            ${strike.toLocaleString('en-IN')} ${isAtm ? '• ATM' : ''}
          </td>

          <!-- PUT SIDE -->
          <td class="${putRowClass}">
            <div class="ltp-trade-cell" style="justify-content:flex-start;">
              <button class="btn-mini-trade btn-paper-mini" title="Instant 1-lot Paper BUY" onclick="window.app.paperTrading.placeSingleOrder({action:'BUY',optionType:'PE',strike:${strike},price:${pe.ltp},iv:${pe.iv}})">P</button>
              <button class="btn-mini-trade btn-buy-mini" title="Add BUY PE leg to basket" onclick="window.app.quickAddLegFromChain('BUY', 'PE', ${strike}, ${pe.ltp}, ${pe.iv})">B</button>
              <button class="btn-mini-trade btn-sell-mini" title="Add SELL PE leg to basket" onclick="window.app.quickAddLegFromChain('SELL', 'PE', ${strike}, ${pe.ltp}, ${pe.iv})">S</button>
              <strong>₹${pe.ltp}</strong>
            </div>
          </td>
          <td class="${putRowClass} col-greek" style="${greekStyle}">${pe.delta}</td>
          <td class="${putRowClass} col-greek" style="${greekStyle}">${pe.theta}</td>
          <td class="${putRowClass} col-detail" style="${detailStyle}">${pe.iv}%</td>
          <td class="${putRowClass} col-detail" style="${detailStyle}">${pe.volume.toLocaleString('en-IN')}</td>
          <td class="${putRowClass} ${peChgClass} col-detail" style="${detailStyle}">${pe.chgOi >= 0 ? '+' : ''}${pe.chgOi.toLocaleString('en-IN')}</td>
          <td class="${putRowClass} col-detail" style="${detailStyle}">
            <div style="display:flex; align-items:center; justify-content:flex-start; gap:6px;">
              <div style="width:${peOiBarWidth * 0.4}px; height:4px; background:rgba(248,81,73,0.6); border-radius:1px;"></div>
              <span>${pe.oi.toLocaleString('en-IN')}</span>
            </div>
          </td>
        </tr>
      `;
    });

    this.tableBody.innerHTML = html;
  }
}
