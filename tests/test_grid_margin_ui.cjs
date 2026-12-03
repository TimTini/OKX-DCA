const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildViewModel, renderHtml, mount, drawEquityCurve } = require('../grid-margin-ui.js');

const payload = {
  symbol: 'BTC-USDT-SWAP',
  timeframe: '1h',
  periods: [
    { period_days: 7, status: 'ok', margin_pct: 0.4, total_return_pct: 2.1, completed_cycles: 21, completed_cycles_per_day: 3, max_drawdown_pct: 1.5, first_half_return_pct: 0.8, second_half_return_pct: 1.3, stable: true, equity_curve: [{ ts: 1, return_pct: 0 }, { ts: 2, return_pct: 2.1 }] },
    { period_days: 30, status: 'ok', margin_pct: 0.6, total_return_pct: 4.8, completed_cycles: 60, completed_cycles_per_day: 2, max_drawdown_pct: 2.2, first_half_return_pct: 2.0, second_half_return_pct: 2.8, stable: true, equity_curve: [{ ts: 1, return_pct: 0 }, { ts: 2, return_pct: 4.8 }] },
    { period_days: 90, status: 'no_stable_margin', margin_pct: null, total_return_pct: null, completed_cycles: 0, completed_cycles_per_day: null, max_drawdown_pct: null, first_half_return_pct: null, second_half_return_pct: null, stable: false, reason: 'Chưa đủ cơ sở để đề xuất.', equity_curve: [] },
  ],
};

const diagnosticPayload = {
  ...payload,
  periods: payload.periods.map((period) => period.period_days === 30
    ? {
      ...period,
      status: 'no_stable_margin',
      stable: false,
      reason: 'Các mức đã thử không cho kết quả dương ở cả hai giai đoạn.',
      diagnostics: [
        {
          margin_pct: 0.3,
          first: { completed_cycles: 2, grid_return_pct: 0.4, position_return_pct: -0.6, total_return_pct: -0.2 },
          second: { completed_cycles: 1, grid_return_pct: 0.1, position_return_pct: -0.3, total_return_pct: -0.2 },
        },
        {
          margin_pct: 1,
          first: { completed_cycles: 5, grid_return_pct: 0.8, position_return_pct: -1.2, total_return_pct: -0.4 },
          second: { completed_cycles: 4, grid_return_pct: 0.7, position_return_pct: -0.9, total_return_pct: -0.2 },
        },
        {
          margin_pct: 2,
          first: { completed_cycles: null, grid_return_pct: null, position_return_pct: null, total_return_pct: null },
          second: { completed_cycles: 3, grid_return_pct: 0.2, position_return_pct: 0.1, total_return_pct: 0.3 },
        },
      ],
    }
    : period),
};

test('builds three plain-language cards and defaults to 30 days', () => {
  const model = buildViewModel(payload);
  assert.equal(model.cards.length, 3);
  assert.equal(model.selectedPeriodDays, 30);
  assert.match(model.reason, /0,60%/);
  assert.match(model.reason, /30 ngày/);
});

test('rendered copy hides internal metrics', () => {
  const html = renderHtml(buildViewModel(payload));
  assert.match(html, /Gần đây/);
  assert.match(html, /Trung hạn/);
  assert.match(html, /Dài hạn/);
  assert.match(html, /Mặc định/);
  assert.doesNotMatch(html, /grid_profit|OOS|Pareto|commission|fee/i);
  assert.doesNotMatch(html, /An toàn|Tốt nhất/);
});

test('failed period exposes all diagnostics and defaults to the margin closest to 1%', () => {
  const model = buildViewModel(diagnosticPayload);
  const card = model.cards.find((item) => item.periodDays === 30);
  assert.equal(card.diagnostics.length, 3);
  assert.equal(card.selectedDiagnostic.marginPct, 1);

  const html = renderHtml(model);
  assert.match(html, /data-grid-diagnostics/);
  assert.equal((html.match(/<option /g) || []).length, 3);
  assert.match(html, /value="1" selected>1,00%/);
  assert.equal((html.match(/Lãi từ các vòng lưới/g) || []).length, 2);
  assert.equal((html.match(/Lãi\/lỗ vị thế còn giữ/g) || []).length, 2);
  assert.ok((html.match(/Tổng kết quả/g) || []).length >= 2);
  assert.match(html, /nửa đầu và nửa sau/);
  assert.match(html, /nửa đầu và nửa sau có tổng kết quả không dương/);
});

test('diagnostics omit missing values instead of presenting fake zero metrics', () => {
  const model = buildViewModel(diagnosticPayload);
  const card = model.cards.find((item) => item.periodDays === 30);
  card.selectedDiagnostic = card.diagnostics.find((item) => item.marginPct === 2);
  const html = renderHtml(model);
  assert.match(html, /Chưa có đủ số liệu chi tiết cho giai đoạn này\./);
  assert.doesNotMatch(html, /Nửa đầu[\s\S]*Chu kỳ hoàn tất[\s\S]*0/);
});

test('rationale remains tied to the default 30-day recommendation', () => {
  const model = buildViewModel(payload);

  const selectedSevenHtml = renderHtml({ ...model, selectedPeriodDays: 7 });
  assert.match(selectedSevenHtml, /data-grid-reason>Trong 30 ngày gần nhất/);
  assert.match(selectedSevenHtml, /Trên OKX, nhập 0,60% vào mục Lợi nhuận trên mỗi lưới\./);
  assert.match(selectedSevenHtml, /Kết quả thực tế có thể thấp hơn mô phỏng\./);
});

test('OKX guidance depends on the 30-day result, not the selected card', () => {
  const model = buildViewModel(payload);
  const selectedSevenHtml = renderHtml({ ...model, selectedPeriodDays: 7 });
  const selectedNinetyHtml = renderHtml({ ...model, selectedPeriodDays: 90 });
  assert.match(selectedSevenHtml, /data-grid-okx(?! hidden)/);
  assert.match(selectedNinetyHtml, /data-grid-okx(?! hidden)/);
  assert.match(selectedSevenHtml, /Trên OKX, nhập 0,60% vào mục Lợi nhuận trên mỗi lưới\./);
  assert.match(selectedNinetyHtml, /Trên OKX, nhập 0,60% vào mục Lợi nhuận trên mỗi lưới\./);

  const noThirtyDay = buildViewModel({
    ...payload,
    periods: payload.periods.map((period) => period.period_days === 30
      ? { ...period, status: 'no_stable_margin', stable: false, reason: 'Không đủ dữ liệu.' }
      : period),
  });
  const selectedSevenWithNoThirtyHtml = renderHtml({ ...noThirtyDay, selectedPeriodDays: 7 });
  assert.match(selectedSevenWithNoThirtyHtml, /data-grid-okx hidden/);
});

test('no_stable rationale keeps its period and escapes supplied detail', () => {
  const model = buildViewModel({
    ...payload,
    periods: [
      { period_days: 7, status: 'no_stable_margin', stable: false, reason: '<script>alert("x")</script>' },
      { period_days: 30, status: 'no_stable_margin', stable: false, reason: 'Thiếu dữ liệu.' },
      { period_days: 90, status: 'no_stable_margin', stable: false, reason: 'Không ổn định.' },
    ],
  });
  assert.match(model.cards[0].rationaleText, /7 ngày gần nhất/);
  assert.doesNotMatch(model.cards[0].rationaleText, /30 ngày/);
  const html = renderHtml({ ...model, selectedPeriodDays: 7 });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(html, /data-grid-okx hidden/);
});

test('preserves insufficient-data reason and uses exact stable status', () => {
  const model = buildViewModel({
    ...payload,
    periods: payload.periods.map((period) => period.period_days === 7
      ? { ...period, status: 'insufficient_data', stable: false, reason: 'Chưa đủ dữ liệu để phân tích khoảng thời gian này.' }
      : period),
  });
  const html = renderHtml(model);

  assert.match(html, /Chưa đủ dữ liệu để phân tích khoảng thời gian này\./);
  assert.match(html, /Kết quả dương ở cả 2 giai đoạn/);
});

test('mount keeps 30-day rationale and guidance while selection changes', () => {
  class FakeNode {
    constructor() {
      this.hidden = false;
      this.dataset = {};
      this.style = {};
      this.classList = { toggle() {} };
      this.handlers = {};
      this.attributes = {};
    }

    addEventListener(type, handler) {
      this.handlers[type] = handler;
    }

    click() {
      this.handlers.click?.();
    }

    setAttribute(name, value) {
      this.attributes[name] = value;
    }
  }

  class FakeElement {
    constructor() {
      this.buttons = [7, 30, 90].map((periodDays) => {
        const button = new FakeNode();
        button.dataset.gridPeriod = String(periodDays);
        return button;
      });
      this.reason = new FakeNode();
      this.okx = new FakeNode();
      this.panel = new FakeNode();
      this.panel.hidden = true;
      this.canvas = new FakeNode();
      this.toggle = new FakeNode();
      this.context = {
        calls: [],
        setTransform: (...args) => this.context.calls.push(['setTransform', ...args]),
        clearRect: (...args) => this.context.calls.push(['clearRect', ...args]),
        fillRect: (...args) => this.context.calls.push(['fillRect', ...args]),
        fillText: (...args) => this.context.calls.push(['fillText', ...args]),
        beginPath: () => this.context.calls.push(['beginPath']),
        moveTo: (...args) => this.context.calls.push(['moveTo', ...args]),
        lineTo: (...args) => this.context.calls.push(['lineTo', ...args]),
        stroke: () => this.context.calls.push(['stroke']),
      };
      this.canvas.getContext = () => this.context;
    }

    set innerHTML(value) {
      this.html = value;
      this.okx.hidden = value.includes('data-grid-okx hidden');
    }

    querySelectorAll(selector) {
      return selector === '[data-grid-period]' ? this.buttons : [];
    }

    querySelector(selector) {
      return {
        '[data-grid-reason]': this.reason,
        '[data-grid-okx]': this.okx,
        '[data-grid-panel]': this.panel,
        '[data-grid-canvas]': this.canvas,
        '[data-grid-toggle]': this.toggle,
      }[selector] || null;
    }
  }

  const element = new FakeElement();
  mount(element, payload);
  assert.equal(element.okx.hidden, false);
  element.buttons[0].click();
  assert.match(element.reason.textContent, /30 ngày gần nhất/);
  assert.equal(element.okx.hidden, false);
  element.buttons[2].click();
  assert.match(element.reason.textContent, /30 ngày gần nhất/);
  assert.equal(element.okx.hidden, false);
});

test('period selection redraws the selected curve when the chart panel is open', () => {
  class ChartNode {
    constructor() {
      this.hidden = true;
      this.dataset = {};
      this.style = {};
      this.handlers = {};
      this.attributes = {};
      this.classList = { toggle() {} };
      this.clientWidth = 640;
      this.clientHeight = 240;
      this.width = 640;
      this.height = 240;
    }

    addEventListener(type, handler) { this.handlers[type] = handler; }
    click() { this.handlers.click?.(); }
    setAttribute(name, value) { this.attributes[name] = value; }
    getContext() {
      return {
        setTransform() {}, clearRect() {}, fillRect() {}, fillText() {},
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      };
    }
  }

  class ChartElement {
    constructor() {
      this.buttons = [7, 30, 90].map((days) => {
        const button = new ChartNode();
        button.dataset.gridPeriod = String(days);
        return button;
      });
      this.reason = new ChartNode();
      this.okx = new ChartNode();
      this.panel = new ChartNode();
      this.panel.hidden = true;
      this.canvas = new ChartNode();
      this.toggle = new ChartNode();
    }

    set innerHTML(value) { this.html = value; }
    querySelectorAll(selector) { return selector === '[data-grid-period]' ? this.buttons : []; }
    querySelector(selector) {
      return {
        '[data-grid-reason]': this.reason,
        '[data-grid-okx]': this.okx,
        '[data-grid-panel]': this.panel,
        '[data-grid-canvas]': this.canvas,
        '[data-grid-toggle]': this.toggle,
      }[selector] || null;
    }
  }

  const element = new ChartElement();
  const model = mount(element, payload);
  assert.equal(model.selectedPeriodDays, 30);
  element.toggle.click();
  assert.equal(element.panel.hidden, false);
  assert.equal(element.toggle.attributes['aria-expanded'], 'true');
  element.buttons[0].click();
  assert.equal(model.selectedPeriodDays, 7);
  element.toggle.click();
  assert.equal(element.panel.hidden, true);
  assert.equal(element.toggle.attributes['aria-expanded'], 'false');
});

test('equity chart ignores malformed points and renders a short valid curve', () => {
  const calls = [];
  const canvas = {
    width: 320,
    height: 120,
    clientWidth: 320,
    clientHeight: 120,
    style: {},
    getContext: () => ({
      setTransform() {}, clearRect() {}, fillRect() {}, fillText() {},
      beginPath() { calls.push('beginPath'); }, moveTo() {}, lineTo() {}, stroke() { calls.push('stroke'); },
    }),
  };
  drawEquityCurve(canvas, [{ ts: 1, return_pct: 0 }, { ts: 'bad', return_pct: 2 }, { ts: 2, return_pct: 1 }]);
  assert.deepEqual(calls, ['beginPath', 'stroke', 'beginPath', 'stroke']);
  assert.equal(canvas.style.width, undefined);
  assert.equal(canvas.style.height, undefined);
});

test('grid-page copy omits forbidden range and grid-count concepts and clears stale results', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const gridSection = indexHtml.match(/<section id="gridMarginPage"[\s\S]*?<\/section>\s*<section id="volatilityPage"/)?.[0] || '';
  const gridBootstrapCopy = indexHtml.match(/if \(pageId === 'grid-margin'\)[\s\S]*?} else if \(pageId === 'volatility'\)/)?.[0] || '';
  const gridRouteCopy = appJs.match(/if \(pageId === 'grid-margin'\)[\s\S]*?} else if \(pageId === 'volatility'\)/)?.[0] || '';

  assert.doesNotMatch(gridSection, /\brange\b|số lưới/i);
  assert.doesNotMatch(gridBootstrapCopy, /\brange\b|số lưới/i);
  assert.doesNotMatch(gridRouteCopy, /\brange\b|số lưới/i);
  assert.match(appJs, /resetGridMarginResult\('Đang lấy dữ liệu thị trường\.\.\.'\)/);
  assert.match(appJs, /resetGridMarginResult\(message\)/);
});

test('responsive CSS rules stack the form and evidence cards on mobile', () => {
  const stylesheet = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(
    stylesheet,
    /@media \(max-width: 780px\)[\s\S]*\.grid-margin-layout[^}]*grid-template-columns:\s*minmax\(0,1fr\);/,
  );
  assert.match(
    stylesheet,
    /\.grid-result-cards(?:\s*,[^\{]*)?\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(175px,100%\),1fr\)\);/,
  );
});

test('chart panel has exact visible title and downside warning copy', () => {
  const html = renderHtml(buildViewModel(payload));
  const warning = html.match(/<p class="grid-result-warning">([^<]*)<\/p>/)?.[1];

  assert.match(html, /<h3>Kết quả mô phỏng theo thời gian<\/h3>/);
  assert.equal(warning, 'Kết quả thực tế có thể thấp hơn mô phỏng.');
});
