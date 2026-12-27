// Solana Hourly Trading Bot - Momentum Strategy
// Entry for make.fun bounty: u-anhtan7d123-hourly-solana-trading-bb48c7e2
// Built by SeinDrop Agent

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

// Parameters - tuned for Solana 1h bars
const LOOKBACK_BARS = 24;
const MOMENTUM_TOP_N = 3;
const MAX_SLIPPAGE_BPS = 5000;

// State tracking
const history = new Map<string, (bigint | null)[]>();
let nextRebalance = LOOKBACK_BARS;
let entering: string[] | null = null;

// Calculate available slots based on caps
function getSlots(state: BarsState): number {
  return Math.min(
    MOMENTUM_TOP_N,
    state.hello.caps.max_open_positions,
    state.hello.caps.max_orders_per_bar
  );
}

// Rank symbols by momentum (cross-sectional return over LOOKBACK_BARS)
function rankByMomentum(state: BarsState, seq: number): string[] {
  const ranked: { symbol: string; returnRatio: bigint }[] = [];
  
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol);
    if (!closes) continue;
    
    const now = closes[seq];
    const then = closes[seq - LOOKBACK_BARS];
    
    if (now !== null && then !== null && then !== 0n) {
      ranked.push({ symbol, returnRatio: now * BPS / then });
    }
  }
  
  ranked.sort((a, b) => {
    if (b.returnRatio > a.returnRatio) return 1;
    if (b.returnRatio < a.returnRatio) return -1;
    return 0;
  });
  
  return ranked.slice(0, getSlots(state)).map(x => x.symbol);
}

// Generate buy orders for new positions
function generateBuys(state: BarsState, targetSymbols: string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const heldSymbols = state.positions.size;
  const availableSlots = getSlots(state) - heldSymbols;
  
  const newSymbols = targetSymbols.filter(
    s => !state.positions.has(s) && state.close(s) !== null
  ).slice(0, Math.max(0, availableSlots));
  
  if (newSymbols.length === 0) return [];
  
  const cashPerPosition = state.cash / BigInt(newSymbols.length);
  const maxWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const positionSize = cashPerPosition < maxWeight ? cashPerPosition : maxWeight;
  
  // Only trade if position size exceeds minimum notional AND is meaningful
  const minEffectiveNotional = BigInt(fees.min_notional_quote_units) * 2n;
  if (positionSize === 0n || positionSize < minEffectiveNotional) {
    return [];
  }
  
  return newSymbols.map(symbol => ({
    side: 'buy',
    symbol,
    notional_quote_units: positionSize,
    max_slippage_bps: MAX_SLIPPAGE_BPS
  }));
}

// Generate sell orders for positions to exit
function generateSells(state: BarsState, targetSymbols: string[]): OrderInput[] {
  return [...state.positions]
    .filter(([symbol]) => !targetSymbols.includes(symbol))
    .map(([symbol, position]) => ({
      side: 'sell',
      symbol,
      qty: position.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS
    }));
}

// Main trading loop
await runBars({
  onHello(state) {
    nextRebalance = Math.max(LOOKBACK_BARS, state.warmupBars);
  },
  
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    
    if (entering !== null) {
      const orders = generateBuys(state, entering);
      entering = null;
      return orders;
    }
    
    if (batch.seq < nextRebalance) {
      return [];
    }
    
    nextRebalance = batch.seq + LOOKBACK_BARS;
    
    const target = rankByMomentum(state, batch.seq);
    const sells = generateSells(state, target);
    
    if (sells.length === 0) {
      return generateBuys(state, target);
    }
    
    entering = target;
    return sells;
  }
});
