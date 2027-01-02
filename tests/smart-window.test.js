'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolveWindow, detectStrategy, rememberStrategy, ensureWindowReady } = require('../lib/smart-window');

const WINDOWS = [
  { id: 'w-101', pid: 4200, app_name: 'QQMusic.exe', title: "Don't Forget - Toby Fox", visible: true, minimized: true, bounds: { width: 1200, height: 800 } },
  { id: 'w-102', pid: 5500, app_name: 'QQ.exe', title: 'QQ', visible: true, minimized: false, bounds: { width: 1000, height: 700 } },
  { id: 'w-103', pid: 5500, app_name: 'QQ.exe', title: '', visible: false, minimized: false, bounds: { width: 10, height: 10 } },
  { id: 'w-104', pid: 6100, app_name: 'notepad.exe', title: 'notes.txt - Notepad', visible: true, minimized: false, is_focused: true, bounds: { width: 800, height: 600 } },
];

test('resolveWindow prioritizes windowId, PID, and process name over volatile titles', () => {
  assert.equal(resolveWindow(WINDOWS, { windowId: 'w-101' }).window.id, 'w-101');
  assert.equal(resolveWindow(WINDOWS, { pid: 4200 }).window.id, 'w-101');
  // PID 5500 has two windows; visible main window wins over tiny hidden helper window
  assert.equal(resolveWindow(WINDOWS, { pid: 5500 }).window.id, 'w-102');
  // Process name works case-insensitively with or without .exe even when title is a song name
  const qqMusic = resolveWindow(WINDOWS, { app: 'qqmusic' });
  assert.equal(qqMusic.window.id, 'w-101');
  assert.equal(qqMusic.matchedBy, 'process');
  // Title regex & substring fallback
  assert.equal(resolveWindow(WINDOWS, { title: '/notes\\.txt/i' }).window.id, 'w-104');
  // String shorthand
  assert.equal(resolveWindow(WINDOWS, 'w-102').window.id, 'w-102');
  assert.equal(resolveWindow(WINDOWS, '4200').window.id, 'w-101');
  assert.equal(resolveWindow(WINDOWS, 'QQMusic').window.id, 'w-101');
  // Default to focused window when target omitted
  assert.equal(resolveWindow(WINDOWS, undefined).window.id, 'w-104');
  assert.throws(() => resolveWindow(WINDOWS, { app: 'NonExistentApp' }), /No window found/);
});

test('detectStrategy classifies self-drawn, electron, and standard UIA windows and caches upgrades', () => {
  const cache = new Map();
  const s1 = detectStrategy(WINDOWS[0], { className: 'TXGuiFoundation', cache });
  assert.equal(s1.kind, 'self-drawn');
  assert.equal(s1.skipUia, true);
  assert.equal(s1.click, 'post');

  const s2 = detectStrategy(WINDOWS[1], { className: 'Chrome_WidgetWin_1', cache });
  assert.equal(s2.kind, 'electron');
  assert.equal(s2.click, 'post');
  assert.equal(s2.type, 'brief_focus');
  assert.equal(s2.uiaMaxDepth, 3);

  const s3 = detectStrategy(WINDOWS[3], { className: 'Notepad', cache });
  assert.equal(s3.kind, 'uia');
  assert.equal(s3.click, 'uia');

  // Upgrade cached strategy when UIA snapshot turns out to be drawn
  rememberStrategy(cache, WINDOWS[3], 'self-drawn', 'snapshot:drawn');
  const upgraded = detectStrategy(WINDOWS[3], { cache });
  assert.equal(upgraded.kind, 'self-drawn');
  assert.equal(upgraded.reason, 'snapshot:drawn');
});

test('ensureWindowReady silently restores minimized windows via warm worker with behind fallback', async () => {
  const calls = [];
  const res = await ensureWindowReady(WINDOWS[0], {
    worker: { show: async id => { calls.push('worker:' + id); return { state: 'restored', foreground_kept: true }; } },
  });
  assert.equal(res.wasMinimized, true);
  assert.equal(res.restored, true);
  assert.equal(res.foregroundKept, true);
  assert.deepEqual(calls, ['worker:w-101']);

  const fallbackRes = await ensureWindowReady(WINDOWS[0], {
    worker: { show: async () => { throw new Error('worker down'); } },
    behind: { show: async id => { calls.push('behind:' + id); return { state: 'restored', foreground_kept: true }; } },
  });
  assert.equal(fallbackRes.restored, true);
  assert.deepEqual(calls, ['worker:w-101', 'behind:w-101']);
});

test('detectStrategy recognizes versioned Qt6, Flutter, and Tauri/WebView2 window classes', () => {
  const qt = detectStrategy({ id: 'w-201', pid: 7001, app_name: 'snow_shot.exe', title: 'SnowShot' }, { className: 'Qt6120QWindowIcon' });
  assert.equal(qt.kind, 'self-drawn');
  assert.equal(qt.reason, 'class:qt6120qwindowicon');

  const fl = detectStrategy({ id: 'w-202', pid: 7002, app_name: 'FlClash.exe', title: 'FlClash' }, { className: 'FLUTTER_RUNNER_WIN32_WINDOW' });
  assert.equal(fl.kind, 'self-drawn');
  assert.equal(fl.reason, 'class:flutter_runner_win32_window');

  const tauri = detectStrategy({ id: 'w-203', pid: 7003, app_name: 'cc-switch.exe', title: 'CC Switch' }, { className: 'Tauri Window' });
  assert.equal(tauri.kind, 'electron');
  assert.equal(tauri.reason, 'class:tauri window');
});
