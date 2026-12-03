(function initializeVolatilityScanner() {
  'use strict';

  const core = window.VolatilityScannerCore;
  if (!core) return;

  const OKX_PUBLIC_WS_URL = 'wss://ws.okx.com:8443/ws/v5/public';
  const OKX_PUBLIC_REST_URL = 'https://www.okx.com';
  const STORAGE_KEY = 'okx-volatility-scanner-v2';
  const MAX_ROWS = 50;
  // OKX tickers nhanh nhất 100ms; giới hạn này bao phủ trọn cửa sổ tối đa một giờ.
  const MAX_SAMPLES_PER_SYMBOL = 36_002;
  const SUBSCRIBE_BATCH_SIZE = 150;
  const SUBSCRIBE_BATCH_DELAY_MS = 400;
  const RENDER_INTERVAL_MS = 250;
  const HEARTBEAT_INTERVAL_MS = 10_000;
  const PING_AFTER_IDLE_MS = 20_000;
  const RECONNECT_AFTER_IDLE_MS = 35_000;
  const OBSERVATION_GAP_RESET_MS = 35_000;
  const WARMUP_BAR = '1s';
  const WARMUP_MAX_LIMIT = 300;
  // OKX public REST dễ 429 nếu fan-out mạnh; giữ hẹp + tối đa 4 retry rồi bỏ symbol.
  const WARMUP_CONCURRENCY = 2;
  const WARMUP_GAP_MS = 150;
  const WARMUP_RETRY_BASE_MS = 1_000;
  const WARMUP_RETRY_MAX_MS = 20_000;
  const WARMUP_MAX_ATTEMPTS = 4;

  const state = {
    running: false,
    generation: 0,
    socket: null,
    samplesBySymbol: new Map(),
    observationStartBySymbol: new Map(),
    lastSampleTsBySymbol: new Map(),
    windowSeconds: 1,
    symbols: [],
    subscribedCount: 0,
    lastMessageAt: 0,
    lastTickerAt: 0,
    reconnectAttempt: 0,
    reconnectTimer: null,
    renderTimer: null,
    heartbeatTimer: null,
    subscriptionTimers: [],
  };

  const qs = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function setConnectionStatus(message, tone = '') {
    const target = qs('volatilityConnection');
    if (!target) return;
    target.textContent = message;
    target.dataset.tone = tone;
  }

  function readConfig() {
    return core.normalizeConfig(
      qs('volatilityThreshold')?.value,
      qs('volatilityWindow')?.value,
    );
  }

  function saveConfig() {
    try {
      const config = readConfig();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch (_error) {
      // Chỉ lưu cấu hình hợp lệ; validation được hiển thị khi bấm Bắt đầu.
    }
  }

  function restoreConfig() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!stored) return;
      const config = core.normalizeConfig(stored.thresholdPct, stored.windowSeconds);
      qs('volatilityThreshold').value = String(config.thresholdPct);
      qs('volatilityWindow').value = String(config.windowSeconds);
    } catch (_error) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (_storageError) {
        // Storage can be unavailable in privacy mode; defaults remain usable.
      }
    }
  }

  function validateAndReadConfig() {
    const thresholdInput = qs('volatilityThreshold');
    const windowInput = qs('volatilityWindow');
    thresholdInput?.setCustomValidity('');
    windowInput?.setCustomValidity('');
    try {
      return readConfig();
    } catch (error) {
      const message = error.message || String(error);
      if (message.includes('Bước') || message.includes('Ngưỡng')) {
        thresholdInput?.setCustomValidity(message);
        thresholdInput?.reportValidity();
      } else {
        windowInput?.setCustomValidity(message);
        windowInput?.reportValidity();
      }
      throw error;
    }
  }

  function updateToggleButton() {
    const button = qs('volatilityToggle');
    if (!button) return;
    button.textContent = state.running ? '■ Dừng quét' : '▶ Bắt đầu quét';
    button.classList.toggle('scanner-stop', state.running);
    button.setAttribute('aria-pressed', state.running ? 'true' : 'false');
  }

  function clearTimers() {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    if (state.renderTimer) clearInterval(state.renderTimer);
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
    state.subscriptionTimers.forEach(clearTimeout);
    state.reconnectTimer = null;
    state.renderTimer = null;
    state.heartbeatTimer = null;
    state.subscriptionTimers = [];
  }

  function closeSocket() {
    const socket = state.socket;
    state.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close(1000, 'scanner stopped');
    }
  }

  function stopScanner(message = 'Đã dừng quét.') {
    state.running = false;
    state.generation += 1;
    clearTimers();
    closeSocket();
    state.samplesBySymbol.clear();
    state.observationStartBySymbol.clear();
    state.lastSampleTsBySymbol.clear();
    state.symbols = [];
    state.subscribedCount = 0;
    state.lastTickerAt = 0;
    state.reconnectAttempt = 0;
    updateToggleButton();
    setConnectionStatus(message);
    updateWarmupProgress({ done: 0, total: 0, text: 'Chưa chạy', barState: '' });
  }

  function updateWarmupProgress({
    done = 0,
    total = 0,
    seeded = 0,
    skipped = 0,
    retries = 0,
    text = null,
    barState = 'running',
  } = {}) {
    const fill = qs('volatilityWarmupFill');
    const bar = qs('volatilityWarmupBar');
    const label = qs('volatilityWarmupText');
    const safeTotal = Math.max(0, Number(total) || 0);
    const safeDone = Math.max(0, Math.min(safeTotal > 0 ? safeTotal : Number(done) || 0, Number(done) || 0));
    const pct = safeTotal > 0 ? Math.min(100, Math.round((safeDone / safeTotal) * 100)) : 0;
    if (fill) fill.style.width = `${pct}%`;
    if (bar) {
      bar.setAttribute('aria-valuenow', String(pct));
      bar.setAttribute('aria-valuemax', '100');
      const tone = barState || (pct >= 100 ? 'done' : retries > 0 ? 'retry' : 'running');
      bar.dataset.state = tone;
    }
    if (label) {
      if (text != null) {
        label.textContent = text;
      } else if (safeTotal <= 0) {
        label.textContent = 'Chưa chạy';
      } else {
        const bits = [`${safeDone}/${safeTotal} (${pct}%)`];
        if (seeded) bits.push(`${seeded} seed`);
        if (skipped) bits.push(`bỏ ${skipped}`);
        if (retries) bits.push(`retry ${retries}`);
        label.textContent = bits.join(' · ');
      }
    }
  }

  function pruneStoredSamples(config, nowMs) {
    for (const [symbol, samples] of state.samplesBySymbol) {
      const recent = core.pruneSamples(samples, nowMs, config.windowSeconds);
      if (recent.length) {
        state.samplesBySymbol.set(symbol, recent);
      } else {
        state.samplesBySymbol.delete(symbol);
        state.observationStartBySymbol.delete(symbol);
        state.lastSampleTsBySymbol.delete(symbol);
      }
    }
  }

  function shuffleSymbols(symbols) {
    const list = [...symbols];
    for (let index = list.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      const temp = list[index];
      list[index] = list[swapIndex];
      list[swapIndex] = temp;
    }
    return list;
  }

  function renderRows() {
    if (!state.running) return;
    let config;
    try {
      config = readConfig();
    } catch (error) {
      setConnectionStatus(error.message || String(error), 'error');
      return;
    }

    const nowMs = Date.now();
    pruneStoredSamples(config, nowMs);
    const ranked = core.rankRecentSymbols(
      state.samplesBySymbol,
      config,
      nowMs,
      state.observationStartBySymbol,
      true,
    );
    const rows = ranked.slice(0, MAX_ROWS);
    const trackedCount = ranked.trackedCount ?? state.samplesBySymbol.size;

    const info = qs('volatilityResultInfo');
    if (info) {
      info.textContent = `Top ${rows.length} / ${ranked.length} có nhịp`;
    }
    const target = qs('volatilityResults');
    if (!target) return;
    if (!rows.length) {
      target.className = 'table-wrap scanner-table empty-state';
      if (trackedCount === 0) {
        target.textContent = `Đang nhận tick… 0/${state.symbols.length || '—'} coin có dữ liệu.`;
      } else if (config.thresholdPct === 0) {
        target.textContent = `Đã có ${trackedCount} coin tick nhưng chưa đủ hai mức giá khác nhau.`;
      } else {
        target.textContent = `Đã có ${trackedCount} coin tick. Chưa có nhịp ±${config.thresholdPct}%. Bảng sẽ hiện ngay khi có nhịp.`;
      }
      return;
    }

    target.className = 'table-wrap scanner-table';
    target.innerHTML = `
      <table>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Coin</th>
            <th scope="col">Giá</th>
            <th scope="col">Nhịp ±%</th>
            <th scope="col">Cửa sổ</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((row, index) => `
            <tr class="${row.ready ? 'row-ready' : 'row-warming'}">
              <td>${index + 1}</td>
              <td><strong>${escapeHtml(row.symbol)}</strong></td>
              <td class="scanner-price">${escapeHtml(core.formatScannerPrice(row.lastPrice))}</td>
              <td class="scanner-range">${escapeHtml(row.pmLegs)}</td>
              <td>${escapeHtml(core.formatWindowCoverage(row, config.windowSeconds))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  function ingestTicker(symbol, ticker) {
    const sample = core.tickerToSample(ticker);
    if (!sample || !symbol) return;
    const previousTs = state.lastSampleTsBySymbol.get(symbol);
    const gapResetMs = Math.max(
      OBSERVATION_GAP_RESET_MS,
      Math.max(1, Number(state.windowSeconds) || 1) * 1_000,
    );
    if (Number.isFinite(previousTs) && sample.ts - previousTs > gapResetMs) {
      state.observationStartBySymbol.set(symbol, sample.ts);
    } else if (!state.observationStartBySymbol.has(symbol)) {
      state.observationStartBySymbol.set(symbol, sample.ts);
    } else if (sample.ts < state.observationStartBySymbol.get(symbol)) {
      state.observationStartBySymbol.set(symbol, sample.ts);
    }
    if (!Number.isFinite(previousTs) || sample.ts > previousTs) {
      state.lastSampleTsBySymbol.set(symbol, sample.ts);
    }
    const samples = state.samplesBySymbol.get(symbol) || [];
    const last = samples[samples.length - 1];
    if (last && last.price === sample.price) {
      samples[samples.length - 1] = sample;
    } else {
      samples.push(sample);
      if (samples.length > MAX_SAMPLES_PER_SYMBOL) {
        samples.splice(0, samples.length - MAX_SAMPLES_PER_SYMBOL);
      }
    }
    state.samplesBySymbol.set(symbol, samples);
    state.lastTickerAt = Date.now();
  }

  function handleSocketMessage(event, generation, socket) {
    if (!state.running || generation !== state.generation || state.socket !== socket) return;
    state.lastMessageAt = Date.now();
    if (event.data === 'pong') return;
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (_error) {
      return;
    }
    if (payload.event === 'error') {
      setConnectionStatus(`OKX từ chối subscription: ${payload.msg || payload.code || 'không rõ lỗi'}`, 'error');
      return;
    }
    if (payload.event === 'subscribe') {
      state.subscribedCount += 1;
      return;
    }
    if (payload.arg?.channel !== 'tickers' || !Array.isArray(payload.data)) return;
    payload.data.forEach((ticker) => ingestTicker(payload.arg.instId || ticker.instId, ticker));
  }

  function subscribeInBatches(socket, generation) {
    for (let offset = 0; offset < state.symbols.length; offset += SUBSCRIBE_BATCH_SIZE) {
      const batch = state.symbols.slice(offset, offset + SUBSCRIBE_BATCH_SIZE);
      const timer = setTimeout(() => {
        if (!state.running || generation !== state.generation || socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify(core.buildTickerSubscription(batch, offset)));
      }, (offset / SUBSCRIBE_BATCH_SIZE) * SUBSCRIBE_BATCH_DELAY_MS);
      state.subscriptionTimers.push(timer);
    }
  }

  function scheduleReconnect(generation) {
    if (!state.running || generation !== state.generation) return;
    const delayMs = Math.min(30_000, 1_000 * (2 ** state.reconnectAttempt));
    state.reconnectAttempt += 1;
    setConnectionStatus(`Mất kết nối. Thử lại sau ${(delayMs / 1_000).toFixed(0)} giây…`, 'warning');
    state.reconnectTimer = setTimeout(() => connectSocket(generation), delayMs);
  }

  function connectSocket(generation) {
    if (!state.running || generation !== state.generation) return;
    setConnectionStatus(`Đang kết nối OKX cho ${state.symbols.length} USDT-SWAP…`);
    const socket = new WebSocket(OKX_PUBLIC_WS_URL);
    state.socket = socket;
    socket.onopen = () => {
      if (!state.running || generation !== state.generation) {
        socket.close();
        return;
      }
      state.reconnectAttempt = 0;
      state.lastMessageAt = Date.now();
      state.subscribedCount = 0;
      setConnectionStatus('Đã kết nối. Đang đăng ký và chờ tick giá…', 'success');
      subscribeInBatches(socket, generation);
    };
    socket.onmessage = (event) => handleSocketMessage(event, generation, socket);
    socket.onerror = () => {
      if (!state.running || generation !== state.generation || state.socket !== socket) return;
      setConnectionStatus('Kết nối WebSocket gặp lỗi.', 'error');
    };
    socket.onclose = () => {
      if (state.socket !== socket) return;
      state.socket = null;
      state.samplesBySymbol.clear();
      // A reconnect starts a new observation session; discard old samples so
      // a disconnected stream cannot fall back to stale elapsed coverage.
      state.observationStartBySymbol.clear();
      state.lastSampleTsBySymbol.clear();
      scheduleReconnect(generation);
    };
  }

  async function loadSymbols() {
    const response = await fetch(`${OKX_PUBLIC_REST_URL}/api/v5/public/instruments?instType=SWAP`, {
      headers: { Accept: 'application/json,text/plain,*/*' },
    });
    let payload;
    try {
      payload = await response.json();
    } catch (_error) {
      throw new Error(`Không tải được danh sách coin (HTTP ${response.status}).`);
    }
    if (!response.ok || String(payload?.code ?? '0') !== '0') {
      throw new Error(payload?.msg || payload?.error?.message || `Không tải được danh sách coin (HTTP ${response.status}).`);
    }
    if (!window.OkxDcaEngine) {
      throw new Error('Thiếu bộ tính DCA trong trang. Hãy tải lại.');
    }
    const symbols = window.OkxDcaEngine.listSwapInstruments(payload, { quote: 'USDT', state: 'live' })
      .map((item) => String(item.instId || '').trim().toUpperCase())
      .filter((instId) => instId.endsWith('-USDT-SWAP'));
    if (!symbols.length) throw new Error('OKX không trả về USDT-SWAP đang hoạt động.');
    return shuffleSymbols([...new Set(symbols)]);
  }

  function applyWarmupCloses(symbol, closes) {
    if (!Array.isArray(closes) || !closes.length) return false;
    const existing = state.samplesBySymbol.get(symbol) || [];
    const merged = core.mergeCandleCloses(existing, closes);
    if (!merged.length) return false;
    state.samplesBySymbol.set(symbol, merged);
    const firstTs = merged[0]?.ts;
    if (Number.isFinite(firstTs)) {
      const currentStart = state.observationStartBySymbol.get(symbol);
      if (!Number.isFinite(currentStart) || firstTs < currentStart) {
        state.observationStartBySymbol.set(symbol, firstTs);
      }
      const lastTs = merged[merged.length - 1]?.ts;
      if (Number.isFinite(lastTs)) state.lastSampleTsBySymbol.set(symbol, lastTs);
    }
    return true;
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function warmupRetryDelayMs(attempt) {
    const exp = Math.min(WARMUP_RETRY_MAX_MS, WARMUP_RETRY_BASE_MS * (2 ** Math.min(Math.max(attempt - 1, 0), 5)));
    return exp + Math.floor(Math.random() * 500);
  }

  function warmupCoverageText(windowSeconds, seededSeconds) {
    const total = Math.max(1, Number(windowSeconds) || 1);
    const seeded = Math.max(1, Math.min(WARMUP_MAX_LIMIT, Number(seededSeconds) || WARMUP_MAX_LIMIT));
    if (total > seeded) {
      return `seed nến 1s ${seeded}s gần nhất + tick trực tiếp phủ ${total - seeded}s còn lại`;
    }
    return `seed nến 1s ${seeded}s gần nhất + tick trực tiếp`;
  }

  function isRetryableHttpStatus(status) {
    return status === 429 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504;
  }

  async function fetchSymbolCandleCloses(instId, limit, generation, onRetry) {
    let attempt = 0;
    while (state.running && generation === state.generation) {
      attempt += 1;
      try {
        const url = new URL(`${OKX_PUBLIC_REST_URL}/api/v5/market/candles`);
        url.searchParams.set('instId', instId);
        url.searchParams.set('bar', WARMUP_BAR);
        url.searchParams.set('limit', String(limit));
        const response = await fetch(url.toString(), {
          headers: { Accept: 'application/json,text/plain,*/*' },
        });
        if (isRetryableHttpStatus(response.status)) {
          onRetry?.(instId, response.status, attempt);
          if (attempt >= WARMUP_MAX_ATTEMPTS) {
            throw new Error(`warmup retries exhausted after ${WARMUP_MAX_ATTEMPTS} attempts`);
          }
          await sleepMs(warmupRetryDelayMs(attempt));
          continue;
        }
        let payload;
        try {
          payload = await response.json();
        } catch (_error) {
          onRetry?.(instId, 'bad-json', attempt);
          if (attempt >= WARMUP_MAX_ATTEMPTS) {
            throw new Error(`warmup retries exhausted after ${WARMUP_MAX_ATTEMPTS} attempts`);
          }
          await sleepMs(warmupRetryDelayMs(attempt));
          continue;
        }
        if (!response.ok) {
          throw new Error(`OKX HTTP ${response.status}: ${payload?.msg || response.statusText}`);
        }
        if (String(payload?.code ?? '0') !== '0') {
          const code = String(payload.code);
          if (code === '50011' || /rate|too many|limit/i.test(String(payload.msg || ''))) {
            onRetry?.(instId, code, attempt);
            if (attempt >= WARMUP_MAX_ATTEMPTS) {
              throw new Error(`warmup retries exhausted after ${WARMUP_MAX_ATTEMPTS} attempts`);
            }
            await sleepMs(warmupRetryDelayMs(attempt));
            continue;
          }
          throw new Error(`OKX error ${code}: ${payload?.msg || 'unknown'}`);
        }
        return core.parseOkxCandleCloses(payload.data);
      } catch (error) {
        if (!state.running || generation !== state.generation) break;
        if (error && /OKX HTTP|OKX error|warmup retries exhausted/.test(String(error.message || ''))) {
          throw error;
        }
        onRetry?.(instId, 'network', attempt);
        if (attempt >= WARMUP_MAX_ATTEMPTS) {
          throw new Error(`warmup retries exhausted after ${WARMUP_MAX_ATTEMPTS} attempts`);
        }
        await sleepMs(warmupRetryDelayMs(attempt));
      }
    }
    throw new Error('warmup aborted');
  }

  async function startCandleWarmup(generation, config) {
    const limit = Math.max(1, Math.min(WARMUP_MAX_LIMIT, Number(config.windowSeconds) || WARMUP_MAX_LIMIT));
    const symbols = state.symbols;
    if (!symbols.length) return;

    let nextIndex = 0;
    let seeded = 0;
    let done = 0;
    let skipped = 0;
    let retries = 0;
    let lastRetryHint = '';

    const bumpProgress = (final = false) => {
      if (!state.running || generation !== state.generation) return;
      updateWarmupProgress({
        done,
        total: symbols.length,
        seeded,
        skipped,
        retries,
        barState: final ? 'done' : (retries > 0 ? 'retry' : 'running'),
      });
      const prefix = final ? 'WS + seed client 1s' : 'WS + seed client 1s…';
      const retryBit = retries
        ? ` · retry ${retries}${lastRetryHint ? ` · ${lastRetryHint}` : ''}`
        : '';
      const skipBit = skipped ? ` · bỏ ${skipped}` : '';
      setConnectionStatus(
        `${prefix}: ${seeded} seed / ${done}/${symbols.length}${skipBit}${retryBit}`
          + ` · ${warmupCoverageText(config.windowSeconds, limit)} · bước ±${config.thresholdPct}%.`,
        'success',
      );
      renderRows();
    };

    async function worker() {
      while (state.running && generation === state.generation) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= symbols.length) return;
        const symbol = symbols[index];
        try {
          const closes = await fetchSymbolCandleCloses(
            symbol,
            limit,
            generation,
            (instId, reason, attempt) => {
              retries += 1;
              lastRetryHint = `${instId} ${reason} #${attempt}`;
              if (retries === 1 || retries % 5 === 0) bumpProgress(false);
            },
          );
          if (!state.running || generation !== state.generation) return;
          if (applyWarmupCloses(symbol, closes)) seeded += 1;
        } catch (error) {
          if (!state.running || generation !== state.generation) return;
          if (String(error?.message || '') === 'warmup aborted') return;
          skipped += 1;
        }
        done += 1;
        bumpProgress(false);
        if (WARMUP_GAP_MS > 0) await sleepMs(WARMUP_GAP_MS);
      }
    }

    try {
      updateWarmupProgress({
        done: 0,
        total: symbols.length,
        text: `0/${symbols.length} (0%)`,
        barState: 'running',
      });
      const pool = Math.min(WARMUP_CONCURRENCY, symbols.length);
      await Promise.all(Array.from({ length: pool }, () => worker()));
      bumpProgress(true);
    } catch (error) {
      if (!state.running || generation !== state.generation) return;
      setConnectionStatus(
        `WS chạy bình thường. Warmup nến client lỗi: ${error.message || String(error)}`,
        'warning',
      );
    }
  }

  function startHeartbeat(generation) {
    state.heartbeatTimer = setInterval(() => {
      if (!state.running || generation !== state.generation) return;
      const socket = state.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const idleMs = Date.now() - state.lastMessageAt;
      if (idleMs >= RECONNECT_AFTER_IDLE_MS) {
        socket.close(4000, 'ticker stream timeout');
      } else if (idleMs >= PING_AFTER_IDLE_MS) {
        socket.send('ping');
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  async function startScanner() {
    const config = validateAndReadConfig();
    const warmupLimit = Math.max(1, Math.min(WARMUP_MAX_LIMIT, Number(config.windowSeconds) || WARMUP_MAX_LIMIT));
    saveConfig();
    stopScanner('Đang chuẩn bị scanner…');
    state.running = true;
    state.generation += 1;
    const generation = state.generation;
    state.windowSeconds = config.windowSeconds;
    state.samplesBySymbol.clear();
    state.observationStartBySymbol.clear();
    state.lastSampleTsBySymbol.clear();
    state.lastTickerAt = 0;
    updateToggleButton();
    updateWarmupProgress({
      done: 0,
      total: 0,
      text: 'Đang chuẩn bị…',
      barState: 'running',
    });

    try {
      const symbols = await loadSymbols();
      if (!state.running || generation !== state.generation) return;
      state.symbols = symbols;
      updateWarmupProgress({
        done: 0,
        total: state.symbols.length,
        text: `0/${state.symbols.length} (0%)`,
        barState: 'running',
      });
      setConnectionStatus(
        `Đã tải ${state.symbols.length} coin. WS + ${warmupCoverageText(config.windowSeconds, warmupLimit)} · bước ±${config.thresholdPct}%.`,
      );
      state.renderTimer = setInterval(renderRows, RENDER_INTERVAL_MS);
      startHeartbeat(generation);
      connectSocket(generation);
      startCandleWarmup(generation, config);
    } catch (error) {
      if (!state.running || generation !== state.generation) return;
      stopScanner(`Không thể bắt đầu: ${error.message || String(error)}`);
      qs('volatilityConnection').dataset.tone = 'error';
    }
  }

  function bindEvents() {
    qs('volatilityToggle')?.addEventListener('click', () => {
      if (state.running) {
        stopScanner();
      } else {
        startScanner().catch((error) => {
          stopScanner(error.message || String(error));
          qs('volatilityConnection').dataset.tone = 'error';
        });
      }
    });
    ['volatilityThreshold', 'volatilityWindow'].forEach((id) => {
      qs(id)?.addEventListener('input', () => {
        qs(id).setCustomValidity('');
        saveConfig();
      });
    });
    window.addEventListener('hashchange', () => {
      if (state.running && window.location.hash !== '#volatility') {
        stopScanner('Đã dừng khi rời trang Quét biến động.');
      }
    });
    window.addEventListener('beforeunload', () => stopScanner(''));
  }

  function bootstrap() {
    restoreConfig();
    updateToggleButton();
    updateWarmupProgress({ done: 0, total: 0, text: 'Chưa chạy', barState: '' });
    bindEvents();
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
}());
