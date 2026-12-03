const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  analyzeSamples,
  buildTickerSubscription,
  countPmLegs,
  formatScannerPrice,
  formatWindowCoverage,
  mergeCandleCloses,
  normalizeConfig,
  parseOkxCandleCloses,
  pruneSamples,
  rankRecentSymbols,
  rankSymbols,
  tickerToSample,
} = require('../volatility-scanner-core.js');

const scannerSource = fs.readFileSync(
  path.join(__dirname, '..', 'volatility-scanner.js'),
  'utf8',
);

function makeScannerElement(value = '') {
  return {
    value,
    textContent: '',
    dataset: {},
    style: {},
    listeners: {},
    classList: { toggle() {} },
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    setAttribute() {},
    setCustomValidity() {},
    reportValidity() {},
  };
}

async function runScannerWarmupFixture({
  symbols,
  windowSeconds,
  stopOnFirstCandleAttempt = false,
  exerciseStaleReconnect = false,
  exerciseLiveCoverage = false,
  disableWarmup = false,
}) {
  const elementIds = [
    'volatilityThreshold',
    'volatilityWindow',
    'volatilityToggle',
    'volatilityConnection',
    'volatilityWarmupFill',
    'volatilityWarmupBar',
    'volatilityWarmupText',
    'volatilityResultInfo',
    'volatilityResults',
  ];
  const elements = new Map(elementIds.map((id) => [id, makeScannerElement()]));
  elements.get('volatilityThreshold').value = '0.4';
  elements.get('volatilityWindow').value = String(windowSeconds);

  const timers = new Map();
  const intervalCallbacks = [];
  let timerId = 0;
  let nowMs = 1_000_000;
  const setTimeoutFake = (callback) => {
    const id = ++timerId;
    timers.set(id, callback);
    return id;
  };
  const clearTimeoutFake = (id) => timers.delete(id);
  const flushTimers = async () => {
    for (const [id, callback] of [...timers]) {
      timers.delete(id);
      callback();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  const candleCalls = [];
  const websocketInstances = [];
  const fetchFake = async (requestUrl) => {
    const url = String(requestUrl);
    if (url.includes('/public/instruments')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { code: '0', data: symbols.map((instId) => ({ instId, quoteCcy: 'USDT', state: 'live' })) };
        },
      };
    }

    const parsed = new URL(url);
    const instId = parsed.searchParams.get('instId');
    const limit = parsed.searchParams.get('limit');
    candleCalls.push({ instId, limit });
    if (stopOnFirstCandleAttempt && candleCalls.length === 1) {
      elements.get('volatilityToggle').listeners.click();
    }
    if (instId === symbols[0]) {
      return {
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        async json() {
          return { code: '50011', msg: 'rate limit' };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        if (disableWarmup) return { code: '0', data: [] };
        return {
          code: '0',
          data: [
            ['3000', '1', '1', '1', '103', '0'],
            ['2000', '1', '1', '1', '102', '0'],
            ['1000', '1', '1', '1', '101', '0'],
          ],
        };
      },
    };
  };

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;

    constructor() {
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      websocketInstances.push(this);
      queueMicrotask(() => {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
      });
    }

    send(message) {
      this.sent.push(message);
    }

    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  let domReady;
  const core = require('../volatility-scanner-core.js');
  const windowObject = {
    VolatilityScannerCore: core,
    OkxDcaEngine: {
      listSwapInstruments(payload) {
        return payload.data;
      },
    },
    location: { hash: '#volatility' },
    addEventListener() {},
    localStorage: {
      getItem() { return null; },
      setItem() {},
      removeItem() {},
    },
  };
  const documentObject = {
    getElementById(id) { return elements.get(id) || null; },
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') domReady = callback;
    },
  };
  windowObject.document = documentObject;

  const context = {
    window: windowObject,
    document: documentObject,
    localStorage: windowObject.localStorage,
    WebSocket: FakeWebSocket,
    fetch: fetchFake,
    URL,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    setInterval(callback) {
      intervalCallbacks.push(callback);
      return intervalCallbacks.length;
    },
    clearInterval() {},
    Date: { now: () => nowMs },
    queueMicrotask,
    console,
  };
  vm.runInNewContext(scannerSource, context, { filename: 'volatility-scanner.js' });
  domReady();
  elements.get('volatilityToggle').listeners.click();

  for (let iteration = 0; iteration < 30; iteration += 1) {
    await flushTimers();
    if (candleCalls.length >= 5 && elements.get('volatilityWarmupText').textContent.includes('2/2')) break;
  }
  if (exerciseStaleReconnect) {
    const firstSocket = websocketInstances[0];
    firstSocket.onclose();
    await flushTimers();
    const socketsAfterReconnect = websocketInstances.length;
    const statusBeforeStaleError = elements.get('volatilityConnection').textContent;
    firstSocket.onerror();
    const statusAfterStaleError = elements.get('volatilityConnection').textContent;
    firstSocket.onclose();
    await flushTimers();
    return {
      candleCalls,
      status: elements.get('volatilityConnection').textContent,
      warmup: elements.get('volatilityWarmupText').textContent,
      websocketInstances,
      socketsAfterReconnect,
      statusBeforeStaleError,
      statusAfterStaleError,
      socketsAfterStaleClose: websocketInstances.length,
    };
  }
  if (exerciseLiveCoverage) {
    const socket = websocketInstances[0];
    const render = intervalCallbacks[0];
    const symbol = symbols[0];
    const baseNow = nowMs;
    const emitTicker = (ts, price) => {
      nowMs = ts;
      socket.onmessage({
        data: JSON.stringify({
          arg: { channel: 'tickers', instId: symbol },
          data: [{ ts: String(ts), last: String(price), bidPx: String(price), askPx: String(price) }],
        }),
      });
      render();
    };
    for (let second = 0; second <= 10; second += 1) {
      emitTicker(baseNow + second * 1_000, second % 2 ? 101 : 100);
    }
    emitTicker(baseNow + 10_100, 101);
    return {
      coverage: elements.get('volatilityResults').innerHTML,
      warmup: elements.get('volatilityWarmupText').textContent,
    };
  }
  return {
    candleCalls,
    status: elements.get('volatilityConnection').textContent,
    warmup: elements.get('volatilityWarmupText').textContent,
    websocketInstances,
  };
}

test('threshold zero qualifies any numeric price difference', () => {
  const result = analyzeSamples(
    [
      { ts: 1_000, price: 0.001 },
      { ts: 2_000, price: 0.0010001 },
    ],
    { thresholdPct: 0, windowSeconds: 10 },
    3_000,
  );

  assert.equal(result.qualifies, true);
  assert.equal(result.priceChanges, 1);
  assert.equal(result.pmLegs, 1);
  assert.equal(result.ready, false);
  assert.ok(result.rangePct > 0);
});

test('threshold zero rejects unchanged numeric prices with different text forms', () => {
  const result = analyzeSamples(
    [
      { ts: 1_000, price: Number('0.001') },
      { ts: 2_000, price: Number('0.0010') },
    ],
    { thresholdPct: 0, windowSeconds: 10 },
    3_000,
  );

  assert.equal(result.qualifies, false);
  assert.equal(result.priceChanges, 0);
  assert.equal(result.pmLegs, 0);
  assert.equal(result.ready, false);
});

test('threshold zero counts every last-price change for ranking', () => {
  const result = analyzeSamples(
    [
      { ts: 1_000, price: 100 },
      { ts: 2_000, price: 100.01 },
      { ts: 3_000, price: 100.01 },
      { ts: 4_000, price: 99.99 },
      { ts: 5_000, price: 100.02 },
    ],
    { thresholdPct: 0, windowSeconds: 10 },
    5_000,
  );

  assert.equal(result.qualifies, true);
  assert.equal(result.priceChanges, 3);
  assert.equal(result.pmLegs, 3);
});

test('positive threshold qualifies by ±step legs not high-low alone', () => {
  const wideRangeNoLeg = analyzeSamples(
    [
      { ts: 1_000, price: 100 },
      { ts: 2_000, price: 100.2 },
      { ts: 3_000, price: 99.8 },
    ],
    { thresholdPct: 0.4, windowSeconds: 10 },
    4_000,
  );
  assert.ok(wideRangeNoLeg.rangePct >= 0.4);
  assert.equal(wideRangeNoLeg.pmLegs, 0);
  assert.equal(wideRangeNoLeg.qualifies, false);

  const withLegs = analyzeSamples(
    [
      { ts: 1_000, price: 100 },
      { ts: 2_000, price: 101 },
      { ts: 3_000, price: 99 },
      { ts: 4_000, price: 101 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    5_000,
  );
  assert.equal(withLegs.qualifies, true);
  assert.equal(withLegs.pmLegs, 3);
  assert.equal(withLegs.pmRoundTrips, 1.5);
  assert.equal(withLegs.ready, false);
});

test('decimal step boundaries count exact 0.1% moves in both directions', () => {
  assert.equal(countPmLegs([100, 100.1], 0.1), 1);
  assert.equal(countPmLegs([100, 99.9], 0.1), 1);
  assert.equal(countPmLegs([100, 100.099999], 0.1), 0);
  assert.equal(countPmLegs([100, 99.900001], 0.1), 0);
});

test('ready requires sample span covering the full window', () => {
  const short = analyzeSamples(
    [
      { ts: 8_000, price: 100 },
      { ts: 9_000, price: 101 },
      { ts: 10_000, price: 99 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    10_000,
  );
  assert.equal(short.qualifies, true);
  assert.equal(short.ready, false);
  assert.ok(short.sampleSpanMs < 10_000);

  const full = analyzeSamples(
    [
      { ts: 0, price: 100 },
      { ts: 5_000, price: 101 },
      { ts: 10_000, price: 99 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    10_000,
  );
  assert.equal(full.qualifies, true);
  assert.equal(full.ready, true);
  assert.ok(full.sampleSpanMs >= 10_000);

  // 300 nến 1s → gap first/last = 299s; vẫn đủ cửa sổ 300s (cộng 1 chu kỳ bar).
  const candleLike = analyzeSamples(
    [
      { ts: 0, price: 100, source: 'candle' },
      { ts: 150_000, price: 101, source: 'candle' },
      { ts: 299_000, price: 99, source: 'candle' },
    ],
    { thresholdPct: 1, windowSeconds: 300 },
    299_000,
  );
  assert.equal(candleLike.ready, true);
  assert.equal(candleLike.sampleSpanMs, 299_000);

  const liveShort = analyzeSamples(
    [
      { ts: 0, price: 100 },
      { ts: 299_000, price: 99 },
    ],
    { thresholdPct: 1, windowSeconds: 300 },
    299_000,
  );
  assert.equal(liveShort.ready, false);
});

test('ready uses elapsed observation while coverage exposes gaps after pruning', () => {
  const gapped = analyzeSamples(
    [
      { ts: 0, price: 100 },
      { ts: 5_000, price: 101 },
      { ts: 10_100, price: 99 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    10_100,
  );

  assert.equal(gapped.ready, true);
  assert.equal(gapped.sampleReady, false);
  assert.equal(gapped.observationSpanMs, 10_100);
  assert.equal(gapped.sampleSpanMs, 5_100);
  assert.equal(formatWindowCoverage(gapped, 10), 'quan sát đủ · mẫu 5/10s');
});

test('readiness remains correct at realistic epoch timestamps', () => {
  const now = 1_700_000_000_000;
  const result = analyzeSamples(
    [
      { ts: now - 10_000, price: 100 },
      { ts: now, price: 101 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    now,
  );

  assert.equal(result.ready, true);
  assert.equal(result.observationSpanMs, 10_000);
});

test('short span still ranks when it already has legs', () => {
  const rows = rankSymbols(
    new Map([
      ['HOT-USDT-SWAP', [
        { ts: 9_000, price: 100, bid: 100, ask: 100.01 },
        { ts: 9_500, price: 101, bid: 101, ask: 101.01 },
        { ts: 10_000, price: 99, bid: 99, ask: 99.01 },
      ]],
    ]),
    { thresholdPct: 1, windowSeconds: 10 },
    10_000,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, 'HOT-USDT-SWAP');
  assert.equal(rows[0].ready, false);
  assert.equal(formatWindowCoverage(rows[0], 10), '1/10s');
});

test('late short buffer ranks now; ready preferred when legs tie', () => {
  const rows = rankRecentSymbols(
    new Map([
      ['READY-USDT-SWAP', [
        { ts: 0, price: 100, bid: 100, ask: 100.01 },
        { ts: 5_000, price: 101, bid: 101, ask: 101.01 },
        { ts: 10_000, price: 99, bid: 99, ask: 99.01 },
      ]],
      ['LATE-USDT-SWAP', [
        { ts: 9_000, price: 100, bid: 100, ask: 100.01 },
        { ts: 9_500, price: 101, bid: 101, ask: 101.01 },
        { ts: 10_000, price: 99, bid: 99, ask: 99.01 },
      ]],
    ]),
    { thresholdPct: 1, windowSeconds: 10 },
    10_000,
  );

  assert.equal(rows.trackedCount, 2);
  assert.equal(rows.readyCount, 1);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pmLegs, rows[1].pmLegs);
  assert.deepEqual(rows.map((row) => row.symbol), ['READY-USDT-SWAP', 'LATE-USDT-SWAP']);
});

test('sub-threshold chop does not qualify when step is larger', () => {
  const result = analyzeSamples(
    [
      { ts: 1_000, price: 100 },
      { ts: 2_000, price: 100.3 },
      { ts: 3_000, price: 100 },
      { ts: 4_000, price: 100.3 },
    ],
    { thresholdPct: 1, windowSeconds: 10 },
    5_000,
  );
  assert.equal(result.pmLegs, 0);
  assert.equal(result.qualifies, false);
  assert.ok(result.rangePct < 1);
});

test('stale and invalid samples are removed before analysis', () => {
  const samples = pruneSamples(
    [
      { ts: 1_000, price: 90 },
      { ts: 9_000, price: 100 },
      { ts: 10_000, price: 101 },
      { ts: 10_100, price: 0 },
    ],
    10_000,
    2,
  );

  assert.deepEqual(samples.map((item) => item.price), [100, 101]);
});

test('pruning keeps the inclusive window and only the bounded clock-skew allowance', () => {
  const samples = pruneSamples(
    [
      { ts: -1, price: 90 },
      { ts: 0, price: 100 },
      { ts: 10_000, price: 101 },
      { ts: 15_000, price: 102 },
      { ts: 15_001, price: 103 },
    ],
    10_000,
    10,
  );

  assert.deepEqual(samples.map((sample) => sample.ts), [0, 10_000, 15_000]);
});

test('reversal count ignores unchanged ticks', () => {
  const result = analyzeSamples(
    [
      { ts: 1_000, price: 100 },
      { ts: 2_000, price: 101 },
      { ts: 3_000, price: 101 },
      { ts: 4_000, price: 99 },
      { ts: 5_000, price: 102 },
    ],
    { thresholdPct: 0, windowSeconds: 10 },
    6_000,
  );

  assert.equal(result.priceChanges, 3);
  assert.equal(result.reversals, 2);
});

test('ranking favors more ±step legs over larger high-low range', () => {
  const rows = rankSymbols(
    new Map([
      ['RANGE-USDT-SWAP', [
        { ts: 0, price: 100, bid: 100, ask: 100.02, vol24h: 10 },
        { ts: 10_000, price: 110, bid: 110, ask: 110.02, vol24h: 10 },
      ]],
      ['CHOP-USDT-SWAP', [
        { ts: 0, price: 100, bid: 100, ask: 100.01, vol24h: 10 },
        { ts: 2_500, price: 101, bid: 101, ask: 101.01, vol24h: 10 },
        { ts: 5_000, price: 99, bid: 99, ask: 99.01, vol24h: 10 },
        { ts: 7_500, price: 101, bid: 101, ask: 101.01, vol24h: 10 },
        { ts: 10_000, price: 99, bid: 99, ask: 99.01, vol24h: 10 },
      ]],
    ]),
    { thresholdPct: 1, windowSeconds: 10 },
    10_000,
  );

  assert.ok(rows[0].pmLegs > rows[1].pmLegs);
  assert.ok(rows[1].rangePct > rows[0].rangePct);
  assert.deepEqual(rows.map((row) => row.symbol), ['CHOP-USDT-SWAP', 'RANGE-USDT-SWAP']);
});

test('equal pmLegs prefers ready then symbol name', () => {
  const rows = rankSymbols(
    new Map([
      ['WIDE-USDT-SWAP', [
        { ts: 0, price: 100, bid: 99.5, ask: 100.5, vol24h: 10 },
        { ts: 1_000, price: 101, bid: 100.5, ask: 101.5, vol24h: 10 },
      ]],
      ['TIGHT-USDT-SWAP', [
        { ts: 0, price: 100, bid: 99.99, ask: 100.01, vol24h: 10 },
        { ts: 1_000, price: 101, bid: 100.99, ask: 101.01, vol24h: 10 },
      ]],
    ]),
    { thresholdPct: 1, windowSeconds: 1 },
    1_000,
  );

  assert.equal(rows[0].pmLegs, rows[1].pmLegs);
  assert.deepEqual(rows.map((row) => row.symbol), ['TIGHT-USDT-SWAP', 'WIDE-USDT-SWAP']);
});

test('configuration bounds and small-price formatting are explicit', () => {
  assert.deepEqual(normalizeConfig(0, 1), { thresholdPct: 0, windowSeconds: 1 });
  assert.throws(() => normalizeConfig(Number.NaN, 10), /0.*100/);
  assert.throws(() => normalizeConfig(Number.POSITIVE_INFINITY, 10), /0.*100/);
  assert.throws(() => normalizeConfig(-0.1, 10), /0.*100/);
  assert.throws(() => normalizeConfig(0.4, 0), /1.*3600/);
  assert.deepEqual(normalizeConfig(0.4, 3_600), { thresholdPct: 0.4, windowSeconds: 3_600 });
  assert.throws(() => normalizeConfig(0.4, 3_601), /1.*3600/);
  assert.equal(formatScannerPrice(0.0010001), '0.0010001');
});

test('OKX ticker payload is normalized without losing small prices', () => {
  assert.deepEqual(
    tickerToSample({
      ts: '1234',
      last: '0.0010001',
      bidPx: '0.001',
      askPx: '0.0010002',
      volCcy24h: '98765',
    }),
    {
      ts: 1234,
      price: 0.0010001,
      bid: 0.001,
      ask: 0.0010002,
      vol24h: 98765,
    },
  );
  assert.equal(tickerToSample({ ts: '1234', last: '0' }), null);
});

test('OKX subscription request uses an alphanumeric id', () => {
  assert.deepEqual(
    buildTickerSubscription(['BTC-USDT-SWAP', 'ETH-USDT-SWAP'], 150),
    {
      id: 'vol150',
      op: 'subscribe',
      args: [
        { channel: 'tickers', instId: 'BTC-USDT-SWAP' },
        { channel: 'tickers', instId: 'ETH-USDT-SWAP' },
      ],
    },
  );
  assert.match(buildTickerSubscription([], 'bad-id').id, /^[A-Za-z0-9]{1,32}$/);
});

test('mergeCandleCloses seeds closes and live tick wins same ts', () => {
  const merged = mergeCandleCloses(
    [{ ts: 2_000, price: 101, bid: 100.9, ask: 101.1 }],
    [
      { ts: 1_000, close: 100 },
      { ts: 2_000, close: 999 },
      { ts: 3_000, close: 102 },
    ],
  );

  assert.equal(merged.length, 3);
  assert.equal(merged[0].ts, 1_000);
  assert.equal(merged[0].price, 100);
  assert.equal(merged[0].source, 'candle');
  assert.equal(merged[1].ts, 2_000);
  assert.equal(merged[1].price, 101);
  assert.notEqual(merged[1].source, 'candle');
  assert.equal(merged[1].bid, 100.9);
  assert.equal(merged[2].ts, 3_000);
  assert.equal(merged[2].price, 102);
  assert.equal(merged[2].source, 'candle');
});

test('parseOkxCandleCloses reverses newest-first rows to ascending closes', () => {
  const closes = parseOkxCandleCloses([
    ['3000', '1', '1', '1', '103', '0'],
    ['2000', '1', '1', '1', '102', '0'],
    ['1000', '1', '1', '1', '101', '0'],
  ]);
  assert.deepEqual(closes, [
    { ts: 1000, close: 101 },
    { ts: 2000, close: 102 },
    { ts: 3000, close: 103 },
  ]);
});

test('warmup caps transient retries and reports live coverage beyond the 300s seed', async () => {
  const symbols = ['FAIL-USDT-SWAP', 'OK-USDT-SWAP'];
  const result = await runScannerWarmupFixture({ symbols, windowSeconds: 600 });

  assert.equal(result.candleCalls.filter((call) => call.instId === symbols[0]).length, 4);
  assert.equal(result.candleCalls.filter((call) => call.instId === symbols[1]).length, 1);
  assert.ok(result.candleCalls.every((call) => call.limit === '300'));
  assert.match(result.warmup, /2\/2/);
  assert.match(result.status, /bỏ 1/);
  assert.match(result.status, /seed nến 1s 300s gần nhất \+ tick trực tiếp phủ 300s còn lại/);
  assert.ok(result.websocketInstances[0].sent.length > 0);
  assert.match(scannerSource, /const WARMUP_MAX_ATTEMPTS = 4/);
});

test('warmup stops without retrying after the scanner generation is cancelled', async () => {
  const result = await runScannerWarmupFixture({
    symbols: ['STOP-USDT-SWAP'],
    windowSeconds: 600,
    stopOnFirstCandleAttempt: true,
  });

  assert.equal(result.candleCalls.length, 1);
  assert.equal(result.status, 'Đã dừng quét.');
  assert.match(scannerSource, /generation !== state\.generation/);
});

test('stale close from an old socket does not create a duplicate reconnect', async () => {
  const result = await runScannerWarmupFixture({
    symbols: ['LIVE-USDT-SWAP'],
    windowSeconds: 60,
    exerciseStaleReconnect: true,
  });

  assert.equal(result.socketsAfterReconnect, 2);
  assert.equal(result.statusAfterStaleError, result.statusBeforeStaleError);
  assert.equal(result.socketsAfterStaleClose, 2);
});

test('UI keeps ticker observation start after pruning the left edge', async () => {
  const result = await runScannerWarmupFixture({
    symbols: ['LIVE-USDT-SWAP'],
    windowSeconds: 10,
    disableWarmup: true,
    exerciseLiveCoverage: true,
  });

  assert.match(result.coverage, /LIVE-USDT-SWAP/);
  assert.match(result.coverage, /quan sát đủ · mẫu 9\/10s/);
});

test('start generation commits symbols only after its guard and ignores stale failures', () => {
  assert.match(
    scannerSource,
    /const symbols = await loadSymbols\(\);\s*if \(!state\.running \|\| generation !== state\.generation\) return;\s*state\.symbols = symbols/s,
  );
  assert.match(
    scannerSource,
    /catch \(error\) \{\s*if \(!state\.running \|\| generation !== state\.generation\) return;\s*stopScanner\(/s,
  );
});

test('scanner guards stale socket errors and storage cleanup failures', () => {
  assert.match(
    scannerSource,
    /socket\.onerror = \(\) => \{\s*if \(!state\.running \|\| generation !== state\.generation \|\| state\.socket !== socket\) return;/s,
  );
  assert.match(
    scannerSource,
    /socket\.onclose = \(\) => \{\s*if \(state\.socket !== socket\) return;\s*state\.socket = null;\s*state\.samplesBySymbol\.clear\(\);\s*\/\/ A reconnect starts/s,
  );
  assert.match(
    scannerSource,
    /try \{\s*localStorage\.removeItem\(STORAGE_KEY\);\s*\} catch \(_storageError\)/s,
  );
});
