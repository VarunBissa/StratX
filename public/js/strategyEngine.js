/**
 * Strategy Templates Engine
 * Generates popular option strategies automatically based on spot price and option chain.
 */

const StrategyTemplates = {
  // Get available strategy names
  getStrategyList() {
    return [
      { id: 'bull_call_spread', name: 'Bull Call Spread', type: 'Bullish', legs: 2 },
      { id: 'bear_put_spread', name: 'Bear Put Spread', type: 'Bearish', legs: 2 },
      { id: 'bull_put_spread', name: 'Bull Put Spread (Credit)', type: 'Bullish', legs: 2 },
      { id: 'bear_call_spread', name: 'Bear Call Spread (Credit)', type: 'Bearish', legs: 2 },
      { id: 'long_straddle', name: 'Long Straddle', type: 'High Volatility', legs: 2 },
      { id: 'short_straddle', name: 'Short Straddle', type: 'Theta Decay', legs: 2 },
      { id: 'long_strangle', name: 'Long Strangle', type: 'High Volatility', legs: 2 },
      { id: 'short_strangle', name: 'Short Strangle', type: 'Theta Decay', legs: 2 },
      { id: 'iron_condor', name: 'Iron Condor', type: 'Rangebound', legs: 4 },
      { id: 'iron_butterfly', name: 'Iron Butterfly', type: 'Rangebound', legs: 4 },
      { id: 'call_ratio_spread', name: 'Call Ratio Spread (1:2)', type: 'Neutral to Bullish', legs: 2 },
      { id: 'put_ratio_spread', name: 'Put Ratio Spread (1:2)', type: 'Neutral to Bearish', legs: 2 }
    ];
  },

  // Build legs for a strategy
  createStrategy(strategyId, spotPrice, strikeGap, chainData, expiry) {
    const atmStrike = Math.round(spotPrice / strikeGap) * strikeGap;
    const legs = [];

    // Helper to find quote from chain
    const getOptionQuote = (strike, type) => {
      if (chainData && Array.isArray(chainData.chain)) {
        const row = chainData.chain.find(r => r.strike === strike);
        if (row) {
          const side = type === 'CE' ? row.ce : row.pe;
          return { price: side.ltp, iv: side.iv };
        }
      }
      // Fallback estimate
      const dist = Math.abs(strike - spotPrice);
      const estPrice = Math.max(10, (type === 'CE' && strike < spotPrice) || (type === 'PE' && strike > spotPrice) ? dist + 45 : 65 - dist * 0.15);
      return { price: parseFloat(estPrice.toFixed(2)), iv: 14.5 };
    };

    const expStr = expiry || chainData?.selectedExpiry || 'Current';

    switch (strategyId) {
      case 'bull_call_spread': {
        // Buy ATM Call, Sell OTM Call (+1 strike gap)
        const buyStrike = atmStrike;
        const sellStrike = atmStrike + strikeGap;
        const q1 = getOptionQuote(buyStrike, 'CE');
        const q2 = getOptionQuote(sellStrike, 'CE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'CE',
          strike: buyStrike,
          expiry: expStr,
          lots: 1,
          price: q1.price,
          iv: q1.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'CE',
          strike: sellStrike,
          expiry: expStr,
          lots: 1,
          price: q2.price,
          iv: q2.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'bear_put_spread': {
        // Buy ATM Put, Sell OTM Put (-1 strike gap)
        const buyStrike = atmStrike;
        const sellStrike = atmStrike - strikeGap;
        const q1 = getOptionQuote(buyStrike, 'PE');
        const q2 = getOptionQuote(sellStrike, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'PE',
          strike: buyStrike,
          expiry: expStr,
          lots: 1,
          price: q1.price,
          iv: q1.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'PE',
          strike: sellStrike,
          expiry: expStr,
          lots: 1,
          price: q2.price,
          iv: q2.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'bull_put_spread': {
        // Credit Spread: Sell OTM Put (-1 gap), Buy further OTM Put (-2 gap)
        const sellStrike = atmStrike - strikeGap;
        const buyStrike = atmStrike - (strikeGap * 2);
        const q1 = getOptionQuote(sellStrike, 'PE');
        const q2 = getOptionQuote(buyStrike, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'SELL',
          optionType: 'PE',
          strike: sellStrike,
          expiry: expStr,
          lots: 1,
          price: q1.price,
          iv: q1.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'BUY',
          optionType: 'PE',
          strike: buyStrike,
          expiry: expStr,
          lots: 1,
          price: q2.price,
          iv: q2.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'bear_call_spread': {
        // Credit Spread: Sell OTM Call (+1 gap), Buy further OTM Call (+2 gap)
        const sellStrike = atmStrike + strikeGap;
        const buyStrike = atmStrike + (strikeGap * 2);
        const q1 = getOptionQuote(sellStrike, 'CE');
        const q2 = getOptionQuote(buyStrike, 'CE');

        legs.push({
          id: 'leg_1',
          action: 'SELL',
          optionType: 'CE',
          strike: sellStrike,
          expiry: expStr,
          lots: 1,
          price: q1.price,
          iv: q1.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'BUY',
          optionType: 'CE',
          strike: buyStrike,
          expiry: expStr,
          lots: 1,
          price: q2.price,
          iv: q2.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'long_straddle': {
        // Buy ATM Call + Buy ATM Put
        const qCe = getOptionQuote(atmStrike, 'CE');
        const qPe = getOptionQuote(atmStrike, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'CE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qCe.price,
          iv: qCe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'BUY',
          optionType: 'PE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qPe.price,
          iv: qPe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'short_straddle': {
        // Sell ATM Call + Sell ATM Put
        const qCe = getOptionQuote(atmStrike, 'CE');
        const qPe = getOptionQuote(atmStrike, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'SELL',
          optionType: 'CE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qCe.price,
          iv: qCe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'PE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qPe.price,
          iv: qPe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'long_strangle': {
        // Buy OTM Call (+1 gap) + Buy OTM Put (-1 gap)
        const strikeCe = atmStrike + strikeGap;
        const strikePe = atmStrike - strikeGap;
        const qCe = getOptionQuote(strikeCe, 'CE');
        const qPe = getOptionQuote(strikePe, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'CE',
          strike: strikeCe,
          expiry: expStr,
          lots: 1,
          price: qCe.price,
          iv: qCe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'BUY',
          optionType: 'PE',
          strike: strikePe,
          expiry: expStr,
          lots: 1,
          price: qPe.price,
          iv: qPe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'short_strangle': {
        // Sell OTM Call (+1 gap) + Sell OTM Put (-1 gap)
        const strikeCe = atmStrike + strikeGap;
        const strikePe = atmStrike - strikeGap;
        const qCe = getOptionQuote(strikeCe, 'CE');
        const qPe = getOptionQuote(strikePe, 'PE');

        legs.push({
          id: 'leg_1',
          action: 'SELL',
          optionType: 'CE',
          strike: strikeCe,
          expiry: expStr,
          lots: 1,
          price: qCe.price,
          iv: qCe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'PE',
          strike: strikePe,
          expiry: expStr,
          lots: 1,
          price: qPe.price,
          iv: qPe.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'iron_condor': {
        // 4 Legs:
        // Buy OTM Put (-2 gap), Sell OTM Put (-1 gap)
        // Sell OTM Call (+1 gap), Buy OTM Call (+2 gap)
        const putBuyStrike = atmStrike - (strikeGap * 2);
        const putSellStrike = atmStrike - strikeGap;
        const callSellStrike = atmStrike + strikeGap;
        const callBuyStrike = atmStrike + (strikeGap * 2);

        const qPb = getOptionQuote(putBuyStrike, 'PE');
        const qPs = getOptionQuote(putSellStrike, 'PE');
        const qCs = getOptionQuote(callSellStrike, 'CE');
        const qCb = getOptionQuote(callBuyStrike, 'CE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'PE',
          strike: putBuyStrike,
          expiry: expStr,
          lots: 1,
          price: qPb.price,
          iv: qPb.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'PE',
          strike: putSellStrike,
          expiry: expStr,
          lots: 1,
          price: qPs.price,
          iv: qPs.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_3',
          action: 'SELL',
          optionType: 'CE',
          strike: callSellStrike,
          expiry: expStr,
          lots: 1,
          price: qCs.price,
          iv: qCs.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_4',
          action: 'BUY',
          optionType: 'CE',
          strike: callBuyStrike,
          expiry: expStr,
          lots: 1,
          price: qCb.price,
          iv: qCb.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      case 'iron_butterfly': {
        // Sell ATM Call + ATM Put, Buy OTM Call (+2 gap) + OTM Put (-2 gap)
        const putBuyStrike = atmStrike - (strikeGap * 2);
        const callBuyStrike = atmStrike + (strikeGap * 2);

        const qPb = getOptionQuote(putBuyStrike, 'PE');
        const qPs = getOptionQuote(atmStrike, 'PE');
        const qCs = getOptionQuote(atmStrike, 'CE');
        const qCb = getOptionQuote(callBuyStrike, 'CE');

        legs.push({
          id: 'leg_1',
          action: 'BUY',
          optionType: 'PE',
          strike: putBuyStrike,
          expiry: expStr,
          lots: 1,
          price: qPb.price,
          iv: qPb.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_2',
          action: 'SELL',
          optionType: 'PE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qPs.price,
          iv: qPs.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_3',
          action: 'SELL',
          optionType: 'CE',
          strike: atmStrike,
          expiry: expStr,
          lots: 1,
          price: qCs.price,
          iv: qCs.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        legs.push({
          id: 'leg_4',
          action: 'BUY',
          optionType: 'CE',
          strike: callBuyStrike,
          expiry: expStr,
          lots: 1,
          price: qCb.price,
          iv: qCb.iv,
          daysToExpiry: chainData?.daysToExpiry || 7
        });
        break;
      }

      default:
        console.warn('Unknown strategy template:', strategyId);
        break;
    }

    return legs;
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = StrategyTemplates;
}
