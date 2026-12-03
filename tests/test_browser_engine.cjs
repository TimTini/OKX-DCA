'use strict';

const assert = require('node:assert/strict');
const engine = require('../dca-engine.js');

function closeTo(actual, expected, epsilon = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
}

function dcaConfig(direction, maxSafetyOrders = 0) {
  return {
    direction,
    price_step_pct: 2,
    tp_pct: 1,
    max_safety_orders: maxSafetyOrders,
    amount_mult: 1,
    step_mult: 1,
    so1_ratio: 1,
    base_order_amount: 100,
  };
}

function handMathChecks() {
  for (const [direction, bars, exitNotional] of [
    ['Long', [{ ts: 0, open: 100, high: 101, low: 100, close: 101 }], 101],
    ['Short', [{ ts: 0, open: 100, high: 100, low: 99, close: 99 }], 99],
  ]) {
    const result = engine.runBacktestOnBars(
      bars,
      engine.buildTemplate(dcaConfig(direction)),
      0.001,
      0,
      false,
    );
    closeTo(result.net_profit, 1 - 100 * 0.001 - exitNotional * 0.001);
    assert.equal(result.cycles_closed_tp, 1);
  }

  const gridBars = [
    { ts: 0, open: 110, high: 110, low: 109, close: 109 },
    { ts: 3_600_000, open: 109, high: 111, low: 109, close: 111 },
  ];
  const grid = engine.runGridBacktestOnBars(
    gridBars,
    {
      min_price: 100,
      max_price: 120,
      grid_num: 2,
      grid_mode: 'arithmetic',
      investment: 100,
      bootstrap_mode: 'limit',
    },
    0.001,
    0,
    false,
  );
  assert.equal(grid.completed_cycles, 1);
  closeTo(grid.total_fees, 0.105);
  closeTo(grid.grid_profit, 4.895);
  closeTo(grid.total_pnl, 4.895);
}

function seededBoundsCheck() {
  let seed = 0x5eed123;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const bars = [];
  let price = 100;
  for (let index = 0; index < 64; index += 1) {
    const open = price;
    const close = Math.max(1, open + (random() - 0.5) * 4);
    const high = Math.max(open, close) + random() * 2;
    const low = Math.max(1, Math.min(open, close) - random() * 2);
    bars.push({ ts: index * 3_600_000, open, high, low, close });
    price = close;
  }

  for (const direction of ['Long', 'Short']) {
    const result = engine.runBacktestOnBars(
      bars,
      engine.buildTemplate(dcaConfig(direction, 3)),
      0.001,
      0.0001,
      true,
    );
    for (const key of ['net_profit', 'max_drawdown', 'max_move_against_pct', 'peak_capital_used']) {
      assert.ok(Number.isFinite(result[key]), `${direction}.${key} is not finite`);
    }
    assert.ok(result.cycles_started >= result.cycles_closed_tp);
    assert.ok(result.safety_fills >= 0);
  }

  const grid = engine.runGridBacktestOnBars(
    bars,
    {
      min_price: 95,
      max_price: 105,
      grid_num: 10,
      grid_mode: 'arithmetic',
      investment: 100,
      bootstrap_mode: 'market',
    },
    0.001,
    0.0001,
    true,
  );
  for (const key of ['grid_profit', 'total_pnl', 'total_fees', 'max_drawdown', 'base_remaining_qty']) {
    assert.ok(Number.isFinite(grid[key]), `grid.${key} is not finite`);
  }
  assert.ok(grid.completed_cycles >= 0);
  assert.ok(grid.total_fees >= 0);
}

function candleBoundaryChecks() {
  const rows = [
    [1700003600000, '100', '101', '99', '100', '1', '1', '1', '0'],
    [1700000000000, '100', '101', '99', '100', '1', '1', '1', '1'],
  ];
  const bars = engine.parseOkxCandleRows(rows);
  assert.equal(bars.length, 2);
  assert.equal(bars.at(-1).confirm, false, 'confirm=0 remains explicit and is not silently confirmed');
  const template = engine.buildTemplate(dcaConfig('Long'));
  assert.equal(engine.runBacktestOnBars(bars, template, 0, 0, true).bars, 2);
  assert.throws(() => engine.parseOkxCandleRows([
    [1700000000000, '100', null, '99', '100', '1', '1', '1', '1'],
  ]), /invalid OHLC|non-finite/);
  assert.throws(() => engine.parseOkxCandleRows([null]), /invalid shape/);
  assert.throws(() => engine.parseOkxCandleRows(null), /array/);
  assert.throws(() => engine.parseOkxCandleRows([[null, '100', '101', '99', '100', '1']]), /timestamp/);
  assert.throws(() => engine.buildTemplate({ ...dcaConfig('Long'), tp_pct: 1e-20 }), /tp_pct/);
  assert.throws(() => engine.buildTemplate({ ...dcaConfig('Long', 1), price_step_pct: 1e-20 }), /price_step_pct/);
  assert.doesNotThrow(() => engine.buildTemplate({ ...dcaConfig('Long'), tp_pct: 150 }));
  assert.doesNotThrow(() => engine.buildTemplate({ ...dcaConfig('Short', 1), price_step_pct: 150 }));
  assert.doesNotThrow(() => engine.buildTemplate({ ...dcaConfig('Long', 1), tp_pct: 0.00001 }));
  assert.throws(() => engine.buildTemplate({ ...dcaConfig('Short'), tp_pct: 100 }));
}

function invalidParametersAndFlatGrid() {
  assert.throws(() => engine.buildTemplate({ ...dcaConfig('Long'), max_safety_orders: 1.5 }));
  assert.throws(() => engine.buildTemplate({ ...dcaConfig('Long', 1), price_step_pct: 100 }));
  const outside = [{ ts: 0, open: 50, high: 51, low: 49, close: 50 }];
  const flat = engine.runGridBacktestOnBars(outside, {
    min_price: 100, max_price: 120, grid_num: 2, grid_mode: 'arithmetic',
    investment: 100, bootstrap_mode: 'limit',
  }, 0, 0, true);
  assert.equal(flat.forced_exit_at_end, false);
  assert.equal(flat.total_pnl, 0);
}

invalidParametersAndFlatGrid();
candleBoundaryChecks();
handMathChecks();
seededBoundsCheck();
console.log('OK browser engine hand math + seeded bounds');

// A flat market reaches neither profit threshold. Zero is a result for both halves.
const flatWeek = Array.from({ length: 169 }, (_, i) => ({
  ts: i * 3_600_000, open: 100, high: 100, low: 100, close: 100,
}));
const [flatWeekCard, shortHistoryCard] = engine.compareGridMarginPeriods(flatWeek, [7, 30], [0.5, 1]);
assert.equal(flatWeekCard.status, 'no_stable_margin');
assert.equal(flatWeekCard.margin_pct, null);
assert.equal(flatWeekCard.diagnostics.length, 2);
for (const row of flatWeekCard.diagnostics) {
  for (const half of [row.first, row.second]) {
    assert.deepEqual(half, { completed_cycles: 0, grid_return_pct: 0, position_return_pct: 0, total_return_pct: 0 });
  }
}
assert.match(flatWeekCard.reason, /nửa đầu có 0 mức lãi và nửa sau có 0/);
assert.equal(shortHistoryCard.status, 'insufficient_data');
assert.equal(shortHistoryCard.diagnostics, undefined);
