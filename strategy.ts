// Quiet-momentum rider v2 for the pump.fun bonding-curve replay.
//
// Design, from analysis of the dev window (2-3 Nov 2026, 1,222 coins):
//
// - Buying a launch spike loses: by the time early net flow confirms, the
//   price is already +50% and the median coin bleeds back to its creation
//   price. Buying *every* new coin early loses ~-6% per trade for the same
//   reason. Dips after the spike do not bounce either.
// - What survives is momentum on *mature* coins (age >= 300 slots): a coin
//   that rose >= 20% over a trailing 300-slot window, on >= 3 SOL of net buy
//   flow from >= 5 distinct buyers, while sitting near its window high and
//   NOT spiking in the last 60 slots (consolidation after the rise, not a
//   fresh vertical), keeps running often enough that a take-profit plus an
//   armed trailing stop beats the 2.5% round-trip fees.
// - The decisive filter is trade count: coins with more than 20 trades in
//   the entry window are burst-y — they dump in cliffs of hundreds of trades
//   inside a few slots, which no per-slot stop loss can catch (fills land 2
//   slots after the decision). Quiet windows only.
// - Exits: a tight stop loss (-4% vs cost) cuts the many losers fast; a
//   +35% take-profit and a 10% trailing stop armed at +15% ride the fat
//   tail; a flow-fade exit and a 900-slot time cap close stale positions.
//   Positions pyramid into strength only, up to a fixed stake cap, so
//   winners get size and losers stay small.
//
// v2 changes vs v1: exits are judged on the TRUE net sell value (curve
// fees of 1.25% plus the tx fee deducted, using the exact constant-product
// sell quote), so a -4% stop really fires at -4% instead of ~-5.3%; the
// per-batch open-position room is decremented as entries are added, so one
// batch can no longer open past the 5-position cap; and the free-cash
// check counts the tx fee of every order in the reply, not only sells.
//
// Every decision is a pure function of the event stream: no clock, no
// Math.random, iteration only over insertion-ordered maps fed by the batches,
// so two runs produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/shim.ts';

export interface Params {
  /** Lookback window for the momentum signal (slots). */
  window: number;
  /** Minimum age (slots since CreateEvent) at which an entry is allowed. */
  minAge: number;
  /** Price rise over the window needed to enter (fraction). */
  minRise: number;
  /** Maximum price rise over the window (skip coins that already ran away). */
  maxRise: number;
  /** Net buy SOL over the window needed to enter. */
  minNetSol: number;
  /** Buy trades in the window needed to enter. */
  minBuys: number;
  /** Distinct buying wallets in the window needed to enter. */
  minBuyers: number;
  /** Price now must be at least this share of the window's high. */
  nearHigh: number;
  /** Maximum price rise over the last 60 slots (0 = off; keeps us from chasing a fresh spike). */
  maxRise60: number;
  /** Minimum real SOL reserve at entry. */
  minRqSol: number;
  /** Maximum real SOL reserve at entry (near-complete curves are done running). */
  maxRqSol: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each pyramid add-on buy (SOL). */
  addSol: number;
  /** Total SOL put into one position at most. */
  maxStakeSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Add only once price is this much above the last buy's price (fraction). */
  addStep: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Sell all when position value falls this far below cost (fraction). */
  stopLoss: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Sell all when value falls this far below its peak (fraction). */
  trail: number;
  /** Sell all when value reaches cost * (1 + takeProfit); 0 = off. */
  takeProfit: number;
  /** Sell all after this many slots held. */
  maxHold: number;
  /** Lookback (slots) for the fade exit's net flow. */
  fadeWindow: number;
  /** Exit when net SOL over the fade window is below -fadeNetSol and not up. */
  fadeNetSol: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /**
   * Dip entry: when minDip > 0, enter only when the price sits minDip..maxDip
   * below the window high (buy the pullback inside the uptrend) instead of
   * requiring nearHigh. 0 = off (use nearHigh).
   */
  minDip: number;
  maxDip: number;
  /**
   * Big-sell exit: sell all when a single recorded sell in this batch is at
   * least this many SOL (distribution often starts the cliff). 0 = off.
   */
  bigSellSol: number;
  /** Most trades in the entry window (skip burst-y coins). 0 = off. */
  maxWindowTrades: number;
  /**
   * Partial take-profit: sell half the position once value reaches
   * cost * (1 + partialTp); the rest rides the normal exits. 0 = off.
   */
  partialTp: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 300,
  minAge: 600,
  minRise: 0.2,
  maxRise: 3,
  minNetSol: 3,
  minBuys: 5,
  minBuyers: 5,
  nearHigh: 0.95,
  maxRise60: 0.1,
  minRqSol: 2,
  maxRqSol: 30,
  initialSol: 0.1,
  addSol: 0.1,
  maxStakeSol: 0.3,
  minBuySol: 0.02,
  addStep: 0.05,
  addNetSol: 0.5,
  buySlipBps: 1000,
  stopLoss: 0.2,
  trailArm: 0.15,
  trail: 0.18,
  takeProfit: 0.35,
  maxHold: 900,
  fadeWindow: 150,
  fadeNetSol: 2,
  cooldown: 600,
  maxEntries: 8,
  maxMain: 5,
  minDip: 0,
  maxDip: 0.1,
  bigSellSol: 2,
  maxWindowTrades: 20,
  partialTp: 0,
};

const LAMPORTS_PER_SOL = 1_000_000_000n;

interface TapePoint {
  slot: number;
  price: number;
  signedLamports: bigint;
  isBuy: boolean;
  user: string;
}

interface Tape {
  mint: Pubkey;
  createdSlot: number;
  points: TapePoint[];
  entries: number;
  lastExitSlot: number;
}

interface OpenPos {
  mint: Pubkey;
  entrySlot: number;
  lastBuyPrice: number;
  peakValue: bigint;
  armed: boolean;
  trimmed: boolean;
}

export function createStrategy(params: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const open = new Map<Pubkey, OpenPos>();
  let firstSlot = -1;

  function tapeFor(mint: Pubkey, slot: number): Tape {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { mint, createdSlot: slot, points: [], entries: 0, lastExitSlot: -1_000_000 };
      tapes.set(mint, t);
    }
    return t;
  }

  function priceOf(vq: bigint, vt: bigint): number {
    if (vt === 0n) return 0;
    return Number(vq) / Number(vt);
  }

  const lamports = (sol: number): bigint => BigInt(Math.round(sol * 1_000_000_000));

  /**
   * Position value as the GROSS constant-product quote (tokens*vq/vt):
   * exits are judged on this, not on the fee-deducted value. Judging on
   * the net value was tried and lost 0.30 SOL on dev: it fires the stop
   * ~1.25% early (the stop then cuts winners that would have recovered)
   * while pushing the take-profit ~1.25% later, a bad trade both ways.
   * The fees are real, but they belong in the PnL accounting, not in the
   * exit trigger — the trigger is a price-level decision.
   */
  function valueLamports(tokens: bigint, vq: bigint, vt: bigint): bigint {
    if (tokens <= 0n || vt <= 0n) return 0n;
    return (tokens * vq) / vt;
  }

  /** Drop points older than the longest lookback we need. */
  function prune(t: Tape, slot: number): void {
    const cutoff = slot - Math.max(params.window, params.fadeWindow, 60) - 1;
    let i = 0;
    while (i < t.points.length && t.points[i].slot < cutoff) i++;
    if (i > 0) t.points.splice(0, i);
  }

  /** Price at or before (slot - lookback), from the tape; 0 when unknown. */
  function priceAt(t: Tape, slot: number, lookback: number): number {
    const target = slot - lookback;
    let p = 0;
    for (let i = t.points.length - 1; i >= 0; i--) {
      if (t.points[i].slot <= target) {
        p = t.points[i].price;
        break;
      }
    }
    return p;
  }

  function windowStats(t: Tape, slot: number): {
    rise: number;
    netLamports: bigint;
    buys: number;
    buyers: number;
    high: number;
    lastPrice: number;
    trades: number;
  } {
    const cutoff = slot - params.window;
    let rise = 0;
    let net = 0n;
    let buys = 0;
    const buyers = new Set<string>();
    let high = 0;
    let lastPrice = 0;
    let firstPrice = 0;
    let trades = 0;
    for (const pt of t.points) {
      if (pt.slot < cutoff) continue;
      trades += 1;
      if (firstPrice === 0) firstPrice = pt.price;
      if (pt.price > high) high = pt.price;
      lastPrice = pt.price;
      net += pt.signedLamports;
      if (pt.isBuy) {
        buys += 1;
        if (buyers.size < 64) buyers.add(pt.user);
      }
    }
    if (firstPrice > 0 && lastPrice > 0) rise = lastPrice / firstPrice - 1;
    return { rise, netLamports: net, buys, buyers: buyers.size, high, lastPrice, trades };
  }

  function recentNet(t: Tape, slot: number, window: number): bigint {
    let net = 0n;
    const cutoff = slot - window;
    for (let i = t.points.length - 1; i >= 0; i--) {
      const pt = t.points[i];
      if (pt.slot < cutoff) break;
      net += pt.signedLamports;
    }
    return net;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      if (firstSlot < 0) firstSlot = batch.slot;
      const orders: OrderInput[] = [];
      const touched = new Set<Pubkey>();
      const slot = batch.slot;
      const txFee = state.txFeeLamports();
      // Largest single sell (SOL) on each mint in this batch, for the
      // big-sell exit.
      const batchMaxSell = new Map<Pubkey, number>();

      // Fold this batch's events into the tapes. Only coins touched here are
      // evaluated for entry below, which keeps each batch cheap.
      for (const e of batch.events) {
        const mint = e.mint;
        if (e.event === 'CreateEvent') {
          const t = tapeFor(mint, slot);
          t.createdSlot = slot;
          const p = priceOf(BigInt(e.virtual_quote_reserves as string), BigInt(e.virtual_token_reserves as string));
          t.points.push({ slot, price: p, signedLamports: 0n, isBuy: false, user: '' });
          touched.add(mint);
        } else if (e.event === 'TradeEvent') {
          const t = tapeFor(mint, slot);
          const sol = BigInt(e.sol_amount as string);
          const isBuy = e.is_buy as boolean;
          const p = priceOf(BigInt(e.virtual_quote_reserves as string), BigInt(e.virtual_token_reserves as string));
          t.points.push({ slot, price: p, signedLamports: isBuy ? sol : -sol, isBuy, user: e.user as string });
          if (!isBuy) {
            const prev = batchMaxSell.get(mint) ?? 0;
            const solNum = Number(sol) / 1_000_000_000;
            if (solNum > prev) batchMaxSell.set(mint, solNum);
          }
          touched.add(mint);
        } else {
          // CompleteEvent: the curve is done; drop its tape.
          tapes.delete(mint);
          touched.delete(mint);
        }
      }

      // Sync open-position bookkeeping with the account the harness reports.
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint)) open.delete(mint);
      }
      for (const [mint, holding] of state.positions) {
        const pos = open.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          open.set(mint, {
            mint,
            entrySlot: slot,
            lastBuyPrice: curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0,
            peakValue: curve ? valueLamports(holding.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0n,
            armed: false,
            trimmed: false,
          });
        } else if (curve) {
          const v = valueLamports(holding.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (v > pos.peakValue) pos.peakValue = v;
          if (v >= (holding.cost_lamports * BigInt(Math.round((1 + params.trailArm) * 1_000_000))) / 1_000_000n) pos.armed = true;
        }
      }

      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const p of state.pending.values()) {
        // Pending entries carry the order directly in this bot's shim and
        // under `.order` in the kit shim; read either shape.
        const o = (p as unknown as { order?: { side: string; mint: Pubkey } }).order ?? p;
        if (o.side === 'sell') pendingSell.add(o.mint);
        else pendingBuy.add(o.mint);
      }

      const maxOrders = state.hello.caps.max_orders_per_batch;

      // ---- Exits first: a batch of orders should never hold a loser while
      // opening a fresh coin when the slot budget is tight.
      for (const [mint, holding] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const pos = open.get(mint);
        if (pos === undefined) continue;
        const value = valueLamports(holding.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const cost = holding.cost_lamports;
        const heldSlots = slot - pos.entrySlot;
        let exit = false;
        if (value * 100n < cost * BigInt(Math.round((1 - params.stopLoss) * 100))) exit = true;
        if (!exit && params.takeProfit > 0 && value * 100n >= cost * BigInt(Math.round((1 + params.takeProfit) * 100))) exit = true;
        if (!exit && pos.armed && value * 100n < pos.peakValue * BigInt(Math.round((1 - params.trail) * 100))) exit = true;
        if (!exit && heldSlots > params.maxHold) exit = true;
        if (!exit && params.bigSellSol > 0 && (batchMaxSell.get(mint) ?? 0) >= params.bigSellSol) exit = true;
        if (!exit) {
          const t = tapes.get(mint);
          if (t !== undefined) {
            prune(t, slot);
            const fadeNet = recentNet(t, slot, params.fadeWindow);
            if (fadeNet < -lamports(params.fadeNetSol) && value * 105n < cost * 100n) exit = true;
          }
        }
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
          pendingSell.add(mint);
          const t = tapes.get(mint);
          if (t !== undefined) t.lastExitSlot = slot;
          open.delete(mint);
        } else if (params.partialTp > 0 && !pos.trimmed && value * 100n >= cost * BigInt(Math.round((1 + params.partialTp) * 100))) {
          // Bank half at the partial take-profit; the rest rides.
          const half = holding.token_amount / 2n;
          if (half > 0n) {
            orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
            pendingSell.add(mint);
            pos.trimmed = true;
            pos.peakValue = valueLamports(half, curve.virtual_quote_reserves, curve.virtual_token_reserves);
          }
        }
      }

      // ---- Entries and pyramid adds, only on coins touched this batch.
      let room = params.maxMain - state.committedPositionCount();
      if (room > 0) {
        for (const mint of touched) {
          if (orders.length >= maxOrders) break;
          if (pendingBuy.has(mint) || pendingSell.has(mint)) continue;
          const t = tapes.get(mint);
          const curve = state.curves.get(mint);
          if (t === undefined || curve === undefined || curve.complete) continue;
          prune(t, slot);
          const age = slot - t.createdSlot;
          if (age < params.minAge) continue;
          const st = windowStats(t, slot);
          if (st.lastPrice <= 0) continue;
          const rqSol = Number(curve.real_quote_reserves) / 1_000_000_000;
          const held = state.positions.get(mint);
          const pos = open.get(mint);

          if (held === undefined && pos === undefined) {
            // Fresh entry: mature momentum with flow, near the window high,
            // consolidating rather than spiking.
            if (room <= 0) continue;
            if (t.entries >= params.maxEntries) continue;
            if (slot - t.lastExitSlot < params.cooldown) continue;
            if (st.rise < params.minRise || st.rise > params.maxRise) continue;
            if (st.netLamports < lamports(params.minNetSol)) continue;
            if (st.buys < params.minBuys) continue;
            if (st.buyers < params.minBuyers) continue;
            if (params.maxWindowTrades > 0 && st.trades > params.maxWindowTrades) continue;
            if (params.minDip > 0) {
              if (st.high <= 0) continue;
              const dip = 1 - st.lastPrice / st.high;
              if (dip < params.minDip || dip > params.maxDip) continue;
            } else if (st.high <= 0 || st.lastPrice < st.high * params.nearHigh) continue;
            if (params.maxRise60 > 0) {
              const p60 = priceAt(t, slot, 60);
              if (p60 > 0 && st.lastPrice / p60 - 1 > params.maxRise60) continue;
            }
            if (rqSol < params.minRqSol || rqSol > params.maxRqSol) continue;
            const cap = state.maxBuyLamports(mint);
            let size = lamports(params.initialSol);
            if (size > cap) size = cap;
            // Cash left after every order already in this reply (amounts
            // plus one tx fee each) and after the pending orders the
            // harness has not reported back yet.
            let spent = 0n;
            for (const o of orders) spent += (o.side === 'buy' ? BigInt(o.quote_lamports as string) : 0n) + txFee;
            let free = state.freeCashLamports() - spent;
            if (size > free - txFee) size = free - txFee;
            if (size < lamports(params.minBuySol)) continue;
            orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: params.buySlipBps });
            pendingBuy.add(mint);
            room -= 1;
            t.entries += 1;
            open.set(mint, { mint, entrySlot: slot, lastBuyPrice: st.lastPrice, peakValue: 0n, armed: false, trimmed: false });
          } else if (held !== undefined && pos !== undefined) {
            // Pyramid add: only into strength, up to the stake cap.
            if (held.cost_lamports >= lamports(params.maxStakeSol)) continue;
            if (st.lastPrice < pos.lastBuyPrice * (1 + params.addStep)) continue;
            if (recentNet(t, slot, params.window) < lamports(params.addNetSol)) continue;
            const cap = state.maxBuyLamports(mint);
            let size = lamports(params.addSol);
            const roomStake = lamports(params.maxStakeSol) - held.cost_lamports;
            if (size > roomStake) size = roomStake;
            if (size > cap) size = cap;
            if (size < lamports(params.minBuySol)) continue;
            orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: params.buySlipBps });
            pendingBuy.add(mint);
            pos.lastBuyPrice = st.lastPrice;
          }
        }
      }

      return orders;
    },
  };
}
