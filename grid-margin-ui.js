(function exposeGridMarginUi(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.GridMarginUi = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function createGridMarginUi() {
  'use strict';

  const PERIOD_DAYS = [7, 30, 90];
  const PERIOD_COPY = {
    7: { title: 'Gần đây', subtitle: 'Dùng 7 ngày cuối của dữ liệu đã tải' },
    30: { title: 'Trung hạn', subtitle: 'Mặc định', badge: 'Mặc định' },
    90: { title: 'Dài hạn', subtitle: 'Kiểm tra trên giai đoạn dài hơn' },
  };
  const NO_STABLE_COPY = 'Chưa đủ cơ sở để đề xuất.';

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function numberText(value, options) {
    const number = value == null || value === '' ? NaN : Number(value);
    if (!Number.isFinite(number)) return '—';
    return new Intl.NumberFormat('vi-VN', options).format(number);
  }

  function formatPct(value) {
    const text = numberText(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return text === '—' ? text : text + '%';
  }

  function formatMetric(value) {
    return numberText(value, { maximumFractionDigits: 2 });
  }

  function diagnosticMetric(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeDiagnosticHalf(half) {
    const source = half && typeof half === 'object' ? half : {};
    return {
      completedCycles: diagnosticMetric(source.completed_cycles),
      gridReturnPct: diagnosticMetric(source.grid_return_pct),
      positionReturnPct: diagnosticMetric(source.position_return_pct),
      totalReturnPct: diagnosticMetric(source.total_return_pct),
    };
  }

  function normalizeDiagnostics(period) {
    if (!Array.isArray(period?.diagnostics)) return [];
    return period.diagnostics
      .map((diagnostic) => {
        const marginPct = diagnosticMetric(diagnostic?.margin_pct);
        if (marginPct === null) return null;
        return {
          marginPct,
          marginText: formatPct(marginPct),
          first: normalizeDiagnosticHalf(diagnostic?.first),
          second: normalizeDiagnosticHalf(diagnostic?.second),
        };
      })
      .filter(Boolean);
  }

  function closestDiagnostic(diagnostics) {
    return diagnostics.reduce((closest, diagnostic) => {
      if (!closest || Math.abs(diagnostic.marginPct - 1) < Math.abs(closest.marginPct - 1)) return diagnostic;
      return closest;
    }, null);
  }

  function diagnosticHasValues(half) {
    return Object.values(half).some((value) => value !== null);
  }

  function diagnosticHalfHtml(label, half) {
    const metrics = [
      ['Số vòng đã khớp', half.completedCycles === null ? null : formatMetric(half.completedCycles)],
      ['Lãi từ các vòng lưới', half.gridReturnPct === null ? null : formatPct(half.gridReturnPct)],
      ['Lãi/lỗ vị thế còn giữ', half.positionReturnPct === null ? null : formatPct(half.positionReturnPct)],
      ['Tổng lãi/lỗ', half.totalReturnPct === null ? null : formatPct(half.totalReturnPct)],
    ].filter(([, value]) => value !== null);
    return `<section class="grid-diagnostics-half">
      <h4>${escapeHtml(label)}</h4>
      ${diagnosticHasValues(half)
        ? `<dl class="grid-diagnostics-metrics">${metrics.map(([name, value]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`
        : '<p class="grid-diagnostics-empty">Chưa có đủ số liệu chi tiết cho giai đoạn này.</p>'}
    </section>`;
  }

  function diagnosticFailureText(diagnostic, aggregateReason) {
    const nonPositive = [];
    if (diagnostic.first.totalReturnPct !== null && diagnostic.first.totalReturnPct <= 0) nonPositive.push('nửa đầu');
    if (diagnostic.second.totalReturnPct !== null && diagnostic.second.totalReturnPct <= 0) nonPositive.push('nửa sau');
    if (nonPositive.length) {
      return `Với biên ${diagnostic.marginText}, ${nonPositive.join(' và ')} có tổng kết quả không dương nên mức này không đạt điều kiện ổn định.`;
    }
    return aggregateReason
      ? `Lý do tổng hợp từ engine: ${aggregateReason}`
      : `Biên ${diagnostic.marginText} chưa có đủ số liệu để xác định nửa thời gian không đạt.`;
  }

  function normalizeHalfReturns(period) {
    if (Array.isArray(period?.half_returns)) {
      return period.half_returns.slice(0, 2);
    }
    if (period?.half_returns && typeof period.half_returns === 'object') {
      return [period.half_returns.first_half_return_pct ?? period.half_returns.first, period.half_returns.second_half_return_pct ?? period.half_returns.second];
    }
    return [period?.first_half_return_pct, period?.second_half_return_pct];
  }

  function rationaleForCard(card) {
    const periodLabel = `${card.periodDays} ngày gần nhất`;
    if (card.status !== 'ok') {
      const detail = card.detailText && card.detailText !== NO_STABLE_COPY
        ? ` ${card.detailText}`
        : '';
      return `Chưa đủ cơ sở để đề xuất cho ${periodLabel}.${detail}`;
    }

    if (card.reasonText) return card.reasonText;

    const halfOne = card.halfReturnTexts?.[0] || '—';
    const halfTwo = card.halfReturnTexts?.[1] || '—';
    return `Trong ${periodLabel}, mức ${card.marginText} đạt tổng kết quả mô phỏng ${card.returnText}. Hai nửa thời gian lần lượt là ${halfOne} và ${halfTwo}; mức giảm lớn nhất là ${card.drawdownText}.`;
  }

  function cardFromPeriod(period, periodDays) {
    const source = period || {};
    const status = String(source.status || (source.stable === false ? 'no_stable_margin' : 'unknown'));
    const halfReturns = normalizeHalfReturns(source);
    const diagnostics = normalizeDiagnostics(source);
    const copy = PERIOD_COPY[periodDays];
    const hasSource = Boolean(period);
    const unavailable = status !== 'ok' || !hasSource;
    const statusText = status === 'ok'
      ? 'Kết quả dương ở cả 2 giai đoạn'
      : (status === 'no_stable_margin'
        ? 'Kết quả chưa ổn định'
        : (status === 'insufficient_data' ? 'Chưa đủ dữ liệu' : 'Chưa có kết quả'));
    const card = {
      periodDays,
      title: copy.title,
      subtitle: copy.subtitle,
      badge: copy.badge || '',
      status,
      isOk: status === 'ok',
      hasData: hasSource,
      marginText: formatPct(source.margin_pct),
      returnText: formatPct(source.total_return_pct),
      cyclesText: formatMetric(source.completed_cycles),
      cyclesPerDayText: formatMetric(source.completed_cycles_per_day),
      drawdownText: formatPct(source.max_drawdown_pct),
      halfReturnTexts: halfReturns.map(formatPct),
      equityCurve: Array.isArray(source.equity_curve) ? source.equity_curve.slice() : [],
      stable: status === 'ok' && source.stable !== false,
      statusText,
      reasonText: typeof source.reason === 'string' ? source.reason.trim() : '',
      detailText: unavailable
        ? (typeof source.reason === 'string' && source.reason.trim() ? source.reason : NO_STABLE_COPY)
        : '',
      diagnostics,
      selectedDiagnostic: closestDiagnostic(diagnostics),
    };
    card.rationaleText = rationaleForCard(card);
    return card;
  }

  function buildViewModel(payload) {
    const periods = Array.isArray(payload?.periods) ? payload.periods : [];
    const periodByDays = new Map();
    periods.forEach((period) => {
      const days = Number(period?.period_days);
      if (PERIOD_DAYS.includes(days) && !periodByDays.has(days)) {
        periodByDays.set(days, period);
      }
    });
    const cards = PERIOD_DAYS.map((periodDays) => cardFromPeriod(periodByDays.get(periodDays), periodDays));
    const defaultCard = cards.find((card) => card.periodDays === 30 && card.hasData)
      || cards.find((card) => card.hasData)
      || cards[1];
    const reason = defaultCard.rationaleText;
    return {
      symbol: String(payload?.symbol ?? ''),
      timeframe: String(payload?.timeframe ?? ''),
      cards,
      selectedPeriodDays: defaultCard.periodDays,
      reason,
    };
  }

  function cardHtml(card, selectedPeriodDays) {
    const selected = card.periodDays === selectedPeriodDays;
    const halfOne = card.halfReturnTexts?.[0] || '—';
    const halfTwo = card.halfReturnTexts?.[1] || '—';
    const hasSummaryMetrics = [card.marginText, card.returnText, card.cyclesPerDayText, card.drawdownText, ...card.halfReturnTexts]
      .some((value) => value && value !== '—');
    const metricsHtml = hasSummaryMetrics ? `<span class="grid-result-card-metrics">
        <span><strong>${escapeHtml(card.marginText)}</strong> biên mỗi ô</span>
        <span>Tổng kết quả: <strong>${escapeHtml(card.returnText)}</strong></span>
        <span>Nhịp hoàn tất: <strong>${escapeHtml(card.cyclesPerDayText)}</strong>/ngày</span>
        <span>Mức giảm lớn nhất: <strong>${escapeHtml(card.drawdownText)}</strong></span>
        <span>Nửa đầu / nửa sau: <strong>${escapeHtml(halfOne)} / ${escapeHtml(halfTwo)}</strong></span>
      </span>` : '';
    return `<button type="button" class="grid-result-card${selected ? ' is-selected' : ''}" data-grid-period="${escapeHtml(card.periodDays)}" aria-pressed="${selected ? 'true' : 'false'}">
      <span class="grid-result-card-heading"><span class="grid-result-card-title">${escapeHtml(card.title)}</span>${card.badge ? ` <span class="grid-result-card-badge">${escapeHtml(card.badge)}</span>` : ''}</span>
      <span class="grid-result-card-subtitle">${escapeHtml(card.subtitle)}</span>
      <span class="grid-result-card-status${card.isOk ? '' : ' is-muted'}">${escapeHtml(card.statusText)}</span>
      ${metricsHtml}
      ${card.detailText ? `<span class="grid-result-card-detail">${escapeHtml(card.detailText)}</span>` : ''}
    </button>`;
  }

  function diagnosticsHtml(card) {
    if (!card?.diagnostics?.length || !card.selectedDiagnostic) {
      return '<section class="grid-diagnostics" data-grid-diagnostics hidden></section>';
    }
    const selected = card.selectedDiagnostic;
    const options = card.diagnostics.map((diagnostic) => `<option value="${escapeHtml(diagnostic.marginPct)}"${diagnostic === selected ? ' selected' : ''}>${escapeHtml(diagnostic.marginText)}</option>`).join('');
    return `<section class="grid-diagnostics" data-grid-diagnostics aria-labelledby="grid-diagnostics-title">
      <div class="grid-diagnostics-heading">
        <div>
          <h3 id="grid-diagnostics-title">Chi tiết các mức đã thử · ${escapeHtml(card.periodDays)} ngày</h3>
          <p class="grid-diagnostics-intro">Các tỷ suất tính trên vốn đầu mỗi nửa kỳ. Vị thế còn giữ được tính theo giá đóng cuối nửa kỳ.</p>
        </div>
        <label class="grid-diagnostics-control">Biên đã chọn
          <select data-grid-diagnostic-select aria-label="Chọn biên để xem chẩn đoán">${options}</select>
        </label>
      </div>
      <div data-grid-diagnostic-content>
        <p class="grid-diagnostics-explanation" data-grid-diagnostic-explanation>${escapeHtml(diagnosticFailureText(selected, card.detailText))}</p>
        <div class="grid-diagnostics-halves" data-grid-diagnostics-halves>
          ${diagnosticHalfHtml('Nửa đầu', selected.first)}
          ${diagnosticHalfHtml('Nửa sau', selected.second)}
        </div>
      </div>
    </section>`;
  }

  function renderHtml(model) {
    const cards = Array.isArray(model?.cards) ? model.cards : [];
    const selected = Number(model?.selectedPeriodDays) || 30;
    const thirtyDayCard = cards.find((card) => card.periodDays === 30);
    const showOkx = thirtyDayCard?.status === 'ok';
    const reason = thirtyDayCard?.rationaleText || model?.reason || '';
    const okxAction = showOkx
      ? `Trên OKX, nhập ${thirtyDayCard.marginText} vào mục Lợi nhuận trên mỗi lưới.`
      : '';
    return `<section class="grid-result-ui" aria-label="Kết quả mô phỏng biên lưới">
      <div class="grid-result-cards">${cards.map((card) => cardHtml(card, selected)).join('')}</div>
      <div data-grid-diagnostics-host>${diagnosticsHtml(cards.find((card) => card.periodDays === selected))}</div>
      <section class="grid-result-reason" aria-labelledby="grid-result-reason-title">
        <h3 id="grid-result-reason-title">Kết quả kỳ 30 ngày</h3>
        <p data-grid-reason>${escapeHtml(reason)}</p>
      </section>
      <p class="grid-result-okx" data-grid-okx${showOkx ? '' : ' hidden'}>${escapeHtml(okxAction)}</p>
      <button type="button" class="grid-result-toggle" data-grid-toggle aria-expanded="false" aria-controls="grid-equity-panel">Xem diễn biến mô phỏng</button>
      <section id="grid-equity-panel" class="grid-equity-panel" data-grid-panel hidden>
        <h3>Kết quả mô phỏng theo thời gian</h3>
        <canvas data-grid-canvas width="640" height="240" aria-label="Diễn biến kết quả mô phỏng"></canvas>
      </section>
      <p class="grid-result-warning">Kết quả thực tế có thể thấp hơn mô phỏng.</p>
    </section>`;
  }

  function validCurvePoints(points) {
    return (Array.isArray(points) ? points : [])
      .map((point) => ({ ts: Number(point?.ts), returnPct: Number(point?.return_pct) }))
      .filter((point) => Number.isFinite(point.ts) && Number.isFinite(point.returnPct));
  }

  function drawEquityCurve(canvas, points) {
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const cssWidth = Number(canvas.clientWidth) || Number(canvas.width) || 640;
    const cssHeight = Number(canvas.clientHeight) || Number(canvas.height) || 240;
    const dpr = Number(globalThis.devicePixelRatio) > 0 ? Number(globalThis.devicePixelRatio) : 1;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    if (typeof context.setTransform === 'function') {
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else if (typeof context.scale === 'function') {
      context.scale(dpr, dpr);
    }
    context.clearRect(0, 0, cssWidth, cssHeight);
    context.fillStyle = '#0b0e0e';
    context.fillRect(0, 0, cssWidth, cssHeight);

    const curve = validCurvePoints(points);
    if (curve.length < 2) {
      context.fillStyle = '#a3afae';
      context.font = '14px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText('Chưa có đủ dữ liệu để vẽ diễn biến mô phỏng.', cssWidth / 2, cssHeight / 2);
      return;
    }

    const padding = { left: 28, right: 12, top: 12, bottom: 20 };
    const plotWidth = Math.max(1, cssWidth - padding.left - padding.right);
    const plotHeight = Math.max(1, cssHeight - padding.top - padding.bottom);
    const values = curve.map((point) => point.returnPct);
    const minValue = Math.min(0, ...values);
    const maxValue = Math.max(0, ...values);
    const span = maxValue - minValue || 1;
    const xFor = (index) => padding.left + (index / (curve.length - 1)) * plotWidth;
    const yFor = (value) => padding.top + ((maxValue - value) / span) * plotHeight;
    const zeroY = yFor(0);

    context.strokeStyle = '#343b3b';
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(padding.left, zeroY);
    context.lineTo(cssWidth - padding.right, zeroY);
    context.stroke();

    context.strokeStyle = curve[curve.length - 1].returnPct >= 0 ? '#55d692' : '#ff707a';
    context.lineWidth = 2;
    context.lineJoin = 'round';
    context.lineCap = 'round';
    context.beginPath();
    curve.forEach((point, index) => {
      const x = xFor(index);
      const y = yFor(point.returnPct);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();
  }

  function mount(target, payload) {
    const element = typeof target === 'string' && typeof document !== 'undefined'
      ? document.querySelector(target)
      : target;
    if (!element) return null;
    const previousResizeObserver = element.__gridMarginResizeObserver;
    if (previousResizeObserver && typeof previousResizeObserver.disconnect === 'function') {
      previousResizeObserver.disconnect();
    }
    element.__gridMarginResizeObserver = null;
    const model = buildViewModel(payload);
    element.innerHTML = renderHtml(model);
    const reasonNode = element.querySelector('[data-grid-reason]');
    if (reasonNode) reasonNode.textContent = model.reason;
    const cards = () => Array.from(element.querySelectorAll('[data-grid-period]'));
    const selectedCard = () => model.cards.find((card) => card.periodDays === model.selectedPeriodDays);
    const updateSelection = (periodDays) => {
      const days = Number(periodDays);
      if (!model.cards.some((card) => card.periodDays === days)) return;
      model.selectedPeriodDays = days;
      const current = selectedCard();
      cards().forEach((cardButton) => {
        const active = Number(cardButton.dataset.gridPeriod) === days;
        cardButton.classList.toggle('is-selected', active);
        cardButton.setAttribute('aria-pressed', String(active));
      });
      const diagnosticsHost = element.querySelector('[data-grid-diagnostics-host]');
      if (diagnosticsHost) {
        diagnosticsHost.innerHTML = diagnosticsHtml(current);
        bindDiagnosticSelector();
      }
      const panel = element.querySelector('[data-grid-panel]');
      if (panel && !panel.hidden) drawEquityCurve(element.querySelector('[data-grid-canvas]'), current?.equityCurve);
    };
    const bindDiagnosticSelector = () => {
      const selector = element.querySelector('[data-grid-diagnostic-select]');
      if (!selector) return;
      selector.addEventListener('change', () => {
        const current = selectedCard();
        const diagnostic = current?.diagnostics.find((item) => item.marginPct === Number(selector.value));
        if (!diagnostic) return;
        current.selectedDiagnostic = diagnostic;
        const diagnosticsHost = element.querySelector('[data-grid-diagnostics-host]');
        const explanation = diagnosticsHost?.querySelector('[data-grid-diagnostic-explanation]');
        const halves = diagnosticsHost?.querySelector('[data-grid-diagnostics-halves]');
        if (explanation) explanation.textContent = diagnosticFailureText(diagnostic, current.detailText);
        if (halves) halves.innerHTML = `${diagnosticHalfHtml('Nửa đầu', diagnostic.first)}${diagnosticHalfHtml('Nửa sau', diagnostic.second)}`;
      });
    };
    bindDiagnosticSelector();
    cards().forEach((button) => button.addEventListener('click', () => updateSelection(button.dataset.gridPeriod)));
    const toggle = element.querySelector('[data-grid-toggle]');
    if (toggle) {
      toggle.addEventListener('click', () => {
        const panel = element.querySelector('[data-grid-panel]');
        if (!panel) return;
        const opening = panel.hidden;
        panel.hidden = !opening;
        toggle.setAttribute('aria-expanded', String(opening));
        if (opening) drawEquityCurve(element.querySelector('[data-grid-canvas]'), selectedCard()?.equityCurve);
      });
    }
    const panel = element.querySelector('[data-grid-panel]');
    const ResizeObserverCtor = typeof globalThis.ResizeObserver === 'function'
      ? globalThis.ResizeObserver
      : null;
    if (panel && ResizeObserverCtor) {
      const resizeObserver = new ResizeObserverCtor(() => {
        if (!panel.hidden) drawEquityCurve(element.querySelector('[data-grid-canvas]'), selectedCard()?.equityCurve);
      });
      resizeObserver.observe(panel);
      element.__gridMarginResizeObserver = resizeObserver;
    }
    return model;
  }

  return { buildViewModel, renderHtml, mount, drawEquityCurve, escapeHtml };
}));
