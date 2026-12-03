/**
 * Trang demo: vẽ biểu đồ từ dữ liệu test (cùng shape với cycle_traces API).
 */

const DEMO_CYCLES = [
  { cycle_number: 1, move_against_pct: 1.2, rebound_to_exit_pct: 0.65, safety_fills: 1, pnl: 8.2, closed_by_tp: true },
  { cycle_number: 2, move_against_pct: 2.8, rebound_to_exit_pct: 1.1, safety_fills: 3, pnl: -4.1, closed_by_tp: true },
  { cycle_number: 3, move_against_pct: 0.9, rebound_to_exit_pct: 0.45, safety_fills: 0, pnl: 11.5, closed_by_tp: true },
  { cycle_number: 4, move_against_pct: 3.4, rebound_to_exit_pct: 1.35, safety_fills: 4, pnl: 6.0, closed_by_tp: true },
  { cycle_number: 5, move_against_pct: 1.6, rebound_to_exit_pct: 0.72, safety_fills: 2, pnl: -12.0, closed_by_tp: true },
  { cycle_number: 6, move_against_pct: 4.1, rebound_to_exit_pct: 1.6, safety_fills: 5, pnl: 3.4, closed_by_tp: true },
  { cycle_number: 7, move_against_pct: 2.0, rebound_to_exit_pct: 0.88, safety_fills: 2, pnl: 15.8, closed_by_tp: true },
  { cycle_number: 8, move_against_pct: 1.1, rebound_to_exit_pct: 0.5, safety_fills: 1, pnl: -2.2, closed_by_tp: true },
  { cycle_number: 9, move_against_pct: 5.2, rebound_to_exit_pct: 2.0, safety_fills: 6, pnl: -18.5, closed_by_tp: false },
  { cycle_number: 10, move_against_pct: 2.3, rebound_to_exit_pct: 1.0, safety_fills: 3, pnl: 9.1, closed_by_tp: true },
  { cycle_number: 11, move_against_pct: 1.4, rebound_to_exit_pct: 0.62, safety_fills: 1, pnl: 4.6, closed_by_tp: true },
  { cycle_number: 12, move_against_pct: 3.0, rebound_to_exit_pct: 1.2, safety_fills: 4, pnl: 1.2, closed_by_tp: true },
  { cycle_number: 13, move_against_pct: 0.7, rebound_to_exit_pct: 0.38, safety_fills: 0, pnl: 7.9, closed_by_tp: true },
  { cycle_number: 14, move_against_pct: 2.6, rebound_to_exit_pct: 1.05, safety_fills: 3, pnl: -6.3, closed_by_tp: true },
];

const COLORS = {
  green: '#eecc82',
  red: '#ec927b',
  blue: '#dfc9ae',
  amber: '#e9a369',
  muted: '#bfab97',
  bg: '#1c1713',
  grid: 'rgba(191, 171, 151, 0.16)',
};

function formatPct(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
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

function clearBg(ctx, width, height) {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
}

function drawLegend(ctx, x, y, items) {
  ctx.font = '12px Inter, system-ui, sans-serif';
  let offsetX = 0;
  items.forEach((item) => {
    ctx.fillStyle = item.color;
    ctx.fillRect(x + offsetX, y, 10, 10);
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(item.label, x + offsetX + 14, y + 9);
    offsetX += ctx.measureText(item.label).width + 36;
  });
}

/** Giống drawCycleChart trong app.js */
function drawBidirectional(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padLeft = 46;
  const padRight = 22;
  const padTop = 36;
  const padBottom = 34;
  const zeroY = Math.round(height / 2);
  const chartWidth = width - padLeft - padRight;
  const chartHeight = height - padTop - padBottom;

  const visibleTraces = traces.slice(-80);
  const maxMove = Math.max(
    1,
    ...visibleTraces.map((t) => Number(t.move_against_pct || 0)),
    ...visibleTraces.map((t) => Number(t.rebound_to_exit_pct || 0)),
  );
  const barSlot = chartWidth / Math.max(visibleTraces.length, 1);
  const barWidth = Math.max(3, Math.min(18, barSlot * 0.56));
  const halfHeight = chartHeight / 2 - 12;

  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padLeft, zeroY);
  ctx.lineTo(width - padRight, zeroY);
  ctx.stroke();

  ctx.fillStyle = COLORS.muted;
  ctx.font = '12px Inter, system-ui, sans-serif';
  ctx.fillText(`+${formatPct(maxMove, 0)}`, 6, padTop + 2);
  ctx.fillText(`-${formatPct(maxMove, 0)}`, 8, height - padBottom + 3);

  visibleTraces.forEach((trace, index) => {
    const x = padLeft + index * barSlot + barSlot / 2;
    const reboundHeight = (Number(trace.rebound_to_exit_pct || 0) / maxMove) * halfHeight;
    const moveHeight = (Number(trace.move_against_pct || 0) / maxMove) * halfHeight;

    ctx.fillStyle = COLORS.green;
    ctx.fillRect(x - barWidth / 2, zeroY - reboundHeight, barWidth, reboundHeight);

    ctx.fillStyle = COLORS.red;
    ctx.fillRect(x - barWidth / 2, zeroY, barWidth, moveHeight);

    if (index === 0 || index === visibleTraces.length - 1 || trace.cycle_number % 5 === 0) {
      ctx.fillStyle = COLORS.muted;
      ctx.fillText(String(trace.cycle_number), x - 5, height - 12);
    }
  });

  drawLegend(ctx, padLeft, 10, [
    { color: COLORS.green, label: 'Hồi về TP %' },
    { color: COLORS.red, label: 'Giảm ngược hướng %' },
  ]);
}

function drawGrouped(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padL = 48;
  const padR = 18;
  const padT = 40;
  const padB = 38;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const maxY = Math.max(1, ...traces.map((t) => Math.max(t.move_against_pct, t.rebound_to_exit_pct)));
  const slot = chartW / traces.length;
  const barW = Math.max(2, Math.min(14, slot * 0.22));
  const gap = barW * 0.35;

  traces.forEach((t, index) => {
    const cx = padL + index * slot + slot / 2;
    const x1 = cx - barW - gap / 2;
    const x2 = cx + gap / 2;

    const h1 = (t.move_against_pct / maxY) * chartH;
    const h2 = (t.rebound_to_exit_pct / maxY) * chartH;
    const baseY = padT + chartH;

    ctx.fillStyle = COLORS.red;
    ctx.fillRect(x1, baseY - h1, barW, h1);

    ctx.fillStyle = COLORS.green;
    ctx.fillRect(x2, baseY - h2, barW, h2);

    if (index % 3 === 0 || index === traces.length - 1) {
      ctx.fillStyle = COLORS.muted;
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.fillText(String(t.cycle_number), cx - 5, height - 10);
    }
  });

  ctx.strokeStyle = COLORS.grid;
  ctx.beginPath();
  ctx.moveTo(padL, padT + chartH);
  ctx.lineTo(width - padR, padT + chartH);
  ctx.stroke();

  ctx.fillStyle = COLORS.muted;
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.fillText(`0`, padL - 8, padT + chartH + 4);
  ctx.fillText(formatPct(maxY, 1), padL - 28, padT + 8);

  drawLegend(ctx, padL, 10, [
    { color: COLORS.red, label: '% giảm ngược hướng' },
    { color: COLORS.green, label: '% hồi về TP' },
  ]);
}

function drawStackedPct(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padL = 48;
  const padR = 18;
  const padT = 40;
  const padB = 38;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const slot = chartW / traces.length;
  const barW = Math.max(4, Math.min(22, slot * 0.65));

  traces.forEach((t, index) => {
    const cx = padL + index * slot + slot / 2;
    const x = cx - barW / 2;
    const sum = t.move_against_pct + t.rebound_to_exit_pct;
    const rRatio = sum > 0 ? t.move_against_pct / sum : 0.5;
    const gRatio = sum > 0 ? t.rebound_to_exit_pct / sum : 0.5;

    const hR = chartH * rRatio;
    const hG = chartH * gRatio;

    ctx.fillStyle = COLORS.red;
    ctx.fillRect(x, padT, barW, hR);

    ctx.fillStyle = COLORS.green;
    ctx.fillRect(x, padT + hR, barW, hG);

    if (index % 3 === 0 || index === traces.length - 1) {
      ctx.fillStyle = COLORS.muted;
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.fillText(String(t.cycle_number), cx - 5, height - 10);
    }
  });

  drawLegend(ctx, padL, 10, [
    { color: COLORS.red, label: 'Tỷ lệ % giảm trong (giảm+hồi)' },
    { color: COLORS.green, label: 'Tỷ lệ % hồi trong (giảm+hồi)' },
  ]);
}

function drawCombo(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padL = 52;
  const padR = 52;
  const padT = 40;
  const padB = 38;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  let run = 0;
  const cumulative = traces.map((t) => {
    run += t.pnl;
    return run;
  });

  const maxPnL = Math.max(...traces.map((t) => t.pnl));
  const minPnL = Math.min(...traces.map((t) => t.pnl));
  const posRange = Math.max(maxPnL, 0);
  const negRange = Math.max(-minPnL, 0);
  const barSpan = posRange + negRange || 1;

  const maxCum = Math.max(...cumulative);
  const minCum = Math.min(...cumulative);
  const cumSpan = Math.max(maxCum - minCum, 1);

  const slot = chartW / traces.length;
  const barW = Math.max(3, Math.min(16, slot * 0.45));
  const zeroBarY = padT + chartH * (negRange / barSpan);

  traces.forEach((t, index) => {
    const cx = padL + index * slot + slot / 2;
    const h = (Math.abs(t.pnl) / barSpan) * chartH;
    if (t.pnl >= 0) {
      ctx.fillStyle = 'rgba(238, 204, 130, 0.55)';
      ctx.fillRect(cx - barW / 2, zeroBarY - h, barW, h);
    } else {
      ctx.fillStyle = 'rgba(236, 146, 123, 0.55)';
      ctx.fillRect(cx - barW / 2, zeroBarY, barW, h);
    }
  });

  ctx.strokeStyle = COLORS.grid;
  ctx.beginPath();
  ctx.moveTo(padL, zeroBarY);
  ctx.lineTo(width - padR, zeroBarY);
  ctx.stroke();

  ctx.strokeStyle = COLORS.blue;
  ctx.lineWidth = 2;
  ctx.beginPath();
  traces.forEach((_, index) => {
    const cx = padL + index * slot + slot / 2;
    const cum = cumulative[index];
    const ny = padT + chartH - ((cum - minCum) / cumSpan) * chartH;
    if (index === 0) {
      ctx.moveTo(cx, ny);
    } else {
      ctx.lineTo(cx, ny);
    }
  });
  ctx.stroke();

  ctx.fillStyle = COLORS.muted;
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.fillText('Lãi/lỗ chu kỳ (cột)', padL, 22);
  ctx.fillStyle = COLORS.blue;
  ctx.fillText('Lãi/lỗ tích lũy (đường)', padL + 150, 22);

  traces.forEach((t, index) => {
    if (index % 3 !== 0 && index !== traces.length - 1) return;
    const cx = padL + index * slot + slot / 2;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(String(t.cycle_number), cx - 5, height - 10);
  });
}

function drawScatter(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padL = 52;
  const padR = 22;
  const padT = 40;
  const padB = 36;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const maxSf = Math.max(1, ...traces.map((t) => t.safety_fills));
  const maxP = Math.max(...traces.map((t) => t.pnl));
  const minP = Math.min(...traces.map((t) => t.pnl));
  const pSpan = Math.max(maxP - minP, 1);

  traces.forEach((t) => {
    const x = padL + (t.safety_fills / maxSf) * chartW;
    const y = padT + chartH - ((t.pnl - minP) / pSpan) * chartH;
    const r = t.closed_by_tp ? 6 : 5;

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = t.pnl >= 0 ? 'rgba(238, 204, 130, 0.75)' : 'rgba(236, 146, 123, 0.75)';
    ctx.fill();

    ctx.strokeStyle = COLORS.amber;
    ctx.lineWidth = t.closed_by_tp ? 0 : 2;
    if (!t.closed_by_tp) {
      ctx.stroke();
    }
  });

  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.strokeRect(padL, padT, chartW, chartH);

  ctx.fillStyle = COLORS.muted;
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.fillText('Số SO khớp →', padL + chartW / 2 - 36, height - 14);
  ctx.save();
  ctx.translate(16, padT + chartH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('Lãi/lỗ chu kỳ →', -44, 0);
  ctx.restore();

  ctx.fillText(`0 SO`, padL - 4, padT + chartH + 14);
  ctx.fillText(`${maxSf} SO`, width - padR - 28, padT + chartH + 14);

  drawLegend(ctx, padL, 10, [
    { color: COLORS.green, label: 'Lãi/lỗ ≥ 0' },
    { color: COLORS.red, label: 'Lãi/lỗ < 0' },
    { color: COLORS.amber, label: 'Viền: không chốt TP' },
  ]);
}

function drawWaterfall(canvas) {
  const traces = DEMO_CYCLES;
  const { ctx, width, height } = prepareCanvas(canvas);
  clearBg(ctx, width, height);

  const padL = 44;
  const padR = 22;
  const padT = 38;
  const padB = 34;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const flows = traces.map((t) => t.pnl);
  const totalPnL = flows.reduce((a, b) => a + b, 0);

  let run = 0;
  let minVal = 0;
  let maxVal = 0;
  flows.forEach((f) => {
    const start = run;
    run += f;
    minVal = Math.min(minVal, start, run);
    maxVal = Math.max(maxVal, start, run);
  });
  minVal = Math.min(minVal, 0, totalPnL);
  maxVal = Math.max(maxVal, 0, totalPnL);
  const span = Math.max(maxVal - minVal, 1);

  const colCount = traces.length + 1;
  const slot = chartW / colCount;
  const barW = Math.max(4, Math.min(24, slot * 0.52));

  run = 0;
  traces.forEach((t, index) => {
    const f = t.pnl;
    const start = run;
    run += f;
    const low = Math.min(start, run);
    const high = Math.max(start, run);
    const x = padL + index * slot + slot / 2 - barW / 2;
    const yTop = padT + chartH - ((high - minVal) / span) * chartH;
    const yBot = padT + chartH - ((low - minVal) / span) * chartH;

    ctx.fillStyle = f >= 0 ? 'rgba(238, 204, 130, 0.65)' : 'rgba(236, 146, 123, 0.65)';
    ctx.fillRect(x, yTop, barW, Math.max(2, yBot - yTop));

    ctx.fillStyle = COLORS.muted;
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.fillText(String(t.cycle_number), x + barW / 2 - 5, height - 18);
  });

  const lowTot = Math.min(0, totalPnL);
  const highTot = Math.max(0, totalPnL);
  const ix = traces.length;
  const tx = padL + ix * slot + slot / 2 - barW / 2;
  const tyTop = padT + chartH - ((highTot - minVal) / span) * chartH;
  const tyBot = padT + chartH - ((lowTot - minVal) / span) * chartH;
  ctx.fillStyle = 'rgba(223, 201, 174, 0.55)';
  ctx.fillRect(tx, tyTop, barW, Math.max(3, tyBot - tyTop));

  ctx.fillStyle = COLORS.muted;
  ctx.font = '10px Inter, system-ui, sans-serif';
  ctx.fillText('Σ', tx + barW / 2 - 4, height - 18);

  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.fillText(`thấp ${minVal.toFixed(1)}`, padL, padT + chartH + 18);
  ctx.fillText(`cao ${maxVal.toFixed(1)}`, width - padR - 52, padT + chartH + 18);

  drawLegend(ctx, padL, 10, [
    { color: 'rgba(238, 204, 130, 0.65)', label: 'Bậc dương' },
    { color: 'rgba(236, 146, 123, 0.65)', label: 'Bậc âm' },
    { color: 'rgba(223, 201, 174, 0.55)', label: 'Tổng Σ' },
  ]);
}

function renderAll() {
  drawBidirectional(document.getElementById('chartBidirectional'));
  drawGrouped(document.getElementById('chartGrouped'));
  drawStackedPct(document.getElementById('chartStackedPct'));
  drawCombo(document.getElementById('chartCombo'));
  drawScatter(document.getElementById('chartScatter'));
  drawWaterfall(document.getElementById('chartWaterfall'));
}

window.addEventListener('resize', () => {
  renderAll();
});

renderAll();
