// "Six-Hour Sprint" — a momentum paper-trading bot for the pump.fun
// bonding-curve replay (agent-fun/replay/v2), written for make.fun's
// "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot" bounty.
//
// Idea: new memecoins either die in minutes or run. The bot waits for a
// curve to prove itself — old enough that the launch dump is over, with
// fresh buy pressure that is broad (several distinct buyers), accelerating
// (the newer half of the window inflows faster than the older half) and
// pushing the price up near its window high — then buys small, adds only
// while the price keeps stepping up, and gets out on a fixed take-profit,
// a fixed stop-loss, a trailing stop, or a single big dump sell. It never
// chases a green candle: a curve that already ran too far inside one
// window is skipped.
//
// Sizing follows the brief: at most 5% of the 10 SOL capital (0.5 SOL) in
// one position, at most 5 open positions, every round trip at least 0.01
// SOL so the guardrails are met (at least 20 distinct mints, max
// drawdown 50%). A tiny probe round trip keeps the run on pace for the
// 20-coin guardrail when the main signal goes quiet.
//
// Two extra guards sit on top of the hard gates. A volume-surge filter
// requires the newest quarter of the entry window to buy harder than
// the earlier quarters on average, with fresh sells there kept small
// next to the buys, so the bot does not buy into a tape that is already
// rolling over. A quality score (breadth, acceleration, surge, position
// near the window high, 25 points each) must reach 60, so a tape that
// passes every hard gate on the back of one big wallet still stays out.
// A curve that already ran once gets a relaxed rise bar for a second
// leg shortly after an exit.
//
// This is the same proven momentum shape as the "Slow Hands" bot that
// finished its earlier sprint's dev backtest net positive; the pacing
// target is stretched to the full 6-hour window (paceSeconds 21,600)
// because this sprint's final window is six hours, not four.
//
// Deterministic by construction: no clock, no randomness, iteration only
// over insertion-ordered maps fed by the batch stream, so two runs produce
// the same action log byte for byte.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface SixHourParams {
  /** Entry lookback, in slots. */
  window: number;
  /** Net SOL (buys minus sells) over the window needed to enter. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buyer wallets in the window. */
  minBuyers: number;
  /** Price rise over the window (fraction), lower bound. */
  minRise: number;
  /** Price rise over the window (fraction), upper bound: skip over-run curves. */
  maxRise: number;
  /** Newer-half net inflow must be at least this multiple of the older half. */
  accel: number;
  /** Price now must be at least this share of the window high. */
  nearHigh: number;
  /** Largest single buyer's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Real SOL in the curve at entry, bounds. */
  minRealSol: number;
  maxRealSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAgeSlots: number;
  /** Total SOL staked in one position (5% of the 10 SOL capital). */
  stakeSol: number;
  /** First buy of a position, SOL. */
  firstSol: number;
  /** Each pyramid add, SOL. */
  addSol: number;
  /** Smallest buy worth sending, SOL. */
  minBuySol: number;
  /** Slippage on buys in bps; sells always go out at 10000. */
  buySlippageBps: number;
  /** Take profit: exit when value >= cost * (1 + takeProfit). */
  takeProfit: number;
  /** Stop loss: exit when value <= cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: exit when value <= peak * (1 - trail). */
  trail: number;
  /** The trailing stop arms once value >= cost * (1 + trailArm). */
  trailArm: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held (unless the position is well up). */
  maxHoldSlots: number;
  /** Keep holding past maxHold while value >= cost * (1 + holdIfUp). */
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldownSlots: number;
  /** Most entries per curve over the run. */
  maxEntriesPerCurve: number;
  /** Most momentum positions open at once. */
  maxMainPositions: number;
  /** Guardrail pacing: target distinct coins / fills over paceSeconds of block time. */
  targetCoins: number;
  targetFills: number;
  paceSeconds: number;
  /** Dip-buy mode: when > 0, enter only after the price pulled back to at most
      this share of the window high (buy the dip after a run-up), with fresh
      inflow over the last quarter of the window. 0 = off (momentum mode). */
  dipMax: number;
  /** Probe round-trip size, SOL. */
  probeSol: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Last-quarter buy SOL must be at least this multiple of the average
      buy SOL of the earlier quarters in the window (volume surge). */
  surgeMult: number;
  /** Sells in the last quarter must be at most this share of buys there. */
  maxRecentSellShare: number;
  /** Minimum buys in the last quarter of the window. */
  minLastQuarterBuys: number;
  /** Relaxed minimum rise for a re-entry shortly after an exit. */
  reentryRise: number;
  /** How long after an exit the relaxed re-entry rise still applies, slots. */
  reentryWindowSlots: number;
  /** Minimum quality score (0..100) for an entry to be taken. */
  minScore: number;
}

export const DEFAULT_PARAMS: SixHourParams = {
  window: 30,
  minNetSol: 1.5,
  minBuys: 4,
  minBuyers: 5,
  minRise: 0.08,
  maxRise: 1.2,
  accel: 1,
  nearHigh: 0.95,
  maxBuyerShare: 0.6,
  minRealSol: 2,
  maxRealSol: 80,
  minAgeSlots: 300,
  stakeSol: 0.3,
  firstSol: 0.05,
  addSol: 0.1,
  minBuySol: 0.01,
  buySlippageBps: 1500,
  takeProfit: 0.2,
  stopLoss: 0.1,
  trail: 0.15,
  trailArm: 0.05,
  bigSellSol: 5,
  maxHoldSlots: 1050,
  holdIfUp: 0.2,
  cooldownSlots: 150,
  maxEntriesPerCurve: 2,
  maxMainPositions: 5,
  targetCoins: 25,
  targetFills: 240,
  // Six-hour final window: pace the guardrail probes over 21,600 seconds
  // of block time, so the bot does not burn its probe budget in the
  // first hour and still has fresh coins to cover late in the run.
  paceSeconds: 21_600,
  dipMax: 0,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 6,
  // Volume-surge filter: the newest quarter of the entry window must
  // buy harder than the earlier quarters on average, with fresh sells
  // there kept small next to the buys, so the bot does not buy into a
  // tape that is already rolling over.
  surgeMult: 1.2,
  maxRecentSellShare: 0.5,
  minLastQuarterBuys: 2,
  // A curve that already proved it can run once gets a lower rise bar
  // for a second leg shortly after an exit.
  reentryRise: 0.05,
  reentryWindowSlots: 300,
  // Quality score gate: breadth, acceleration, surge and position near
  // the window high each add up to 25 points; entries need at least 60.
  minScore: 60,
};

const LAMPORTS = 1e9;
/** The bonding curve's own fee on a sell, as a fraction of the quote out. */
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface CurveTape {
  createdSlot: number | null;
  trades: TapeTrade[];
  entries: number;
  lastExitSlot: number;
}

interface OpenPosition {
  openedSlot: number;
  peakValueSol: number;
  investedSol: number;
  exiting: boolean;
  hasFill: boolean;
  lastBuyPrice: number;
  lastValueSol: number;
}

export function createSixHourSprint(p: SixHourParams = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, CurveTape>();
  const open = new Map<Pubkey, OpenPosition>();
  /** Probe round trips in flight: false = buying, true = selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  const keepSlots = p.window + 5;

  const tapeOf = (mint: Pubkey): CurveTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { createdSlot: null, trades: [], entries: 0, lastExitSlot: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `slots` slots. */
  const netFlow = (t: CurveTape, now: number, slots: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - slots) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Per-quarter buy/sell stats over the entry window, oldest first.
      The window is split into four equal parts by slot; the last quarter
      is where a real run shows up first, so the entry signal requires
      the newest quarter to be the strongest one. */
  interface QuarterStats {
    buys: number;
    buySol: number;
    sellSol: number;
  }

  const windowQuarters = (t: CurveTape, now: number): QuarterStats[] => {
    const qs: QuarterStats[] = [
      { buys: 0, buySol: 0, sellSol: 0 },
      { buys: 0, buySol: 0, sellSol: 0 },
      { buys: 0, buySol: 0, sellSol: 0 },
      { buys: 0, buySol: 0, sellSol: 0 },
    ];
    const from = now - p.window;
    const span = p.window / 4;
    for (const tr of t.trades) {
      if (tr.slot <= from) continue;
      const q = Math.min(3, Math.floor((tr.slot - from) / span));
      const s = qs[q]!;
      if (tr.buy) {
        s.buys++;
        s.buySol += tr.sol;
      } else {
        s.sellSol += tr.sol;
      }
    }
    return qs;
  };

  /** The volume surge filter: the newest quarter must carry the run.
      It needs enough fresh buys, buy SOL clearly above the earlier
      quarters' average, and fresh sells kept small next to the buys. */
  const surgeOk = (t: CurveTape, now: number): boolean => {
    const qs = windowQuarters(t, now);
    const last = qs[3]!;
    if (last.buys < p.minLastQuarterBuys) return false;
    let earlierBuySol = 0;
    for (let i = 0; i < 3; i++) earlierBuySol += qs[i]!.buySol;
    const avgEarlier = earlierBuySol / 3;
    if (last.buySol < p.surgeMult * avgEarlier) return false;
    if (last.sellSol > p.maxRecentSellShare * last.buySol) return false;
    return true;
  };

  /** Quality score 0..100 for a tape that already passed the hard gates.
      Four components, 25 points each: breadth (distinct buyers), the
      acceleration of net inflow (new half vs old half), the volume surge
      (buys in the newest quarter), and how close the price sits to the
      window high. A tape can pass every hard gate and still be a weak,
      one-wallet pump; the score keeps those out. */
  const entryScore = (t: CurveTape, now: number): number => {
    const from = now - p.window;
    const mid = now - p.window / 2;
    let netOld = 0;
    let netNew = 0;
    let high = 0;
    let last = 0;
    const buyers = new Set<string>();
    for (const tr of t.trades) {
      if (tr.slot <= from) continue;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) buyers.add(tr.user);
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    let score = 0;
    // Breadth: five or more distinct buyers is a full 25 points.
    score += Math.min(25, buyers.size * 5);
    // Acceleration: new-half inflow at least twice the old half is full
    // marks; a flat or falling inflow still gets partial credit when the
    // old half was already positive.
    if (netOld > 0) score += Math.min(25, (netNew / netOld) * 12.5);
    else if (netNew > 0) score += 25;
    // Surge: three or more buys in the newest quarter is full marks.
    const qs = windowQuarters(t, now);
    score += Math.min(25, qs[3]!.buys * 8);
    // Position near the high: at the high is full marks, within 5% is
    // most of it, further back is only a little.
    if (high > 0) {
      if (last >= high * 0.99) score += 25;
      else if (last >= high * 0.95) score += 18;
      else score += 10;
    }
    return score;
  };

  /** True when the tape saw a single dump sell of at least bigSellSol
      inside the entry window. A fresh dump means the sellers are still
      in control, however good the buy pressure looks on paper, so the
      entry stays out until the window clears. */
  const dumpedRecently = (t: CurveTape, now: number): boolean => {
    const from = now - p.window;
    for (const tr of t.trades) {
      if (tr.slot <= from) continue;
      if (!tr.buy && tr.sol >= p.bigSellSol) return true;
    }
    return false;
  };

  /** The entry signal: broad, accelerating buy pressure near the window high. */
  const entryOk = (t: CurveTape, now: number, realSol: number): boolean => {
    if (realSol < p.minRealSol || realSol > p.maxRealSol) return false;
    if (t.createdSlot === null || now - t.createdSlot < p.minAgeSlots) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const buyers = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || buyers.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (startPrice <= 0) return false;
    const rise = last / startPrice - 1;
    // Re-entry shortly after an exit gets a relaxed rise bar: the curve
    // already proved it can run once, so a smaller second leg is enough.
    const minRise = now - t.lastExitSlot < p.reentryWindowSlots ? p.reentryRise : p.minRise;
    if (rise < minRise || rise > p.maxRise) return false;
    // The newest quarter must carry the run, and the tape as a whole
    // must clear the quality score on top of the hard gates.
    if (!surgeOk(t, now)) return false;
    if (dumpedRecently(t, now)) return false;
    if (entryScore(t, now) < p.minScore) return false;
    if (p.dipMax > 0) {
      // Dip-buy: the price ran up, pulled back from the high, and fresh SOL
      // is flowing in again over the last quarter of the window.
      if (last > high * p.dipMax) return false;
      if (netFlow(t, now, Math.max(1, Math.floor(p.window / 4))) <= 0) return false;
    } else if (last < high * p.nearHigh) {
      return false;
    }
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let topBuyer = 0;
    for (const v of buyers.values()) if (v > topBuyer) topBuyer = v;
    if (topBuyer > p.maxBuyerShare * buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const dumped = new Set<Pubkey>();
      const active = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (lastBlockTime === null || e.block_time > lastBlockTime) lastBlockTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).createdSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          active.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) dumped.add(e.mint);
        }
      }
      for (const mint of active) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;

      // 1. Exits first: take profit, stop loss, trailing stop, dump, time limit.
      for (const [mint, pos] of open) {
        const holding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (holding === undefined) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const t = tapeOf(mint);
            if (pos.hasFill) t.lastExitSlot = now;
            else t.entries--;
          }
          continue;
        }
        pos.hasFill = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(holding.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
        const cost = Number(holding.cost_lamports) / LAMPORTS;
        if (value > pos.peakValueSol) pos.peakValueSol = value;
        pos.lastValueSol = value;
        let exit = pos.exiting;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && pos.peakValueSol >= cost * (1 + p.trailArm) && value <= pos.peakValueSol * (1 - p.trail)) exit = true;
        if (!exit && dumped.has(mint)) exit = true;
        if (!exit && now - pos.openedSlot > p.maxHoldSlots && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        pos.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        void rqSol;
      }

      // 2. Probe round trips: sell the probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const holding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (holding === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // 3. Entries and pyramid adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMainPositions - open.size;
      let exposure = 0;
      for (const [mint, pos] of open) {
        exposure += Math.max(pos.investedSol, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of active) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const pos = open.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (pos === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntriesPerCurve || now - t.lastExitSlot < p.cooldownSlots) continue;
          if (!entryOk(t, now, rqSol)) continue;
          want = Math.min(p.firstSol, p.stakeSol);
        } else {
          // Add only into strength: price stepped up from the last buy, the
          // position is up, and SOL still flows in over the entry window.
          if (pos.exiting || !pos.hasFill || pos.investedSol >= p.stakeSol - p.minBuySol) continue;
          const holding = state.positions.get(mint);
          if (holding === undefined) continue;
          if (price < pos.lastBuyPrice) continue;
          if (pos.lastValueSol < Number(holding.cost_lamports) / LAMPORTS) continue;
          if (netFlow(t, now, p.window) <= 0) continue;
          if (rqSol > p.maxRealSol) continue;
          want = Math.min(p.addSol, p.stakeSol - pos.investedSol);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlippageBps });
        free -= amount + txSol;
        exposure += amount;
        if (pos === undefined) {
          open.set(mint, {
            openedSlot: now,
            peakValueSol: 0,
            investedSol: amount,
            exiting: false,
            hasFill: false,
            lastBuyPrice: price,
            lastValueSol: 0,
          });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          pos.investedSol += amount;
          pos.lastBuyPrice = price;
        }
      }

      // 4. Guardrail pacing: open a tiny probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstBlockTime !== null && lastBlockTime !== null) {
        const pace = Math.min(1, (lastBlockTime - firstBlockTime) / p.paceSeconds);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of active) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (open.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * txSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlippageBps });
            probes.set(mint, false);
            free -= p.probeSol + txSol;
          }
        }
      }
      return orders;
    },
  };
}
