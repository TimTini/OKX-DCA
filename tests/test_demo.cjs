'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('demo plots individual and cumulative profit on the same scale', () => {
  const source = readFileSync(path.join(__dirname, '..', 'demo.js'), 'utf8');
  const chart = vm.createContext({ window: { addEventListener() {} } });
  vm.runInContext(source.replace(/renderAll\(\);\s*$/, ''), chart);
  const bars = [], points = [];
  const context = {
    setTransform() {}, fillText() {}, beginPath() {}, moveTo() {}, stroke() {},
    fillRect(x,y,width,height) {
      if (this.fillStyle.startsWith('rgba')) bars.push({y,height});
    },
    lineTo(x,y) { if (this.strokeStyle === '#78adff') points.push(y); },
  };
  chart.drawCombo({
    getBoundingClientRect: () => ({width: 390, height: 260}),
    getContext: () => context,
  });
  const profits = vm.runInContext('DEMO_CYCLES.map(row => row.pnl)', chart);
  const zero = bars[0].y + bars[0].height;
  const unit = bars[0].height / profits[0];
  let sum = 0;
  assert.equal(bars.length, profits.length);
  assert.equal(points.length, profits.length - 1);
  profits.forEach((profit,index)=>{
    sum += profit;
    const bar = bars[index];
    assert.ok(bar.y >= 40 - 1e-8 && bar.y + bar.height <= 222 + 1e-8);
    assert.ok(Math.abs(bar.y - (zero - Math.max(0, profit) * unit)) < 1e-8);
    if (index) assert.ok(Math.abs(points[index-1] - (zero - sum * unit)) < 1e-8);
  });
});
