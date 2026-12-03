(function exposeVolatilityScannerCore(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VolatilityScannerCore = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function createVolatilityScannerCore() {
  'use strict';

  const MAX_CLOCK_SKEW_MS = 5_000;

  function normalizeConfig(thresholdValue, windowValue) {
    const thresholdPct = Number(thresholdValue);
    const windowSeconds = Number(windowValue);
    if (!Number.isFinite(thresholdPct) || thresholdPct < 0 || thresholdPct > 100) {
      throw new RangeError('Bước % phải nằm giữa 0 và 100%.');
    }
    if (!Number.isFinite(windowSeconds) || windowSeconds < 1 || windowSeconds > 3_600) {
      throw new RangeError('Thời gian phải nằm giữa 1 và 3600 giây.');
    }
    return { thresholdPct, windowSeconds };
  }

  function normalizeSample(sample) {
    const ts = Number(sample?.ts);
    const price = Number(sample?.price);
    if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    return {
      ...sample,
      ts,
      price,
      bid: Number(sample?.bid),
      ask: Number(sample?.ask),
      vol24h: Number(sample?.vol24h),
    };
  }

  function pruneSamples(samples, nowMs, windowSeconds) {
    const now = Number(nowMs);
    const windowMs = Number(windowSeconds) * 1_000;
    if (!Number.isFinite(now) || !Number.isFinite(windowMs) || windowMs <= 0) {
      return [];
    }
    const cutoff = now - windowMs;
    return (Array.isArray(samples) ? samples : [])
      .map(normalizeSample)
      .filter((sample) => sample && sample.ts >= cutoff && sample.ts <= now + MAX_CLOCK_SKEW_MS)
      .sort((left, right) => left.ts - right.ts);
  }

  function countPmLegs(prices, thresholdPct) {
    const threshold = Number(thresholdPct);
    if (!Array.isArray(prices) || prices.length < 2 || !Number.isFinite(threshold) || threshold <= 0) {
      return 0;
    }
    let pivot = prices[0];
    let pmLegs = 0;
    for (let index = 1; index < prices.length; index += 1) {
      const price = prices[index];
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(pivot) || pivot <= 0) {
        continue;
      }
      // Compare ratios before converting to percent so decimal boundaries such
      // as 100 → 100.1 at 0.1% are not lost to the extra *100 rounding.
      const moveRatio = Math.abs((price / pivot) - 1);
      const thresholdRatio = threshold / 100;
      if (moveRatio + Number.EPSILON >= thresholdRatio) {
        pmLegs += 1;
        pivot = price;
      }
    }
    return pmLegs;
  }

  function analyzeRecentSamples(
    recent,
    thresholdPct,
    windowSeconds = 1,
    nowMs = null,
    observationStartTs = null,
  ) {
    const windowMs = Number(windowSeconds) * 1_000;
    if (!recent.length) {
      return {
        qualifies: false,
        ready: false,
        samples: recent,
        rangePct: 0,
        reversals: 0,
        priceChanges: 0,
        score: 0,
        pmLegs: 0,
        pmRoundTrips: 0,
        sampleSpanMs: 0,
        observationSpanMs: 0,
        sampleReady: false,
        firstTs: null,
        lastPrice: null,
        spreadPct: null,
        vol24h: null,
        lastTs: null,
      };
    }

    let minPrice = recent[0].price;
    let maxPrice = recent[0].price;
    let previousPrice = recent[0].price;
    let previousDirection = 0;
    let reversals = 0;
    let priceChanges = 0;

    for (let index = 1; index < recent.length; index += 1) {
      const price = recent[index].price;
      minPrice = Math.min(minPrice, price);
      maxPrice = Math.max(maxPrice, price);
      const difference = price - previousPrice;
      if (difference !== 0) {
        const direction = difference > 0 ? 1 : -1;
        priceChanges += 1;
        if (previousDirection && direction !== previousDirection) {
          reversals += 1;
        }
        previousDirection = direction;
        previousPrice = price;
      }
    }

    const rangePct = ((maxPrice - minPrice) / minPrice) * 100;
    // Bước > 0: đếm chân ±%. Bước 0: đếm mỗi lần last price đổi.
    const pmLegs = thresholdPct > 0
      ? countPmLegs(recent.map((sample) => sample.price), thresholdPct)
      : priceChanges;
    const pmRoundTrips = pmLegs / 2;
    const qualifies = thresholdPct === 0
      ? priceChanges > 0
      : pmLegs >= 1;
    const firstTs = recent[0].ts;
    const last = recent[recent.length - 1];
    const sampleSpanMs = Math.max(0, last.ts - firstTs);
    const observedNow = nowMs !== null && nowMs !== undefined && nowMs !== '' && Number.isFinite(Number(nowMs))
      ? Number(nowMs)
      : last.ts;
    const observedFrom = observationStartTs !== null
      && observationStartTs !== undefined
      && observationStartTs !== ''
      && Number.isFinite(Number(observationStartTs))
      ? Number(observationStartTs)
      : firstTs;
    const observationSpanMs = Math.max(0, observedNow - observedFrom);
    // N nến 1s chỉ span N−1 giây, nên seed candle được phép thiếu đúng một chu kỳ.
    // Ticker live phải phủ đủ khoảng thời gian thực; không cộng slack cho tick thuần.
    const seedCandleAllowanceMs = recent.some((sample) => sample.source === 'candle') ? 1_000 : 0;
    const sampleReady = recent.length >= 2
      && Number.isFinite(windowMs)
      && windowMs > 0
      && sampleSpanMs + seedCandleAllowanceMs + Number.EPSILON >= windowMs;
    const ready = recent.length >= 2
      && Number.isFinite(windowMs)
      && windowMs > 0
      && observationSpanMs + seedCandleAllowanceMs + Number.EPSILON >= windowMs;
    const bid = Number(last.bid);
    const ask = Number(last.ask);
    const midpoint = (bid + ask) / 2;
    const spreadPct = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid && midpoint > 0
      ? ((ask - bid) / midpoint) * 100
      : null;
    const score = rangePct * (1 + Math.log2(1 + reversals));

    return {
      qualifies,
      ready,
      samples: recent,
      minPrice,
      maxPrice,
      rangePct,
      reversals,
      priceChanges,
      score,
      pmLegs,
      pmRoundTrips,
      sampleSpanMs,
      observationSpanMs,
      sampleReady,
      firstTs,
      lastPrice: last.price,
      spreadPct,
      vol24h: Number.isFinite(last.vol24h) ? last.vol24h : null,
      lastTs: last.ts,
    };
  }

  function analyzeSamples(
    samples,
    rawConfig,
    nowMs = Date.now(),
    observationStartTs = null,
    samplesArePruned = false,
  ) {
    const config = normalizeConfig(rawConfig?.thresholdPct, rawConfig?.windowSeconds);
    const normalized = (Array.isArray(samples) ? samples : [])
      .map(normalizeSample)
      .filter(Boolean);
    const earliestTs = normalized.reduce(
      (earliest, sample) => Math.min(earliest, sample.ts),
      Number.POSITIVE_INFINITY,
    );
    const recent = samplesArePruned
      ? normalized.sort((left, right) => left.ts - right.ts)
      : pruneSamples(normalized, nowMs, config.windowSeconds);
    return analyzeRecentSamples(
      recent,
      config.thresholdPct,
      config.windowSeconds,
      nowMs,
      observationStartTs !== null && observationStartTs !== undefined
        ? observationStartTs
        : Number.isFinite(earliestTs) ? earliestTs : null,
    );
  }

  function compareRankedSymbols(left, right) {
    // Show progress live: more legs first. Prefer full-window rows when legs tie.
    return (
      right.pmLegs - left.pmLegs
      || Number(right.ready) - Number(left.ready)
      || left.symbol.localeCompare(right.symbol)
    );
  }

  function isRankEligible(result) {
    // Progressive board: show as soon as metric qualifies; `ready` is a badge, not a hard gate.
    return Boolean(result?.qualifies);
  }

  function formatWindowCoverage(result, windowSeconds) {
    const windowMs = Number(windowSeconds) * 1_000;
    const spanMs = Number(result?.sampleSpanMs);
    if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(spanMs) || spanMs < 0) {
      return '—';
    }
    const spanSec = Math.max(0, Math.floor(spanMs / 1_000));
    if (result?.ready && result?.sampleReady) return 'đủ';
    if (result?.ready) return `quan sát đủ · mẫu ${spanSec}/${Number(windowSeconds)}s`;
    return `${spanSec}/${Number(windowSeconds)}s`;
  }

  function rankSymbols(
    samplesBySymbol,
    rawConfig,
    nowMs = Date.now(),
    observationStarts = null,
    samplesArePruned = false,
  ) {
    const rows = [];
    for (const [symbol, samples] of samplesBySymbol || []) {
      const result = analyzeSamples(
        samples,
        rawConfig,
        nowMs,
        observationStarts?.get?.(symbol),
        samplesArePruned,
      );
      if (isRankEligible(result)) {
        rows.push({ symbol, ...result });
      }
    }
    return rows.sort(compareRankedSymbols);
  }

  function rankRecentSymbols(
    samplesBySymbol,
    rawConfig,
    nowMs = Date.now(),
    observationStarts = null,
    samplesArePruned = false,
  ) {
    const config = normalizeConfig(rawConfig?.thresholdPct, rawConfig?.windowSeconds);
    const rows = [];
    let readyCount = 0;
    let trackedCount = 0;
    for (const [symbol, samples] of samplesBySymbol || []) {
      const result = analyzeSamples(
        samples,
        config,
        nowMs,
        observationStarts?.get?.(symbol),
        samplesArePruned,
      );
      trackedCount += 1;
      if (result.ready) readyCount += 1;
      if (isRankEligible(result)) {
        rows.push({ symbol, ...result });
      }
    }
    rows.sort(compareRankedSymbols);
    rows.readyCount = readyCount;
    rows.trackedCount = trackedCount;
    return rows;
  }

  function tickerToSample(ticker) {
    const ts = Number(ticker?.ts);
    const price = Number(ticker?.last);
    if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    return {
      ts,
      price,
      bid: Number(ticker?.bidPx),
      ask: Number(ticker?.askPx),
      vol24h: Number(ticker?.volCcy24h),
    };
  }

  function candleCloseToSample(row) {
    const ts = Number(row?.ts);
    const price = Number(row?.price ?? row?.close);
    if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    return { ts, price, source: 'candle' };
  }

  function parseOkxCandleCloses(data) {
    // OKX market/candles: newest first → reverse to ascending closes for pmLegs.
    const closes = [];
    if (!Array.isArray(data)) return closes;
    for (let index = data.length - 1; index >= 0; index -= 1) {
      const row = data[index];
      if (!Array.isArray(row) || row.length < 5) continue;
      const ts = Number(row[0]);
      const close = Number(row[4]);
      if (!Number.isFinite(ts) || ts < 0 || !Number.isFinite(close) || close <= 0) continue;
      closes.push({ ts, close });
    }
    return closes;
  }

  function mergeCandleCloses(existingSamples, candleCloses) {
    // Seed 1s closes under live ticks. Same ts → live/ticker wins over candle.
    const byTs = new Map();
    for (const row of candleCloses || []) {
      const sample = candleCloseToSample(row);
      if (sample) byTs.set(sample.ts, sample);
    }
    for (const row of existingSamples || []) {
      const sample = normalizeSample(row);
      if (!sample) continue;
      const previous = byTs.get(sample.ts);
      if (!previous || previous.source === 'candle' || sample.source !== 'candle') {
        byTs.set(sample.ts, sample);
      }
    }
    return [...byTs.values()].sort((left, right) => left.ts - right.ts);
  }

  function buildTickerSubscription(symbols, requestId = 0) {
    const suffix = String(requestId).replace(/[^A-Za-z0-9]/g, '').slice(0, 29);
    return {
      id: `vol${suffix || '0'}`,
      op: 'subscribe',
      args: (Array.isArray(symbols) ? symbols : []).map((instId) => ({
        channel: 'tickers',
        instId: String(instId),
      })),
    };
  }

  function formatScannerPrice(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return '—';
    let digits = 2;
    if (number < 1) digits = 6;
    if (number < 0.01) digits = 10;
    return number.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
      useGrouping: number >= 1_000,
    });
  }

  return {
    analyzeSamples,
    buildTickerSubscription,
    candleCloseToSample,
    countPmLegs,
    formatScannerPrice,
    formatWindowCoverage,
    isRankEligible,
    mergeCandleCloses,
    normalizeConfig,
    parseOkxCandleCloses,
    pruneSamples,
    rankRecentSymbols,
    rankSymbols,
    tickerToSample,
  };
}));
