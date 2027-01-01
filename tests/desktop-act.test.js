'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { encode } = require('../lib/png-mark');
const { inspectWindow, runActPipeline, runMedia } = require('../lib/desktop-act');

function makePng(w, h, [r, g, b]) {
  const stride = w * 4;
  const pixels = Buffer.alloc(stride * h);
  for (let i = 0; i < w * h; i++) {
    pixels[i * 4] = r; pixels[i * 4 + 1] = g; pixels[i * 4 + 2] = b; pixels[i * 4 + 3] = 255;
  }
  return encode({ width: w, height: h, color: 6, channels: 4, stride, pixels });
}

test('inspectWindow resolves self-drawn app by process, restores silently, skips UIA, and returns gridded image', async () => {
  const calls = [];
  const png = makePng(240, 160, [40, 40, 40]);
  const ad = async args => {
    calls.push(args[0]);
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing Now', visible: true, minimized: true, bounds: { width: 240, height: 160 } }];
    }
    if (args[0] === 'screenshot') return { data: png.toString('base64'), width: 240, height: 160, scale_factor: 1 };
    if (args[0] === 'ocr') return { lines: [{ text: '猜你喜欢', bounds: { x: 20, y: 30, width: 60, height: 20 } }], matches: [] };
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    show: async () => ({ state: 'restored', foreground_kept: true }),
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
  };

  const res = await inspectWindow({ ad, worker, strategyCache: new Map() }, { target: { app: 'QQMusic' }, ocr: true, grid: true });
  assert.equal(res.window.id, 'w-77');
  assert.equal(res.strategy.kind, 'self-drawn');
  assert.equal(res.restored, true);
  assert.equal(res.mode, 'visual');
  assert.ok(!calls.includes('snapshot'), 'must skip slow UIA snapshot for self-drawn apps');
  assert.equal(res.ocr.lines[0].text, '猜你喜欢');
  assert.equal(res.image.gridStep, 100);
});

test('runActPipeline executes compound click + wait(pixelChange) + verify(pixelRegion + media) + finalInspect in one call', async () => {
  let clicked = false;
  let hidden = [];
  const beforePng = makePng(120, 120, [50, 50, 50]);
  const afterPng = makePng(120, 120, [220, 30, 30]);
  const ad = async args => {
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: true, bounds: { width: 120, height: 120 } }];
    }
    if (args[0] === 'screenshot') return { data: (clicked ? afterPng : beforePng).toString('base64'), width: 120, height: 120, scale_factor: 1 };
    if (args[0] === 'mouse-click') { clicked = true; return { ok: true }; }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    show: async () => ({ state: 'restored', foreground_kept: true }),
    hide: async ids => { hidden.push(...ids); return { windows: ids.map(h => ({ hwnd: h, state: 'minimized' })) }; },
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    media: async () => ({ action: 'status', active: { app: 'QQMusic.exe', status: 'Playing', title: 'Song Playing' }, sessions: [] }),
  };

  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQMusic' },
    reMinimize: true,
    finalInspect: true,
    steps: [
      { action: 'click', x: 60, y: 60 },
      { action: 'wait', pixelChange: true, region: { x: 10, y: 10, width: 20, height: 20 }, threshold: 0.5, timeoutMs: 1000 },
      { action: 'verify', pixelRegion: { x: 10, y: 10, width: 20, height: 20, expectRed: true, minDiffRatio: 0.5 }, media: { status: 'Playing', titleContains: 'Song' } },
    ],
  });

  assert.equal(res.steps.length, 3);
  assert.ok(res.steps.every(s => s.ok));
  assert.ok(res.image?.data);
  assert.deepEqual(hidden, ['w-77']);
});

test('runActPipeline saves and immediately restores foreground window when typing into Electron app', async () => {
  const trace = [];
  const ad = async args => {
    trace.push(args.join(' '));
    if (args[0] === 'list-windows') {
      return [{ id: 'w-88', pid: 5500, app_name: 'QQ.exe', title: 'QQ', visible: true, minimized: false, bounds: { width: 900, height: 650 } }];
    }
    if (args[0] === 'screenshot') {
      return { data: makePng(10, 10, [0, 0, 0]).toString('base64'), width: 10, height: 10, scale_factor: 1 };
    }
    return { ok: true };
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'Chrome_WidgetWin_1' }),
    getForeground: async () => { trace.push('getForeground'); return { hwnd: '99999' }; },
    setForeground: async h => { trace.push('setForeground:' + h); return { restored: true }; },
  };

  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQ' },
    steps: [{ action: 'type', x: 400, y: 580, text: 'hello from grok', submit: true }],
  });

  assert.equal(res.strategy.kind, 'electron');
  assert.equal(res.steps[0].via, 'brief_focus');
  assert.ok(trace.some(line => line.startsWith('mouse-click --post --frame ') && line.endsWith(' --xy 400,580')));
  assert.ok(trace.includes('getForeground'));
  assert.ok(trace.includes('--headed type --window-id w-88 hello from grok'));
  assert.ok(trace.includes('setForeground:99999'));
  assert.ok(trace.indexOf('setForeground:99999') > trace.indexOf('--headed type --window-id w-88 hello from grok'));
});

test('runMedia validates actions and delegates to warm worker', async () => {
  const worker = { media: async opts => ({ ...opts, active: { title: 'Test' }, sessions: [] }) };
  const res = await runMedia({ worker }, { action: 'toggle', app: 'QQMusic' });
  assert.equal(res.action, 'toggle');
  assert.equal(res.app, 'QQMusic');
  await assert.rejects(() => runMedia({ worker }, { action: 'rewind' }), /Invalid media action/);
});
