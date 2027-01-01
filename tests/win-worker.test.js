'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { createWinWorker, hwndOf } = require('../lib/win-worker');

/** Spawns a tiny Node NDJSON echo/mock worker using the exact same protocol as lib/win-worker.ps1. */
function mockSpawn() {
  const script = [
    'const rl = require("node:readline").createInterface({ input: process.stdin });',
    'process.stdout.write(JSON.stringify({ ready: true, pid: process.pid }) + "\\n");',
    'rl.on("line", line => {',
    '  const req = JSON.parse(line);',
    '  if (req.op === "ping") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { pong: true } }) + "\\n");',
    '  if (req.op === "show") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { state: "restored", foreground_kept: true, hwnd: req.hwnd } }) + "\\n");',
    '  if (req.op === "media") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { action: req.action, active: { app: req.app || "QQMusic.exe", title: "Track 1", status: "Playing" }, sessions: [] } }) + "\\n");',
    '  if (req.op === "list_windows") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, windows: [{ id: "w-101", pid: 4321, app_name: "QQMusic.exe", title: "QQ音乐", class_name: "TXGuiFoundation", visible: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 800 } }] } }) + "\\n");',
    '  if (req.op === "fast_type") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, via: "win32_fast_type", hwnd: req.hwnd, length: req.text.length, clear: req.clear, submit: req.submit, restoreFocus: req.restoreFocus, restored_focus: true, restored_clipboard: true } }) + "\\n");',
    '  if (req.op === "post_scroll") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, hwnd: req.hwnd, x: req.x, y: req.y, delta: req.delta, horizontal: req.horizontal, target_hwnd: req.hwnd } }) + "\\n");',
    '  if (req.op === "post_hover") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, hwnd: req.hwnd, x: req.x, y: req.y, target_hwnd: req.hwnd } }) + "\\n");',
    '  if (req.op === "post_click") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, hwnd: req.hwnd, x: req.x, y: req.y, button: req.button, count: req.count, target_hwnd: req.hwnd, client_x: req.x, client_y: req.y } }) + "\\n");',
    '  if (req.op === "msaa_tree") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, count: 1, elapsed_ms: 8, truncated: false, hwnd: req.hwnd, maxNodes: req.maxNodes, maxDepth: req.maxDepth, timeoutMs: req.timeoutMs, query: req.query, controls: [{ name: "我喜欢", role: "button", x: 100, y: 620, width: 28, height: 28, cx: 114, cy: 634 }] } }) + "\\n");',
    '  if (req.op === "capture_window") return process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { ok: true, base64: "AAAA", mimeType: "image/jpeg", bytes: 3, width: req.maxWidth, height: 450, windowWidth: 1200, windowHeight: 675, quality: req.quality, grid: req.grid, gridStep: req.gridStep, targetKb: req.targetKb, waitSettled: req.waitSettled, settleTimeoutMs: req.settleTimeoutMs, settlePollMs: req.settlePollMs, settleThreshold: req.settleThreshold, settleMinWaitMs: req.settleMinWaitMs, ...(req.waitSettled ? { settled: true, settle_ms: 480, frames_checked: 4 } : {}), hwnd: req.hwnd } }) + "\\n");',
    '  if (req.op === "exit") { process.stdout.write(JSON.stringify({ id: req.id, ok: true, data: { bye: true } }) + "\\n"); process.exit(0); }',
    '  process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: "unknown:" + req.op }) + "\\n");',
    '});',
  ].join('\n');
  return spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
}

test('hwndOf extracts decimal handle from w-ID and raw numeric strings', () => {
  assert.equal(hwndOf('w-12345'), '12345');
  assert.equal(hwndOf('9876'), '9876');
  assert.throws(() => hwndOf('bad-id'), /Not a window id/);
});

test('createWinWorker stays warm across NDJSON requests and shuts down cleanly', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const [p, s, m] = await Promise.all([
      worker.ping(),
      worker.show('w-4242'),
      worker.media({ action: 'status', app: 'QQMusic' }),
    ]);
    assert.equal(worker.isAlive(), true);
    assert.equal(p.pong, true);
    assert.equal(s.state, 'restored');
    assert.equal(s.hwnd, '4242');
    assert.equal(m.active.title, 'Track 1');
    await assert.rejects(() => worker.call('nope'), /unknown:nope/);
  } finally {
    await worker.close();
  }
  assert.equal(worker.isAlive(), false);
});

test('postClick sends post_click with a decimal hwnd and default button/count', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const res = await worker.postClick({ hwnd: 'w-394374', x: 75.4, y: 286.2 });
    assert.equal(res.hwnd, '394374');
    assert.equal(res.x, 75);
    assert.equal(res.y, 286);
    assert.equal(res.button, 'left');
    assert.equal(res.count, 1);
    const again = await worker.postClick({ hwnd: '394374', x: 10, y: 20, button: 'right', count: 2 });
    assert.equal(again.button, 'right');
    assert.equal(again.count, 2);
  } finally {
    await worker.close();
  }
});

test('captureWindow sends capture_window with compact defaults and custom overrides', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const def = await worker.captureWindow({ hwnd: 'w-555' });
    assert.equal(def.hwnd, '555');
    assert.equal(def.width, 800);
    assert.equal(def.quality, 48);
    assert.equal(def.targetKb, 45);
    assert.equal(def.grid, true);
    assert.equal(def.gridStep, 100);
    const custom = await worker.captureWindow({ hwnd: 'w-555', maxWidth: 640, quality: 36, targetKb: 25, grid: false, gridStep: 50 });
    assert.equal(custom.width, 640);
    assert.equal(custom.quality, 36);
    assert.equal(custom.targetKb, 25);
    assert.equal(custom.grid, false);
    assert.equal(custom.gridStep, 50);
  } finally {
    await worker.close();
  }
});

test('captureWindow defaults waitSettled to false and forwards settle options when true', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const def = await worker.captureWindow({ hwnd: 'w-555' });
    assert.equal(def.waitSettled, false);
    assert.equal(def.settled, undefined);

    const settled = await worker.captureWindow({
      hwnd: 'w-555',
      waitSettled: true,
      settleTimeoutMs: 2500,
      settlePollMs: 120,
      settleThreshold: 0.03,
      settleMinWaitMs: 300,
    });
    assert.equal(settled.waitSettled, true);
    assert.equal(settled.settleTimeoutMs, 2500);
    assert.equal(settled.settlePollMs, 120);
    assert.equal(settled.settleThreshold, 0.03);
    assert.equal(settled.settleMinWaitMs, 300);
    assert.equal(settled.settled, true);
    assert.equal(settled.settle_ms, 480);
    assert.equal(settled.frames_checked, 4);
  } finally {
    await worker.close();
  }
});

test('msaaTree sends msaa_tree with defaults and custom query/budget options', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const def = await worker.msaaTree({ hwnd: 'w-777' });
    assert.equal(def.hwnd, '777');
    assert.equal(def.maxNodes, 120);
    assert.equal(def.maxDepth, 10);
    assert.equal(def.timeoutMs, 400);
    assert.equal(def.query, '');
    assert.equal(def.controls[0].name, '我喜欢');

    const filtered = await worker.msaaTree({ hwnd: '777', query: '我喜欢', maxNodes: 60, maxDepth: 8, timeoutMs: 350 });
    assert.equal(filtered.query, '我喜欢');
    assert.equal(filtered.maxNodes, 60);
    assert.equal(filtered.maxDepth, 8);
    assert.equal(filtered.timeoutMs, 350);
  } finally {
    await worker.close();
  }
});


test('listWindows, fastType, postScroll, and postHover forward normalized payloads', async () => {
  const worker = createWinWorker({ spawn: () => mockSpawn(), platform: 'win32' });
  try {
    const lw = await worker.listWindows();
    assert.equal(lw.ok, true);
    assert.equal(lw.windows.length, 1);
    assert.equal(lw.windows[0].class_name, 'TXGuiFoundation');

    const ft = await worker.fastType({ hwnd: 'w-101', text: '你好世界', clear: true, submit: true });
    assert.equal(ft.ok, true);
    assert.equal(ft.via, 'win32_fast_type');
    assert.equal(ft.hwnd, '101');
    assert.equal(ft.length, 4);
    assert.equal(ft.clear, true);
    assert.equal(ft.submit, true);
    assert.equal(ft.restoreFocus, true);

    const ps = await worker.postScroll({ hwnd: 'w-101', x: 300.4, y: 400.6, delta: -240, horizontal: true });
    assert.equal(ps.hwnd, '101');
    assert.equal(ps.x, 300);
    assert.equal(ps.y, 401);
    assert.equal(ps.delta, -240);
    assert.equal(ps.horizontal, true);

    const ph = await worker.postHover({ hwnd: 'w-101', x: 120.2, y: 88.9 });
    assert.equal(ph.hwnd, '101');
    assert.equal(ph.x, 120);
    assert.equal(ph.y, 89);
  } finally {
    await worker.close();
  }
});
