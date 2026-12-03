/** Khớp giới hạn lịch sử cần thiết cho tải trực tiếp từ OKX. */
const FALLBACK_MAX_HISTORY_DAYS_BY_TF = {
  '1m': 6,
  '3m': 20,
  '5m': 34,
  '15m': 100,
  '30m': 182,
  '1h': 182,
  '2h': 182,
  '4h': 182,
  '6h': 182,
  '12h': 182,
  '1d': 182,
  '1w': 182,
};

/** Lưu form trên trình duyệt (không gửi server). */
const OKX_PUBLIC_BASE_URL = 'https://www.okx.com';
const OKX_FETCH_MAX_ATTEMPTS = 4;
const OKX_FETCH_RETRY_DELAY_MS = 900;
const OKX_HISTORY_PAGE_LIMIT = 300;
const OKX_CLIENT_CACHE_TTL_MS = 60_000;
const MIN_DCA_PCT = 0.0001;
const OKX_BAR_BY_TIMEFRAME = Object.freeze({
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6H',
  '12h': '12H',
  '1d': '1D',
  '1w': '1W',
});
const okxPublicResponseCache = new Map();
const TIMEFRAME_MS = Object.freeze({
  '1s': 1_000,
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
});

const GRID_SYMBOL_STORAGE_KEY = 'okx-grid-last-symbol-v1';
const FORM_STORAGE_KEY = 'okx-dca-form-v1';
const FORM_STORAGE_DEBOUNCE_MS = 400;
let formSaveTimer = null;

const MIN_CYCLE_VIEW_SPAN = 4;
const CYCLE_ZOOM_STEP = 1.12;
const state = {
  instruments: [],
  filtered: [],
  bars: [],
  previewRows: [],
  cycleTraces: [],
  catalog: null,
  cycleChartViewport: null,
  /** Tăng mỗi lần tải dữ liệu/backtest làm dataset chu kỳ thay đổi để reset vùng xem zoom. */
  cycleChartViewportSeriesId: 0,
  cycleChartNav: {
    bound: false,
    drag: false,
    startClientX: 0,
    viewLeftStart: 0,
    viewRightStart: 0,
    pinch: null,
  },
  tableSort: {
    preview: { key: 'level', asc: true },
    cycle: { key: 'cycle_number', asc: true },
  },
  priceChart: {
    chart: null,
    candleSeries: null,
    traceSeries: [],
    seriesMarkersApi: null,
    shouldFitContent: false,
    ruler: {
      isShiftDown: false,
      isDragging: false,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
      overlay: null,
      line: null,
      label: null,
    },
  },
  /** Bấm dòng bảng chu kỳ: vẽ viền #cycleChart + lớp nến tạm trên Lightweight Charts. */
  cycleRowUi: {
    selectedCycleNumber: null,
    priceFocusTimer: null,
    /** Handler đã đăng ký với timeScale.subscribeVisibleTimeRangeChange (cần cùng tham chiếu khi unsubscribe). */
    priceRangeHandler: null,
    /** UTCTimestamp (giây) cho mép trái/phải vùng tô — dùng timeToCoordinate khi zoom/pan. */
    highlightFromTime: null,
    highlightToTime: null,
  },
};

const qs = (id) => document.getElementById(id);

/** Padding canvas chu kỳ (chuẩn hóa để zoom/pan căn khớp vùng cột). */
const CYCLE_CHART_PAD = Object.freeze({
  padLeft: 48,
  padRight: 18,
  padTop: 36,
  padBottom: 34,
});

const PREVIEW_CHART_PAD = Object.freeze({
  padLeft: 48,
  padRight: 14,
  padTop: 36,
  padBottom: 36,
});

function cyclePlotLayout(cssWidth, cssHeight) {
  const { padLeft, padRight, padTop, padBottom } = CYCLE_CHART_PAD;
  return {
    padLeft,
    padRight,
    padTop,
    padBottom,
    chartWidth: cssWidth - padLeft - padRight,
    chartHeight: cssHeight - padTop - padBottom,
    baseY: cssHeight - padBottom,
  };
}

function clampNumberLoose(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Long/Short: chỉ khác giảm ↔ tăng (chiều đi ngược); các nhãn khác cùng khung chữ. */
function uiDirectionLabels(directionRaw) {
  const isShort = String(directionRaw || '').trim() === 'Short';
  const move = isShort ? 'tăng' : 'giảm';
  return {
    adverseMove: `Lượt ${move}`,
    reboundExit: 'Về chốt lời',
    reboundPreview: '% cần để chốt lời',
    chartAdverse: `% lượt ${move}`,
    chartRebound: '% về chốt lời',
    legendSafety: `Lượt ${move} / lệnh thêm`,
    legendTp: 'Chạm chốt lời',
    sectionTitle: `Lượt ${move} và chạm chốt lời`,
    // Long: đỏ = đi ngược (giá giảm), xanh lá = về chốt lời. Short: xanh lá = % tăng đi ngược, đỏ = % giảm về chốt lời.
    cycleInfoDual: isShort
      ? 'Tăng ngược hướng (xanh) · Giảm về chốt lời (đỏ)'
      : `Giảm ngược hướng (đỏ) · Tăng về chốt lời (xanh)`,
    emptyCycleHint: `lượt ${move} / chạm chốt lời`,
    /** Bản đồ “an toàn”: độ lún lũy kế các mức so với entry (khớp cột % so với Entry / cum_dev_pct). */
    previewSafetyMap: 'Khoảng cách từng mức so với giá vào',
    previewRecoveryAxis: '% cần hồi để chốt lời',
    previewLevelsAxis: 'Các mức DCA',
  };
}

function syncPreviewChartLegend(directionRaw) {
  const box = qs('previewChartLegend');
  if (!box) {
    return;
  }
  if (!state.previewRows.length) {
    box.innerHTML = '';
    box.style.display = 'none';
    return;
  }
  const L = uiDirectionLabels(directionRaw);
  const isShort = String(directionRaw || '').trim() === 'Short';
  const colorSafety = isShort ? '#55d692' : '#ff707a';
  const colorRecovery = isShort ? '#ff707a' : '#55d692';
  box.innerHTML = `
    <span><i class="legend-dot" style="background:${colorSafety}"></i>${escapeHtml(L.previewSafetyMap)}</span>
    <span><i class="legend-dot" style="background:${colorRecovery}"></i>${escapeHtml(L.reboundPreview)}</span>
  `;
  box.style.display = '';
}

function updateDirectionUiLabels(directionRaw) {
  const L = uiDirectionLabels(directionRaw);
  const safetyEl = qs('priceLegendSafety');
  const tpEl = qs('priceLegendTp');
  const headingEl = qs('cycleSectionHeading');
  if (safetyEl) {
    safetyEl.textContent = L.legendSafety;
  }
  if (tpEl) {
    tpEl.textContent = L.legendTp;
  }
  if (headingEl) {
    headingEl.textContent = L.sectionTitle;
  }
  syncPreviewChartLegend(directionRaw);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatNumber(value, digits = 2) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) {
    if (numberValue === Infinity) return '∞';
    return '—';
  }
  return numberValue.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatPct(value, digits = 2) {
  return `${formatNumber(value, digits)}%`;
}

/** Độ dài cửa sổ nến (ngày) để hiển thị trong câu kết luận. */
function formatSpanDaysShort(spanDays) {
  const n = Number(spanDays);
  if (!Number.isFinite(n) || n <= 0) {
    return '—';
  }
  const whole = Math.round(n);
  if (Math.abs(n - whole) < 0.05) {
    return formatNumber(whole, 0);
  }
  if (n < 14) {
    return formatNumber(n, 1);
  }
  return formatNumber(Math.round(n), 0);
}

/** Một dòng tóm tắt sau backtest (ước lượng). Long / Short: màu nhấn khớp logic biểu đồ chu kỳ. */
function buildBacktestConclusionHtml(result) {
  const isShort = String(result.direction || '').trim() === 'Short';
  const moveWord = isShort ? 'tăng' : 'giảm';
  const moveToneClass = isShort ? 'conclusion-move-short' : 'conclusion-move-long';
  const days = formatSpanDaysShort(result.span_days);
  const maxMove = formatPct(result.max_move_against_pct, 2);
  return `<p class="metric-conclusion-text">
      <span class="conclusion-em-days">~<strong>${days}</strong> ngày dữ liệu</span><span class="conclusion-sep" aria-hidden="true"> · </span><span class="conclusion-em-move ${moveToneClass}"><strong>${moveWord}</strong> ngược tối đa <strong>${maxMove}</strong></span><span class="conclusion-sep" aria-hidden="true"> · </span><span class="conclusion-em-margin-hint">chú ý ký quỹ</span><span class="conclusion-sep" aria-hidden="true"> · </span><span class="conclusion-em-note">chỉ tham khảo.</span>
    </p>`;
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const sec = Math.floor(ms / 1000);
  const days = Math.floor(sec / 86400);
  const hrs = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) {
    return `${days}d ${hrs}h`;
  }
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m`;
  }
  return `${sec}s`;
}

function cycleDurationMs(trace) {
  return Number(trace.end_ts) - Number(trace.start_ts);
}

/** Chu kỳ cuối cùng trong backtest chưa chốt TP (đang mở hoặc thoát cưỡng ở cuối dữ liệu). */
function isIncompleteLastCycle(trace, allTraces) {
  if (trace.closed_by_tp) {
    return false;
  }
  let maxCycleNumber = -Infinity;
  for (const row of allTraces) {
    const n = Number(row.cycle_number);
    if (Number.isFinite(n) && n > maxCycleNumber) {
      maxCycleNumber = n;
    }
  }
  return Number(trace.cycle_number) === maxCycleNumber;
}

function formatTsMs(ts) {
  if (ts === undefined || ts === null || !Number.isFinite(Number(ts))) {
    return '—';
  }
  return new Date(Number(ts)).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function compareNumericSort(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) {
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }
  return String(a).localeCompare(String(b), 'vi');
}

function sortPreviewRows(rows, columnKey, ascending) {
  const copy = [...rows];
  const mul = ascending ? 1 : -1;

  const sortValue = (row) => {
    if (columnKey === 'level') return Number(row.level);
    if (columnKey === 'name') return Number(row.level);
    if (columnKey === 'cum_dev_pct') return Number(row.cum_dev_pct ?? 0);
    if (columnKey === 'price') return Number(row.price);
    if (columnKey === 'avg') return Number(row.avg);
    if (columnKey === 'tp') return Number(row.tp);
    if (columnKey === 'bounce_pct') return Number(row.bounce_pct ?? 0);
    return Number(row.level);
  };

  copy.sort((left, right) => {
    let cmp = compareNumericSort(sortValue(left), sortValue(right));
    if (cmp === 0) {
      cmp = compareNumericSort(left.level, right.level);
    }
    return cmp * mul;
  });
  return copy;
}

function sortCycleTraces(traces, columnKey, ascending) {
  const copy = [...traces];
  const mul = ascending ? 1 : -1;

  const sortValue = (trace) => {
    if (columnKey === 'cycle_number') return Number(trace.cycle_number);
    if (columnKey === 'entry_price') return Number(trace.entry_price);
    if (columnKey === 'move_against_pct') return Number(trace.move_against_pct ?? 0);
    if (columnKey === 'rebound_to_exit_pct') return Number(trace.rebound_to_exit_pct ?? 0);
    if (columnKey === 'safety_fills') return Number(trace.safety_fills ?? 0);
    if (columnKey === 'cycle_duration_ms') return cycleDurationMs(trace);
    if (columnKey === 'start_ts') return Number(trace.start_ts);
    if (columnKey === 'end_ts') return Number(trace.end_ts);
    return Number(trace.cycle_number);
  };

  copy.sort((left, right) => {
    let cmp = compareNumericSort(sortValue(left), sortValue(right));
    if (cmp === 0) {
      cmp = compareNumericSort(left.cycle_number, right.cycle_number);
    }
    return cmp * mul;
  });
  return copy;
}

function renderSortableTh(tableKind, columnKey, label, sortState) {
  const active = sortState.key === columnKey;
  const ariaSort = active ? (sortState.asc ? 'ascending' : 'descending') : 'none';
  const indicator = active
    ? `<span class="sort-indicator" aria-hidden="true">${sortState.asc ? '▲' : '▼'}</span>`
    : '';
  return `<th class="sortable-th" tabindex="0" role="columnheader" data-sort-table="${tableKind}" data-sort-col="${escapeHtml(columnKey)}" aria-sort="${ariaSort}">${escapeHtml(label)}${indicator}</th>`;
}

function applyTableSort(tableKind, columnKey) {
  if (tableKind === 'preview') {
    const prev = state.tableSort.preview;
    state.tableSort.preview = {
      key: columnKey,
      asc: prev.key === columnKey ? !prev.asc : true,
    };
    renderPreviewTable(state.previewRows);
    return;
  }
  if (tableKind === 'cycle') {
    const prev = state.tableSort.cycle;
    state.tableSort.cycle = {
      key: columnKey,
      asc: prev.key === columnKey ? !prev.asc : true,
    };
    renderCycleTable(state.cycleTraces);
  }
}

function bindTableSortHandlers() {
  const root = document.querySelector('.main-board');
  if (!root || root.dataset.sortBound === '1') {
    return;
  }
  root.dataset.sortBound = '1';

  root.addEventListener('click', (event) => {
    const th = event.target.closest('.sortable-th');
    if (!th || !root.contains(th)) {
      return;
    }
    const tableKind = th.dataset.sortTable;
    const col = th.dataset.sortCol;
    if (!tableKind || !col) {
      return;
    }
    applyTableSort(tableKind, col);
  });

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const th = event.target.closest('.sortable-th');
    if (!th || !root.contains(th)) {
      return;
    }
    const tableKind = th.dataset.sortTable;
    const col = th.dataset.sortCol;
    if (!tableKind || !col) {
      return;
    }
    event.preventDefault();
    applyTableSort(tableKind, col);
  });
}

function formatPrice(value) {
  const numberValue = Number(value);
  const absValue = Math.abs(numberValue);
  if (absValue >= 1000) return formatNumber(numberValue, 2);
  if (absValue >= 1) return formatNumber(numberValue, 4);
  return formatNumber(numberValue, 8);
}

const toolStatuses = {
  dca: 'Đang tải danh sách cặp…',
  'grid-margin': 'Chọn cặp giao dịch rồi bấm Phân tích biên lưới.',
  volatility: 'Nhập bước giá và cửa sổ thời gian rồi bấm Bắt đầu quét.',
};

function setStatus(message, pageId = 'dca') {
  toolStatuses[pageId] = message;
  if (currentToolPageId() === pageId) qs('status').textContent = message;
}

function setBusy(isBusy, message) {
  const buttons = [qs('backtestBtn')];
  buttons.forEach((button) => {
    if (button) {
      button.disabled = isBusy;
    }
  });
  if (message) {
    setStatus(message);
  }
}

function readPositiveNumber(inputId, label) {
  const value = Number(qs(inputId).value);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} phải là số > 0.`);
  }
  return value;
}

function readNonNegativeNumber(inputId, label) {
  const value = Number(qs(inputId).value);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} phải là số >= 0.`);
  }
  return value;
}

function readNonNegativeInteger(inputId, label) {
  const value = Number(qs(inputId).value);
  if (!Number.isInteger(value) || value < 0 || value > 1000) {
    throw new Error(`${label} phải là số nguyên từ 0 đến 1000.`);
  }
  return value;
}

function readDcaPercent(inputId, label) {
  const value = readPositiveNumber(inputId, label);
  if (value < MIN_DCA_PCT) {
    throw new Error(label + ' phải từ ' + MIN_DCA_PCT + ' trở lên.');
  }
  return value;
}

function readPositiveNumberInRange(inputId, label, min, max) {
  const value = readPositiveNumber(inputId, label);
  if (value < min || value > max) {
    throw new Error(`${label} phải từ ${min} đến ${max}.`);
  }
  return value;
}

async function parseJsonResponse(response) {
  const rawText = await response.text();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText);
  } catch {
    return { raw_text: rawText };
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function normalizeOkxTimeframe(timeframe) {
  const normalized = String(timeframe || '').trim().toLowerCase();
  if (!OKX_BAR_BY_TIMEFRAME[normalized]) {
    throw new Error(`Timeframe OKX chưa hỗ trợ: ${timeframe}`);
  }
  return normalized;
}

function requiredBarsForDays(days, timeframe) {
  const normalized = normalizeOkxTimeframe(timeframe);
  const timeframeMs = TIMEFRAME_MS[normalized];
  return Math.max(2, Math.ceil((Number(days) * 86_400_000) / timeframeMs) + 2);
}

function sortedParamKey(path, params) {
  const ordered = Object.keys(params)
    .sort()
    .map((key) => `${key}=${String(params[key])}`)
    .join('&');
  return `${path}?${ordered}`;
}

function cachedOkxPayload(cacheKey) {
  const cached = okxPublicResponseCache.get(cacheKey);
  if (!cached) {
    return null;
  }
  if (Date.now() - cached.fetchedAt > OKX_CLIENT_CACHE_TTL_MS) {
    okxPublicResponseCache.delete(cacheKey);
    return null;
  }
  return cached.payload;
}

function rememberOkxPayload(cacheKey, payload) {
  okxPublicResponseCache.set(cacheKey, {
    fetchedAt: Date.now(),
    payload,
  });
  if (okxPublicResponseCache.size > 200) {
    const oldestKey = okxPublicResponseCache.keys().next().value;
    if (oldestKey) {
      okxPublicResponseCache.delete(oldestKey);
    }
  }
}

function buildOkxUrl(path, params) {
  const url = new URL(`${OKX_PUBLIC_BASE_URL}${path}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value) !== '') {
      url.searchParams.set(key, String(value));
    }
  });
  return url.toString();
}

async function fetchOkxPublicJson(path, params, { fresh = false } = {}) {
  const cacheKey = sortedParamKey(path, params);
  if (!fresh) {
    const cached = cachedOkxPayload(cacheKey);
    if (cached) return cached;
  }
  const url = buildOkxUrl(path, params);
  // Chỉ gọi OKX public REST trực tiếp từ trình duyệt.
  let lastError = null;
  for (let attempt = 1; attempt <= OKX_FETCH_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json,text/plain,*/*' } });
      const payload = await parseJsonResponse(response);
      if (!response.ok) {
        throw new Error(`OKX HTTP ${response.status}: ${payload?.msg || payload?.raw_text || response.statusText}`);
      }
      const code = String(payload?.code ?? '');
      if (code && code !== '0') {
        throw new Error(`OKX error ${code}: ${payload?.msg || 'unknown error'}`);
      }
      if (!Array.isArray(payload?.data)) {
        throw new Error('OKX response thiếu data[]');
      }
      rememberOkxPayload(cacheKey, payload);
      return payload;
    } catch (error) {
      lastError = error;
      if (attempt < OKX_FETCH_MAX_ATTEMPTS) {
        await sleepMs(OKX_FETCH_RETRY_DELAY_MS * attempt);
      }
    }
  }
  throw new Error(`Không fetch được OKX sau ${OKX_FETCH_MAX_ATTEMPTS} lần: ${lastError?.message || lastError}`);
}


function requestKey() {
  return [
    qs('symbol').value,
    qs('timeframe').value,
    qs('days').value,
    qs('direction').value,
    qs('priceStepPct').value,
    qs('tpPct').value,
    qs('maxSafetyOrders').value,
    qs('amountMult').value,
    qs('stepMult').value,
    qs('so1Ratio').value,
    qs('baseOrderAmount').value,
  ].join('|');
}

function maxHistoryDaysForTimeframe(timeframe) {
  const tf = String(timeframe || '').trim().toLowerCase();
  const fromCatalog = state.catalog?.limits?.max_history_days_by_timeframe?.[tf];
  if (typeof fromCatalog === 'number') {
    return fromCatalog;
  }
  return FALLBACK_MAX_HISTORY_DAYS_BY_TF[tf] ?? 182;
}

function updateDaysMaxHint() {
  const el = qs('daysMaxHint');
  if (!el) {
    return;
  }
  const cap = maxHistoryDaysForTimeframe(qs('timeframe').value);
  el.textContent = `(tối đa ${cap} ngày)`;
}

function clampDaysInputForCurrentTimeframe() {
  const cap = maxHistoryDaysForTimeframe(qs('timeframe').value);
  const input = qs('days');
  input.setAttribute('max', String(cap));
  const raw = input.value.trim();
  if (raw === '') {
    updateDaysMaxHint();
    return;
  }
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) {
    updateDaysMaxHint();
    return;
  }
  if (v > cap) {
    input.value = String(cap);
  }
  updateDaysMaxHint();
}

function normalizeSymbolInput() {
  const rawSymbol = qs('symbol').value.trim().toUpperCase();
  if (rawSymbol) {
    qs('symbol').value = rawSymbol;
  }
  return rawSymbol;
}

function oldestLoadedPrice() {
  if (!state.bars.length) {
    throw new Error('Vui lòng tải dữ liệu ở Khung dữ liệu trước khi Preview/Backtest.');
  }
  const oldestBar = state.bars[0];
  const entryPrice = Number(oldestBar.close ?? oldestBar.open);
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    throw new Error('Không lấy được giá vào lệnh từ cây nến cũ nhất.');
  }
  return entryPrice;
}

function latestLoadedPrice() {
  if (!state.bars.length) {
    throw new Error('Vui lòng tải dữ liệu ở Khung dữ liệu trước khi Preview/Backtest.');
  }
  const latestBar = state.bars[state.bars.length - 1];
  const entryPrice = Number(latestBar.close ?? latestBar.open);
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    throw new Error('Không lấy được giá hiện tại từ cây nến mới nhất.');
  }
  return entryPrice;
}

function currentPayload() {
  const symbol = normalizeSymbolInput();
  const timeframe = qs('timeframe').value;

  if (!symbol) {
    throw new Error('Vui lòng chọn OKX SWAP symbol.');
  }
  if (!state.filtered.some((item) => item.instId === symbol)) {
    throw new Error('Symbol phải thuộc danh sách USDT-SWAP.');
  }
  if (!timeframe) {
    throw new Error('Vui lòng chọn timeframe.');
  }

  return {
    symbol,
    timeframe,
    days: readPositiveNumber('days', 'Số ngày lịch sử'),
    direction: qs('direction').value,
    entry_price: oldestLoadedPrice(),
    price_step_pct: readDcaPercent('priceStepPct', 'Bước giá %'),
    tp_pct: readDcaPercent('tpPct', 'Mức chốt lời (%)'),
    max_safety_orders: readNonNegativeInteger('maxSafetyOrders', 'Lệnh an toàn tối đa'),
    amount_mult: readPositiveNumber('amountMult', 'Hệ số nhân khối lượng'),
    step_mult: readPositiveNumber('stepMult', 'Hệ số nhân bước giá'),
    so1_ratio: readPositiveNumberInRange('so1Ratio', 'Tỷ lệ lệnh thêm đầu tiên', 0.1, 3),
    base_order_amount: readPositiveNumberInRange('baseOrderAmount', 'Lệnh gốc', 0.0001, 1_000_000),
    commission_rate: 0,
    slippage_rate: 0,
  };
}

function renderEmptyMetrics() {
  qs('metricGrid').innerHTML = `
    <article class="metric-card metric-conclusion" aria-live="polite">
      <span class="metric-conclusion-heading">Kết luận</span>
      <p class="metric-conclusion-text metric-conclusion-placeholder">
        Bấm <strong>Kiểm tra lịch sử</strong> để xem mức giá đi ngược và phần ký quỹ cần chú ý.
      </p>
    </article>
  `;
}

/** Kết quả lượt Check trước (chu kỳ, preview, metric, chart overlay). Không xóa nến đã tải — load sẽ ghi đè. */
function clearPriorBacktestOutputs() {
  clearCycleRowHighlightUi();
  state.cycleTraces = [];
  state.previewRows = [];
  state.cycleChartViewportSeriesId += 1;
  state.cycleChartViewport = null;
  renderEmptyMetrics();
  renderPreviewTable([]);
  drawCycleChart();
  drawPriceChart();
}

function invalidateBacktestOutputs() {
  if (state.cycleTraces.length || state.previewRows.length) {
    clearPriorBacktestOutputs();
  }
}

function renderMetricGrid(result) {
  qs('metricGrid').innerHTML = `
    <article class="metric-card metric-conclusion">
      <span class="metric-conclusion-heading">Kết luận</span>
      ${buildBacktestConclusionHtml(result)}
    </article>
  `;
}
function warningsFromMarketPayload(payload) {
  const warnings = [];
  const addWarnings = (value) => {
    if (Array.isArray(value)) {
      value.forEach((item) => {
        const warning = userFacingWarning(item);
        if (warning) {
          warnings.push(warning);
        }
      });
    } else if (typeof value === 'string' && value.trim()) {
      const warning = userFacingWarning(value);
      if (warning) {
        warnings.push(warning);
      }
    }
  };

  addWarnings(payload?.warnings);
  addWarnings(payload?.warning);
  addWarnings(payload?.result?.warnings);
  addWarnings(payload?.analysis?.warnings);

  return [...new Set(warnings.filter(Boolean))];
}

function userFacingWarning(value) {
  const text = String(value || '').trim();
  if (!text) {
    return '';
  }
  if (/Đã đồng bộ nến bối cảnh/i.test(text)) {
    return '';
  }
  if (/put\/call|open-interest-volume-ratio/i.test(text)) {
    return 'Dữ liệu quyền chọn OKX tạm thời chưa có; phần này đã được bỏ qua.';
  }
  if (/\/api\/v5\/|HTTP\s+(Error\s+)?\d+|OKX network error/i.test(text)) {
    return 'Một phần dữ liệu OKX tạm thời không khả dụng; kết quả vẫn được tính với dữ liệu còn lại.';
  }
  if (/sync_market_data|api cache|_fetch_json/i.test(text)) {
    return 'Chưa có đủ dữ liệu đã lưu cho phần này; bấm chạy lại để cập nhật từ OKX.';
  }
  if (/response was not|không phải object|không phải list|không phải danh sách|định dạng/i.test(text)) {
    return 'Một phần dữ liệu OKX tạm thời chưa đọc được; kết quả vẫn được tính với dữ liệu còn lại.';
  }
  return text
    .replace(/SQLite\s+cache/gi, 'dữ liệu đã lưu')
    .replace(/ticker/gi, 'giá mới nhất')
    .replace(/funding-rate/gi, 'funding')
    .replace(/open-interest/gi, 'hợp đồng mở');
}

function renderPreviewTable(rows) {
  if (!rows.length) {
    qs('previewTable').className = 'table-wrap empty-state';
    qs('previewTable').textContent = 'Chưa có bảng DCA.';
    qs('previewInfo').textContent = 'Chưa xem trước.';
    drawPreviewChart([]);
    return;
  }

  qs('previewTable').className = 'table-wrap';
  qs('previewInfo').textContent = `${rows.length} mức`;

  const sortSpec = state.tableSort.preview;
  const sortedRows = sortPreviewRows(rows, sortSpec.key, sortSpec.asc);

  const tableRows = sortedRows.map((row) => {
    const rowName = row.level === 0 ? 'Vào lệnh' : `Lệnh thêm ${row.level}`;
    const rowClass = row.level === 0 ? 'entry-row' : 'safety-row';
    return `
      <tr class="${rowClass}">
        <td>${row.level}</td>
        <td>${rowName}</td>
        <td>${formatPct(row.cum_dev_pct ?? 0, 2)}</td>
        <td>${formatPrice(row.price)}</td>
        <td>${formatPrice(row.avg)}</td>
        <td>${formatPrice(row.tp)}</td>
        <td>${formatPct(row.bounce_pct, 2)}</td>
      </tr>
    `;
  }).join('');

  const sort = sortSpec;
  const L = uiDirectionLabels(qs('direction').value);
  qs('previewTable').innerHTML = `
    <table>
      <thead>
        <tr>
          ${renderSortableTh('preview', 'level', 'Mức', sort)}
          ${renderSortableTh('preview', 'name', 'Tên', sort)}
          ${renderSortableTh('preview', 'cum_dev_pct', '% so với giá vào', sort)}
          ${renderSortableTh('preview', 'price', 'Giá', sort)}
          ${renderSortableTh('preview', 'avg', 'Giá TB', sort)}
          ${renderSortableTh('preview', 'tp', 'Chốt lời', sort)}
          ${renderSortableTh('preview', 'bounce_pct', L.reboundPreview, sort)}
        </tr>
      </thead>
      <tbody>${tableRows}</tbody>
    </table>
  `;
  drawPreviewChart(rows);
}

function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const pixelRatio = window.devicePixelRatio || 1;
  const width = Math.max(320, Math.floor(rect.width));
  const height = Math.max(220, Math.floor(rect.height));
  const realWidth = Math.floor(width * pixelRatio);
  const realHeight = Math.floor(height * pixelRatio);

  if (canvas.width !== realWidth || canvas.height !== realHeight) {
    canvas.width = realWidth;
    canvas.height = realHeight;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  return { ctx, width, height };
}

function showCanvasEmptyState(canvasId, message) {
  const canvas = qs(canvasId);
  const { ctx, width, height } = prepareCanvas(canvas);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0b0e0e';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#a3afae';
  ctx.font = '15px Inter, system-ui, sans-serif';
  ctx.fillText(message, 28, height / 2);
}

function ensurePriceChart() {
  const chartContainer = qs('chart');
  if (!chartContainer) {
    return false;
  }
  if (state.priceChart.chart) {
    return true;
  }
  if (!window.LightweightCharts || !window.LightweightCharts.createChart) {
    return false;
  }

  try {
    const chart = window.LightweightCharts.createChart(chartContainer, {
      width: Math.max(320, Math.floor(chartContainer.clientWidth || 0)),
      height: Math.max(220, Math.floor(chartContainer.clientHeight || 0)),
      layout: {
        background: { color: '#0b0e0e' },
        textColor: '#a3afae',
      },
      grid: {
        vertLines: { color: 'rgba(163, 175, 174, 0.10)' },
        horzLines: { color: 'rgba(163, 175, 174, 0.10)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(163, 175, 174, 0.22)',
      },
      timeScale: {
        borderColor: 'rgba(163, 175, 174, 0.22)',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
      },
      handleScroll: true,
      handleScale: true,
    });

    const candleOptions = {
      upColor: '#55d692',
      downColor: '#ff707a',
      borderVisible: false,
      wickUpColor: '#55d692',
      wickDownColor: '#ff707a',
    };

    let candleSeries = null;
    if (typeof chart.addCandlestickSeries === 'function') {
      candleSeries = chart.addCandlestickSeries(candleOptions);
    } else if (typeof chart.addSeries === 'function' && window.LightweightCharts.CandlestickSeries) {
      candleSeries = chart.addSeries(window.LightweightCharts.CandlestickSeries, candleOptions);
    } else {
      return false;
    }

    state.priceChart.chart = chart;
    state.priceChart.candleSeries = candleSeries;
    state.priceChart.traceSeries = [];
    state.priceChart.seriesMarkersApi = null;
    return true;
  } catch (_error) {
    return false;
  }
}

function resizePriceChart() {
  if (!state.priceChart.chart) {
    return;
  }
  const chartContainer = qs('chart');
  if (!chartContainer) {
    return;
  }
  const width = Math.max(320, Math.floor(chartContainer.clientWidth || 0));
  const height = Math.max(220, Math.floor(chartContainer.clientHeight || 0));
  state.priceChart.chart.applyOptions({ width, height });
}

function setChartInteractionEnabled(enabled) {
  if (!state.priceChart.chart) {
    return;
  }
  state.priceChart.chart.applyOptions({
    handleScroll: enabled,
    handleScale: enabled,
  });
}

function createRulerOverlay() {
  const chartContainer = qs('chart');
  if (!chartContainer || state.priceChart.ruler.overlay) {
    return;
  }
  chartContainer.style.position = 'relative';

  const overlay = document.createElement('div');
  overlay.className = 'chart-ruler-overlay';

  const line = document.createElement('div');
  line.className = 'chart-ruler-line';

  const label = document.createElement('div');
  label.className = 'chart-ruler-label';

  overlay.appendChild(line);
  overlay.appendChild(label);
  chartContainer.appendChild(overlay);

  state.priceChart.ruler.overlay = overlay;
  state.priceChart.ruler.line = line;
  state.priceChart.ruler.label = label;
}

function hideRuler() {
  if (!state.priceChart.ruler.overlay) {
    return;
  }
  state.priceChart.ruler.overlay.style.display = 'none';
  state.priceChart.ruler.isDragging = false;
}

function findNearestBarByUnixSeconds(unixSeconds) {
  if (!state.bars.length || !Number.isFinite(unixSeconds)) {
    return null;
  }
  const targetMs = unixSeconds * 1000;
  let bestIndex = 0;
  let bestDistance = Math.abs(state.bars[0].ts - targetMs);
  for (let index = 1; index < state.bars.length; index += 1) {
    const distance = Math.abs(state.bars[index].ts - targetMs);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return { index: bestIndex, bar: state.bars[bestIndex] };
}

function renderRuler() {
  const ruler = state.priceChart.ruler;
  const series = state.priceChart.candleSeries;
  const chart = state.priceChart.chart;
  if (!ruler.overlay || !series || !chart) {
    return;
  }

  const dx = ruler.currentX - ruler.startX;
  const dy = ruler.currentY - ruler.startY;
  const distance = Math.hypot(dx, dy);
  if (distance < 2) {
    ruler.overlay.style.display = 'none';
    return;
  }

  const startPrice = series.coordinateToPrice(ruler.startY);
  const endPrice = series.coordinateToPrice(ruler.currentY);
  const startTime = chart.timeScale().coordinateToTime(ruler.startX);
  const endTime = chart.timeScale().coordinateToTime(ruler.currentX);
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice) || !startTime || !endTime) {
    ruler.overlay.style.display = 'none';
    return;
  }

  const startBarInfo = findNearestBarByUnixSeconds(Number(startTime));
  const endBarInfo = findNearestBarByUnixSeconds(Number(endTime));
  if (!startBarInfo || !endBarInfo) {
    ruler.overlay.style.display = 'none';
    return;
  }

  const pctChange = ((endPrice - startPrice) / startPrice) * 100;
  const priceChange = endPrice - startPrice;
  const barsCount = Math.abs(endBarInfo.index - startBarInfo.index) + 1;
  const directionText = pctChange >= 0 ? 'Tang' : 'Giam';
  const sign = pctChange >= 0 ? '+' : '';
  const labelText = `${directionText} ${sign}${formatPct(pctChange, 2)} | ${sign}${formatPrice(priceChange)} | ${barsCount} nen`;

  ruler.overlay.style.display = 'block';
  ruler.line.style.left = `${ruler.startX}px`;
  ruler.line.style.top = `${ruler.startY}px`;
  ruler.line.style.width = `${distance}px`;
  ruler.line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
  ruler.label.textContent = labelText;
  ruler.label.style.left = `${(ruler.startX + ruler.currentX) / 2 + 8}px`;
  ruler.label.style.top = `${(ruler.startY + ruler.currentY) / 2 - 26}px`;
}

function bindRulerEvents() {
  const chartContainer = qs('chart');
  if (!chartContainer) {
    return;
  }
  createRulerOverlay();

  chartContainer.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !state.priceChart.ruler.isShiftDown || !state.bars.length) {
      return;
    }
    const rect = chartContainer.getBoundingClientRect();
    state.priceChart.ruler.isDragging = true;
    state.priceChart.ruler.startX = event.clientX - rect.left;
    state.priceChart.ruler.startY = event.clientY - rect.top;
    state.priceChart.ruler.currentX = state.priceChart.ruler.startX;
    state.priceChart.ruler.currentY = state.priceChart.ruler.startY;
    renderRuler();
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });

  chartContainer.addEventListener('mousemove', (event) => {
    if (!state.priceChart.ruler.isDragging) {
      return;
    }
    const rect = chartContainer.getBoundingClientRect();
    state.priceChart.ruler.currentX = event.clientX - rect.left;
    state.priceChart.ruler.currentY = event.clientY - rect.top;
    renderRuler();
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });

  window.addEventListener('mouseup', () => {
    if (!state.priceChart.ruler.isDragging) {
      return;
    }
    state.priceChart.ruler.isDragging = false;
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Shift') {
      state.priceChart.ruler.isShiftDown = true;
      setChartInteractionEnabled(false);
    }
  });

  window.addEventListener('keyup', (event) => {
    if (event.key === 'Shift') {
      state.priceChart.ruler.isShiftDown = false;
      hideRuler();
      setChartInteractionEnabled(true);
    }
  });
}

function findClosestBarIndex(traceTimestampMs) {
  if (!state.bars.length) {
    return -1;
  }
  let bestIndex = 0;
  let bestDistance = Math.abs(state.bars[0].ts - traceTimestampMs);
  for (let index = 1; index < state.bars.length; index += 1) {
    const currentDistance = Math.abs(state.bars[index].ts - traceTimestampMs);
    if (currentDistance < bestDistance) {
      bestDistance = currentDistance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

function findExtremeBarIndex(trace) {
  const startIndex = findClosestBarIndex(trace.start_ts);
  const endIndex = findClosestBarIndex(trace.end_ts);
  if (startIndex < 0 || endIndex < 0) {
    return -1;
  }
  const fromIndex = Math.min(startIndex, endIndex);
  const toIndex = Math.max(startIndex, endIndex);
  let extremeIndex = fromIndex;
  for (let index = fromIndex; index <= toIndex; index += 1) {
    const bar = state.bars[index];
    const currentExtremeBar = state.bars[extremeIndex];
    if (trace.direction === 'Long' && bar.low < currentExtremeBar.low) {
      extremeIndex = index;
    }
    if (trace.direction === 'Short' && bar.high > currentExtremeBar.high) {
      extremeIndex = index;
    }
  }
  return extremeIndex;
}

function createTraceLineSeries(color) {
  const lineOptions = {
    color,
    lineWidth: 2,
    crosshairMarkerVisible: false,
    lastValueVisible: false,
    priceLineVisible: false,
  };
  if (typeof state.priceChart.chart.addLineSeries === 'function') {
    return state.priceChart.chart.addLineSeries(lineOptions);
  }
  return state.priceChart.chart.addSeries(window.LightweightCharts.LineSeries, lineOptions);
}

function clearTraceSeries() {
  if (!state.priceChart.chart) {
    return;
  }
  state.priceChart.traceSeries.forEach((series) => {
    try {
      state.priceChart.chart.removeSeries(series);
    } catch (_err) {
      /* series có thể đã bị gỡ */
    }
  });
  state.priceChart.traceSeries = [];
}

/** Xóa hết marker trên series nến; bỏ tham chiếu plugin để lần sau tạo lại từ đầu (LW v5). */
function clearPriceChartMarkersFully() {
  const series = state.priceChart.candleSeries;
  if (!series) {
    state.priceChart.seriesMarkersApi = null;
    return;
  }
  if (typeof series.setMarkers === 'function') {
    series.setMarkers([]);
    state.priceChart.seriesMarkersApi = null;
    return;
  }
  const api = state.priceChart.seriesMarkersApi;
  if (api && typeof api.setMarkers === 'function') {
    api.setMarkers([]);
  }
  state.priceChart.seriesMarkersApi = null;
}

/** Mỗi lần vẽ lại biểu đồ: gỡ toàn bộ đường chu kỳ + marker, không “chỉnh” chồng lên. */
function clearPriceChartOverlay() {
  clearTraceSeries();
  clearPriceChartMarkersFully();
}

function applyCandlestickMarkers(markers) {
  const series = state.priceChart.candleSeries;
  if (!series) {
    return;
  }

  // A long backtest may produce one marker for nearly every candle.  Keep the
  // marker geometry (and its price/time data for chart interaction) but hide
  // the short text labels once the available width cannot fit them.  The
  // labels are useful for a small result; on a dense result they otherwise
  // turn the price chart into a wall of SO/TP text.
  const canvas = qs('priceChart');
  const cssWidth = canvas ? readCanvasCssBox(canvas).width : 0;
  const maxLabeledMarkers = Math.max(8, Math.floor(Math.max(cssWidth - 64, 1) / 38));
  const labelStride = markers.length > maxLabeledMarkers
    ? Math.ceil(markers.length / maxLabeledMarkers)
    : 1;
  const displayMarkers = labelStride > 1
    ? markers.map((marker) => ({ ...marker, text: '' }))
    : markers;

  if (typeof series.setMarkers === 'function') {
    series.setMarkers(displayMarkers);
    return;
  }
  const LW = window.LightweightCharts;
  if (!LW || typeof LW.createSeriesMarkers !== 'function') {
    return;
  }
  if (!state.priceChart.seriesMarkersApi) {
    state.priceChart.seriesMarkersApi = LW.createSeriesMarkers(series, displayMarkers);
    return;
  }
  state.priceChart.seriesMarkersApi.setMarkers(displayMarkers);
}

function upsertSingleMarkerPerCandle(markerMap, marker) {
  const key = `${marker.time}:${marker.text}`;
  if (!markerMap.has(key)) {
    markerMap.set(key, { ...marker });
  }
}


function markerEventKind(event) {
  return String(event?.kind || '').toUpperCase();
}

function markerEventPrice(event) {
  const price = Number(event?.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}
function markerEventChartPoint(event) {
  if (!event) {
    return null;
  }
  const eventIndex = findClosestBarIndex(Number(event.ts));
  const eventPrice = markerEventPrice(event);
  if (eventIndex < 0 || eventPrice === null) {
    return null;
  }
  return {
    time: Math.floor(state.bars[eventIndex].ts / 1000),
    value: eventPrice,
  };
}

function markerEventSegmentColor(eventKind) {
  if (eventKind === 'SO') {
    return 'rgba(255, 112, 122, 0.82)';
  }
  if (eventKind === 'TP') {
    return 'rgba(85, 214, 146, 0.86)';
  }
  return 'rgba(239, 196, 101, 0.86)';
}

function drawTraceLineSegment(fromPoint, toPoint, color, drawnTraceSegments) {
  if (!fromPoint || !toPoint) {
    return;
  }
  if (fromPoint.time === toPoint.time) {
    // Lightweight Charts line series needs different timestamps to draw a visible line.
    return;
  }

  const segmentKey = JSON.stringify({
    color,
    fromTime: fromPoint.time,
    fromValue: fromPoint.value,
    toTime: toPoint.time,
    toValue: toPoint.value,
  });
  if (drawnTraceSegments.has(segmentKey)) {
    return;
  }

  drawnTraceSegments.add(segmentKey);
  const series = createTraceLineSeries(color);
  series.setData([fromPoint, toPoint]);
  state.priceChart.traceSeries.push(series);
}

function markerFromEvent(trace, event) {
  const eventKind = markerEventKind(event);
  if (!['SO', 'TP', 'EXIT'].includes(eventKind)) {
    return null;
  }

  const eventIndex = findClosestBarIndex(Number(event.ts));
  if (eventIndex < 0) {
    return null;
  }

  const eventTime = Math.floor(state.bars[eventIndex].ts / 1000);
  const eventPrice = markerEventPrice(event);
  const isSafetyEvent = eventKind === 'SO';
  const fallbackPosition = isSafetyEvent
    ? (trace.direction === 'Long' ? 'belowBar' : 'aboveBar')
    : (trace.direction === 'Long' ? 'aboveBar' : 'belowBar');

  return {
    time: eventTime,
    position: eventPrice === null ? fallbackPosition : 'atPriceMiddle',
    price: eventPrice === null ? undefined : eventPrice,
    color: isSafetyEvent ? '#ff707a' : (eventKind === 'TP' ? '#55d692' : '#efc465'),
    shape: 'circle',
    text: isSafetyEvent ? 'SO' : eventKind,
  };
}

function renderMarkerEventsTrace(trace, markersByCandle, drawnTraceSegments, eventLineState) {
  if (!Array.isArray(trace.marker_events) || !trace.marker_events.length) {
    return false;
  }

  trace.marker_events.forEach((event) => {
    const eventKind = markerEventKind(event);
    const marker = markerFromEvent(trace, event);
    if (!marker) {
      return;
    }

    upsertSingleMarkerPerCandle(markersByCandle, marker);

    const eventPoint = markerEventChartPoint(event);
    if (!eventPoint) {
      return;
    }

    if (eventLineState.previousPoint) {
      drawTraceLineSegment(
        eventLineState.previousPoint,
        eventPoint,
        markerEventSegmentColor(eventKind),
        drawnTraceSegments,
      );
    }

    // Keep continuity across cycles: SO -> TP -> next SO -> next TP -> ... -> EXIT.
    // Same-timestamp segments may not be visible, but the next segment still starts
    // from the latest real event price, not from an artificial extreme.
    eventLineState.previousPoint = eventPoint;
  });

  return true;
}

/** Vẽ overlay chu kỳ (gọi sau clearPriceChartOverlay + setData nến). */
function renderTraceOverlay() {
  if (!state.priceChart.candleSeries || !state.priceChart.chart) {
    return;
  }

  const markersByCandle = new Map();
  const drawnTraceSegments = new Set();
  const eventLineState = { previousPoint: null };

  state.cycleTraces.forEach((trace) => {
    if (renderMarkerEventsTrace(trace, markersByCandle, drawnTraceSegments, eventLineState)) {
      return;
    }

    const startIndex = findClosestBarIndex(trace.start_ts);
    const extremeIndex = findExtremeBarIndex(trace);
    const endIndex = findClosestBarIndex(trace.end_ts);
    if (startIndex < 0 || extremeIndex < 0 || endIndex < 0) {
      return;
    }

    const startTime = Math.floor(state.bars[startIndex].ts / 1000);
    const extremeTime = Math.floor(state.bars[extremeIndex].ts / 1000);
    const endTime = Math.floor(state.bars[endIndex].ts / 1000);
    const extremePrice = trace.direction === 'Long' ? Number(trace.min_price) : Number(trace.max_price);
    const exitPrice = Number(trace.exit_price);
    const entryPrice = Number(trace.entry_price);
    if (!Number.isFinite(extremePrice) || !Number.isFinite(exitPrice) || !Number.isFinite(entryPrice)) {
      return;
    }

    const adverseColor = 'rgba(255, 112, 122, 0.82)';
    const recoveryColor = trace.closed_by_tp ? 'rgba(85, 214, 146, 0.86)' : 'rgba(239, 196, 101, 0.86)';
    drawTraceLineSegment(
      { time: startTime, value: entryPrice },
      { time: extremeTime, value: extremePrice },
      adverseColor,
      drawnTraceSegments,
    );
    drawTraceLineSegment(
      { time: extremeTime, value: extremePrice },
      { time: endTime, value: exitPrice },
      recoveryColor,
      drawnTraceSegments,
    );

    const exitColor = trace.closed_by_tp ? '#55d692' : '#efc465';
    const exitText = trace.closed_by_tp ? 'TP' : 'Kết thúc';

    if (Number(trace.safety_fills) > 0) {
      upsertSingleMarkerPerCandle(markersByCandle, {
        time: extremeTime,
        position: trace.direction === 'Long' ? 'belowBar' : 'aboveBar',
        color: '#ff707a',
        shape: 'circle',
        text: 'SO',
      });
    }
    upsertSingleMarkerPerCandle(markersByCandle, {
      time: endTime,
      position: trace.direction === 'Long' ? 'aboveBar' : 'belowBar',
      color: exitColor,
      shape: 'circle',
      text: exitText,
    });
  });

  const markers = Array.from(markersByCandle.values())
    .sort((left, right) => {
      if (left.time !== right.time) {
        return left.time - right.time;
      }
      if (left.position !== right.position) {
        return left.position.localeCompare(right.position);
      }
      return left.text.localeCompare(right.text);
    });

  applyCandlestickMarkers(markers);
}


function drawPriceChart() {
  if (!ensurePriceChart()) {
    return;
  }

  const rows = state.bars;
  if (!rows.length) {
    clearPriceChartOverlay();
    state.priceChart.candleSeries.setData([]);
    qs('chartInfo').textContent = 'Chưa tải nến.';
    hideRuler();
    return;
  }

  clearPriceChartOverlay();

  const candles = [];
  let lastChartTime = -Infinity;
  rows.forEach((row) => {
    const time = Math.floor(row.ts / 1000);
    if (time <= lastChartTime) {
      return;
    }
    lastChartTime = time;
    candles.push({
      time,
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
    });
  });

  state.priceChart.candleSeries.setData(candles);
  renderTraceOverlay();
  if (state.priceChart.shouldFitContent) {
    state.priceChart.chart.timeScale().fitContent();
    state.priceChart.shouldFitContent = false;
  }

  syncCyclePriceHighlightBand();

  const firstDate = new Date(rows[0].ts);
  const lastDate = new Date(rows[rows.length - 1].ts);
  qs('chartInfo').textContent = `${rows.length.toLocaleString('vi-VN')} nến · ${firstDate.toLocaleDateString('vi-VN')} → ${lastDate.toLocaleDateString('vi-VN')}`;
}

function renderCycleTable(traces) {
  if (!traces.length) {
    qs('cycleTable').className = 'table-wrap empty-state';
    qs('cycleTable').textContent = 'Chưa có dữ liệu chu kỳ.';
    return;
  }

  qs('cycleTable').className = 'table-wrap';
  const sortSpec = state.tableSort.cycle;
  const sortedTraces = sortCycleTraces(traces, sortSpec.key, sortSpec.asc);
  const selectedNo = state.cycleRowUi.selectedCycleNumber;

  const rows = sortedTraces.map((trace) => {
    const incompleteLast = isIncompleteLastCycle(trace, traces);
    const baseTsCell = formatTsMs(trace.start_ts);
    const durationCell = incompleteLast
      ? `${formatDurationMs(cycleDurationMs(trace))} <span class="cycle-incomplete-note" title="Chu kỳ chưa chạm chốt lời">· chưa xong</span>`
      : formatDurationMs(cycleDurationMs(trace));
    const tpTsCell = incompleteLast ? '—' : formatTsMs(trace.end_ts);
    const isShortRow = String(trace.direction || '').trim() === 'Short';
    const movePctHtml = isShortRow
      ? `<span class="cycle-pct-short-up">${formatPct(trace.move_against_pct, 2)}</span>`
      : formatPct(trace.move_against_pct, 2);
    const reboundPctHtml = isShortRow
      ? `<span class="cycle-pct-short-down">${formatPct(trace.rebound_to_exit_pct, 2)}</span>`
      : formatPct(trace.rebound_to_exit_pct, 2);
    const rowSelected =
      selectedNo !== null && Number(trace.cycle_number) === Number(selectedNo);
    const trClass = rowSelected ? 'cycle-row-selected' : '';
    return `
      <tr class="${trClass}" data-cycle-number="${escapeHtml(String(trace.cycle_number))}" tabindex="0" role="button" aria-label="Xem chu kỳ ${escapeHtml(String(trace.cycle_number))} trên biểu đồ">
        <td>${trace.cycle_number}</td>
        <td>${formatPrice(trace.entry_price)}</td>
        <td>${movePctHtml}</td>
        <td>${reboundPctHtml}</td>
        <td>${trace.safety_fills}</td>
        <td>${durationCell}</td>
        <td>${baseTsCell}</td>
        <td>${tpTsCell}</td>
      </tr>
    `;
  }).join('');

  const sort = sortSpec;
  const dir = traces[0]?.direction || qs('direction').value;
  const L = uiDirectionLabels(dir);
  qs('cycleTable').innerHTML = `
    <table>
      <thead>
        <tr>
          ${renderSortableTh('cycle', 'cycle_number', 'Chu kỳ', sort)}
          ${renderSortableTh('cycle', 'entry_price', 'Giá vào', sort)}
          ${renderSortableTh('cycle', 'move_against_pct', L.adverseMove, sort)}
          ${renderSortableTh('cycle', 'rebound_to_exit_pct', L.reboundExit, sort)}
          ${renderSortableTh('cycle', 'safety_fills', 'Số lệnh thêm', sort)}
          ${renderSortableTh('cycle', 'cycle_duration_ms', 'Thời gian chu kỳ', sort)}
          ${renderSortableTh('cycle', 'start_ts', 'Thời điểm vào', sort)}
          ${renderSortableTh('cycle', 'end_ts', 'Thời điểm chốt lời', sort)}
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

const CYCLE_PRICE_HIGHLIGHT_MS = 1850;

function detachCyclePriceRangeFollow() {
  const chart = state.priceChart.chart;
  const handler = state.cycleRowUi.priceRangeHandler;
  if (chart && handler && typeof chart.timeScale().unsubscribeVisibleTimeRangeChange === 'function') {
    chart.timeScale().unsubscribeVisibleTimeRangeChange(handler);
  }
  state.cycleRowUi.priceRangeHandler = null;
}

/** Gỡ timer, band HTML, subscription — dùng khi tải lại backtest / đổi nến. */
function clearCycleRowHighlightUi() {
  if (state.cycleRowUi.priceFocusTimer !== null) {
    clearTimeout(state.cycleRowUi.priceFocusTimer);
    state.cycleRowUi.priceFocusTimer = null;
  }
  detachCyclePriceRangeFollow();
  state.cycleRowUi.highlightFromTime = null;
  state.cycleRowUi.highlightToTime = null;
  qs('chart')?.querySelector('.cycle-candle-highlight-layer')?.remove();
  state.cycleRowUi.selectedCycleNumber = null;
}

function ensurePriceChartHighlightLayer() {
  const chartHost = qs('chart');
  if (!chartHost) {
    return null;
  }
  const existing = chartHost.querySelector('.cycle-candle-highlight-layer');
  if (existing) {
    return existing.querySelector('.cycle-candle-highlight-band');
  }
  if (!chartHost.style.position) {
    chartHost.style.position = 'relative';
  }
  const layer = document.createElement('div');
  layer.className = 'cycle-candle-highlight-layer';
  layer.setAttribute('aria-hidden', 'true');
  const band = document.createElement('div');
  band.className = 'cycle-candle-highlight-band';
  layer.appendChild(band);
  chartHost.appendChild(layer);
  return band;
}

/** Căn lại vị trí vùng tô (sau zoom biểu đồ nến / resize). */
function syncCyclePriceHighlightBand() {
  const fromTime = state.cycleRowUi.highlightFromTime;
  const toTime = state.cycleRowUi.highlightToTime;
  const bandEl = qs('chart')?.querySelector('.cycle-candle-highlight-band');
  const chart = state.priceChart.chart;
  if (!bandEl || fromTime === null || toTime === null || !chart) {
    return;
  }
  const tsApi = chart.timeScale();
  const x1 = tsApi.timeToCoordinate(fromTime);
  const x2 = tsApi.timeToCoordinate(toTime);
  if (x1 === null || x2 === null) {
    bandEl.style.visibility = 'hidden';
    return;
  }
  bandEl.style.visibility = 'visible';
  const leftPx = Math.min(x1, x2);
  const widthPx = Math.max(8, Math.abs(x2 - x1));
  bandEl.style.left = `${leftPx}px`;
  bandEl.style.width = `${widthPx}px`;
}

function panCycleViewportToShowIndex(targetIndex) {
  const traces = state.cycleTraces;
  const n = traces.length;
  if (!n || targetIndex < 0 || targetIndex >= n) {
    return;
  }
  syncCycleViewportToDataset(n, state.cycleChartViewportSeriesId);
  clampCycleViewportToData(n);
  const vp = state.cycleChartViewport;
  if (!vp) {
    return;
  }
  const span = vp.right - vp.left;
  const inView = targetIndex + 1 > vp.left && targetIndex < vp.right;
  if (inView) {
    return;
  }
  if (targetIndex < vp.left) {
    vp.left = targetIndex;
    vp.right = vp.left + span;
  } else {
    vp.right = targetIndex + 1;
    vp.left = vp.right - span;
  }
  clampCycleViewportToData(n);
}

/** Pan ngang — giữ độ rộng khung nhìn hiện tại, chỉ dịch để [lo..hi] lọt vào view. */
function panPriceChartToShowTimeRange(lo, hi) {
  const chart = state.priceChart.chart;
  if (!chart || !state.bars.length) {
    return;
  }
  const ts = chart.timeScale();
  let visible;
  try {
    visible = ts.getVisibleRange();
  } catch (_err) {
    return;
  }
  if (!visible || visible.from == null || visible.to == null) {
    return;
  }
  const span = visible.to - visible.from;
  if (!(span > 0)) {
    return;
  }

  const cycleLo = Math.min(lo, hi);
  const cycleHi = Math.max(lo, hi);
  if (cycleLo >= visible.from && cycleHi <= visible.to) {
    return;
  }

  let newFrom = visible.from;
  let newTo = visible.to;
  if (cycleHi > visible.to) {
    newTo = cycleHi;
    newFrom = newTo - span;
  }
  if (cycleLo < newFrom) {
    newFrom = cycleLo;
    newTo = newFrom + span;
  }

  const dataFrom = Math.floor(state.bars[0].ts / 1000);
  const dataTo = Math.floor(state.bars[state.bars.length - 1].ts / 1000);
  if (newFrom < dataFrom) {
    newFrom = dataFrom;
    newTo = Math.min(dataTo, newFrom + span);
  }
  if (newTo > dataTo) {
    newTo = dataTo;
    newFrom = Math.max(dataFrom, newTo - span);
  }
  if (newFrom >= newTo) {
    return;
  }

  try {
    ts.setVisibleRange({ from: newFrom, to: newTo });
  } catch (_err) {
    // giữ viewport hiện tại
  }
}

/** Pan tới chu kỳ (không zoom), vẽ band tạm trên [start_ts..end_ts]. */
function focusPriceChartOnCycleRange(trace) {
  if (!state.priceChart.chart || !state.bars.length || !trace) {
    return;
  }
  const i0 = findClosestBarIndex(Number(trace.start_ts));
  const i1 = findClosestBarIndex(Number(trace.end_ts));
  if (i0 < 0 || i1 < 0) {
    return;
  }
  const lo = Math.min(i0, i1);
  const hi = Math.max(i0, i1);
  const pad = 1;
  const fromIdx = Math.max(0, lo - pad);
  const toIdx = Math.min(state.bars.length - 1, hi + pad);
  let fromTime = Math.floor(state.bars[fromIdx].ts / 1000);
  let toTime = Math.floor(state.bars[toIdx].ts / 1000);
  if (fromTime >= toTime) {
    toTime = fromTime + 60;
  }

  panPriceChartToShowTimeRange(fromTime, toTime);

  state.cycleRowUi.highlightFromTime = fromTime;
  state.cycleRowUi.highlightToTime = toTime;
  detachCyclePriceRangeFollow();
  ensurePriceChartHighlightLayer();
  syncCyclePriceHighlightBand();

  const onRange = () => {
    syncCyclePriceHighlightBand();
  };
  state.cycleRowUi.priceRangeHandler = onRange;
  state.priceChart.chart.timeScale().subscribeVisibleTimeRangeChange(state.cycleRowUi.priceRangeHandler);
}

function activateCycleTableRow(cycleNumber) {
  const traces = state.cycleTraces;
  if (!traces.length) {
    return;
  }
  const want = Number(cycleNumber);
  if (!Number.isFinite(want)) {
    return;
  }

  if (state.cycleRowUi.priceFocusTimer !== null) {
    clearTimeout(state.cycleRowUi.priceFocusTimer);
    state.cycleRowUi.priceFocusTimer = null;
  }
  detachCyclePriceRangeFollow();
  qs('chart')?.querySelector('.cycle-candle-highlight-layer')?.remove();
  state.cycleRowUi.highlightFromTime = null;
  state.cycleRowUi.highlightToTime = null;

  state.cycleRowUi.selectedCycleNumber = want;
  const traceIndex = traces.findIndex((t) => Number(t.cycle_number) === want);
  if (traceIndex < 0) {
    state.cycleRowUi.selectedCycleNumber = null;
    return;
  }
  const trace = traces[traceIndex];

  panCycleViewportToShowIndex(traceIndex);
  drawCycleChart();

  const cycleCanvas = qs('cycleChart');
  if (cycleCanvas) {
    cycleCanvas.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  focusPriceChartOnCycleRange(trace);

  const priceBox = qs('chart');
  if (priceBox) {
    priceBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  state.cycleRowUi.priceFocusTimer = setTimeout(() => {
    state.cycleRowUi.priceFocusTimer = null;
    state.cycleRowUi.selectedCycleNumber = null;
    detachCyclePriceRangeFollow();
    state.cycleRowUi.highlightFromTime = null;
    state.cycleRowUi.highlightToTime = null;
    qs('chart')?.querySelector('.cycle-candle-highlight-layer')?.remove();
    drawCycleChart();
  }, CYCLE_PRICE_HIGHLIGHT_MS);
}

function bindCycleTableRowActivate() {
  const host = qs('cycleTable');
  if (!host || host.dataset.cycleActivateBound === '1') {
    return;
  }
  host.dataset.cycleActivateBound = '1';

  host.addEventListener('click', (event) => {
    const tr = event.target.closest('tr');
    if (!tr || !host.contains(tr) || tr.parentElement?.tagName !== 'TBODY') {
      return;
    }
    const raw = tr.dataset.cycleNumber;
    if (raw === undefined || raw === '') {
      return;
    }
    activateCycleTableRow(raw);
  });

  host.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const tr = event.target.closest('tr');
    if (!tr || !host.contains(tr) || tr.parentElement?.tagName !== 'TBODY') {
      return;
    }
    const raw = tr.dataset.cycleNumber;
    if (raw === undefined || raw === '') {
      return;
    }
    event.preventDefault();
    activateCycleTableRow(raw);
  });
}

function readCanvasCssBox(canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    width: Math.max(320, Math.floor(rect.width)),
    height: Math.max(220, Math.floor(rect.height)),
  };
}

function previewPlotLayout(cssWidth, cssHeight) {
  const { padLeft, padRight, padTop, padBottom } = PREVIEW_CHART_PAD;
  const chartWidth = cssWidth - padLeft - padRight;
  const chartHeight = cssHeight - padTop - padBottom;
  const baseY = padTop + chartHeight;
  return {
    padLeft, padRight, padTop, padBottom, chartWidth, chartHeight, baseY,
  };
}

/** Giữ cửa sổ chỉ mục chu kỳ trong [0 .. N]; span tối thiểu vài chu kỳ để vẫn đọc được. */
function clampCycleViewportToData(traceCount) {
  const vp = state.cycleChartViewport;
  if (!vp || traceCount <= 0) {
    return;
  }

  let left = vp.left;
  let right = vp.right;
  let span = right - left;
  const minSpan = Math.min(MIN_CYCLE_VIEW_SPAN, traceCount);

  if (!Number.isFinite(span) || span <= 0) {
    vp.left = 0;
    vp.right = traceCount;
    return;
  }

  if (span > traceCount) {
    vp.left = 0;
    vp.right = traceCount;
    return;
  }

  if (span < minSpan) {
    const mid = (left + right) / 2;
    span = minSpan;
    left = mid - span / 2;
    right = mid + span / 2;
  }

  span = clampNumberLoose(span, minSpan, traceCount);

  if (left < 0) {
    right -= left;
    left = 0;
  }
  if (right > traceCount) {
    left -= (right - traceCount);
    right = traceCount;
  }

  left = clampNumberLoose(left, 0, traceCount - span);
  right = left + span;
  vp.left = left;
  vp.right = right;
}

function syncCycleViewportToDataset(traceCount, seriesId) {
  const vp = state.cycleChartViewport;
  if (
    vp
    && vp.seriesId === seriesId
    && vp.traceCount === traceCount
  ) {
    return;
  }
  state.cycleChartViewport = {
    left: 0,
    right: traceCount,
    seriesId,
    traceCount: traceCount,
  };
}

function zoomCycleViewportAtCanvasX(canvas, canvasLocalX, factor, traceCount) {
  const vp = state.cycleChartViewport;
  if (!vp || traceCount <= 0 || !Number.isFinite(factor) || factor <= 0) {
    return;
  }
  const css = readCanvasCssBox(canvas);
  const layout = cyclePlotLayout(css.width, css.height);
  const { padLeft, chartWidth } = layout;
  if (chartWidth <= 0) {
    return;
  }

  const r = clampNumberLoose((canvasLocalX - padLeft) / chartWidth, 0, 1);
  const span = vp.right - vp.left;
  if (!Number.isFinite(span) || span <= 0) {
    vp.left = 0;
    vp.right = traceCount;
    clampCycleViewportToData(traceCount);
    return;
  }
  const pivot = vp.left + r * span;
  const minSpan = Math.min(MIN_CYCLE_VIEW_SPAN, traceCount);
  let newSpan = span * factor;
  newSpan = clampNumberLoose(newSpan, minSpan, traceCount);

  let newLeft = pivot - r * newSpan;
  let newRight = pivot + (1 - r) * newSpan;
  vp.left = newLeft;
  vp.right = newRight;
  clampCycleViewportToData(traceCount);
}

function previewRowsSortedForChart(rowsRaw) {
  const copy = [...rowsRaw];
  copy.sort((a, b) => compareNumericSort(a.level, b.level));
  return copy;
}

function drawPreviewChart(rowsRaw) {
  const canvas = qs('previewChart');
  const legendBox = qs('previewChartLegend');
  if (!canvas) {
    return;
  }

  const directionRaw = qs('direction').value;
  const rows = previewRowsSortedForChart(rowsRaw);

  if (!rows.length) {
    showCanvasEmptyState('previewChart', 'Chưa có bảng DCA.');
    if (legendBox) {
      legendBox.style.display = 'none';
    }
    return;
  }

  syncPreviewChartLegend(directionRaw);
  if (legendBox) {
    legendBox.style.display = '';
  }

  const L = uiDirectionLabels(directionRaw);
  const isShort = String(directionRaw || '').trim() === 'Short';
  const colorSafetyMap = isShort ? '#55d692' : '#ff707a';
  const colorRecovery = isShort ? '#ff707a' : '#55d692';

  const { ctx, width, height } = prepareCanvas(canvas);
  const { padLeft, padRight, padTop, padBottom, chartWidth, chartHeight, baseY } = previewPlotLayout(width, height);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0b0e0e';
  ctx.fillRect(0, 0, width, height);

  let maxY = 1;
  for (const row of rows) {
    const dev = Number(row.cum_dev_pct ?? 0);
    const rebound = Number(row.bounce_pct ?? 0);
    maxY = Math.max(maxY, dev, rebound);
  }

  const n = rows.length;
  const slot = chartWidth / Math.max(n, 1);
  const barWidth = Math.max(2, Math.min(14, slot * 0.22));
  const gap = barWidth * 0.35;

  ctx.strokeStyle = 'rgba(163, 175, 174, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padLeft, baseY);
  ctx.lineTo(width - padRight, baseY);
  ctx.stroke();

  ctx.fillStyle = '#a3afae';
  ctx.font = '12px Inter, system-ui, sans-serif';
  ctx.fillText('0', padLeft - 10, baseY + 4);
  ctx.fillText(formatPct(maxY, 1), padLeft - 34, padTop + 10);

  ctx.save();
  ctx.fillStyle = '#a3afae';
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.translate(14, padTop + chartHeight / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(L.previewRecoveryAxis, -70, -4);
  ctx.restore();

  // The level labels below already identify the X axis.  Omitting a second
  // axis title leaves a dedicated, non-overlapping row for those labels.
  const labelStride = Math.max(1, Math.ceil(34 / Math.max(slot, 1)));

  rows.forEach((row, index) => {
    const devPct = Number(row.cum_dev_pct ?? 0);
    const bouncePct = Number(row.bounce_pct ?? 0);
    const cx = padLeft + index * slot + slot / 2;
    const xMap = cx - barWidth - gap / 2;
    const xRec = cx + gap / 2;
    const hDev = (devPct / maxY) * chartHeight;
    const hRec = (bouncePct / maxY) * chartHeight;

    ctx.fillStyle = colorSafetyMap;
    ctx.fillRect(xMap, baseY - hDev, barWidth, hDev);

    ctx.fillStyle = colorRecovery;
    ctx.fillRect(xRec, baseY - hRec, barWidth, hRec);

    if (index === 0 || index === rows.length - 1 || index % labelStride === 0) {
      const labelShort = row.level === 0 ? 'E' : String(row.level);
      ctx.fillStyle = '#a3afae';
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.fillText(labelShort, cx - (labelShort.length === 1 ? 3 : 6), height - 10);
    }
  });
}

/** Zoom / kéo chuột / hai ngón cảm ứng để nhìn hàng ngàn chu kỳ. */
function bindCycleChartNavigation() {
  const canvas = qs('cycleChart');
  if (!canvas || state.cycleChartNav.bound) {
    return;
  }
  state.cycleChartNav.bound = true;

  canvas.addEventListener(
    'wheel',
    (event) => {
      const traces = state.cycleTraces;
      if (!traces.length) {
        return;
      }
      event.preventDefault();
      const cssBox = canvas.getBoundingClientRect();
      const innerX = event.clientX - cssBox.left;
      const zoomIn = event.deltaY < 0;
      const factor = zoomIn ? (1 / CYCLE_ZOOM_STEP) : CYCLE_ZOOM_STEP;
      zoomCycleViewportAtCanvasX(canvas, innerX, factor, traces.length);
      drawCycleChart();
    },
    { passive: false },
  );

  canvas.addEventListener('mousedown', (event) => {
    if (event.button !== 0) {
      return;
    }
    const traces = state.cycleTraces;
    if (!traces.length) {
      return;
    }
    state.cycleChartNav.drag = true;
    state.cycleChartNav.startClientX = event.clientX;
    state.cycleChartNav.viewLeftStart = state.cycleChartViewport.left;
    state.cycleChartNav.viewRightStart = state.cycleChartViewport.right;
  });

  window.addEventListener('mousemove', (event) => {
    const nav = state.cycleChartNav;
    const traces = state.cycleTraces;
    if (!nav.drag || !traces.length) {
      return;
    }
    const css = readCanvasCssBox(canvas);
    const layout = cyclePlotLayout(css.width, css.height);
    const span0 = nav.viewRightStart - nav.viewLeftStart;
    const deltaPx = event.clientX - nav.startClientX;
    const deltaIndex = (-deltaPx / layout.chartWidth) * span0;
    state.cycleChartViewport.left = nav.viewLeftStart + deltaIndex;
    state.cycleChartViewport.right = nav.viewRightStart + deltaIndex;
    clampCycleViewportToData(traces.length);
    drawCycleChart();
  });

  window.addEventListener('mouseup', () => {
    state.cycleChartNav.drag = false;
  });

  canvas.addEventListener('dblclick', (event) => {
    const traces = state.cycleTraces;
    if (!traces.length) {
      return;
    }
    event.preventDefault();
    state.cycleChartViewport.left = 0;
    state.cycleChartViewport.right = traces.length;
    clampCycleViewportToData(traces.length);
    drawCycleChart();
  });

  canvas.addEventListener(
    'touchstart',
    (event) => {
      const traces = state.cycleTraces;
      if (!traces.length) {
        return;
      }
      const touches = event.touches;
      if (touches.length === 2) {
        event.preventDefault();
        const vp = state.cycleChartViewport;
        const cssBox = canvas.getBoundingClientRect();
        const t0 = touches[0];
        const t1 = touches[1];
        const dx = t1.clientX - t0.clientX;
        const dy = t1.clientY - t0.clientY;
        const dist0 = Math.max(24, Math.hypot(dx, dy));
        const midX = (t0.clientX + t1.clientX) / 2 - cssBox.left;
        const css = readCanvasCssBox(canvas);
        const layout = cyclePlotLayout(css.width, css.height);
        const ratio = clampNumberLoose((midX - layout.padLeft) / layout.chartWidth, 0, 1);
        const span0 = vp.right - vp.left;
        const pivot = vp.left + ratio * span0;
        state.cycleChartNav.pinch = { dist0, span0, pivot, ratio };
        state.cycleChartNav.touchPan = null;
        return;
      }
      if (touches.length === 1 && !state.cycleChartNav.pinch) {
        state.cycleChartNav.touchPan = {
          startClientX: touches[0].clientX,
          left0: state.cycleChartViewport.left,
          right0: state.cycleChartViewport.right,
        };
      }
    },
    { passive: false },
  );

  canvas.addEventListener(
    'touchmove',
    (event) => {
      const traces = state.cycleTraces;
      if (!traces.length) {
        return;
      }
      const touches = event.touches;
      if (touches.length === 2 && state.cycleChartNav.pinch) {
        event.preventDefault();
        const p = state.cycleChartNav.pinch;
        const t0 = touches[0];
        const t1 = touches[1];
        const dx = t1.clientX - t0.clientX;
        const dy = t1.clientY - t0.clientY;
        const dist = Math.max(24, Math.hypot(dx, dy));
        const vp = state.cycleChartViewport;
        const factor = clampNumberLoose(dist / p.dist0, 0.25, 4);
        const minSpan = Math.min(MIN_CYCLE_VIEW_SPAN, traces.length);
        let newSpan = clampNumberLoose(p.span0 / factor, minSpan, traces.length);
        let newLeft = p.pivot - p.ratio * newSpan;
        let newRight = newLeft + newSpan;
        vp.left = newLeft;
        vp.right = newRight;
        clampCycleViewportToData(traces.length);
        drawCycleChart();
        return;
      }
      if (touches.length === 1 && state.cycleChartNav.touchPan && !state.cycleChartNav.pinch) {
        event.preventDefault();
        const pan = state.cycleChartNav.touchPan;
        const css = readCanvasCssBox(canvas);
        const layout = cyclePlotLayout(css.width, css.height);
        const span0 = pan.right0 - pan.left0;
        const deltaPx = touches[0].clientX - pan.startClientX;
        const deltaIndex = (-deltaPx / layout.chartWidth) * span0;
        state.cycleChartViewport.left = pan.left0 + deltaIndex;
        state.cycleChartViewport.right = pan.right0 + deltaIndex;
        clampCycleViewportToData(traces.length);
        drawCycleChart();
      }
    },
    { passive: false },
  );

  const endTouches = () => {
    state.cycleChartNav.pinch = null;
    state.cycleChartNav.touchPan = null;
  };

  canvas.addEventListener('touchend', endTouches);
  canvas.addEventListener('touchcancel', endTouches);
}

function drawCycleChart() {
  const traces = state.cycleTraces;
  const canvas = qs('cycleChart');
  const { ctx, width, height } = prepareCanvas(canvas);
  const { padLeft, padRight, padTop, padBottom, chartWidth, chartHeight, baseY } = cyclePlotLayout(width, height);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#0b0e0e';
  ctx.fillRect(0, 0, width, height);

  const hintEl = qs('cycleChartHint');

  if (!traces.length) {
    const L = uiDirectionLabels(qs('direction').value);
    showCanvasEmptyState('cycleChart', `Bấm “Check backtest” để xem biểu đồ ${L.emptyCycleHint}.`);
    qs('cycleInfo').textContent = 'Chưa có backtest.';
    renderCycleTable([]);
    if (hintEl) {
      hintEl.textContent = '';
    }
    return;
  }

  bindCycleChartNavigation();
  syncCycleViewportToDataset(traces.length, state.cycleChartViewportSeriesId);
  clampCycleViewportToData(traces.length);

  if (hintEl) {
    hintEl.textContent =
      'Cuộn chuột / chụm 2 ngón: zoom · Kéo: xem vùng · Đúp chuột: xem hết · Bấm dòng bảng: xem trên biểu đồ nến';
  }

  const leftEdge = state.cycleChartViewport.left;
  const rightEdge = state.cycleChartViewport.right;
  const span = Math.max(rightEdge - leftEdge, 1e-9);
  const slotPx = chartWidth / span;

  let maxY = 1;
  for (let i = 0; i < traces.length; i += 1) {
    if (i + 1 <= leftEdge || i >= rightEdge) {
      continue;
    }
    const trace = traces[i];
    maxY = Math.max(
      maxY,
      Number(trace.move_against_pct || 0),
      Number(trace.rebound_to_exit_pct || 0),
    );
  }

  const barWidth = Math.max(2, Math.min(14, slotPx * 0.22));
  const gap = barWidth * 0.35;

  ctx.strokeStyle = 'rgba(163, 175, 174, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padLeft, baseY);
  ctx.lineTo(width - padRight, baseY);
  ctx.stroke();

  ctx.fillStyle = '#a3afae';
  ctx.font = '12px Inter, system-ui, sans-serif';
  ctx.fillText('0', padLeft - 10, baseY + 4);
  ctx.fillText(formatPct(maxY, 1), padLeft - 34, padTop + 10);

  // Cycle numbers are the X-axis labels; do not spend the same bottom row on
  // a redundant title, especially when the viewport contains many cycles.
  const labelStride = Math.max(1, Math.ceil(40 / Math.max(slotPx, 1)));

  const L = uiDirectionLabels(traces[0]?.direction || qs('direction').value);
  const isShort = String(traces[0]?.direction || '').trim() === 'Short';
  const colorMove = isShort ? '#55d692' : '#ff707a';
  const colorRebound = isShort ? '#ff707a' : '#55d692';

  ctx.fillStyle = colorMove;
  ctx.fillRect(padLeft, 10, 10, 10);
  ctx.fillStyle = '#a3afae';
  ctx.fillText(L.chartAdverse, padLeft + 14, 19);
  ctx.fillStyle = colorRebound;
  ctx.fillRect(padLeft + 118, 10, 10, 10);
  ctx.fillStyle = '#a3afae';
  ctx.fillText(L.chartRebound, padLeft + 132, 19);

  for (let i = 0; i < traces.length; i += 1) {
    const trace = traces[i];
    const centreX = padLeft + (i + 0.5 - leftEdge) / span * chartWidth;
    if (centreX < padLeft - slotPx || centreX > padLeft + chartWidth + slotPx) {
      continue;
    }

    const movePct = Number(trace.move_against_pct || 0);
    const reboundPct = Number(trace.rebound_to_exit_pct || 0);
    const xMove = centreX - barWidth - gap / 2;
    const xRebound = centreX + gap / 2;
    const hMove = (movePct / maxY) * chartHeight;
    const hRebound = (reboundPct / maxY) * chartHeight;

    ctx.fillStyle = colorMove;
    ctx.fillRect(xMove, baseY - hMove, barWidth, hMove);

    ctx.fillStyle = colorRebound;
    ctx.fillRect(xRebound, baseY - hRebound, barWidth, hRebound);

    const sel = state.cycleRowUi.selectedCycleNumber;
    if (
      sel !== null
      && Number(trace.cycle_number) === Number(sel)
    ) {
      const boxLeft = xMove - 3;
      const boxRight = xRebound + barWidth + 3;
      const boxTop = padTop - 4;
      const boxBottom = baseY + 4;
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 196, 101, 0.95)';
      ctx.lineWidth = 2;
      ctx.strokeRect(boxLeft, boxTop, boxRight - boxLeft, boxBottom - boxTop);
      ctx.restore();
    }

    const overlapsWindow = !(i + 1 <= leftEdge || i >= rightEdge);
    if (overlapsWindow && (i === 0 || i === traces.length - 1 || i % labelStride === 0)) {
      ctx.fillStyle = '#a3afae';
      ctx.font = '11px Inter, system-ui, sans-serif';
      const labelText = String(trace.cycle_number);
      ctx.fillText(labelText, centreX - labelText.length * 3.2, height - 10);
    }
  }

  const shownFrom = traces[Math.max(0, Math.floor(leftEdge))]?.cycle_number ?? '—';
  const shownTo = traces[Math.min(traces.length - 1, Math.ceil(rightEdge) - 1)]?.cycle_number ?? '—';
  qs('cycleInfo').textContent =
    `${traces.length} chu kỳ · cửa sổ ${shownFrom}–${shownTo} · ${L.cycleInfoDual}`;
  renderCycleTable(traces);
}

function renderSelectedInstrumentMeta() {
  const selectedSymbol = normalizeSymbolInput();
  const instrument = state.filtered.find((item) => item.instId === selectedSymbol)
    || state.instruments.find((item) => item.instId === selectedSymbol);

  if (!instrument) {
    qs('selectedInstrumentMeta').textContent = 'Chưa có dữ liệu cặp giao dịch.';
    return;
  }

  const parts = [
    instrument.instId,
    instrument.quoteCcy ? `Định giá ${instrument.quoteCcy}` : null,
    instrument.ctVal ? `Quy mô hợp đồng ${instrument.ctVal}` : null,
    instrument.ctType ? `Loại hợp đồng ${translateContractType(instrument.ctType)}` : null,
    instrument.lever ? `Đòn bẩy tối đa ${instrument.lever}x` : null,
  ].filter(Boolean);
  qs('selectedInstrumentMeta').textContent = parts.join(' · ');
}

function translateContractType(value) {
  const text = String(value || '').toLowerCase();
  if (text === 'linear') {
    return 'tuyến tính';
  }
  if (text === 'inverse') {
    return 'nghịch đảo';
  }
  return value || '—';
}

function applyInstrumentFilter() {
  state.filtered = state.instruments.filter((item) => {
    if (item.quoteCcy !== 'USDT') return false;
    return item.instId.endsWith('-USDT-SWAP');
  });

  const previousSymbol = normalizeSymbolInput();
  qs('symbolOptions').innerHTML = state.filtered.map((item) => `
    <option value="${escapeHtml(item.instId)}"></option>
  `).join('');

  if (state.filtered.some((item) => item.instId === previousSymbol)) {
    qs('symbol').value = previousSymbol;
  } else if (state.filtered.length) {
    qs('symbol').value = state.filtered[0].instId;
  }

  renderSelectedInstrumentMeta();
}

function applyFallbackInstrumentDefaults() {
  state.instruments = [
    { instId: 'BTC-USDT-SWAP', quoteCcy: 'USDT' },
    { instId: 'ETH-USDT-SWAP', quoteCcy: 'USDT' },
    { instId: 'SOL-USDT-SWAP', quoteCcy: 'USDT' },
  ];
  applyInstrumentFilter();
  qs('selectedInstrumentMeta').textContent = 'Dùng danh sách mặc định vì chưa tải được danh sách cặp.';
}

function setInputValue(inputId, value) {
  if (value === undefined || value === null) {
    return;
  }
  const input = qs(inputId);
  if (!input) {
    return;
  }
  input.value = value;
}

function collectFormStateForStorage() {
  return {
    v: 1,
    symbol: String(qs('symbol')?.value ?? '').trim(),
    timeframe: String(qs('timeframe')?.value ?? ''),
    days: String(qs('days')?.value ?? ''),
    direction: String(qs('direction')?.value ?? 'Long'),
    priceStepPct: String(qs('priceStepPct')?.value ?? ''),
    tpPct: String(qs('tpPct')?.value ?? ''),
    maxSafetyOrders: String(qs('maxSafetyOrders')?.value ?? ''),
    amountMult: String(qs('amountMult')?.value ?? ''),
    stepMult: String(qs('stepMult')?.value ?? ''),
    so1Ratio: String(qs('so1Ratio')?.value ?? ''),
    baseOrderAmount: String(qs('baseOrderAmount')?.value ?? ''),
  };
}

function parseStoredFormState(raw) {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  try {
    const data = JSON.parse(raw);
    if (!data || data.v !== 1 || typeof data !== 'object') {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function saveFormStateToStorage() {
  try {
    localStorage.setItem(FORM_STORAGE_KEY, JSON.stringify(collectFormStateForStorage()));
  } catch {
    /* quota đầy hoặc chế độ riêng tư */
  }
}

function scheduleSaveFormState() {
  if (formSaveTimer !== null) {
    clearTimeout(formSaveTimer);
  }
  formSaveTimer = setTimeout(() => {
    formSaveTimer = null;
    saveFormStateToStorage();
  }, FORM_STORAGE_DEBOUNCE_MS);
}

function timeframeOptionExists(value) {
  const tf = qs('timeframe');
  if (!tf || !value) {
    return false;
  }
  return [...tf.options].some((opt) => opt.value === value);
}

function applyPreferredDefaultSymbol() {
  const preferredSymbols = ['BTC-USDT-SWAP', 'ETH-USDT-SWAP', 'SOL-USDT-SWAP'];
  let preferredInstrument = null;
  for (const preferredSymbol of preferredSymbols) {
    preferredInstrument = state.filtered.find((item) => item.instId === preferredSymbol);
    if (preferredInstrument) {
      break;
    }
  }
  if (preferredInstrument) {
    qs('symbol').value = preferredInstrument.instId;
    renderSelectedInstrumentMeta();
  }
}

/** Ghi đè form bằng bản lưu gần nhất; nếu không có thì chọn symbol mặc định ưu tiên. */
function restoreFormFromLocalStorage() {
  const stored = parseStoredFormState(localStorage.getItem(FORM_STORAGE_KEY));
  if (!stored) {
    applyPreferredDefaultSymbol();
    return;
  }

  if (stored.timeframe && timeframeOptionExists(stored.timeframe)) {
    qs('timeframe').value = stored.timeframe;
  }
  if (stored.days !== undefined && stored.days !== null && stored.days !== '') {
    setInputValue('days', stored.days);
  }
  if (stored.direction === 'Long' || stored.direction === 'Short') {
    qs('direction').value = stored.direction;
    syncDirectionRadios();
  }

  if (stored.priceStepPct !== undefined && stored.priceStepPct !== '') {
    setInputValue('priceStepPct', stored.priceStepPct);
  }
  if (stored.tpPct !== undefined && stored.tpPct !== '') {
    setInputValue('tpPct', stored.tpPct);
  }
  if (stored.maxSafetyOrders !== undefined && stored.maxSafetyOrders !== '') {
    setInputValue('maxSafetyOrders', stored.maxSafetyOrders);
  }
  if (stored.amountMult !== undefined && stored.amountMult !== '') {
    setInputValue('amountMult', stored.amountMult);
  }
  if (stored.stepMult !== undefined && stored.stepMult !== '') {
    setInputValue('stepMult', stored.stepMult);
  }
  if (stored.so1Ratio !== undefined && stored.so1Ratio !== '') {
    setInputValue('so1Ratio', stored.so1Ratio);
  }
  if (stored.baseOrderAmount !== undefined && stored.baseOrderAmount !== '') {
    setInputValue('baseOrderAmount', stored.baseOrderAmount);
  }
  const sym = String(stored.symbol || '').trim().toUpperCase();
  if (sym && state.filtered.some((item) => item.instId === sym)) {
    qs('symbol').value = sym;
  } else {
    applyPreferredDefaultSymbol();
  }
  renderSelectedInstrumentMeta();
  clampDaysInputForCurrentTimeframe();
}

function syncDirectionRadios() {
  const direction = qs('direction').value;
  document.querySelectorAll('input[name="directionChoice"]').forEach((radio) => {
    radio.checked = radio.value === direction;
  });
  updateDirectionUiLabels(direction);
}

function applyCatalogDefaults(defaults) {
  qs('direction').value = defaults.direction || 'Long';
  syncDirectionRadios();
  setInputValue('timeframe', defaults.timeframe);
  setInputValue('days', defaults.days);
  clampDaysInputForCurrentTimeframe();
  setInputValue('priceStepPct', defaults.price_step_pct);
  setInputValue('tpPct', defaults.tp_pct);
  setInputValue('maxSafetyOrders', defaults.max_safety_orders);
  setInputValue('amountMult', defaults.amount_mult);
  setInputValue('stepMult', defaults.step_mult);
  setInputValue('so1Ratio', defaults.so1_ratio);
  setInputValue('baseOrderAmount', defaults.base_order_amount);
}

function applyFallbackCatalogDefaults() {
  const fallbackTimeframes = Object.keys(FALLBACK_MAX_HISTORY_DAYS_BY_TF);
  qs('timeframe').innerHTML = fallbackTimeframes.map((timeframe) => `
    <option value="${escapeHtml(timeframe)}">${escapeHtml(timeframe)}</option>
  `).join('');

  applyCatalogDefaults({
    direction: 'Long',
    timeframe: '1h',
    days: 7,
    price_step_pct: 0.75,
    tp_pct: 0.4,
    max_safety_orders: 26,
    amount_mult: 1.05,
    step_mult: 0.98,
    so1_ratio: 1,
    base_order_amount: 1,
  });
}

async function loadCatalog() {
  const catalog = {
    timeframes: Object.keys(FALLBACK_MAX_HISTORY_DAYS_BY_TF),
    defaults: {
      direction: 'Long', timeframe: '1h', days: 7, price_step_pct: 0.75,
      tp_pct: 0.4, max_safety_orders: 26, amount_mult: 1.05, step_mult: 0.98,
      so1_ratio: 1, base_order_amount: 1,
    },
    limits: { max_remote_bars: 20_000, max_history_days_by_timeframe: FALLBACK_MAX_HISTORY_DAYS_BY_TF },
  };
  state.catalog = catalog;

  qs('timeframe').innerHTML = catalog.timeframes.map((timeframe) => `
    <option value="${escapeHtml(timeframe)}">${escapeHtml(timeframe)}</option>
  `).join('');

  applyCatalogDefaults(catalog.defaults);
  setStatus(`Sẵn sàng · tối đa ${catalog.limits.max_remote_bars} nến mỗi lần tải`);
}

async function loadInstruments() {
  const payload = await fetchOkxPublicJson('/api/v5/public/instruments', { instType: 'SWAP' });
  state.instruments = window.OkxDcaEngine.listSwapInstruments(payload, { state: 'live' });
  applyInstrumentFilter();
}

const DEFAULT_MAX_WINDOW_BARS = 20_000;

function capHistoryDays(days, timeframe) {
  const cap = maxHistoryDaysForTimeframe(timeframe);
  return days > cap ? { days: cap, warnings: [`Số ngày đã giới hạn theo timeframe (${timeframe}): ${days} → ${cap}.`] } : { days, warnings: [] };
}

function sliceBarsByDays(bars, days) {
  if (!bars?.length) throw new Error('OKX không trả về nến.');
  const startTs = bars[bars.length - 1].ts - Math.trunc(Number(days) * 86_400_000);
  return bars.filter((bar) => bar.ts >= startTs);
}

async function fetchOkxHistoryBars(symbol, timeframe, totalBars) {
  const bar = OKX_BAR_BY_TIMEFRAME[normalizeOkxTimeframe(timeframe)];
  const dedup = new Map();
  let after = null;
  let previousOldest = null;
  while (dedup.size < totalBars) {
    const params = { instId: String(symbol).trim().toUpperCase(), bar, limit: String(OKX_HISTORY_PAGE_LIMIT) };
    if (after !== null) params.after = String(after);
    const payload = await fetchOkxPublicJson('/api/v5/market/history-candles', params, { fresh: true });
    const page = window.OkxDcaEngine.parseOkxCandleRows(payload.data);
    if (!page.length) break;
    page.forEach((row) => dedup.set(row.ts, row));
    const oldestTs = Number(page[0].ts);
    if (previousOldest !== null && oldestTs >= previousOldest) break;
    previousOldest = oldestTs;
    after = oldestTs - 1;
    if (page.length < OKX_HISTORY_PAGE_LIMIT) break;
  }
  return [...dedup.keys()].sort((a, b) => a - b).slice(-totalBars).map((ts) => dedup.get(ts));
}

async function loadMarketBars(symbol, timeframe, days) {
  const normalized = normalizeOkxTimeframe(timeframe);
  const capped = capHistoryDays(Number(days), normalized);
  const warnings = capped.warnings.slice();
  const barsNeeded = requiredBarsForDays(capped.days, normalized);
  if (barsNeeded > DEFAULT_MAX_WINDOW_BARS) throw new Error('Khoảng thời gian yêu cầu quá lớn.');
  const fetched = await fetchOkxHistoryBars(symbol, normalized, barsNeeded);
  const bars = sliceBarsByDays(fetched, capped.days);
  if (bars.length < 2) throw new Error('Không đủ nến để tính toán.');
  if (bars.length < barsNeeded - 1) warnings.push(`OKX chỉ trả về ${bars.length}/${barsNeeded} nến cho khoảng đã chọn.`);
  if (bars[bars.length - 1]?.confirm === false) warnings.push('Nến cuối đang hình thành và có thể thay đổi; kết quả chưa được xác nhận cho nến này.');
  return { bars, days_effective: capped.days, warnings };
}

async function loadCandles() {
  const loadKey = requestKey();
  const symbol = qs('symbol').value;
  const timeframe = qs('timeframe').value;
  const days = readPositiveNumber('days', 'Số ngày lịch sử');

  if (!symbol || !timeframe) {
    throw new Error('Vui lòng chọn cặp giao dịch và khung thời gian.');
  }

  setStatus(`Đang lấy dữ liệu từ OKX… ${symbol} ${timeframe}`);

  const data = await loadMarketBars(symbol, timeframe, days);
  if (requestKey() !== loadKey) throw new Error('Thông số đã thay đổi. Bấm lại để chạy với thông số mới.');

  if (typeof data.days_effective === 'number') {
    qs('days').value = String(data.days_effective);
    clampDaysInputForCurrentTimeframe();
    saveFormStateToStorage();
  }

  state.bars = data.bars || [];
  state.lastCandleWarnings = data.warnings || [];
  state.priceChart.shouldFitContent = true;

  clearCycleRowHighlightUi();
  state.cycleTraces = [];
  state.cycleChartViewportSeriesId += 1;
  state.cycleChartViewport = null;
  drawPriceChart();
  drawCycleChart();

  const warnings = warningsFromMarketPayload(data);
  const warningText = warnings.length ? ` · ${warnings.join(' | ')}` : '';
  setStatus(`${symbol} ${timeframe} · ${state.bars.length} nến${warningText}`);
}

async function runPreview(payload = currentPayload()) {
  payload.entry_price = latestLoadedPrice();
  const engine = window.OkxDcaEngine;
  const stateRows = engine.buildDcaLevelsOkx(
    payload.entry_price, payload.price_step_pct, payload.step_mult,
    payload.max_safety_orders, payload.tp_pct, payload.amount_mult,
    payload.base_order_amount, payload.base_order_amount * payload.so1_ratio,
    payload.direction,
  );
  state.previewRows = stateRows;
  renderPreviewTable(state.previewRows);
  drawPriceChart();
  setStatus(`Đã xem trước ${state.previewRows.length} mức DCA.`);
}

async function runBacktest() {
  try {
    clearPriorBacktestOutputs();

    setBusy(true, 'Đang chuẩn bị kiểm tra...');
    for (const input of document.querySelectorAll('#dcaPage input[type=number]')) {
      if (!input.value || !input.reportValidity()) throw new Error('Hãy kiểm tra thông số trong biểu mẫu.');
    }
    const runKey = requestKey();

    await loadCandles();

    if (requestKey() !== runKey) {
      throw new Error('Thông số đã thay đổi trong lúc tải nến. Bấm lại để chạy với bộ thông số mới.');
    }

    const payload = currentPayload();
    await runPreview(payload);
    setStatus(`Đang kiểm tra lịch sử ${payload.symbol} ${payload.timeframe}...`);
    const engine = window.OkxDcaEngine;
    const template = engine.buildTemplate(payload);
    const data = {
      ...engine.backtestWithTrace(state.bars, template, payload.commission_rate, payload.slippage_rate, true),
      bars_loaded: state.bars.length,
      warnings: state.lastCandleWarnings || [],
    };
    state.cycleTraces = data.cycle_traces;

    renderMetricGrid(data.result);
    drawPriceChart();
    drawCycleChart();

    const warnings = warningsFromMarketPayload(data);
    const warningText = warnings.length ? ` · ${warnings.join(' | ')}` : '';
    setStatus(`${payload.symbol} ${payload.timeframe} · ${data.bars_loaded} nến · kiểm tra xong${warningText}`);
  } catch (error) {
    setStatus(error.message || String(error));
  } finally {
    setBusy(false);
  }
}

function bindEvents() {
  qs('timeframe').addEventListener('change', () => {
    clampDaysInputForCurrentTimeframe();
    scheduleSaveFormState();
  });
  qs('days').addEventListener('change', () => {
    clampDaysInputForCurrentTimeframe();
    scheduleSaveFormState();
  });

  qs('symbol').addEventListener('input', () => {
    renderSelectedInstrumentMeta();
    scheduleSaveFormState();
  });
  qs('symbol').addEventListener('change', () => {
    renderSelectedInstrumentMeta();
    scheduleSaveFormState();
  });
  qs('symbol').addEventListener('blur', renderSelectedInstrumentMeta);
  qs('backtestBtn').addEventListener('click', runBacktest);
  bindRulerEvents();

  document.querySelectorAll('input[name="directionChoice"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      qs('direction').value = radio.value;
      syncDirectionRadios();
      // Existing rows/traces are tied to the previous direction.  Clear the
      // complete derived result so a Long preview is never relabelled as Short
      // (or left over on the price/cycle charts) before a fresh run.
      clearPriorBacktestOutputs();
      scheduleSaveFormState();
    });
  });

  const controlPanel = document.querySelector('.control-panel');
  if (controlPanel) {
    controlPanel.addEventListener('input', () => {
      invalidateBacktestOutputs();
      scheduleSaveFormState();
    });
    controlPanel.addEventListener('change', () => {
      invalidateBacktestOutputs();
      scheduleSaveFormState();
    });
  }
  window.addEventListener('beforeunload', saveFormStateToStorage);

  window.addEventListener('resize', () => {
    resizePriceChart();
    drawPriceChart();
    drawCycleChart();
    drawPreviewChart(state.previewRows);
  });

  bindTableSortHandlers();
  bindCycleTableRowActivate();
}

async function bootstrap() {
  try {
    const bootWarnings = [];
    renderEmptyMetrics();
    renderPreviewTable([]);
    drawPriceChart();
    drawCycleChart();

    try {
      await loadCatalog();
    } catch (error) {
      applyFallbackCatalogDefaults();
      bootWarnings.push(error.message || String(error));
    }

    try {
      await loadInstruments();
      gridCatalogStatus = 'live';
    } catch (error) {
      gridCatalogStatus = 'unavailable';
      applyFallbackInstrumentDefaults();
      bootWarnings.push(error.message || String(error));
    }

    initializeGridSymbol();

    try {
      restoreFormFromLocalStorage();
    } catch (error) {
      bootWarnings.push(`Không khôi phục form đã lưu: ${error.message || String(error)}`);
    }
    bindEvents();
    saveFormStateToStorage();

    if (bootWarnings.length) {
      setStatus(`App sẵn sàng một phần. ${bootWarnings.join(' | ')}`);
      return;
    }
    setStatus('Chọn cặp giao dịch rồi bấm Kiểm tra lịch sử.');
  } catch (error) {
    setStatus(error.message || String(error));
  }
}

function currentToolPageId() {
  const hash = window.location.hash.replace(/^#/, '').trim();
  return ['dca', 'grid-margin', 'volatility'].includes(hash) ? hash : 'dca';
}

function showToolPage(pageId) {
  qs('status').textContent = toolStatuses[pageId];
  document.querySelectorAll('[data-tool-page]').forEach((section) => {
    section.hidden = section.dataset.toolPage !== pageId;
  });
  document.querySelectorAll('[data-page-link]').forEach((link) => {
    const active = link.dataset.pageLink === pageId;
    link.classList.toggle('active', active);
    if (active) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });
  if (pageId === 'dca' && state.priceChart.chart) {
    resizePriceChart();
    drawCycleChart();
    drawPreviewChart(state.previewRows);
  }
  const title = qs('appTitle');
  const subtitle = qs('appSubtitle');
  if (!title || !subtitle) return;
  if (pageId === 'grid-margin') {
    title.textContent = 'Biên lưới';
    subtitle.textContent = 'Đề xuất biên lợi nhuận từ dữ liệu 7, 30 và 90 ngày gần nhất.';
  } else if (pageId === 'volatility') {
    title.textContent = 'Quét biến động';
    subtitle.textContent = 'Tìm USDT-SWAP đổi giá và đảo chiều mạnh theo cửa sổ tính bằng giây.';
  } else {
    title.textContent = 'Kiểm tra DCA';
    subtitle.textContent = 'Chọn cặp OKX, nhập thông số DCA rồi kiểm tra lại trên dữ liệu lịch sử.';
  }
}

let gridCatalogStatus = 'loading';
let gridAnalysisBusy = false;

function gridSymbolIsListed(symbol) {
  return gridCatalogStatus === 'live' && state.filtered.some((item) => item.instId === symbol);
}

function rememberGridSymbol(symbol) {
  try {
    localStorage.setItem(GRID_SYMBOL_STORAGE_KEY, symbol);
  } catch {
    // Selection still works when the browser blocks local storage.
  }
}

function gridSymbolCanRun(symbol) {
  if (gridCatalogStatus === 'unavailable') return /^[^\s/]+-USDT-SWAP$/u.test(symbol);
  return gridSymbolIsListed(symbol);
}

function updateGridSymbolControl() {
  const symbol = qs('gridSymbol').value.trim().toUpperCase();
  qs('gridMarginBtn').disabled = gridAnalysisBusy || !gridSymbolCanRun(symbol);
  let message = '';
  if (gridCatalogStatus === 'loading') message = 'Đang tải danh sách cặp từ OKX…';
  else if (gridCatalogStatus === 'unavailable') message = 'Chưa tải được danh sách OKX. Bạn có thể nhập mã USDT-SWAP để phân tích.';
  else if (symbol) message = gridSymbolIsListed(symbol) ? `Cặp đã chọn: ${symbol}.` : 'Hãy chọn một mã USDT-SWAP trong danh sách.';
  qs('gridSymbolMeta').textContent = message;
}

function initializeGridSymbol() {
  const input = qs('gridSymbol');
  if (gridCatalogStatus === 'live' && gridInputRevision === 0 && !input.value) {
    let saved;
    try {
      saved = localStorage.getItem(GRID_SYMBOL_STORAGE_KEY);
    } catch {
      // Use the default if preferences cannot be read.
    }
    if (gridSymbolIsListed(saved)) input.value = saved;
    else if (gridSymbolIsListed('BTC-USDT-SWAP')) input.value = 'BTC-USDT-SWAP';
  } else if (gridInputRevision && gridSymbolIsListed(input.value.trim().toUpperCase())) {
    rememberGridSymbol(input.value.trim().toUpperCase());
  }
  updateGridSymbolControl();
}

function resetGridMarginResult(message) {
  const result = qs('gridMarginResult');
  if (!result) return;
  result.classList.add('empty-state');
  result.textContent = message;
}

let gridInputRevision = 0;

async function runGridMargin() {
  const input = qs('gridSymbol');
  const symbol = input.value.trim().toUpperCase();
  input.value = symbol;
  if (!symbol) throw new Error('Hãy chọn cặp giao dịch.');
  if (!gridSymbolCanRun(symbol)) throw new Error('Hãy chọn hợp đồng USDT-SWAP từ danh sách.');
  if (!window.GridMarginUi) throw new Error('Không thể mở phần kết quả. Hãy tải lại trang.');

  const revision = gridInputRevision;
  gridAnalysisBusy = true;
  updateGridSymbolControl();
  resetGridMarginResult('Đang lấy dữ liệu thị trường...');
  setStatus('Đang tải nến và so sánh ba kỳ…', 'grid-margin');
  try {
    const loaded = await loadMarketBars(symbol, '1h', 90);
    if (revision !== gridInputRevision) return;
    const engine = window.OkxDcaEngine;
    engine.validateGridMarginMarketBars(loaded.bars);
    const payload = {
      symbol, timeframe: '1h', periods: engine.compareGridMarginPeriods(loaded.bars),
      bars_loaded: loaded.bars.length, warnings: loaded.warnings,
    };
    const result = qs('gridMarginResult');
    result.classList.remove('empty-state');
    window.GridMarginUi.mount(result, payload);
    if (gridCatalogStatus === 'unavailable') rememberGridSymbol(symbol);
    const note = loaded.warnings.length ? ' ' + loaded.warnings.join(' ') : '';
    setStatus(`Đã phân tích biên lưới cho ${symbol}.${note}`, 'grid-margin');
  } catch (error) {
    if (revision === gridInputRevision) throw error;
  } finally {
    gridAnalysisBusy = false;
    updateGridSymbolControl();
  }
}

function bindGridMarginEvents() {
  window.addEventListener('hashchange', () => {
    const pageId = currentToolPageId();
    showToolPage(pageId);
  });
  qs('gridMarginBtn')?.addEventListener('click', () => {
    runGridMargin().catch((error) => {
      const message = error.message || 'Không thể phân tích biên lưới.';
      resetGridMarginResult(message);
      setStatus(message, 'grid-margin');
    });
  });
  qs('gridSymbol')?.addEventListener('input', (event) => {
    gridInputRevision += 1;
    const symbol = event.target.value.trim().toUpperCase();
    if (gridSymbolIsListed(symbol)) rememberGridSymbol(symbol);
    updateGridSymbolControl();
    resetGridMarginResult('Chọn cặp giao dịch rồi bấm Phân tích biên lưới.');
    setStatus('Chọn cặp giao dịch rồi bấm Phân tích biên lưới.', 'grid-margin');
  });
}

showToolPage(currentToolPageId());
bindGridMarginEvents();
updateGridSymbolControl();
bootstrap();
