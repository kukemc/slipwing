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

test('runActPipeline posts coordinate clicks through the warm Win32 worker without capturing a frame', async () => {
  const calls = [];
  const posted = [];
  const ad = async args => {
    calls.push(args[0]);
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: false, bounds: { x: 10, y: 10, width: 800, height: 600 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    postClick: async opts => { posted.push(opts); return { ok: true, target_hwnd: '77', client_x: opts.x, client_y: opts.y }; },
    media: async () => ({ action: 'status', active: { app: 'QQMusic.exe', status: 'Playing', title: 'Song Playing' }, sessions: [] }),
  };
  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQMusic' },
    steps: [
      { action: 'click', x: 75, y: 286 },
      { action: 'click', x: 320.4, y: 207.6, button: 'left', count: 1 },
      { action: 'verify', media: { status: 'Playing' } },
    ],
  });
  assert.equal(res.steps[0].via, 'win32_post');
  assert.equal(res.steps[1].via, 'win32_post');
  assert.deepEqual(posted.map(p => [p.hwnd, p.x, p.y]), [['w-77', 75, 286], ['w-77', 320, 208]]);
  assert.ok(!calls.includes('screenshot'), 'fast path must not capture a frame');
  assert.ok(!calls.includes('mouse-click'), 'fast path must not spawn agent-desktop mouse-click');
});

test('runActPipeline falls back to agent-desktop mouse-click --post when worker.postClick throws', async () => {
  const trace = [];
  const png = makePng(40, 40, [10, 10, 10]);
  const ad = async args => {
    trace.push(args.join(' '));
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 40, height: 40 } }];
    }
    if (args[0] === 'screenshot') return { data: png.toString('base64'), width: 40, height: 40, scale_factor: 1 };
    if (args[0] === 'mouse-click') return { ok: true };
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    postClick: async () => { throw new Error('worker post_click failed'); },
  };
  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQMusic' },
    steps: [{ action: 'click', x: 12, y: 18 }],
  });
  assert.equal(res.steps[0].via, 'post');
  assert.ok(trace.some(line => line.startsWith('mouse-click --post --frame ') && line.endsWith(' --xy 12,18')));
});

test('inspectWindow uses warm worker.captureWindow fast path without spawning agent-desktop screenshot', async () => {
  const calls = [];
  const capCalls = [];
  const ad = async args => {
    calls.push(args[0]);
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 800 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    captureWindow: async opts => {
      capCalls.push(opts);
      return {
        ok: true,
        base64: Buffer.from('fake-jpeg-bytes').toString('base64'),
        mimeType: 'image/jpeg',
        bytes: 15,
        width: 800,
        height: 533,
        windowWidth: 1200,
        windowHeight: 800,
        quality: 48,
        grid: true,
        gridStep: 100,
      };
    },
  };

  const res = await inspectWindow({ ad, worker, strategyCache: new Map() }, { target: { app: 'QQMusic' } });
  assert.equal(capCalls.length, 1);
  assert.equal(capCalls[0].maxWidth, 800);
  assert.equal(capCalls[0].quality, 48);
  assert.equal(capCalls[0].targetKb, 45);
  assert.ok(!calls.includes('screenshot'), 'fast path must not spawn agent-desktop screenshot');
  assert.equal(res.image.via, 'win32_printwindow');
  assert.equal(res.image.bytes, 15);
  assert.equal(res.image.quality, 48);
  assert.equal(res.image.gridStep, 100);
});

test('inspectWindow falls back to agent-desktop screenshot when worker.captureWindow reports blank_frame', async () => {
  const calls = [];
  const png = makePng(160, 120, [80, 90, 100]);
  const ad = async args => {
    calls.push(args[0]);
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 160, height: 120 } }];
    }
    if (args[0] === 'screenshot') return { data: png.toString('base64'), width: 160, height: 120, scale_factor: 1 };
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    captureWindow: async () => ({ ok: false, fallback: true, error: 'blank_frame' }),
  };

  const res = await inspectWindow({ ad, worker, strategyCache: new Map() }, { target: { app: 'QQMusic' }, targetKb: 25 });
  assert.ok(calls.includes('screenshot'), 'must fall back to agent-desktop screenshot on blank_frame');
  assert.ok(res.image?.data);
  assert.ok(res.image.bytes > 0);
});

test('runActPipeline uses worker.captureWindow for inspect step and finalInspect with targetKb', async () => {
  const calls = [];
  const capCalls = [];
  const ad = async args => {
    calls.push(args[0]);
    if (args[0] === 'list-windows') {
      return [{ id: 'w-77', pid: 9001, app_name: 'QQMusic.exe', title: 'Song Playing', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1000, height: 700 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    postClick: async () => ({ ok: true, target_hwnd: '77', client_x: 50, client_y: 50 }),
    captureWindow: async opts => {
      capCalls.push(opts);
      return {
        ok: true,
        base64: Buffer.from('compact-jpeg').toString('base64'),
        mimeType: 'image/jpeg',
        bytes: 12,
        width: 800,
        height: 560,
        windowWidth: 1000,
        windowHeight: 700,
        quality: 36,
        grid: true,
        gridStep: 100,
      };
    },
  };

  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQMusic' },
    targetKb: 25,
    finalInspect: true,
    steps: [
      { action: 'inspect' },
      { action: 'click', x: 50, y: 50 },
    ],
  });
  assert.equal(capCalls.length, 2);
  assert.equal(capCalls[0].targetKb, 25);
  assert.equal(capCalls[1].targetKb, 25);
  assert.ok(!calls.includes('screenshot'));
  assert.equal(res.image.via, 'win32_printwindow');
  assert.equal(res.image.bytes, 12);
});

test('desktop_inspect and desktop_act forward waitSettled and expose settled/settle_ms/frames_checked in image_meta', async () => {
  const { createDispatcher } = require('../lib/mcp-server');
  const capCalls = [];
  const ad = async args => {
    if (args[0] === 'list-windows') {
      return [{ id: 'w-88', pid: 9002, app_name: 'QQMusic.exe', title: 'Daily 30', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1000, height: 700 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    postClick: async () => ({ ok: true, target_hwnd: '88', client_x: 710, client_y: 210 }),
    captureWindow: async opts => {
      capCalls.push(opts);
      return {
        ok: true,
        base64: Buffer.from('settled-jpeg').toString('base64'),
        mimeType: 'image/jpeg',
        bytes: 12,
        width: 800,
        height: 560,
        windowWidth: 1000,
        windowHeight: 700,
        quality: 48,
        grid: true,
        gridStep: 100,
        ...(opts.waitSettled ? { settled: true, settle_ms: 520, frames_checked: 4 } : {}),
      };
    },
    close: async () => {},
  };

  const dispatcher = createDispatcher({ ad, worker, strategyCache: new Map() });
  try {
    const rDefault = await dispatcher.handle({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'desktop_inspect', arguments: { app: 'QQMusic' } },
    });
    assert.equal(rDefault.result.isError, false);
    assert.equal(capCalls[0].waitSettled, false);
    assert.equal(rDefault.result.structuredContent.data.image_meta.settled, undefined);

    const rAct = await dispatcher.handle({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: {
        name: 'desktop_act',
        arguments: {
          app: 'QQMusic',
          steps: [{ action: 'click', x: 710, y: 210 }],
          final_inspect: true,
          wait_settled: true,
          settle_timeout_ms: 2000,
        },
      },
    });
    assert.equal(rAct.result.isError, false);
    assert.equal(capCalls[1].waitSettled, true);
    assert.equal(capCalls[1].settleTimeoutMs, 2000);
    const meta = rAct.result.structuredContent.data.image_meta;
    assert.equal(meta.settled, true);
    assert.equal(meta.settle_ms, 520);
    assert.equal(meta.frames_checked, 4);
  } finally {
    await dispatcher.close();
  }
});

test('inspectWindow attaches msaa_controls on self-drawn windows without calling UIA', async () => {
  const msaaCalls = [];
  const ad = async args => {
    if (args[0] === 'list-windows') {
      return [{ id: 'w-91', pid: 9100, app_name: 'QQMusic.exe', title: 'QQ音乐', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1000, height: 700 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    captureWindow: async () => ({
      ok: true,
      base64: Buffer.from('jpeg').toString('base64'),
      mimeType: 'image/jpeg',
      bytes: 4,
      width: 800,
      height: 560,
      windowWidth: 1000,
      windowHeight: 700,
      quality: 48,
      grid: true,
      gridStep: 100,
    }),
    msaaTree: async opts => {
      msaaCalls.push(opts);
      return {
        ok: true,
        count: 2,
        elapsed_ms: 11,
        truncated: false,
        controls: [
          { name: '我喜欢', role: 'button', x: 100, y: 620, width: 28, height: 28, cx: 114, cy: 634 },
          { name: '列表循环', role: 'button', x: 520, y: 620, width: 24, height: 24, cx: 532, cy: 632 },
        ],
      };
    },
  };

  const res = await inspectWindow({ ad, worker, strategyCache: new Map() }, { target: { app: 'QQMusic' } });
  assert.equal(msaaCalls.length, 1);
  assert.equal(msaaCalls[0].hwnd, 'w-91');
  assert.equal(res.msaa_controls.length, 2);
  assert.deepEqual(res.msaa_controls[0], {
    name: '我喜欢',
    role: 'button',
    cx: 114,
    cy: 634,
    bounds: { x: 100, y: 620, width: 28, height: 28 },
  });
  assert.equal(res.msaa_meta.elapsed_ms, 11);
});

test('runActPipeline clicks by name via MSAA + win32_post on self-drawn windows', async () => {
  const posted = [];
  const msaaCalls = [];
  const ad = async args => {
    if (args[0] === 'list-windows') {
      return [{ id: 'w-92', pid: 9200, app_name: 'QQMusic.exe', title: 'QQ音乐', visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1000, height: 700 } }];
    }
    throw new Error('Unexpected ad call: ' + args.join(' '));
  };
  const worker = {
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    msaaTree: async opts => {
      msaaCalls.push(opts);
      return {
        ok: true,
        count: 2,
        elapsed_ms: 9,
        truncated: false,
        controls: [
          { name: '我喜欢的音乐', role: 'button', x: 40, y: 200, width: 90, height: 24, cx: 85, cy: 212 },
          { name: '我喜欢', role: 'button', x: 100, y: 620, width: 28, height: 28, cx: 114, cy: 634 },
        ],
      };
    },
    postClick: async opts => {
      posted.push(opts);
      return { ok: true, target_hwnd: '92', client_x: opts.x, client_y: opts.y };
    },
  };

  const res = await runActPipeline({ ad, worker, strategyCache: new Map() }, {
    target: { app: 'QQMusic' },
    steps: [{ action: 'click', name: '我喜欢' }],
  });
  assert.equal(msaaCalls.length, 1);
  assert.equal(msaaCalls[0].query, '我喜欢');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].x, 114);
  assert.equal(posted[0].y, 634);
  assert.equal(res.steps[0].via, 'msaa_post');
  assert.equal(res.steps[0].matched, '我喜欢');
  assert.deepEqual(res.steps[0].coords, { x: 114, y: 634 });
});
