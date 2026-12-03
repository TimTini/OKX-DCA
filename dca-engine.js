/**
 * Port of the OKX-DCA calculation engine (math, DCA backtest, grid margin).
 * Classic script: window.OkxDcaEngine. Also module.exports for the parity check.
 * Numeric ops follow the Python sources, including half-even round().
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.OkxDcaEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createOkxDcaEngine() {
  'use strict';

  const PRICE_EPS = 1e-12;
  const DAY_MS = 86_400_000;
  const GRID_MARGIN_HOUR_MS = 3_600_000;
  const GRID_MARGIN_MARKET_ERROR = 'Không lấy được dữ liệu thị trường. Hãy thử lại.';
  const MIN_PERIOD_BARS = 4;
  const MIN_BARS_PER_OOS_HALF = 2;
  const MAX_SAFETY_ORDERS = 1000;
  const DEFAULT_MIN_PROFIT_RATIO = 0.82;
  const DEFAULT_NET_FEE_MULTIPLIER = 2.0;
  const DEFAULT_SOFT_SLOPE_FACTOR = 3.0;
  const DEFAULT_UI_PERIODS = [7, 30, 90];
  const UI_TIMEFRAME = '1h';
  const PRICE_PATHS = [
    ['open', 'high', 'low', 'close'],
    ['open', 'low', 'high', 'close'],
  ];

  function pyRound(value, ndigits) {
    if (!Number.isFinite(value)) return value;
    if (ndigits === undefined) {
      const sign = value < 0 ? -1 : 1;
      const abs = Math.abs(value);
      const floor = Math.floor(abs);
      const frac = abs - floor;
      let rounded;
      if (frac > 0.5) rounded = floor + 1;
      else if (frac < 0.5) rounded = floor;
      else rounded = (floor % 2 === 0) ? floor : floor + 1;
      const signed = sign * rounded;
      return signed === 0 ? 0 : signed;
    }
    const factor = 10 ** ndigits;
    return pyRound(value * factor) / factor;
  }

  const DEFAULT_MARGIN_GRID = [];
  for (let value = 3; value < 21; value += 1) {
    DEFAULT_MARGIN_GRID.push(pyRound(value * 0.1, 1));
  }

  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    const out = {};
    Object.keys(value).forEach((key) => {
      out[key] = clone(value[key]);
    });
    return out;
  }

  function cmp(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function cmpKey(left, right) {
    const n = Math.min(left.length, right.length);
    for (let index = 0; index < n; index += 1) {
      const order = cmp(left[index], right[index]);
      if (order !== 0) return order;
    }
    return left.length - right.length;
  }

  function minBy(items, keyFn) {
    let best = items[0];
    let bestKey = keyFn(best);
    for (let index = 1; index < items.length; index += 1) {
      const key = keyFn(items[index]);
      if (cmpKey(key, bestKey) < 0) {
        best = items[index];
        bestKey = key;
      }
    }
    return best;
  }

  function maxBy(items, keyFn) {
    let best = items[0];
    let bestKey = keyFn(best);
    for (let index = 1; index < items.length; index += 1) {
      const key = keyFn(items[index]);
      if (cmpKey(key, bestKey) > 0) {
        best = items[index];
        bestKey = key;
      }
    }
    return best;
  }

  function sortedBy(items, keyFn, reverse) {
    return items
      .map((item, index) => ({ item, index, key: keyFn(item) }))
      .sort((left, right) => {
        const order = cmpKey(left.key, right.key);
        if (order !== 0) return reverse ? -order : order;
        return left.index - right.index;
      })
      .map((row) => row.item);
  }

  function sum(values) {
    let total = 0;
    values.forEach((value) => {
      total += value;
    });
    return total;
  }

  function normalizeDirection(direction) {
    const directionNorm = String(direction).trim().toLowerCase();
    if (directionNorm !== 'long' && directionNorm !== 'short') {
      throw new Error("direction must be 'Long' or 'Short'");
    }
    return directionNorm;
  }

  function canonicalDirection(direction) {
    const directionNorm = normalizeDirection(direction);
    return directionNorm === 'long' ? 'Long' : 'Short';
  }

  function cumulativeStepPercents(initialStepPct, stepMultiplier, maxSo) {
    let cumulativeStep = 0;
    let stepPct = Number(initialStepPct);
    const cumulativeSteps = [];
    for (let index = 0; index < maxSo; index += 1) {
      cumulativeStep += stepPct;
      cumulativeSteps.push(cumulativeStep);
      stepPct *= stepMultiplier;
    }
    return cumulativeSteps;
  }

  function okxSafetyAmounts(so1Amount, amountMult, maxSo) {
    const safetyAmounts = [];
    let currentAmount = Number(so1Amount);
    for (let index = 0; index < maxSo; index += 1) {
      if (index > 0) currentAmount *= amountMult;
      safetyAmounts.push(currentAmount);
    }
    return safetyAmounts;
  }

  function weightedAveragePrice(entryPrice, baseOrderAmount, safetyPrices, safetyAmounts, eps) {
    const epsilon = eps === undefined ? 1e-12 : eps;
    const safeEntry = Math.max(Number(entryPrice), epsilon);
    let totalCost = Number(baseOrderAmount);
    let totalQty = Number(baseOrderAmount) / safeEntry;
    const count = Math.min(safetyPrices.length, safetyAmounts.length);
    for (let index = 0; index < count; index += 1) {
      const safePrice = Math.max(Number(safetyPrices[index]), epsilon);
      totalCost += Number(safetyAmounts[index]);
      totalQty += Number(safetyAmounts[index]) / safePrice;
    }
    return totalCost / Math.max(totalQty, epsilon);
  }

  function buildDcaLevelsOkx(
    entryPrice,
    initialStepPct,
    stepMultiplier,
    maxSo,
    tpPct,
    amountMult,
    baseOrderAmount,
    so1Amount,
    direction,
  ) {
    const directionNorm = normalizeDirection(direction === undefined ? 'Long' : direction);
    const numericArgs = [entryPrice, initialStepPct, stepMultiplier, tpPct, amountMult, baseOrderAmount, so1Amount].map(Number);
    if (numericArgs.some((value) => !Number.isFinite(value))) throw new Error('DCA parameters must be finite numbers');
    if (numericArgs.some((value) => value <= 0)) throw new Error('DCA parameters must be > 0');
    if (!Number.isInteger(Number(maxSo)) || Number(maxSo) < 0 || Number(maxSo) > MAX_SAFETY_ORDERS) {
      throw new Error(`max_safety_orders must be an integer from 0 to ${MAX_SAFETY_ORDERS}`);
    }
    if (directionNorm === 'short' && numericArgs[3] >= 100) throw new Error('Mức chốt lời Short phải nhỏ hơn 100%.');
    const sign = directionNorm === 'long' ? -1 : 1;
    if (maxSo > 0 && 1 + sign * numericArgs[1] / 100 === 1) throw new Error('price_step_pct quá nhỏ để phân biệt các mức giá.');
    if (1 - sign * numericArgs[3] / 100 === 1) throw new Error('tp_pct quá nhỏ để phân biệt giá chốt lời.');
    const cumulativeSteps = cumulativeStepPercents(initialStepPct, stepMultiplier, maxSo);
    const safetyAmounts = okxSafetyAmounts(so1Amount, amountMult, maxSo);
    const rows = [];
    let avgPrice = Number(entryPrice);
    let tpPrice;
    let bouncePct;
    if (directionNorm === 'long') {
      tpPrice = avgPrice * (1 + tpPct / 100);
      bouncePct = ((tpPrice - entryPrice) / entryPrice) * 100;
    } else {
      tpPrice = avgPrice * (1 - tpPct / 100);
      bouncePct = ((entryPrice - tpPrice) / entryPrice) * 100;
    }
    rows.push({
      level: 0,
      title: 'Lenh ban dau',
      price: Number(entryPrice),
      amount: Number(baseOrderAmount),
      avg: avgPrice,
      tp: tpPrice,
      bounce_pct: Math.max(0, bouncePct),
      step_pct: 0,
      cum_dev: 0,
      cum_dev_pct: 0,
    });

    const safetyPrices = [];
    const matchedAmounts = [];
    const count = Math.min(cumulativeSteps.length, safetyAmounts.length);
    for (let offset = 0; offset < count; offset += 1) {
      const index = offset + 1;
      const cumDevPct = cumulativeSteps[offset];
      const safetyAmount = safetyAmounts[offset];
      const price = Number(entryPrice) * (1 + sign * (cumDevPct / 100));
      if (!(price > 0) || !Number.isFinite(price) || !Number.isFinite(safetyAmount) || safetyAmount <= 0) {
        throw new Error('Thông số tạo mức giá hoặc khối lượng lệnh thêm không hợp lệ.');
      }
      safetyPrices.push(price);
      matchedAmounts.push(safetyAmount);
      avgPrice = weightedAveragePrice(
        Number(entryPrice),
        Number(baseOrderAmount),
        safetyPrices,
        matchedAmounts,
      );
      if (directionNorm === 'long') {
        tpPrice = avgPrice * (1 + tpPct / 100);
        bouncePct = ((tpPrice - price) / price) * 100;
      } else {
        tpPrice = avgPrice * (1 - tpPct / 100);
        bouncePct = ((price - tpPrice) / price) * 100;
      }
      const stepPct = index === 1 ? cumDevPct : cumDevPct - cumulativeSteps[index - 2];
      rows.push({
        level: index,
        title: `Lenh an toan #${index}`,
        price,
        amount: safetyAmount,
        avg: avgPrice,
        tp: tpPrice,
        bounce_pct: Math.max(0, bouncePct),
        step_pct: stepPct,
        cum_dev: cumDevPct / 100,
        cum_dev_pct: cumDevPct,
      });
    }
    return rows;
  }

  function buildTemplate(config) {
    const normalized = {
      direction: canonicalDirection(config.direction),
      price_step_pct: Number(config.price_step_pct),
      tp_pct: Number(config.tp_pct),
      max_safety_orders: Number(config.max_safety_orders),
      amount_mult: Number(config.amount_mult),
      step_mult: Number(config.step_mult),
      so1_ratio: Number(config.so1_ratio),
      base_order_amount: config.base_order_amount === undefined ? 1 : Number(config.base_order_amount),
    };
    if (!Number.isFinite(normalized.price_step_pct) || normalized.price_step_pct <= 0) throw new Error('price_step_pct must be > 0');
    if (!Number.isFinite(normalized.tp_pct) || normalized.tp_pct <= 0) throw new Error('tp_pct must be > 0');
    if (!Number.isInteger(normalized.max_safety_orders) || normalized.max_safety_orders < 0 || normalized.max_safety_orders > MAX_SAFETY_ORDERS) {
      throw new Error(`max_safety_orders must be an integer from 0 to ${MAX_SAFETY_ORDERS}`);
    }
    if (!Number.isFinite(normalized.amount_mult) || normalized.amount_mult <= 0) throw new Error('amount_mult must be > 0');
    if (!Number.isFinite(normalized.step_mult) || normalized.step_mult <= 0) throw new Error('step_mult must be > 0');
    if (!Number.isFinite(normalized.so1_ratio) || normalized.so1_ratio < 0.1 || normalized.so1_ratio > 3) throw new Error('so1_ratio must be from 0.1 to 3');
    if (!Number.isFinite(normalized.base_order_amount) || normalized.base_order_amount < 0.0001 || normalized.base_order_amount > 1000000) throw new Error('base_order_amount must be from 0.0001 to 1000000');
    const so1Amount = normalized.base_order_amount * normalized.so1_ratio;
    const rows = buildDcaLevelsOkx(
      1,
      normalized.price_step_pct,
      normalized.step_mult,
      normalized.max_safety_orders,
      normalized.tp_pct,
      normalized.amount_mult,
      normalized.base_order_amount,
      so1Amount,
      normalized.direction,
    );
    const safetyRows = rows.slice(1);
    const safetyAmounts = safetyRows.map((row) => Number(row.amount));
    const cumulativeStepPcts = safetyRows.map((row) => Number(row.cum_dev_pct));
    return {
      config: normalized,
      safety_amounts: safetyAmounts,
      cumulative_step_pcts: cumulativeStepPcts,
      max_capital_required: Number(normalized.base_order_amount + sum(safetyAmounts)),
    };
  }

  function buyFillPrice(rawPrice, slippageRate) {
    return rawPrice * (1 + slippageRate);
  }

  function sellFillPrice(rawPrice, slippageRate) {
    return rawPrice * Math.max(0, 1 - slippageRate);
  }

  function openCycle(template, entryOpenPrice, commissionRate, slippageRate) {
    const fillPrice = template.config.direction === 'Long'
      ? buyFillPrice(entryOpenPrice, slippageRate)
      : sellFillPrice(entryOpenPrice, slippageRate);
    const baseAmount = template.config.base_order_amount;
    const baseFee = baseAmount * commissionRate;
    const qty = baseAmount / Math.max(fillPrice, 1e-12);
    return {
      direction: template.config.direction,
      anchor_price: fillPrice,
      total_notional: baseAmount,
      total_qty: qty,
      next_so_index: 0,
      fees_paid: baseFee,
      cycle_pnl: -baseFee,
      bars_held: 0,
    };
  }

  function avgPrice(state) {
    return state.total_qty > 0 ? state.total_notional / state.total_qty : 0;
  }

  function limitPriceForSafety(state, template, soIndex) {
    const stepPct = template.cumulative_step_pcts[soIndex] / 100;
    if (state.direction === 'Long') return state.anchor_price * Math.max(0, 1 - stepPct);
    return state.anchor_price * (1 + stepPct);
  }

  function tpPrice(averagePrice, tpPct, direction) {
    const ratio = tpPct / 100;
    if (direction === 'Long') return averagePrice * (1 + ratio);
    return averagePrice * Math.max(0, 1 - ratio);
  }

  function applySafetyFill(state, notional, rawFillPrice, commissionRate, slippageRate) {
    const fillPrice = state.direction === 'Long'
      ? buyFillPrice(rawFillPrice, slippageRate)
      : sellFillPrice(rawFillPrice, slippageRate);
    const qty = notional / Math.max(fillPrice, 1e-12);
    const fee = notional * commissionRate;
    state.total_notional += notional;
    state.total_qty += qty;
    state.next_so_index += 1;
    state.fees_paid += fee;
    state.cycle_pnl -= fee;
  }

  function cycleMoveAgainstPct(direction, entryPrice, minPrice, maxPrice) {
    const safeEntryPrice = Math.max(entryPrice, 1e-12);
    if (direction === 'Long') {
      return Math.max(0, ((safeEntryPrice - minPrice) / safeEntryPrice) * 100);
    }
    return Math.max(0, ((maxPrice - safeEntryPrice) / safeEntryPrice) * 100);
  }

  function closeCycle(state, rawExitPrice, commissionRate, slippageRate) {
    const average = avgPrice(state);
    let exitPrice;
    let grossPnl;
    if (state.direction === 'Long') {
      exitPrice = sellFillPrice(rawExitPrice, slippageRate);
      grossPnl = (exitPrice - average) * state.total_qty;
    } else {
      exitPrice = buyFillPrice(rawExitPrice, slippageRate);
      grossPnl = (average - exitPrice) * state.total_qty;
    }
    const exitNotional = state.total_qty * exitPrice;
    const exitFee = exitNotional * commissionRate;
    const cyclePnl = state.cycle_pnl + grossPnl - exitFee;
    state.fees_paid += exitFee;
    state.cycle_pnl = cyclePnl;
    return cyclePnl;
  }

  function markToMarket(state, closePrice) {
    if (state.direction === 'Long') return (closePrice - avgPrice(state)) * state.total_qty;
    return (avgPrice(state) - closePrice) * state.total_qty;
  }

  function newRuntime() {
    return {
      active_cycle: null,
      active_stats: null,
      cycle_traces: [],
      realized_pnl: 0,
      gross_profit: 0,
      gross_loss: 0,
      max_drawdown: 0,
      equity_peak: 0,
      peak_capital_used: 0,
      cycles_started: 0,
      cycles_closed_tp: 0,
      safety_fills: 0,
      winning_cycles: 0,
      forced_exit_at_end: false,
      max_move_against_pct: 0,
    };
  }

  function runtimeEquity(runtime, closePrice) {
    if (runtime.active_cycle === null) return runtime.realized_pnl;
    const openCyclePnl = runtime.active_cycle.cycle_pnl + markToMarket(runtime.active_cycle, closePrice);
    return runtime.realized_pnl + openCyclePnl;
  }

  function updateRuntimeDrawdown(runtime, equity) {
    runtime.equity_peak = Math.max(runtime.equity_peak, equity);
    runtime.max_drawdown = Math.max(runtime.max_drawdown, runtime.equity_peak - equity);
  }

  function recordActivePrice(runtime, price) {
    if (runtime.active_stats === null) return;
    runtime.active_stats.min_price = Math.min(runtime.active_stats.min_price, price);
    runtime.active_stats.max_price = Math.max(runtime.active_stats.max_price, price);
  }

  function startActiveCycle(runtime, template, entryPrice, startTs, commissionRate, slippageRate) {
    const cycle = openCycle(template, entryPrice, commissionRate, slippageRate);
    cycle.bars_held = 1;
    runtime.cycles_started += 1;
    runtime.active_cycle = cycle;
    runtime.active_stats = {
      cycle_number: runtime.cycles_started,
      start_ts: startTs,
      first_safety_fill_ts: null,
      entry_price: cycle.anchor_price,
      min_price: cycle.anchor_price,
      max_price: cycle.anchor_price,
      safety_fills: 0,
      marker_events: [],
    };
    runtime.peak_capital_used = Math.max(runtime.peak_capital_used, cycle.total_notional);
  }

  function prepareActiveCycleForBar(runtime, template, firstPrice, barTs, commissionRate, slippageRate) {
    if (runtime.active_cycle === null) {
      startActiveCycle(runtime, template, firstPrice, barTs, commissionRate, slippageRate);
      return;
    }
    runtime.active_cycle.bars_held += 1;
    recordActivePrice(runtime, firstPrice);
  }

  function activeTpPrice(runtime, template) {
    if (runtime.active_cycle === null) throw new Error('active cycle is required');
    return tpPrice(avgPrice(runtime.active_cycle), template.config.tp_pct, runtime.active_cycle.direction);
  }

  function activeNextSafetyPrice(runtime, template) {
    if (runtime.active_cycle === null) return null;
    if (runtime.active_cycle.next_so_index >= template.safety_amounts.length) return null;
    return limitPriceForSafety(runtime.active_cycle, template, runtime.active_cycle.next_so_index);
  }

  function fillActiveSafetyOrder(runtime, template, fillPrice, barTs, commissionRate, slippageRate) {
    if (runtime.active_cycle === null || runtime.active_stats === null) {
      throw new Error('active cycle is required');
    }
    const safetyIndex = runtime.active_cycle.next_so_index;
    const notional = template.safety_amounts[safetyIndex];
    applySafetyFill(runtime.active_cycle, notional, fillPrice, commissionRate, slippageRate);
    runtime.safety_fills += 1;
    runtime.active_stats.safety_fills += 1;
    runtime.active_stats.marker_events.push({ kind: 'SO', ts: barTs, price: fillPrice });
    if (runtime.active_stats.first_safety_fill_ts === null) {
      runtime.active_stats.first_safety_fill_ts = barTs;
    }
    runtime.peak_capital_used = Math.max(runtime.peak_capital_used, runtime.active_cycle.total_notional);
    recordActivePrice(runtime, fillPrice);
  }

  function recordClosedCycle(runtime, cyclePnl, closedByTp) {
    if (runtime.active_cycle === null || runtime.active_stats === null) {
      throw new Error('active cycle is required');
    }
    runtime.realized_pnl += cyclePnl;
    if (closedByTp) runtime.cycles_closed_tp += 1;
    if (runtime.cycles_closed_tp > 20_000) throw new Error('Mô phỏng vượt 20.000 chu kỳ. Hãy tăng mức chốt lời hoặc giảm số ngày.');
    if (cyclePnl >= 0) {
      runtime.gross_profit += cyclePnl;
      runtime.winning_cycles += 1;
    } else {
      runtime.gross_loss += Math.abs(cyclePnl);
    }
    const movePct = cycleMoveAgainstPct(
      runtime.active_cycle.direction,
      runtime.active_stats.entry_price,
      runtime.active_stats.min_price,
      runtime.active_stats.max_price,
    );
    runtime.max_move_against_pct = Math.max(runtime.max_move_against_pct, movePct);
  }

  function buildCycleTrace(args) {
    const safeMinPrice = Math.max(args.min_price, 1e-12);
    const safeMaxPrice = Math.max(args.max_price, 1e-12);
    const moveAgainstPct = cycleMoveAgainstPct(args.direction, args.entry_price, args.min_price, args.max_price);
    const reboundToExitPct = args.direction === 'Long'
      ? Math.max(0, ((args.exit_price - safeMinPrice) / safeMinPrice) * 100)
      : Math.max(0, ((safeMaxPrice - args.exit_price) / safeMaxPrice) * 100);
    return {
      direction: args.direction,
      cycle_number: args.cycle_number,
      start_ts: args.start_ts,
      end_ts: args.end_ts,
      first_safety_fill_ts: args.first_safety_fill_ts,
      entry_price: args.entry_price,
      exit_price: args.exit_price,
      min_price: args.min_price,
      max_price: args.max_price,
      move_against_pct: moveAgainstPct,
      rebound_to_exit_pct: reboundToExitPct,
      safety_fills: args.safety_fills,
      pnl: args.pnl,
      closed_by_tp: args.closed_by_tp,
      forced_exit: args.forced_exit,
      bars_held: args.bars_held,
      capital_used: args.capital_used,
      marker_events: args.marker_events,
    };
  }

  function appendActiveTrace(runtime, endTs, exitPrice, pnl, closedByTp, forcedExit) {
    if (runtime.active_cycle === null || runtime.active_stats === null) {
      throw new Error('active cycle is required');
    }
    const events = runtime.active_stats.marker_events;
    const lastSafetyMarker = events.length ? [events[events.length - 1]] : [];
    runtime.cycle_traces.push(buildCycleTrace({
      direction: runtime.active_cycle.direction,
      cycle_number: runtime.active_stats.cycle_number,
      start_ts: runtime.active_stats.start_ts,
      end_ts: endTs,
      first_safety_fill_ts: runtime.active_stats.first_safety_fill_ts,
      entry_price: runtime.active_stats.entry_price,
      exit_price: exitPrice,
      min_price: runtime.active_stats.min_price,
      max_price: runtime.active_stats.max_price,
      safety_fills: runtime.active_stats.safety_fills,
      pnl,
      closed_by_tp: closedByTp,
      forced_exit: forcedExit,
      bars_held: runtime.active_cycle.bars_held,
      capital_used: runtime.active_cycle.total_notional,
      marker_events: lastSafetyMarker.concat([{
        kind: closedByTp ? 'TP' : 'EXIT',
        ts: endTs,
        price: exitPrice,
      }]),
    }));
  }

  function closeActiveCycleAtPrice(runtime, template, exitPrice, barTs, commissionRate, slippageRate, restart) {
    if (runtime.active_cycle === null) throw new Error('active cycle is required');
    recordActivePrice(runtime, exitPrice);
    const cyclePnl = closeCycle(runtime.active_cycle, exitPrice, commissionRate, slippageRate);
    recordClosedCycle(runtime, cyclePnl, true);
    appendActiveTrace(runtime, barTs, exitPrice, cyclePnl, true, false);
    runtime.active_cycle = null;
    runtime.active_stats = null;
    if (restart) {
      startActiveCycle(runtime, template, exitPrice, barTs, commissionRate, slippageRate);
    }
  }

  function forceCloseActiveCycle(runtime, exitPrice, barTs, commissionRate, slippageRate) {
    if (runtime.active_cycle === null) return;
    recordActivePrice(runtime, exitPrice);
    const cyclePnl = closeCycle(runtime.active_cycle, exitPrice, commissionRate, slippageRate);
    runtime.forced_exit_at_end = true;
    recordClosedCycle(runtime, cyclePnl, false);
    appendActiveTrace(runtime, barTs, exitPrice, cyclePnl, false, true);
    runtime.active_cycle = null;
    runtime.active_stats = null;
  }

  function pointEventKind(runtime, template, price) {
    const state = runtime.active_cycle;
    if (state === null) return null;
    const nextSafetyPrice = activeNextSafetyPrice(runtime, template);
    const currentTp = activeTpPrice(runtime, template);
    if (state.direction === 'Long') {
      if (nextSafetyPrice !== null && price <= nextSafetyPrice + PRICE_EPS) return 'safety';
      if (price >= currentTp - PRICE_EPS) return 'tp';
      return null;
    }
    if (nextSafetyPrice !== null && price >= nextSafetyPrice - PRICE_EPS) return 'safety';
    if (price <= currentTp + PRICE_EPS) return 'tp';
    return null;
  }

  function processPricePoint(runtime, template, price, barTs, commissionRate, slippageRate) {
    recordActivePrice(runtime, price);
    while (runtime.active_cycle !== null) {
      const eventKind = pointEventKind(runtime, template, price);
      if (eventKind === null) return;
      if (eventKind === 'safety') {
        fillActiveSafetyOrder(runtime, template, price, barTs, commissionRate, slippageRate);
        continue;
      }
      closeActiveCycleAtPrice(runtime, template, price, barTs, commissionRate, slippageRate, true);
    }
  }

  function nextSegmentEvent(runtime, template, currentPrice, targetPrice) {
    const state = runtime.active_cycle;
    if (state === null) return null;
    const movingUp = targetPrice > currentPrice + PRICE_EPS;
    const movingDown = currentPrice > targetPrice + PRICE_EPS;
    if (!movingUp && !movingDown) return null;
    if (movingUp) {
      if (state.direction === 'Long') {
        const currentTp = activeTpPrice(runtime, template);
        if (currentTp <= targetPrice + PRICE_EPS) return ['tp', Math.max(currentTp, currentPrice)];
        return null;
      }
      const nextSafetyPrice = activeNextSafetyPrice(runtime, template);
      if (nextSafetyPrice !== null && nextSafetyPrice <= targetPrice + PRICE_EPS) {
        return ['safety', Math.max(nextSafetyPrice, currentPrice)];
      }
      return null;
    }
    if (state.direction === 'Long') {
      const nextSafetyPrice = activeNextSafetyPrice(runtime, template);
      if (nextSafetyPrice !== null && nextSafetyPrice >= targetPrice - PRICE_EPS) {
        return ['safety', Math.min(nextSafetyPrice, currentPrice)];
      }
      return null;
    }
    const currentTp = activeTpPrice(runtime, template);
    if (currentTp >= targetPrice - PRICE_EPS) return ['tp', Math.min(currentTp, currentPrice)];
    return null;
  }

  function applyPriceEvent(runtime, template, eventKind, eventPrice, barTs, commissionRate, slippageRate) {
    if (eventKind === 'safety') {
      fillActiveSafetyOrder(runtime, template, eventPrice, barTs, commissionRate, slippageRate);
      return;
    }
    closeActiveCycleAtPrice(runtime, template, eventPrice, barTs, commissionRate, slippageRate, true);
  }

  function simulatePriceSegment(runtime, template, startPrice, targetPrice, barTs, commissionRate, slippageRate) {
    let currentPrice = startPrice;
    processPricePoint(runtime, template, currentPrice, barTs, commissionRate, slippageRate);
    while (runtime.active_cycle !== null) {
      const event = nextSegmentEvent(runtime, template, currentPrice, targetPrice);
      if (event === null) break;
      const eventKind = event[0];
      const eventPrice = event[1];
      recordActivePrice(runtime, eventPrice);
      applyPriceEvent(runtime, template, eventKind, eventPrice, barTs, commissionRate, slippageRate);
      currentPrice = eventPrice;
      processPricePoint(runtime, template, currentPrice, barTs, commissionRate, slippageRate);
      if (Math.abs(targetPrice - currentPrice) <= PRICE_EPS) break;
    }
    processPricePoint(runtime, template, targetPrice, barTs, commissionRate, slippageRate);
  }

  function barPathPrices(bar, pathFields) {
    return pathFields.map((field) => Number(bar[field]));
  }

  function simulateBarPath(runtimeBeforeBar, template, bar, pathFields, commissionRate, slippageRate) {
    const runtime = clone(runtimeBeforeBar);
    const prices = barPathPrices(bar, pathFields);
    prepareActiveCycleForBar(runtime, template, prices[0], bar.ts, commissionRate, slippageRate);
    for (let index = 0; index < prices.length - 1; index += 1) {
      simulatePriceSegment(
        runtime,
        template,
        prices[index],
        prices[index + 1],
        bar.ts,
        commissionRate,
        slippageRate,
      );
    }
    updateRuntimeDrawdown(runtime, runtimeEquity(runtime, bar.close));
    return runtime;
  }

  function worstCaseKey(runtime, closePrice) {
    return [
      Number(runtime.cycles_closed_tp),
      runtimeEquity(runtime, closePrice),
      -runtime.max_drawdown,
      -runtime.max_move_against_pct,
      -runtime.peak_capital_used,
      -Number(runtime.safety_fills),
    ];
  }

  function runBacktestRuntime(bars, template, commissionRate, slippageRate, closeOpenCycleAtEnd) {
    let runtime = newRuntime();
    const traces = [];
    bars.forEach((bar) => {
      const candidates = PRICE_PATHS.map((pathFields) => simulateBarPath(
        runtime,
        template,
        bar,
        pathFields,
        commissionRate,
        slippageRate,
      ));
      runtime = minBy(candidates, (candidate) => worstCaseKey(candidate, bar.close));
      // Only the chosen intrabar path contributes completed cycles.
      traces.push(...runtime.cycle_traces);
      runtime.cycle_traces = [];
    });
    runtime.cycle_traces = traces;
    if (runtime.active_cycle !== null && closeOpenCycleAtEnd) {
      const finalBar = bars[bars.length - 1];
      forceCloseActiveCycle(runtime, finalBar.close, finalBar.ts, commissionRate, slippageRate);
      updateRuntimeDrawdown(runtime, runtime.realized_pnl);
    }
    return runtime;
  }

  function resultFromRuntime(runtime, bars, template) {
    let profitFactor;
    if (runtime.gross_loss === 0 && runtime.gross_profit > 0) profitFactor = Infinity;
    else if (runtime.gross_loss > 0) profitFactor = runtime.gross_profit / runtime.gross_loss;
    else profitFactor = 0;
    const closedCycles = runtime.cycles_closed_tp + (runtime.forced_exit_at_end ? 1 : 0);
    const winRatePct = closedCycles > 0 ? (runtime.winning_cycles / closedCycles) * 100 : 0;
    const requiredCapital = template.max_capital_required;
    const spanMs = Math.max(1, bars[bars.length - 1].ts - bars[0].ts);
    const config = template.config;
    return {
      direction: config.direction,
      price_step_pct: config.price_step_pct,
      tp_pct: config.tp_pct,
      max_safety_orders: config.max_safety_orders,
      amount_mult: config.amount_mult,
      step_mult: config.step_mult,
      so1_ratio: config.so1_ratio,
      base_order_amount: config.base_order_amount,
      bars: bars.length,
      cycles_started: runtime.cycles_started,
      cycles_closed_tp: runtime.cycles_closed_tp,
      safety_fills: runtime.safety_fills,
      win_rate_pct: winRatePct,
      net_profit: runtime.realized_pnl,
      gross_profit: runtime.gross_profit,
      gross_loss: runtime.gross_loss,
      profit_factor: profitFactor,
      max_drawdown: runtime.max_drawdown,
      max_drawdown_pct_of_required_capital: requiredCapital > 0
        ? (runtime.max_drawdown / requiredCapital) * 100
        : 0,
      max_move_against_pct: runtime.max_move_against_pct,
      peak_capital_used: runtime.peak_capital_used,
      max_capital_required: requiredCapital,
      return_on_required_capital_pct: requiredCapital > 0
        ? (runtime.realized_pnl / requiredCapital) * 100
        : 0,
      forced_exit_at_end: runtime.forced_exit_at_end,
      span_days: spanMs / DAY_MS,
    };
  }

  function assertBacktestArgs(bars, commissionRate, slippageRate) {
    if (!bars || !bars.length) throw new Error('bars cannot be empty');
    validateBars(bars);
    if (commissionRate < 0 || slippageRate < 0) {
      throw new Error('commission_rate and slippage_rate must be >= 0');
    }
  }

  function validateBars(bars) {
    let previousTs = -Infinity;
    bars.forEach((bar, index) => {
      const values = ['ts', 'open', 'high', 'low', 'close'].map((field) => Number(bar?.[field]));
      if (values.some((value) => !Number.isFinite(value)) || values.slice(1).some((value) => value <= 0)) {
        throw new Error(`bar ${index} must have finite positive OHLC values and timestamp`);
      }
      const [ts, open, high, low, close] = values;
      if (ts < previousTs || high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
        throw new Error(`bar ${index} has invalid timestamp or OHLC bounds`);
      }
      previousTs = ts;
    });
  }

  function backtestWithTrace(bars, template, commissionRate, slippageRate, closeOpenCycleAtEnd) {
    const commission = commissionRate === undefined ? 0 : Number(commissionRate);
    const slippage = slippageRate === undefined ? 0 : Number(slippageRate);
    const closeOpen = closeOpenCycleAtEnd === undefined ? true : Boolean(closeOpenCycleAtEnd);
    assertBacktestArgs(bars, commission, slippage);
    const runtime = runBacktestRuntime(bars, template, commission, slippage, closeOpen);
    return { result: resultFromRuntime(runtime, bars, template), cycle_traces: runtime.cycle_traces };
  }

  function runBacktestOnBars(...args) {
    return backtestWithTrace(...args).result;
  }

  function runBacktestTraceOnBars(...args) {
    return backtestWithTrace(...args).cycle_traces;
  }

  function validateGridBounds(minPrice, maxPrice, gridNum) {
    if (minPrice <= 0) throw new Error('min_price must be > 0');
    if (maxPrice <= minPrice) throw new Error('max_price must be > min_price');
    if (gridNum < 2) throw new Error('grid_num must be >= 2');
  }

  function normalizeGridMode(mode) {
    const normalized = String(mode).trim().toLowerCase();
    if (normalized !== 'arithmetic' && normalized !== 'geometric') {
      throw new Error("grid_mode must be 'arithmetic' or 'geometric'");
    }
    return normalized;
  }

  function buildGridLevels(minPrice, maxPrice, gridNum, mode) {
    const gridMode = mode === undefined ? 'arithmetic' : mode;
    validateGridBounds(minPrice, maxPrice, gridNum);
    const levels = [];
    if (gridMode === 'arithmetic') {
      const step = (maxPrice - minPrice) / gridNum;
      for (let index = 0; index < gridNum + 1; index += 1) {
        levels.push(minPrice + step * index);
      }
    } else {
      const ratio = (maxPrice / minPrice) ** (1 / gridNum);
      for (let index = 0; index < gridNum + 1; index += 1) {
        levels.push(minPrice * (ratio ** index));
      }
    }
    levels[0] = minPrice;
    levels[levels.length - 1] = maxPrice;
    return levels;
  }

  function gridSpacingPct(minPrice, maxPrice, gridNum, mode) {
    const levels = buildGridLevels(minPrice, maxPrice, gridNum, mode === undefined ? 'arithmetic' : mode);
    const midpoint = (minPrice + maxPrice) / 2;
    const safeMidpoint = Math.max(midpoint, PRICE_EPS);
    const spacings = [];
    for (let index = 0; index < levels.length - 1; index += 1) {
      spacings.push((Math.abs(levels[index + 1] - levels[index]) / safeMidpoint) * 100);
    }
    if (!spacings.length) return 0;
    return sum(spacings) / spacings.length;
  }

  function clearsFeeThreshold(minPrice, maxPrice, gridNum, mode, commissionRate, feeMultiplier) {
    const spacing = gridSpacingPct(minPrice, maxPrice, gridNum, mode === undefined ? 'arithmetic' : mode);
    const roundTripPct = (commissionRate === undefined ? 0.001 : commissionRate) * 200;
    const multiplier = feeMultiplier === undefined ? 3 : feeMultiplier;
    return spacing >= roundTripPct * multiplier;
  }

  function referencePriceFromBars(bars, ref) {
    if (!bars.length) throw new Error('bars cannot be empty');
    const which = ref === undefined ? 'last' : ref;
    if (which === 'last') return Number(bars[bars.length - 1].close);
    if (which === 'first') return Number(bars[0].open);
    throw new Error("ref must be 'last' or 'first'");
  }

  function defaultMarginGrid() {
    return DEFAULT_MARGIN_GRID.slice();
  }

  function observedPriceRange(bars) {
    if (!bars.length) throw new Error('bars cannot be empty');
    let minLow = Math.min(...bars.map((bar) => Number(bar.low)));
    let maxHigh = Math.max(...bars.map((bar) => Number(bar.high)));
    const refPrice = referencePriceFromBars(bars, 'last');
    if (maxHigh <= minLow) {
      maxHigh = refPrice * 1.01;
      minLow = refPrice * 0.99;
    }
    const rangeWidthPct = ((maxHigh - minLow) / Math.max(refPrice, 1e-12)) * 100;
    return {
      min_price: minLow,
      max_price: maxHigh,
      ref_price: refPrice,
      range_width_pct: rangeWidthPct,
    };
  }

  function gridNumForMargin(rangeWidthPct, marginPct) {
    if (rangeWidthPct <= 0) throw new Error('range_width_pct must be > 0');
    if (marginPct <= 0) throw new Error('margin_pct must be > 0');
    return Math.max(2, pyRound(rangeWidthPct / marginPct));
  }

  function gridNumForOffsetPct(halfRangePct, marginPct) {
    return gridNumForMargin(halfRangePct * 2, marginPct);
  }

  function configForMargin(observed, marginPct, investment, bootstrapMode) {
    const gridNum = gridNumForMargin(observed.range_width_pct, marginPct);
    return {
      min_price: observed.min_price,
      max_price: observed.max_price,
      grid_num: gridNum,
      grid_mode: 'arithmetic',
      investment: investment === undefined ? 1 : Number(investment),
      bootstrap_mode: bootstrapMode === undefined ? 'market' : bootstrapMode,
    };
  }

  function newGridCell() {
    return {
      holding: false,
      base_qty: 0,
      buy_price: 0,
      buy_fee: 0,
      sell_level: 0,
    };
  }

  function levelIndex(levels, price) {
    for (let index = 0; index < levels.length; index += 1) {
      const level = levels[index];
      if (Math.abs(level - price) <= PRICE_EPS * Math.max(level, 1)) return index;
    }
    throw new Error(`price ${price} is not a grid level`);
  }

  function gridMarkToMarket(runtime, markPrice) {
    let baseValue = 0;
    runtime.cells.forEach((cell) => {
      if (cell.holding) baseValue += cell.base_qty * markPrice;
    });
    return runtime.quote_cash + baseValue;
  }

  function updateGridDrawdown(runtime, markPrice) {
    const equity = gridMarkToMarket(runtime, markPrice);
    runtime.equity_peak = Math.max(runtime.equity_peak, equity);
    runtime.max_drawdown = Math.max(runtime.max_drawdown, runtime.equity_peak - equity);
  }

  function equityPoint(runtime, bar) {
    const equity = gridMarkToMarket(runtime, Number(bar.close));
    return {
      ts: Math.trunc(Number(bar.ts)),
      return_pct: ((equity / Math.max(runtime.investment, PRICE_EPS)) - 1) * 100,
    };
  }

  function executeBuyCell(runtime, cellIndex, rawPrice, commissionRate, slippageRate) {
    const cell = runtime.cells[cellIndex];
    if (cell.holding) return;
    const notional = Math.min(runtime.quote_per_cell, runtime.quote_cash);
    if (notional <= PRICE_EPS) return;
    const fillPrice = buyFillPrice(rawPrice, slippageRate);
    const safePrice = Math.max(fillPrice, PRICE_EPS);
    const fee = notional * commissionRate;
    const qty = notional / safePrice;
    runtime.quote_cash -= notional + fee;
    runtime.total_fees += fee;
    cell.holding = true;
    cell.base_qty = qty;
    cell.buy_price = fillPrice;
    cell.buy_fee = fee;
    if (cell.sell_level <= PRICE_EPS) cell.sell_level = runtime.levels[cellIndex + 1];
  }

  function executeSellCell(runtime, cellIndex, rawPrice, commissionRate, slippageRate, countAsGridCycle) {
    const cell = runtime.cells[cellIndex];
    if (!cell.holding || cell.base_qty <= PRICE_EPS) return;
    const fillPrice = sellFillPrice(rawPrice, slippageRate);
    const notional = cell.base_qty * fillPrice;
    const fee = notional * commissionRate;
    const buyCost = cell.base_qty * cell.buy_price + cell.buy_fee;
    const cyclePnl = notional - fee - buyCost;
    runtime.quote_cash += notional - fee;
    runtime.total_fees += fee;
    if (countAsGridCycle) {
      runtime.grid_profit += cyclePnl;
      runtime.completed_cycles += 1;
    }
    cell.holding = false;
    cell.base_qty = 0;
    cell.buy_price = 0;
    cell.buy_fee = 0;
    cell.sell_level = 0;
  }

  function priceInRange(runtime, price) {
    return runtime.min_price - PRICE_EPS <= price && price <= runtime.max_price + PRICE_EPS;
  }

  function segmentCanTrade(runtime, startPrice, targetPrice) {
    const lo = Math.min(startPrice, targetPrice);
    const hi = Math.max(startPrice, targetPrice);
    if (hi < runtime.min_price - PRICE_EPS) return false;
    if (lo > runtime.max_price + PRICE_EPS) return false;
    return true;
  }

  function bootstrapGrid(runtime, startPrice, commissionRate, slippageRate) {
    if (runtime.bootstrapped) return;
    const prefill = [];
    for (let cellIndex = 0; cellIndex < runtime.grid_num; cellIndex += 1) {
      if (runtime.levels[cellIndex + 1] <= startPrice + PRICE_EPS) prefill.push(cellIndex);
    }
    const sellLevelsAbove = runtime.levels.slice(1).filter((level) => level > startPrice + PRICE_EPS);
    prefill.forEach((cellIndex, offset) => {
      let buyPrice;
      let sellLevel;
      if (runtime.bootstrap_mode === 'limit') {
        buyPrice = runtime.levels[cellIndex];
        sellLevel = runtime.levels[cellIndex + 1];
      } else {
        buyPrice = Math.min(Math.max(startPrice, runtime.min_price), runtime.max_price);
        sellLevel = offset < sellLevelsAbove.length ? sellLevelsAbove[offset] : runtime.levels[runtime.levels.length - 1];
      }
      runtime.cells[cellIndex].sell_level = sellLevel;
      executeBuyCell(runtime, cellIndex, buyPrice, commissionRate, slippageRate);
    });
    runtime.bootstrapped = true;
  }

  function processLevelCrossing(runtime, direction, levelPrice, commissionRate, slippageRate) {
    if (!priceInRange(runtime, levelPrice)) return;
    const crossedIndex = levelIndex(runtime.levels, levelPrice);
    if (direction === 'down') {
      if (crossedIndex >= runtime.grid_num) return;
      executeBuyCell(runtime, crossedIndex, levelPrice, commissionRate, slippageRate);
      return;
    }
    if (crossedIndex <= 0) return;
    runtime.cells.forEach((cell, cellIndex) => {
      if (!cell.holding) return;
      const sellLevel = cell.sell_level > PRICE_EPS ? cell.sell_level : runtime.levels[cellIndex + 1];
      if (Math.abs(sellLevel - levelPrice) <= PRICE_EPS * Math.max(levelPrice, 1)) {
        executeSellCell(runtime, cellIndex, levelPrice, commissionRate, slippageRate, true);
      }
    });
  }

  function crossedLevels(currentPrice, targetPrice, levels) {
    const events = [];
    if (targetPrice > currentPrice + PRICE_EPS) {
      const crossed = levels.filter((level) => currentPrice < level && level <= targetPrice + PRICE_EPS);
      crossed.sort((left, right) => left - right).forEach((level) => events.push(['up', level]));
    } else if (currentPrice > targetPrice + PRICE_EPS) {
      const crossed = levels.filter((level) => targetPrice - PRICE_EPS <= level && level < currentPrice);
      crossed.sort((left, right) => right - left).forEach((level) => events.push(['down', level]));
    }
    return events;
  }

  function simulateGridPriceSegment(runtime, startPrice, targetPrice, commissionRate, slippageRate) {
    if (!segmentCanTrade(runtime, startPrice, targetPrice)) return;
    crossedLevels(startPrice, targetPrice, runtime.levels).forEach((event) => {
      processLevelCrossing(runtime, event[0], event[1], commissionRate, slippageRate);
    });
  }

  function newGridRuntime(config) {
    const levels = buildGridLevels(config.min_price, config.max_price, config.grid_num, config.grid_mode);
    const cells = [];
    for (let index = 0; index < config.grid_num; index += 1) cells.push(newGridCell());
    return {
      levels,
      grid_num: config.grid_num,
      investment: config.investment,
      quote_per_cell: config.investment / config.grid_num,
      quote_cash: config.investment,
      min_price: Number(config.min_price),
      max_price: Number(config.max_price),
      bootstrap_mode: config.bootstrap_mode,
      cells,
      grid_profit: 0,
      completed_cycles: 0,
      total_fees: 0,
      bootstrapped: false,
      equity_peak: config.investment,
      max_drawdown: 0,
      forced_exit_at_end: false,
    };
  }

  function simulateGridBarPath(runtimeBeforeBar, bar, pathFields, commissionRate, slippageRate) {
    const runtime = clone(runtimeBeforeBar);
    const prices = barPathPrices(bar, pathFields);
    if (!runtime.bootstrapped) bootstrapGrid(runtime, prices[0], commissionRate, slippageRate);
    for (let index = 0; index < prices.length - 1; index += 1) {
      simulateGridPriceSegment(runtime, prices[index], prices[index + 1], commissionRate, slippageRate);
    }
    updateGridDrawdown(runtime, bar.close);
    return runtime;
  }

  function conservativeKey(runtime, closePrice) {
    return [runtime.grid_profit, gridMarkToMarket(runtime, closePrice), -runtime.max_drawdown];
  }

  function forceCloseGrid(runtime, exitPrice, commissionRate, slippageRate) {
    let hadPosition = false;
    for (let cellIndex = 0; cellIndex < runtime.grid_num; cellIndex += 1) {
      if (runtime.cells[cellIndex].holding) {
        hadPosition = true;
        executeSellCell(runtime, cellIndex, exitPrice, commissionRate, slippageRate, false);
      }
    }
    runtime.forced_exit_at_end = hadPosition;
  }

  function runGridRuntime(bars, config, commissionRate, slippageRate, closeOpenPositionsAtEnd, captureEquity) {
    let runtime = newGridRuntime(config);
    let outOfRangeBars = 0;
    const equityCurve = [];
    bars.forEach((bar) => {
      if (bar.close < config.min_price - PRICE_EPS || bar.close > config.max_price + PRICE_EPS) {
        outOfRangeBars += 1;
      }
      const candidates = PRICE_PATHS.map((pathFields) => simulateGridBarPath(
        runtime,
        bar,
        pathFields,
        commissionRate,
        slippageRate,
      ));
      runtime = minBy(candidates, (candidate) => conservativeKey(candidate, bar.close));
      if (captureEquity) equityCurve.push(equityPoint(runtime, bar));
    });
    if (closeOpenPositionsAtEnd && bars.length) {
      const finalBar = bars[bars.length - 1];
      forceCloseGrid(runtime, finalBar.close, commissionRate, slippageRate);
      updateGridDrawdown(runtime, finalBar.close);
      if (captureEquity) equityCurve[equityCurve.length - 1] = equityPoint(runtime, finalBar);
    }
    return { runtime, outOfRangeBars, equityCurve };
  }

  function gridResultFromRuntime(runtime, config, bars, outOfRangeBars) {
    const finalPrice = bars.length ? bars[bars.length - 1].close : 0;
    let baseRemainingQty = 0;
    runtime.cells.forEach((cell) => {
      if (cell.holding) baseRemainingQty += cell.base_qty;
    });
    const totalPnl = gridMarkToMarket(runtime, finalPrice) - config.investment;
    const spanMs = bars.length >= 2 ? Math.max(1, bars[bars.length - 1].ts - bars[0].ts) : 1;
    const spanDays = spanMs / DAY_MS;
    let spacing = 0;
    if (runtime.grid_num > 0) {
      const midpoint = Math.max((config.min_price + config.max_price) / 2, PRICE_EPS);
      const spacings = [];
      for (let index = 0; index < runtime.grid_num; index += 1) {
        spacings.push((Math.abs(runtime.levels[index + 1] - runtime.levels[index]) / midpoint) * 100);
      }
      spacing = sum(spacings) / spacings.length;
    }
    const gridProfitPerDay = spanDays > 0 ? runtime.grid_profit / spanDays : runtime.grid_profit;
    return {
      min_price: config.min_price,
      max_price: config.max_price,
      grid_num: config.grid_num,
      grid_mode: config.grid_mode,
      investment: config.investment,
      bars: bars.length,
      completed_cycles: runtime.completed_cycles,
      grid_profit: runtime.grid_profit,
      total_pnl: totalPnl,
      total_fees: runtime.total_fees,
      max_drawdown: runtime.max_drawdown,
      quote_remaining: runtime.quote_cash,
      base_remaining_qty: baseRemainingQty,
      avg_spacing_pct: spacing,
      grid_profit_per_day: gridProfitPerDay,
      span_days: spanDays,
      forced_exit_at_end: runtime.forced_exit_at_end,
      out_of_range_bars: outOfRangeBars,
    };
  }

  function runGridBacktest(bars, config, commissionRate, slippageRate, closeOpenPositionsAtEnd, captureEquity) {
    if (!bars || !bars.length) throw new Error('bars cannot be empty');
    validateBars(bars);
    if (config.investment <= 0) throw new Error('investment must be > 0');
    if (commissionRate < 0 || slippageRate < 0) {
      throw new Error('commission_rate and slippage_rate must be >= 0');
    }
    const bootstrapMode = String(config.bootstrap_mode).trim().toLowerCase();
    if (bootstrapMode !== 'market' && bootstrapMode !== 'limit') {
      throw new Error("bootstrap_mode must be 'market' or 'limit'");
    }
    const normalized = {
      min_price: Number(config.min_price),
      max_price: Number(config.max_price),
      grid_num: Math.trunc(Number(config.grid_num)),
      grid_mode: normalizeGridMode(config.grid_mode),
      investment: Number(config.investment),
      bootstrap_mode: bootstrapMode,
    };
    const ran = runGridRuntime(
      bars,
      normalized,
      Number(commissionRate),
      Number(slippageRate),
      closeOpenPositionsAtEnd,
      captureEquity,
    );
    return {
      result: gridResultFromRuntime(ran.runtime, normalized, bars, ran.outOfRangeBars),
      equityCurve: ran.equityCurve,
    };
  }

  function runGridBacktestOnBars(bars, config, commissionRate, slippageRate, closeOpenPositionsAtEnd) {
    return runGridBacktest(
      bars,
      config,
      commissionRate === undefined ? 0 : commissionRate,
      slippageRate === undefined ? 0 : slippageRate,
      closeOpenPositionsAtEnd === undefined ? true : closeOpenPositionsAtEnd,
      false,
    ).result;
  }

  function runGridBacktestTraceOnBars(bars, config, commissionRate, slippageRate, closeOpenPositionsAtEnd) {
    const ran = runGridBacktest(
      bars,
      config,
      commissionRate === undefined ? 0 : commissionRate,
      slippageRate === undefined ? 0 : slippageRate,
      closeOpenPositionsAtEnd === undefined ? true : closeOpenPositionsAtEnd,
      true,
    );
    return [ran.result, ran.equityCurve];
  }

  function netMarginPerCyclePct(minPrice, maxPrice, gridNum, commissionRate) {
    const spacing = gridSpacingPct(minPrice, maxPrice, gridNum, 'arithmetic');
    return spacing - commissionRate * 200;
  }

  function sortMarginRows(rows) {
    return sortedBy(rows, (row) => [row.grid_profit, row.completed_cycles, row.margin_pct], true);
  }

  function annotateDensityMetrics(rows) {
    const rowsByGrid = sortedBy(rows, (row) => [row.grid_num, row.margin_pct], false);
    const dropsByGridNum = new Map();
    let previousRow = null;
    rowsByGrid.forEach((row) => {
      if (previousRow === null) dropsByGridNum.set(row.grid_num, 0);
      else {
        const gridDelta = Math.max(1, row.grid_num - previousRow.grid_num);
        dropsByGridNum.set(row.grid_num, (previousRow.grid_profit - row.grid_profit) / gridDelta);
      }
      previousRow = row;
    });
    return rows.map((row) => ({
      margin_pct: row.margin_pct,
      grid_num: row.grid_num,
      completed_cycles: row.completed_cycles,
      net_margin_per_cycle_pct: row.net_margin_per_cycle_pct,
      grid_profit: row.grid_profit,
      grid_profit_per_grid: row.grid_profit / Math.max(row.grid_num, 1),
      grid_profit_per_day: row.grid_profit_per_day,
      marginal_profit_drop: dropsByGridNum.has(row.grid_num) ? dropsByGridNum.get(row.grid_num) : 0,
      total_pnl: row.total_pnl,
      min_price: row.min_price,
      max_price: row.max_price,
    }));
  }

  function roundTripFeePct(commissionRate) {
    return Number(commissionRate) * 200;
  }

  function dedupRowsByGridNum(rows) {
    const bestByGrid = new Map();
    rows.forEach((row) => {
      const current = bestByGrid.get(row.grid_num);
      if (
        current === undefined
        || cmpKey([row.grid_profit, -row.margin_pct], [current.grid_profit, -current.margin_pct]) > 0
      ) {
        bestByGrid.set(row.grid_num, row);
      }
    });
    return sortedBy([...bestByGrid.values()], (row) => [row.grid_num], false);
  }

  function filterNetFeeSafe(rows, commissionRate, netFeeMultiplier) {
    const netFloor = netFeeMultiplier * roundTripFeePct(commissionRate);
    if (netFloor <= 0) return rows.slice();
    return rows.filter((row) => row.net_margin_per_cycle_pct >= netFloor);
  }

  function softSlopeLimit(candidates, softSlopeFactor) {
    const drops = candidates
      .map((row) => row.marginal_profit_drop)
      .filter((drop) => drop > 0);
    if (!drops.length) return Infinity;
    const dropsSorted = drops.slice().sort((left, right) => left - right);
    const mid = Math.floor(dropsSorted.length / 2);
    const medianDrop = dropsSorted.length % 2 === 1
      ? dropsSorted[mid]
      : (dropsSorted[mid - 1] + dropsSorted[mid]) / 2;
    return Math.max(medianDrop * softSlopeFactor, 1e-12);
  }

  function pickDenseRecommended(rows, minProfitRatio, commissionRate, netFeeMultiplier, softSlopeFactor) {
    const ratio = minProfitRatio === undefined ? DEFAULT_MIN_PROFIT_RATIO : minProfitRatio;
    const commission = commissionRate === undefined ? 0 : commissionRate;
    const netMultiplier = netFeeMultiplier === undefined ? DEFAULT_NET_FEE_MULTIPLIER : netFeeMultiplier;
    const slopeFactor = softSlopeFactor === undefined ? DEFAULT_SOFT_SLOPE_FACTOR : softSlopeFactor;
    if (ratio <= 0 || ratio > 1) throw new Error('min_profit_ratio must be in (0, 1]');
    if (netMultiplier < 0) throw new Error('net_fee_multiplier must be >= 0');
    if (slopeFactor <= 0) throw new Error('soft_slope_factor must be > 0');
    if (!rows.length) throw new Error('rows cannot be empty');
    const deduped = dedupRowsByGridNum(rows);
    const positiveRows = deduped.filter((row) => row.grid_profit > 0);
    if (!positiveRows.length) {
      return maxBy(deduped, (row) => [row.grid_profit, row.completed_cycles, row.margin_pct]);
    }
    const feeSafeRows = filterNetFeeSafe(positiveRows, commission, netMultiplier);
    const pool = feeSafeRows.length ? feeSafeRows : positiveRows;
    const bestProfit = Math.max(...pool.map((row) => row.grid_profit));
    const profitFloor = bestProfit * ratio;
    const denseCandidates = pool.filter((row) => row.grid_profit >= profitFloor);
    if (!denseCandidates.length) {
      return maxBy(pool, (row) => [row.grid_profit_per_grid, row.grid_num, row.grid_profit]);
    }
    const slopeLimit = softSlopeLimit(denseCandidates, slopeFactor);
    const ranked = sortedBy(
      denseCandidates,
      (row) => [row.grid_num, row.grid_profit, row.grid_profit_per_grid],
      true,
    );
    for (let index = 0; index < ranked.length; index += 1) {
      if (ranked[index].marginal_profit_drop <= slopeLimit) return ranked[index];
    }
    return ranked[0];
  }

  function pickKneePareto(rows) {
    const deduped = dedupRowsByGridNum(rows);
    const positiveRows = deduped.filter((row) => row.grid_profit > 0);
    if (!positiveRows.length) {
      return maxBy(deduped, (row) => [row.grid_profit, row.completed_cycles, row.margin_pct]);
    }
    const pareto = [];
    positiveRows.forEach((row) => {
      const dominated = positiveRows.some((other) => {
        if (other === row) return false;
        const betterOrEqual = other.grid_num >= row.grid_num && other.grid_profit >= row.grid_profit;
        const strictlyBetter = other.grid_num > row.grid_num || other.grid_profit > row.grid_profit;
        return betterOrEqual && strictlyBetter;
      });
      if (!dominated) pareto.push(row);
    });
    if (pareto.length === 1) return pareto[0];
    const minGrids = Math.min(...pareto.map((row) => row.grid_num));
    const maxGrids = Math.max(...pareto.map((row) => row.grid_num));
    const minProfit = Math.min(...pareto.map((row) => row.grid_profit));
    const maxProfit = Math.max(...pareto.map((row) => row.grid_profit));
    const gridSpan = Math.max(maxGrids - minGrids, 1);
    const profitSpan = Math.max(maxProfit - minProfit, 1e-12);
    return maxBy(pareto, (row) => [
      ((((row.grid_num - minGrids) / gridSpan) * ((row.grid_profit - minProfit) / profitSpan)) ** 0.5),
      row.grid_num,
      row.grid_profit,
    ]);
  }

  function splitBarsHalf(bars) {
    if (bars.length < MIN_BARS_PER_OOS_HALF * 2) {
      throw new Error(`need at least ${MIN_BARS_PER_OOS_HALF * 2} bars for OOS split`);
    }
    const mid = Math.floor(bars.length / 2);
    if (mid < MIN_BARS_PER_OOS_HALF || bars.length - mid < MIN_BARS_PER_OOS_HALF) {
      throw new Error('each OOS half must contain at least 2 bars');
    }
    return [bars.slice(0, mid), bars.slice(mid)];
  }

  function marginGridProfitOnBars(
    bars,
    marginPct,
    observed,
    commissionRate,
    slippageRate,
    investment,
    bootstrapMode,
    closeOpenPositionsAtEnd,
  ) {
    const halfObserved = observed === undefined || observed === null ? observedPriceRange(bars) : observed;
    const config = configForMargin(halfObserved, marginPct, investment, bootstrapMode);
    const result = runGridBacktestOnBars(
      bars,
      config,
      commissionRate,
      slippageRate,
      closeOpenPositionsAtEnd,
    );
    return Number(result.grid_profit);
  }

  function validateMarginOos(bars, marginGrid, options) {
    const settings = options || {};
    const commissionRate = settings.commissionRate === undefined ? 0 : settings.commissionRate;
    const slippageRate = settings.slippageRate === undefined ? 0 : settings.slippageRate;
    const investment = settings.investment === undefined ? 1 : settings.investment;
    const bootstrapMode = settings.bootstrapMode === undefined ? 'market' : settings.bootstrapMode;
    const requireFeeClearance = settings.requireFeeClearance === undefined ? true : settings.requireFeeClearance;
    const feeMultiplier = settings.feeMultiplier === undefined ? 3 : settings.feeMultiplier;
    const closeOpen = settings.closeOpenPositionsAtEnd === undefined ? true : settings.closeOpenPositionsAtEnd;
    if (!bars.length) throw new Error('bars cannot be empty');
    const halves = splitBarsHalf(bars);
    const observedFirst = observedPriceRange(halves[0]);
    const observedSecond = observedPriceRange(halves[1]);
    const results = new Map();
    marginGrid.forEach((marginPct) => {
      if (marginPct <= 0) return;
      if (requireFeeClearance) {
        const failedFee = [observedFirst, observedSecond].some((halfObserved) => {
          const gridNum = gridNumForMargin(halfObserved.range_width_pct, marginPct);
          return !clearsFeeThreshold(
            halfObserved.min_price,
            halfObserved.max_price,
            gridNum,
            'arithmetic',
            commissionRate,
            feeMultiplier,
          );
        });
        if (failedFee) return;
      }
      try {
        const firstProfit = marginGridProfitOnBars(
          halves[0],
          marginPct,
          observedFirst,
          commissionRate,
          slippageRate,
          investment,
          bootstrapMode,
          closeOpen,
        );
        const secondProfit = marginGridProfitOnBars(
          halves[1],
          marginPct,
          observedSecond,
          commissionRate,
          slippageRate,
          investment,
          bootstrapMode,
          closeOpen,
        );
        results.set(Number(marginPct), {
          first_half_profit: firstProfit,
          second_half_profit: secondProfit,
          oos_pass: firstProfit > 0 && secondProfit > 0,
        });
      } catch (error) {
        void error;
      }
    });
    return results;
  }

  function filterRowsByOos(rows, oosValidation) {
    if (!oosValidation.size) return { rows: rows.slice(), applied: false };
    const valid = rows.filter((row) => {
      const info = oosValidation.get(row.margin_pct);
      return info ? info.oos_pass : false;
    });
    if (valid.length) return { rows: valid, applied: true };
    return { rows: rows.slice(), applied: false };
  }

  function sweepGridMargins(bars, options) {
    const settings = options || {};
    const marginGrid = settings.marginGrid;
    const commissionRate = settings.commissionRate === undefined ? 0 : Number(settings.commissionRate);
    const slippageRate = settings.slippageRate === undefined ? 0 : Number(settings.slippageRate);
    const investment = settings.investment === undefined ? 1 : Number(settings.investment);
    const bootstrapMode = settings.bootstrapMode === undefined ? 'market' : settings.bootstrapMode;
    const requireFeeClearance = settings.requireFeeClearance === undefined ? true : settings.requireFeeClearance;
    const feeMultiplier = settings.feeMultiplier === undefined ? 3 : settings.feeMultiplier;
    const closeOpen = settings.closeOpenPositionsAtEnd === undefined ? true : settings.closeOpenPositionsAtEnd;
    if (!bars.length) throw new Error('bars cannot be empty');
    if (!marginGrid || !marginGrid.length) throw new Error('margin_grid cannot be empty');
    if (investment <= 0) throw new Error('investment must be > 0');
    if (commissionRate < 0 || slippageRate < 0) {
      throw new Error('commission_rate and slippage_rate must be >= 0');
    }
    const observed = observedPriceRange(bars);
    const rows = [];
    marginGrid.forEach((marginPct) => {
      if (marginPct <= 0) return;
      const gridNum = gridNumForMargin(observed.range_width_pct, marginPct);
      if (
        requireFeeClearance
        && !clearsFeeThreshold(
          observed.min_price,
          observed.max_price,
          gridNum,
          'arithmetic',
          commissionRate,
          feeMultiplier,
        )
      ) {
        return;
      }
      const config = configForMargin(observed, marginPct, investment, bootstrapMode);
      let result;
      try {
        result = runGridBacktestOnBars(bars, config, commissionRate, slippageRate, closeOpen);
      } catch (error) {
        void error;
        return;
      }
      rows.push({
        margin_pct: Number(marginPct),
        grid_num: Math.trunc(result.grid_num),
        completed_cycles: Math.trunc(result.completed_cycles),
        net_margin_per_cycle_pct: netMarginPerCyclePct(
          result.min_price,
          result.max_price,
          result.grid_num,
          commissionRate,
        ),
        grid_profit: Number(result.grid_profit),
        grid_profit_per_grid: 0,
        grid_profit_per_day: Number(result.grid_profit_per_day),
        marginal_profit_drop: 0,
        total_pnl: Number(result.total_pnl),
        min_price: Number(result.min_price),
        max_price: Number(result.max_price),
      });
    });
    return sortMarginRows(annotateDensityMetrics(rows));
  }

  function pyFloatKey(value) {
    if (Number.isInteger(value)) return value.toFixed(1);
    return String(value);
  }

  function recommendGridMargin(bars, options) {
    const settings = options || {};
    const margins = settings.marginGrid ? settings.marginGrid.slice() : defaultMarginGrid();
    const commissionRate = settings.commissionRate === undefined ? 0 : Number(settings.commissionRate);
    const slippageRate = settings.slippageRate === undefined ? 0 : Number(settings.slippageRate);
    const investment = settings.investment === undefined ? 1 : Number(settings.investment);
    const bootstrapMode = settings.bootstrapMode === undefined ? 'market' : settings.bootstrapMode;
    const requireFeeClearance = settings.requireFeeClearance === undefined ? true : Boolean(settings.requireFeeClearance);
    const closeOpen = settings.closeOpenPositionsAtEnd === undefined ? true : Boolean(settings.closeOpenPositionsAtEnd);
    const minProfitRatio = settings.minProfitRatio === undefined ? DEFAULT_MIN_PROFIT_RATIO : Number(settings.minProfitRatio);
    const netFeeMultiplier = settings.netFeeMultiplier === undefined ? DEFAULT_NET_FEE_MULTIPLIER : Number(settings.netFeeMultiplier);
    const softSlopeFactor = settings.softSlopeFactor === undefined ? DEFAULT_SOFT_SLOPE_FACTOR : Number(settings.softSlopeFactor);
    const requireOos = settings.requireOos === undefined ? true : Boolean(settings.requireOos);
    const symbol = settings.symbol === undefined ? '' : settings.symbol;
    const timeframe = settings.timeframe === undefined ? '' : settings.timeframe;
    const observed = observedPriceRange(bars);
    const rows = sweepGridMargins(bars, {
      marginGrid: margins,
      commissionRate,
      slippageRate,
      investment,
      bootstrapMode,
      requireFeeClearance,
      closeOpenPositionsAtEnd: closeOpen,
    });
    if (!rows.length) throw new Error('no margin levels produced results after filtering');
    let oosValidation = new Map();
    let oosApplied = false;
    let oosFallback = false;
    let pickerRows = rows;
    if (requireOos && bars.length >= MIN_BARS_PER_OOS_HALF * 2) {
      try {
        oosValidation = validateMarginOos(bars, rows.map((row) => row.margin_pct), {
          commissionRate,
          slippageRate,
          investment,
          bootstrapMode,
          requireFeeClearance,
          closeOpenPositionsAtEnd: closeOpen,
        });
        const filtered = filterRowsByOos(rows, oosValidation);
        pickerRows = filtered.rows;
        oosApplied = filtered.applied;
        oosFallback = oosValidation.size > 0 && !oosApplied;
      } catch (error) {
        if (!(error instanceof Error) || !/OOS split|at least 2 bars/.test(String(error.message || ''))) {
          throw error;
        }
      }
    }
    const recommended = pickDenseRecommended(
      pickerRows,
      minProfitRatio,
      commissionRate,
      netFeeMultiplier,
      softSlopeFactor,
    );
    const feeSafeForShadow = filterNetFeeSafe(
      dedupRowsByGridNum(pickerRows),
      commissionRate,
      netFeeMultiplier,
    );
    const shadowKnee = pickKneePareto(feeSafeForShadow.length ? feeSafeForShadow : pickerRows);
    let spanDays = 0;
    if (bars.length >= 2) spanDays = Math.max(1, bars[bars.length - 1].ts - bars[0].ts) / DAY_MS;
    const bestProfit = Math.max(...rows.map((row) => row.grid_profit));
    const profitRetentionPct = bestProfit > 0 ? (recommended.grid_profit / bestProfit) * 100 : 0;
    const feeRtPct = roundTripFeePct(commissionRate);
    const recommendedOos = oosValidation.get(recommended.margin_pct) || null;
    let oosValidCount = 0;
    oosValidation.forEach((info) => {
      if (info.oos_pass) oosValidCount += 1;
    });
    const oosValidationObject = {};
    oosValidation.forEach((info, marginPct) => {
      oosValidationObject[pyFloatKey(marginPct)] = info;
    });
    return {
      recommended: Object.assign({}, recommended, {
        grids_at_offset_6pct: gridNumForOffsetPct(6, recommended.margin_pct),
        grids_at_offset_8pct: gridNumForOffsetPct(8, recommended.margin_pct),
      }),
      rows,
      meta: {
        symbol,
        timeframe,
        bars: bars.length,
        span_days: spanDays,
        observed_range: observed,
        commission_rate: commissionRate,
        margin_candidates: margins.length,
        margin_evaluated: rows.length,
        min_profit_ratio: minProfitRatio,
        net_fee_multiplier: netFeeMultiplier,
        net_floor_pct: netFeeMultiplier * feeRtPct,
        soft_slope_factor: softSlopeFactor,
        require_oos: requireOos,
        oos_applied: oosApplied,
        oos_fallback: oosFallback,
        oos_valid_count: oosValidCount,
        oos_validation: oosValidationObject,
        recommended_oos: recommendedOos,
        best_grid_profit: bestProfit,
        profit_retention_pct: profitRetentionPct,
        shadow_knee_pareto: shadowKnee,
      },
    };
  }

  function sliceLastDays(bars, periodDays) {
    if (!bars.length) return [];
    const cutoff = Math.trunc(Number(bars[bars.length - 1].ts)) - Math.trunc(Number(periodDays)) * DAY_MS;
    return bars.filter((bar) => Math.trunc(Number(bar.ts)) >= cutoff);
  }

  function coversPeriod(bars, periodDays) {
    if (periodDays <= 0 || bars.length < MIN_PERIOD_BARS) return false;
    return Math.trunc(Number(bars[bars.length - 1].ts)) - Math.trunc(Number(bars[0].ts)) >= Math.trunc(Number(periodDays)) * DAY_MS;
  }

  function runMargin(bars, marginPct) {
    const observed = observedPriceRange(bars);
    const config = configForMargin(observed, marginPct, 1, 'market');
    return runGridBacktestOnBars(bars, config, 0, 0, true);
  }

  function halfPeriodMetrics(run) {
    return {
      completed_cycles: run.completed_cycles,
      grid_return_pct: (run.grid_profit / run.investment) * 100,
      position_return_pct: ((run.total_pnl - run.grid_profit) / run.investment) * 100,
      total_return_pct: (run.total_pnl / run.investment) * 100,
    };
  }

  function evaluateCandidate(bars, marginPct) {
    const halves = splitBarsHalf(bars);
    const full = runMargin(bars, marginPct);
    const first = runMargin(halves[0], marginPct);
    const second = runMargin(halves[1], marginPct);
    return {
      margin_pct: Number(marginPct),
      total_pnl: Number(full.total_pnl),
      max_drawdown: Number(full.max_drawdown),
      completed_cycles: Math.trunc(full.completed_cycles),
      first: halfPeriodMetrics(first),
      second: halfPeriodMetrics(second),
      first_half_pnl: Number(first.total_pnl),
      second_half_pnl: Number(second.total_pnl),
      stable: Number(first.total_pnl) > 0 && Number(second.total_pnl) > 0,
    };
  }

  function pickStableCandidate(candidates) {
    const stable = candidates.filter((candidate) => candidate.stable);
    if (!stable.length) return null;
    return maxBy(stable, (candidate) => [
      candidate.total_pnl,
      -candidate.max_drawdown,
      candidate.completed_cycles,
      candidate.margin_pct,
    ]);
  }

  function selectionReason(periodDays, picked, candidates) {
    const stable = candidates.filter((candidate) => candidate.stable);
    const prefix = `Trong ${periodDays} ngày gần nhất, mức ${picked.margin_pct.toFixed(2)}% có tổng kết quả cao nhất trong các mức ổn định.`;
    const totalTies = stable.filter((candidate) => candidate.total_pnl === picked.total_pnl);
    if (totalTies.length <= 1) return prefix;
    const drawdownTies = totalTies.filter((candidate) => candidate.max_drawdown === picked.max_drawdown);
    if (drawdownTies.length <= 1) {
      return `${prefix} Khi tổng kết quả bằng nhau, mức này có mức giảm lớn nhất thấp hơn.`;
    }
    const cycleTies = drawdownTies.filter((candidate) => candidate.completed_cycles === picked.completed_cycles);
    if (cycleTies.length <= 1) {
      return `${prefix} Khi tổng kết quả và mức giảm bằng nhau, mức này có nhiều lượt hoàn tất hơn.`;
    }
    return `${prefix} Các chỉ số bằng nhau nên hệ thống chọn biên lớn hơn.`;
  }

  function emptyPeriod(periodDays, barCount, status, reason) {
    return {
      period_days: periodDays,
      status,
      bars: barCount,
      margin_pct: null,
      total_return_pct: null,
      completed_cycles: 0,
      completed_cycles_per_day: null,
      max_drawdown_pct: null,
      first_half_return_pct: null,
      second_half_return_pct: null,
      stable: false,
      reason,
      equity_curve: [],
    };
  }

  function compareGridMarginPeriods(bars, periods, marginGrid) {
    const periodList = periods === undefined ? DEFAULT_UI_PERIODS : periods;
    const margins = marginGrid === undefined || marginGrid === null ? defaultMarginGrid() : marginGrid.slice();
    const results = [];
    periodList.forEach((rawDays) => {
      const periodDays = Math.trunc(Number(rawDays));
      const windowBars = sliceLastDays(bars, periodDays);
      if (!coversPeriod(windowBars, periodDays)) {
        results.push(emptyPeriod(
          periodDays,
          windowBars.length,
          'insufficient_data',
          'Chưa đủ dữ liệu để phân tích khoảng thời gian này.',
        ));
        return;
      }
      const candidates = [];
      margins.forEach((margin) => {
        if (Number(margin) <= 0) return;
        try {
          candidates.push(evaluateCandidate(windowBars, Number(margin)));
        } catch (error) {
          // Python compare_grid_margin_periods swallows ValueError per margin.
          if (error instanceof Error) return;
          throw error;
        }
      });
      const picked = pickStableCandidate(candidates);
      if (picked === null) {
        const count = candidates.length;
        const firstPositive = candidates.filter((candidate) => candidate.first_half_pnl > 0).length;
        const secondPositive = candidates.filter((candidate) => candidate.second_half_pnl > 0).length;
        const reason = count
          ? `Trong ${count} mức biên tính được, nửa đầu có ${firstPositive} mức lãi và nửa sau có ${secondPositive} mức lãi. Không có cùng một mức biên lãi ở cả hai nửa kỳ.`
          : 'Không tính được kết quả cho mức biên nào trong kỳ này.';
        const period = emptyPeriod(periodDays, windowBars.length, 'no_stable_margin', reason);
        period.diagnostics = candidates.map(({ margin_pct, first, second }) => ({ margin_pct, first, second }));
        results.push(period);
        return;
      }
      const observed = observedPriceRange(windowBars);
      const config = configForMargin(observed, picked.margin_pct, 1, 'market');
      const traced = runGridBacktestTraceOnBars(windowBars, config, 0, 0, true);
      const selected = traced[0];
      const equityCurve = traced[1];
      const spanDays = Math.max(selected.span_days, 1 / 24);
      results.push({
        period_days: periodDays,
        status: 'ok',
        bars: windowBars.length,
        margin_pct: picked.margin_pct,
        total_return_pct: (selected.total_pnl / selected.investment) * 100,
        completed_cycles: selected.completed_cycles,
        completed_cycles_per_day: selected.completed_cycles / spanDays,
        max_drawdown_pct: (selected.max_drawdown / selected.investment) * 100,
        first_half_return_pct: picked.first_half_pnl * 100,
        second_half_return_pct: picked.second_half_pnl * 100,
        stable: true,
        reason: selectionReason(periodDays, picked, candidates),
        equity_curve: equityCurve,
      });
    });
    return results;
  }

  function validateGridMarginMarketBars(bars, nowMs) {
    let timestamps;
    try {
      if (!Array.isArray(bars)) throw new Error('bad');
      timestamps = bars.map((bar) => {
        const ts = Math.trunc(Number(bar.ts));
        if (!Number.isFinite(ts)) throw new Error('bad');
        return ts;
      });
    } catch (error) {
      void error;
      throw new Error(GRID_MARGIN_MARKET_ERROR);
    }
    if (!timestamps.length) throw new Error(GRID_MARGIN_MARKET_ERROR);
    const latest = timestamps[timestamps.length - 1];
    const current = nowMs === undefined || nowMs === null ? Date.now() : Math.trunc(Number(nowMs));
    const ageMs = current - latest;
    if (ageMs < -GRID_MARGIN_HOUR_MS || ageMs > 2 * GRID_MARGIN_HOUR_MS) {
      throw new Error(GRID_MARGIN_MARKET_ERROR);
    }
    if (latest - timestamps[0] < Math.min(...DEFAULT_UI_PERIODS) * DAY_MS) {
      throw new Error(GRID_MARGIN_MARKET_ERROR);
    }
    const gapLimit = Math.floor((GRID_MARGIN_HOUR_MS * 3) / 2);
    for (let index = 1; index < timestamps.length; index += 1) {
      const delta = timestamps[index] - timestamps[index - 1];
      if (delta <= 0 || delta > gapLimit) throw new Error(GRID_MARGIN_MARKET_ERROR);
    }
  }

  function parseOkxCandleRows(rows) {
    const candles = [];
    if (!Array.isArray(rows)) throw new Error('OKX candles data must be an array');
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (!Array.isArray(row) || row.length < 6) throw new Error('OKX candle has invalid shape');
      if (row[0] === null || row[0] === undefined || row[0] === '') throw new Error('OKX candle has an invalid timestamp');
      const ts = Math.trunc(Number(row[0]));
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = row[5] === null || row[5] === undefined || row[5] === '' ? 0 : Number(row[5]);
      if (!Number.isFinite(ts) || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) || !Number.isFinite(volume)) {
        throw new Error(`OKX candle ${index} has non-finite values`);
      }
      if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
        throw new Error(`OKX candle ${index} has invalid OHLC bounds`);
      }
      candles.push({
        ts,
        open,
        high,
        low,
        close,
        volume,
        confirm: row[8] === undefined || row[8] === null || row[8] === '' ? true : String(row[8]) === '1',
      });
    }
    return candles;
  }

  function listSwapInstruments(payload, options) {
    const settings = options || {};
    const quote = settings.quote;
    const search = settings.search;
    const state = Object.prototype.hasOwnProperty.call(settings, 'state') ? settings.state : 'live';
    const quoteFilter = quote === undefined || quote === null || quote === '' || quote === 'ALL'
      ? null
      : String(quote).trim().toUpperCase();
    const searchFilter = search === undefined || search === null || search === ''
      ? null
      : String(search).trim().toUpperCase();
    const stateFilter = state === undefined || state === null || state === ''
      ? null
      : String(state).trim().toLowerCase();
    const items = [];
    const data = payload && Array.isArray(payload.data) ? payload.data : [];
    data.forEach((raw) => {
      if (!raw || typeof raw !== 'object') return;
      let instId = String(raw.instId || '').toUpperCase();
      let baseCcy = String(raw.baseCcy || '').toUpperCase();
      const settleCcy = String(raw.settleCcy || '').toUpperCase();
      let quoteCcy = String(raw.quoteCcy || settleCcy).toUpperCase();
      const instrumentState = String(raw.state || '').toLowerCase();
      if (!instId) return;
      const parts = instId.split('-');
      if (!baseCcy && parts.length >= 1) baseCcy = parts[0];
      if (!quoteCcy && parts.length >= 2) quoteCcy = parts[1];
      if (quoteFilter && quoteCcy !== quoteFilter) return;
      if (stateFilter && instrumentState !== stateFilter) return;
      if (searchFilter && !instId.includes(searchFilter) && !baseCcy.includes(searchFilter)) return;
      const listTime = raw.listTime;
      items.push({
        instId,
        baseCcy,
        quoteCcy,
        settleCcy,
        ctVal: Number(raw.ctVal || 0),
        ctValCcy: String(raw.ctValCcy || '').toUpperCase(),
        ctType: String(raw.ctType || ''),
        lever: String(raw.lever || ''),
        state: instrumentState,
        listTime: listTime === undefined || listTime === null || listTime === '' ? null : Math.trunc(Number(listTime)),
        uly: String(raw.uly || ''),
      });
    });
    items.sort((left, right) => {
      if (left.quoteCcy !== right.quoteCcy) return left.quoteCcy < right.quoteCcy ? -1 : 1;
      if (left.baseCcy !== right.baseCcy) return left.baseCcy < right.baseCcy ? -1 : 1;
      if (left.instId !== right.instId) return left.instId < right.instId ? -1 : 1;
      return 0;
    });
    return items;
  }

  return {
    DAY_MS,
    UI_TIMEFRAME,
    DEFAULT_UI_PERIODS,
    GRID_MARGIN_MARKET_ERROR,
    DEFAULT_MARGIN_GRID,
    pyRound,
    buildDcaLevelsOkx,
    buildTemplate,
    backtestWithTrace,
    runBacktestOnBars,
    runBacktestTraceOnBars,
    buildGridLevels,
    gridNumForMargin,
    gridNumForOffsetPct,
    defaultMarginGrid,
    observedPriceRange,
    recommendGridMargin,
    compareGridMarginPeriods,
    pickStableCandidate,
    validateGridMarginMarketBars,
    parseOkxCandleRows,
    listSwapInstruments,
    runGridBacktestOnBars,
  };
});
