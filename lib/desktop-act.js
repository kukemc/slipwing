'use strict';

const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { resolveWindow, detectStrategy, rememberStrategy, ensureWindowReady } = require('./smart-window');
const { prepareInlineImage, sampleRegion, regionDiff } = require('./image-grid');
const { storeImage } = require('./window-move');

function flattenControls(node, out = [], depth = 0, inTitle = false) {
  if (!node) return out;
  const title = inTitle || node.role === 'titlebar' || (node.native_id?.kind === 'automation_id' && node.native_id.value === 'TitleBar');
  if (node.ref_id || node.name || node.value) {
    out.push({
      ref: node.ref_id,
      role: node.role,
      name: node.name ?? '',
      value: node.value,
      states: node.states ?? [],
      depth,
      title,
    });
  }
  for (const child of node.children ?? []) flattenControls(child, out, depth + 1, title);
  return out;
}

function summarizeTree(snapshot, maxItems = 80) {
  const controls = flattenControls(snapshot?.tree);
  const nonTitle = controls.filter(c => !c.title && (c.ref || c.name));
  const drawn = nonTitle.length <= 2;
  const lines = nonTitle.slice(0, maxItems).map(c =>
    '  '.repeat(Math.min(c.depth, 6)) + '- ' + c.role + (c.name ? ' "' + c.name + '"' : '') + (c.ref ? ' [' + c.ref + ']' : '') + (c.value ? ': ' + String(c.value).slice(0, 120) : '')
  );
  return { controls: nonTitle, drawn, total: nonTitle.length, lines };
}


async function listWindowsFast(ad, worker) {
  if (worker && typeof worker.listWindows === 'function') {
    try {
      const res = await worker.listWindows();
      const list = Array.isArray(res) ? res : res?.windows;
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {}
  }
  return ad(['list-windows']);
}

async function refreshRestoredBounds(ad, worker, win, ready) {
  if (!ready?.restored) return win;
  try {
    const list = await listWindowsFast(ad, worker);
    const fresh = (Array.isArray(list) ? list : list?.windows ?? []).find(w => w.id === win.id);
    if (fresh?.bounds && Number(fresh.bounds.x) > -30000 && Number(fresh.bounds.width) > 1) {
      win.bounds = fresh.bounds;
      win.minimized = Boolean(fresh.minimized);
    }
  } catch {}
  return win;
}

async function captureWindowPng(ad, win, { tempDir } = {}) {
  const img = await ad(['screenshot', '--window-id', win.id], { timeout: 30000 });
  const pngBuffer = Buffer.from(img.data, 'base64');
  const scale = Number(img.scale_factor ?? 1) || 1;
  const width = img.full_size?.[0] ?? img.width ?? win.bounds?.width ?? 0;
  const height = img.full_size?.[1] ?? img.height ?? win.bounds?.height ?? 0;
  // A minimized window is listed at about -32000,-32000 with a tiny size. After a silent
  // restore the captured image is the real window, but this cached bounds object is stale,
  // so grid labels must follow the screenshot instead of the minimized placeholder.
  const bounds = win.bounds;
  const placeholder = !bounds
    || win.minimized
    || Number(bounds.x) <= -30000
    || Number(bounds.y) <= -30000
    || !(Number(bounds.width) > 1 && Number(bounds.height) > 1);
  const windowWidth = Math.round(placeholder ? (width / scale) : bounds.width);
  const windowHeight = Math.round(placeholder ? (height / scale) : bounds.height);
  let framePath = null;
  try {
    const frameDir = tempDir ?? join(tmpdir(), 'slipwing-act');
    mkdirSync(frameDir, { recursive: true });
    framePath = join(frameDir, `frame-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
    const frame = Buffer.from(JSON.stringify({ window: win, width, height, scale: img.scale_factor ?? scale })).toString('base64url');
    storeImage(pngBuffer, frame, framePath);
  } catch {
    framePath = null;
  }
  return { pngBuffer, path: framePath, scale, width, height, windowWidth, windowHeight };
}

async function runOcrOnPng(ad, shot, { find, tempDir } = {}) {
  const dir = tempDir ?? join(tmpdir(), 'slipwing-act');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'ocr-' + randomUUID() + '.png');
  writeFileSync(file, shot.pngBuffer);
  try {
    const args = ['ocr', '--image', file, '--scale', String(shot.scale ?? 1)];
    if (find !== undefined) args.push('--find', String(find));
    const reply = await ad(args, { timeout: 30000 });
    return { lines: reply.lines ?? [], matches: reply.matches ?? [] };
  } finally {
    rmSync(file, { force: true });
  }
}

async function withBriefFocus(worker, fn) {
  let prevHwnd = null;
  if (worker && typeof worker.getForeground === 'function') {
    try {
      const fg = await worker.getForeground();
      if (fg?.hwnd && fg.hwnd !== '0') prevHwnd = fg.hwnd;
    } catch { /* proceed even if fg query failed */ }
  }
  try {
    return await fn();
  } finally {
    if (prevHwnd && worker && typeof worker.setForeground === 'function') {
      try { await worker.setForeground(prevHwnd); } catch {}
    }
  }
}

/**
 * One-shot smart window inspection: resolves by windowId/pid/app/title, silently restores if minimized,
 * detects optimal strategy (self-drawn / electron / uia), and returns compact UIA and/or an inline
 * compressed image with optional coordinate grid + OCR in a single tool call.
 */
async function captureInlineImage({
  ad,
  worker,
  win,
  tempDir,
  maxWidth = 800,
  grid = true,
  gridStep = 100,
  format = 'jpeg',
  quality = 48,
  targetKb = 45,
  waitSettled = false,
  settleTimeoutMs,
  settlePollMs,
  settleThreshold,
  settleMinWaitMs,
  allowNative = true,
}) {
  if (allowNative && worker && typeof worker.captureWindow === 'function') {
    try {
      const cap = await worker.captureWindow({
        hwnd: win.id,
        maxWidth,
        grid,
        gridStep,
        quality,
        targetKb,
        format,
        waitSettled: Boolean(waitSettled),
        ...(settleTimeoutMs !== undefined ? { settleTimeoutMs } : {}),
        ...(settlePollMs !== undefined ? { settlePollMs } : {}),
        ...(settleThreshold !== undefined ? { settleThreshold } : {}),
        ...(settleMinWaitMs !== undefined ? { settleMinWaitMs } : {}),
      });
      const b64 = cap?.base64 ?? cap?.data;
      if (cap && cap.ok !== false && !cap.fallback && b64) {
        return {
          shot: null,
          image: {
            data: b64,
            mimeType: cap.mimeType ?? (format === 'png' ? 'image/png' : 'image/jpeg'),
            bytes: Number(cap.bytes ?? Buffer.byteLength(b64, 'base64')),
            width: cap.width,
            height: cap.height,
            windowWidth: cap.windowWidth,
            windowHeight: cap.windowHeight,
            ...(cap.quality !== undefined ? { quality: cap.quality } : {}),
            ...(grid ? { gridStep: cap.gridStep ?? gridStep } : {}),
            ...(cap.settled !== undefined ? { settled: Boolean(cap.settled) } : {}),
            ...(cap.settle_ms !== undefined ? { settle_ms: Number(cap.settle_ms) } : {}),
            ...(cap.frames_checked !== undefined ? { frames_checked: Number(cap.frames_checked) } : {}),
            via: 'win32_printwindow',
          },
        };
      }
    } catch {
      // Fall through to agent-desktop screenshot + prepareInlineImage.
    }
  }
  const shot = await captureWindowPng(ad, win, { tempDir });
  const image = await prepareInlineImage(shot.pngBuffer, {
    maxWidth, grid, gridStep, format, quality,
    windowWidth: shot.windowWidth,
    windowHeight: shot.windowHeight,
    worker,
  });
  if (image?.data && image.bytes === undefined) {
    image.bytes = Buffer.byteLength(image.data, 'base64');
  }
  return { shot, image };
}

function pickMsaaControl(controls, name, role, nth = 0) {
  if (!Array.isArray(controls) || controls.length === 0) return null;
  const target = String(name ?? '').trim().toLowerCase();
  if (!target) return null;
  const wantRole = role ? String(role).toLowerCase() : null;
  const filtered = controls.filter(c => {
    if (!c || !c.name) return false;
    if (wantRole && String(c.role ?? '').toLowerCase() !== wantRole) return false;
    return String(c.name).toLowerCase().includes(target);
  });
  const exact = filtered.filter(c => String(c.name).toLowerCase() === target);
  const partial = filtered.filter(c => String(c.name).toLowerCase() !== target);
  const ordered = exact.length ? [...exact, ...partial] : partial;
  const idx = Math.max(0, Number(nth ?? 0) || 0);
  return ordered[idx] ?? null;
}

async function inspectWindow(deps, options = {}) {
  const { ad, worker, behind, strategyCache, tempDir } = deps;
  const started = Date.now();
  const {
    target,
    mode = 'auto',
    ocr = false,
    grid = true,
    gridStep = 100,
    maxWidth = 800,
    format = 'jpeg',
    quality = 48,
    targetKb = 45,
    waitSettled = options.wait_settled ?? false,
    settleTimeoutMs = options.settle_timeout_ms,
    settlePollMs = options.settle_poll_ms,
    settleThreshold = options.settle_threshold,
    settleMinWaitMs = options.settle_min_wait_ms,
    maxDepth,
    msaaQuery = options.msaa_query,
    restoreMinimized = true,
    reMinimize = false,
    strategy: strategyOverride,
  } = options;

  const windows = await listWindowsFast(ad, worker);
  const { window: win, matchedBy } = resolveWindow(windows, target);
  const ready = await ensureWindowReady(win, { worker, behind, restoreMinimized });
  await refreshRestoredBounds(ad, worker, win, ready);

  let className = win.class_name;
  if (!className && worker && typeof worker.getWindowClass === 'function') {
    try { className = (await worker.getWindowClass(win.id))?.class_name; } catch {}
  }

  let profile = detectStrategy(win, { className, cache: strategyCache, override: strategyOverride });
  let effectiveMode = mode === 'auto' ? (profile.inspect === 'uia' ? 'uia' : 'visual') : mode;

  let uiaResult;
  let msaaControls;
  let msaaMeta;
  let ocrResult;
  let imageResult;

  try {
    if (effectiveMode === 'uia' || effectiveMode === 'both') {
      const depth = Number(maxDepth ?? profile.uiaMaxDepth ?? 12);
      const snapshot = await ad(['snapshot', '--window-id', win.id, '--compact', '-i', '--max-depth', String(depth)]);
      const summary = summarizeTree(snapshot);
      uiaResult = { complete: snapshot?.complete !== false, drawn: summary.drawn, total: summary.total, lines: summary.lines };
      if (summary.drawn && mode === 'auto') {
        rememberStrategy(strategyCache, win, 'self-drawn', 'snapshot:drawn');
        profile = detectStrategy(win, { cache: strategyCache });
        effectiveMode = 'visual';
      }
    }

    if (effectiveMode === 'visual' || effectiveMode === 'both') {
      const { shot, image } = await captureInlineImage({
        ad, worker, win, tempDir,
        maxWidth, grid, gridStep, format, quality, targetKb,
        waitSettled, settleTimeoutMs, settlePollMs, settleThreshold, settleMinWaitMs,
        allowNative: !ocr,
      });
      imageResult = image;
      if (ocr) {
        const ocrShot = shot ?? await captureWindowPng(ad, win, { tempDir });
        const res = await runOcrOnPng(ad, ocrShot, { tempDir });
        ocrResult = { lines: res.lines.slice(0, 80).map(l => ({ text: l.text, bounds: l.bounds })) };
      }
    }

    const shouldScanMsaa = (effectiveMode === 'msaa' || profile.kind === 'self-drawn' || profile.kind === 'electron' || (mode !== 'visual' && Boolean(uiaResult?.drawn)))
      && worker && typeof worker.msaaTree === 'function';
    if (shouldScanMsaa) {
      try {
        const msaaOpts = { hwnd: win.id, maxNodes: 80, timeoutMs: 1200, ...(msaaQuery ? { query: String(msaaQuery) } : {}) };
        const msaaRes = await worker.msaaTree(msaaOpts);
        if (msaaRes && Array.isArray(msaaRes.controls) && (effectiveMode === 'msaa' || msaaRes.controls.length > 0 || msaaRes.elevated)) {
          msaaControls = msaaRes.controls.map(c => ({
            name: c.name,
            role: c.role,
            cx: c.cx,
            cy: c.cy,
            bounds: { x: c.x, y: c.y, width: c.width, height: c.height },
          }));
          msaaMeta = {
            count: msaaRes.count ?? msaaControls.length,
            elapsed_ms: msaaRes.elapsed_ms,
            truncated: Boolean(msaaRes.truncated),
            ...(msaaRes.source ? { source: msaaRes.source } : {}),
            ...(msaaRes.framework ? { framework: msaaRes.framework } : {}),
            ...(msaaRes.elevated ? { elevated: true } : {}),
            ...(msaaRes.warning ? { warning: msaaRes.warning } : {}),
          };
        }
      } catch {}
    }
  } finally {
    if (reMinimize && ready.wasMinimized) {
      try {
        if (worker?.hide) await worker.hide([win.id]);
        else if (behind?.hide) await behind.hide([win.id]);
      } catch {}
    }
  }

  return {
    window: { id: win.id, pid: win.pid, app: win.app_name || win.process_name, title: win.title, bounds: win.bounds },
    matchedBy,
    strategy: profile,
    restored: ready.restored,
    mode: effectiveMode,
    duration_ms: Date.now() - started,
    ...(uiaResult ? { uia: uiaResult } : {}),
    ...(msaaControls ? { msaa_controls: msaaControls } : {}),
    ...(msaaMeta ? { msaa_meta: msaaMeta } : {}),
    ...(ocrResult ? { ocr: ocrResult } : {}),
    ...(imageResult ? { image: imageResult } : {}),
  };
}

/**
 * Single-call compound desktop action pipeline: resolves the target window once, silently restores if minimized,
 * auto-routes clicks/typing/keys per window strategy, executes waits & verifications, and optionally returns
 * a final inline image — collapsing 5-7 turns into 1.
 */
async function runActPipeline(deps, options = {}) {
  const { ad, worker, behind, strategyCache, tempDir } = deps;
  const started = Date.now();
  const {
    target,
    steps = [],
    restoreMinimized = true,
    reMinimize = false,
    allowBriefFocus = true,
    strategy: strategyOverride,
    finalInspect = false,
    grid = true,
    gridStep = 100,
    maxWidth = 800,
    format = 'jpeg',
    quality = 48,
    targetKb = 45,
    waitSettled = options.wait_settled ?? false,
    settleTimeoutMs = options.settle_timeout_ms,
    settlePollMs = options.settle_poll_ms,
    settleThreshold = options.settle_threshold,
    settleMinWaitMs = options.settle_min_wait_ms,
  } = options;

  if (!Array.isArray(steps)) {
    throw Object.assign(new Error('steps must be an array.'), { code: 'INVALID_ARGS' });
  }

  const windows = await listWindowsFast(ad, worker);
  const { window: win, matchedBy } = resolveWindow(windows, target);
  const ready = await ensureWindowReady(win, { worker, behind, restoreMinimized });
  await refreshRestoredBounds(ad, worker, win, ready);

  let className = win.class_name;
  if (!className && worker && typeof worker.getWindowClass === 'function') {
    try { className = (await worker.getWindowClass(win.id))?.class_name; } catch {}
  }
  let profile = detectStrategy(win, { className, cache: strategyCache, override: strategyOverride });

  const stepResults = [];
  let initialShot = null;
  let baselineShot = null;
  let lastImage = null;

  const needBaseline = steps.some(s => (s.action === 'wait' && s.pixelChange) || (s.action === 'verify' && s.pixelRegion?.minDiffRatio !== undefined));
  if (needBaseline) {
    initialShot = await captureWindowPng(ad, win, { tempDir });
    baselineShot = initialShot;
  }

  let cachedFramePath = null;
  async function ensureFramePath() {
    if (cachedFramePath) return cachedFramePath;
    if (initialShot?.path) { cachedFramePath = initialShot.path; return cachedFramePath; }
    const shot = await captureWindowPng(ad, win, { tempDir });
    cachedFramePath = shot.path;
    return cachedFramePath;
  }

  async function doPostClick(x, y, { button = 'left', count = 1 } = {}) {
    if (worker && typeof worker.postClick === 'function') {
      try {
        const result = await worker.postClick({
          hwnd: win.id,
          x: Math.round(x),
          y: Math.round(y),
          button: button || 'left',
          count: count || 1,
        });
        return { via: 'win32_post', result };
      } catch {
        // Fall through to the agent-desktop frame click if the warm worker cannot post.
      }
    }
    const framePath = await ensureFramePath();
    const args = ['mouse-click', '--post', '--frame', framePath, '--xy', Math.round(x) + ',' + Math.round(y)];
    if (button && button !== 'left') args.push('--button', button);
    if (count && Number(count) > 1) args.push('--count', String(count));
    await ad(args);
    return { via: 'post' };
  }

  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i] ?? {};
      const t0 = Date.now();
      const action = step.action;

      if (action === 'inspect' || action === 'view') {
        const { shot, image } = await captureInlineImage({
          ad, worker, win, tempDir,
          maxWidth: step.maxWidth ?? maxWidth,
          grid: step.grid ?? grid,
          gridStep: step.gridStep ?? gridStep,
          format: step.format ?? format,
          quality: step.quality ?? quality,
          targetKb: step.targetKb ?? targetKb,
          waitSettled: step.waitSettled ?? step.wait_settled ?? waitSettled,
          settleTimeoutMs: step.settleTimeoutMs ?? step.settle_timeout_ms ?? settleTimeoutMs,
          settlePollMs: step.settlePollMs ?? step.settle_poll_ms ?? settlePollMs,
          settleThreshold: step.settleThreshold ?? step.settle_threshold ?? settleThreshold,
          settleMinWaitMs: step.settleMinWaitMs ?? step.settle_min_wait_ms ?? settleMinWaitMs,
          allowNative: !step.ocr && !needBaseline,
        });
        if (shot) baselineShot = shot;
        lastImage = image;
        let ocrLines;
        if (step.ocr) {
          const ocrShot = shot ?? await captureWindowPng(ad, win, { tempDir });
          const res = await runOcrOnPng(ad, ocrShot, { tempDir });
          ocrLines = res.lines.slice(0, 60).map(l => ({ text: l.text, bounds: l.bounds }));
        }
        stepResults.push({ step: i + 1, action, ok: true, duration_ms: Date.now() - t0, ...(ocrLines ? { ocr: ocrLines } : {}) });
        continue;
      }

      if (action === 'click') {
        let via = 'post';
        let coords;
        let matched;
        if (step.x !== undefined && step.y !== undefined) {
          coords = { x: Number(step.x), y: Number(step.y) };
          const posted = await doPostClick(coords.x, coords.y, step);
          via = posted?.via || 'post';
        } else if (step.text !== undefined) {
          const shot = await captureWindowPng(ad, win, { tempDir });
          const res = await runOcrOnPng(ad, shot, { find: step.text, tempDir });
          const match = res.matches[Number(step.nth ?? 0)];
          if (!match) {
            throw Object.assign(new Error('OCR text not found: ' + step.text), { code: 'ELEMENT_NOT_FOUND' });
          }
          const b = match.bounds ?? match;
          coords = { x: (b.x ?? 0) + (b.width ?? 0) / 2, y: (b.y ?? 0) + (b.height ?? 0) / 2 };
          const posted = await doPostClick(coords.x, coords.y, step);
          via = posted?.via === 'win32_post' ? 'ocr_win32_post' : 'ocr_post';
        } else if (step.ref) {
          try {
            await ad(['click', step.ref]);
            via = 'uia';
          } catch (err) {
            if (err.code === 'ACTION_NOT_SUPPORTED') {
              rememberStrategy(strategyCache, win, 'self-drawn', 'click:action_not_supported');
              profile = detectStrategy(win, { cache: strategyCache });
            }
            throw err;
          }
        } else if (step.name) {
          const tryMsaa = async () => {
            if (!worker || typeof worker.msaaTree !== 'function') return false;
            try {
              const msaaRes = await worker.msaaTree({ hwnd: win.id, query: String(step.name), maxNodes: 60, timeoutMs: 1200 });
              const hit = pickMsaaControl(msaaRes?.controls ?? [], step.name, step.role, step.nth);
              if (!hit) return false;
              coords = { x: Number(hit.cx), y: Number(hit.cy) };
              await doPostClick(coords.x, coords.y, step);
              via = 'msaa_post';
              matched = hit.name;
              return true;
            } catch {
              return false;
            }
          };

          let clicked = false;
          let triedMsaa = false;
          // The warm worker's accessibility scan covers MSAA (TXGuiFoundation) and cached UIA across
          // Electron/Chromium, WebView2/Tauri, WinUI3/UWP, Qt, Flutter, WPF, and Win32 in ~20-120ms;
          // try it before spawning the slower agent-desktop UIA snapshot subprocess.
          if (worker && typeof worker.msaaTree === 'function') {
            triedMsaa = true;
            clicked = await tryMsaa();
          }
          if (!clicked) {
            let uiaErr = null;
            try {
              const snapshot = await ad(['snapshot', '--window-id', win.id, '--compact', '-i', '--max-depth', String(profile.uiaMaxDepth ?? 12)]);
              const { controls, drawn } = summarizeTree(snapshot, 500);
              if (drawn) {
                rememberStrategy(strategyCache, win, 'self-drawn', 'snapshot:drawn');
                profile = detectStrategy(win, { cache: strategyCache });
              }
              const targetName = String(step.name).toLowerCase();
              const hits = controls.filter(c => c.ref && c.name.toLowerCase().includes(targetName) && (!step.role || c.role === step.role));
              const hit = hits[Math.max(0, Number(step.nth ?? 0) || 0)];
              if (hit) {
                await ad(['click', hit.ref]);
                via = 'uia_name';
                matched = hit.name;
                clicked = true;
              }
            } catch (err) {
              uiaErr = err;
            }
            if (!clicked && !triedMsaa) {
              triedMsaa = true;
              clicked = await tryMsaa();
            }
            if (!clicked && uiaErr) throw uiaErr;
          }
          if (!clicked) throw Object.assign(new Error('Control not found: ' + step.name), { code: 'ELEMENT_NOT_FOUND' });
        } else {
          throw Object.assign(new Error('click step requires x/y, text, ref, or name.'), { code: 'INVALID_ARGS' });
        }
        stepResults.push({ step: i + 1, action, ok: true, via, ...(coords ? { coords } : {}), ...(matched ? { matched } : {}), duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'scroll') {
        if (!worker || typeof worker.postScroll !== 'function') {
          throw Object.assign(new Error('Warm Win32 worker required for scroll action.'), { code: 'UNSUPPORTED_PLATFORM' });
        }
        const x = step.x !== undefined ? Number(step.x) : Math.round((Number(win.bounds?.width) || 600) / 2);
        const y = step.y !== undefined ? Number(step.y) : Math.round((Number(win.bounds?.height) || 400) / 2);
        const dir = step.direction ? String(step.direction).toLowerCase() : null;
        const horizontal = Boolean(step.horizontal || dir === 'left' || dir === 'right');
        let delta;
        if (step.delta !== undefined) {
          delta = Math.round(Number(step.delta));
        } else {
          const notches = step.lines !== undefined ? Math.abs(Number(step.lines)) : 3;
          const mag = Math.round(notches * 120);
          delta = (dir === 'up' || dir === 'right') ? mag : -mag;
        }
        await worker.postScroll({ hwnd: win.id, x, y, delta, horizontal });
        stepResults.push({ step: i + 1, action, ok: true, via: 'win32_post', coords: { x, y }, delta, horizontal, duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'hover') {
        if (step.x === undefined || step.y === undefined) {
          throw Object.assign(new Error('hover step requires x and y.'), { code: 'INVALID_ARGS' });
        }
        if (!worker || typeof worker.postHover !== 'function') {
          throw Object.assign(new Error('Warm Win32 worker required for hover action.'), { code: 'UNSUPPORTED_PLATFORM' });
        }
        const x = Number(step.x);
        const y = Number(step.y);
        await worker.postHover({ hwnd: win.id, x, y });
        stepResults.push({ step: i + 1, action, ok: true, via: 'win32_post', coords: { x, y }, duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'type') {
        const text = String(step.text ?? '');
        if (step.x !== undefined && step.y !== undefined) {
          await doPostClick(Number(step.x), Number(step.y));
          await delay(50);
        }
        let via;
        let submittedByFastType = false;
        const requestedMode = step.mode;
        const runFastOrHeaded = async fallbackVia => {
          if (worker && typeof worker.fastType === 'function') {
            try {
              await worker.fastType({
                hwnd: win.id,
                text,
                clear: Boolean(step.clear),
                submit: Boolean(step.submit),
                restoreFocus: true,
              });
              submittedByFastType = Boolean(step.submit);
              return 'win32_fast_type';
            } catch {
              // Fall through to agent-desktop --headed type.
            }
          }
          await withBriefFocus(worker, async () => {
            if (step.clear) await ad(['--headed', 'press', '--window-id', win.id, 'Ctrl+a']);
            await ad(['--headed', 'type', '--window-id', win.id, text]);
          });
          return fallbackVia;
        };

        if (step.ref && profile.kind === 'uia' && requestedMode !== 'brief_focus' && requestedMode !== 'post') {
          await ad(['set-value', step.ref, text]);
          via = 'uia_set_value';
        } else if (requestedMode === 'post' || (profile.kind === 'self-drawn' && requestedMode !== 'brief_focus')) {
          try {
            await ad(['type', '--post', '--window-id', win.id, text]);
            via = 'post';
          } catch (err) {
            if (!allowBriefFocus) throw err;
            via = await runFastOrHeaded('brief_focus_fallback');
          }
        } else {
          if (!allowBriefFocus) {
            throw Object.assign(new Error('Window strategy "' + profile.kind + '" requires brief focus to type, but allowBriefFocus is false.'), { code: 'INPUT_NOT_ALLOWED' });
          }
          via = await runFastOrHeaded('brief_focus');
        }
        if (step.submit && !submittedByFastType) {
          try {
            await ad(['press', '--post', '--window-id', win.id, 'Return']);
          } catch {
            if (allowBriefFocus) {
              await withBriefFocus(worker, () => ad(['--headed', 'press', '--window-id', win.id, 'Return']));
            }
          }
        }
        stepResults.push({ step: i + 1, action, ok: true, via, length: text.length, submit: Boolean(step.submit), duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'press') {
        const key = String(step.key ?? '');
        if (!key) throw Object.assign(new Error('press step requires key.'), { code: 'INVALID_ARGS' });
        let via = 'post';
        try {
          if (step.mode === 'brief_focus') throw Object.assign(new Error('forced brief focus'), { code: 'FORCE_BRIEF_FOCUS' });
          await ad(['press', '--post', '--window-id', win.id, key]);
        } catch (err) {
          if (!allowBriefFocus) throw err;
          await withBriefFocus(worker, () => ad(['--headed', 'press', '--window-id', win.id, key]));
          via = 'brief_focus';
        }
        stepResults.push({ step: i + 1, action, ok: true, key, via, duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'wait') {
        if (step.ms !== undefined) {
          await delay(Math.max(0, Number(step.ms)));
          stepResults.push({ step: i + 1, action, ok: true, waited_ms: Number(step.ms), duration_ms: Date.now() - t0 });
          continue;
        }
        const deadline = Date.now() + Number(step.timeoutMs ?? 5000);
        let matched = false;
        let detail = {};
        if (step.titleContains !== undefined) {
          const needle = String(step.titleContains).toLowerCase();
          while (Date.now() <= deadline) {
            const list = await ad(['list-windows']);
            const cur = list.find(w => w.id === win.id);
            if (cur && String(cur.title ?? '').toLowerCase().includes(needle)) {
              matched = true;
              detail = { title: cur.title };
              break;
            }
            await delay(Number(step.pollMs ?? 150));
          }
        } else if (step.ocrContains !== undefined) {
          const needle = String(step.ocrContains).toLowerCase();
          while (Date.now() <= deadline) {
            const shot = await captureWindowPng(ad, win, { tempDir });
            const res = await runOcrOnPng(ad, shot, { tempDir });
            const hit = res.lines.find(l => String(l.text ?? '').toLowerCase().includes(needle));
            if (hit) {
              matched = true;
              detail = { text: hit.text };
              break;
            }
            await delay(Number(step.pollMs ?? 300));
          }
        } else if (step.pixelChange) {
          const base = baselineShot ?? await captureWindowPng(ad, win, { tempDir });
          const threshold = Number(step.threshold ?? 0.02);
          while (Date.now() <= deadline) {
            const cur = await captureWindowPng(ad, win, { tempDir });
            const diff = regionDiff(base.pngBuffer, cur.pngBuffer, step.region ?? {});
            if (diff.diffRatio >= threshold) {
              matched = true;
              detail = { diffRatio: Number(diff.diffRatio.toFixed(4)), changed: diff.changed };
              baselineShot = cur;
              break;
            }
            await delay(Number(step.pollMs ?? 250));
          }
        } else {
          throw Object.assign(new Error('wait step requires ms, titleContains, ocrContains, or pixelChange.'), { code: 'INVALID_ARGS' });
        }
        if (!matched) throw Object.assign(new Error('Wait condition timed out at step ' + (i + 1)), { code: 'TIMEOUT' });
        stepResults.push({ step: i + 1, action, ok: true, ...detail, duration_ms: Date.now() - t0 });
        continue;
      }

      if (action === 'verify') {
        let passed = true;
        const checks = {};
        if (step.titleContains !== undefined) {
          const list = await listWindowsFast(ad, worker);
          const cur = (Array.isArray(list) ? list : list?.windows ?? []).find(w => w.id === win.id);
          const actual = cur?.title ?? '';
          const ok = actual.toLowerCase().includes(String(step.titleContains).toLowerCase());
          checks.title = { ok, actual, expected: step.titleContains };
          if (!ok) passed = false;
        }
        if (step.ocrContains !== undefined) {
          const shot = await captureWindowPng(ad, win, { tempDir });
          const res = await runOcrOnPng(ad, shot, { tempDir });
          const allText = res.lines.map(l => l.text).join(' | ');
          const ok = allText.toLowerCase().includes(String(step.ocrContains).toLowerCase());
          checks.ocr = { ok, expected: step.ocrContains, sample: allText.slice(0, 200) };
          if (!ok) passed = false;
        }
        if (step.pixelRegion) {
          const cur = await captureWindowPng(ad, win, { tempDir });
          const stats = sampleRegion(cur.pngBuffer, step.pixelRegion);
          let ok = true;
          if (step.pixelRegion.expectRed && !(stats.r > stats.g + 40 && stats.r > stats.b + 40)) ok = false;
          const refShot = initialShot ?? baselineShot;
          if (step.pixelRegion.minDiffRatio !== undefined && refShot) {
            const diff = regionDiff(refShot.pngBuffer, cur.pngBuffer, step.pixelRegion);
            stats.diffRatio = Number(diff.diffRatio.toFixed(4));
            if (diff.diffRatio < Number(step.pixelRegion.minDiffRatio)) ok = false;
          }
          checks.pixelRegion = { ok, ...stats };
          if (!ok) passed = false;
        }
        if (step.media) {
          if (!worker || typeof worker.media !== 'function') {
            checks.media = { ok: false, error: 'Media worker unavailable' };
            passed = false;
          } else {
            const timeoutMs = Math.max(0, Number(step.media.timeoutMs ?? 1200));
            const pollMs = Math.max(20, Number(step.media.pollMs ?? 120));
            const deadline = Date.now() + timeoutMs;
            let lastMedia = null;
            let ok = false;
            let attempts = 0;
            while (true) {
              attempts++;
              lastMedia = await worker.media({ action: 'status', app: step.media.app });
              const active = lastMedia?.active;
              ok = Boolean(active);
              if (ok && step.media.status && String(active.status ?? '').toLowerCase() !== String(step.media.status).toLowerCase()) ok = false;
              if (ok && step.media.titleContains && !String(active.title ?? '').toLowerCase().includes(String(step.media.titleContains).toLowerCase())) ok = false;
              if (ok && step.media.artistContains && !String(active.artist ?? '').toLowerCase().includes(String(step.media.artistContains).toLowerCase())) ok = false;
              if (ok || Date.now() >= deadline) break;
              await delay(Math.min(pollMs, Math.max(10, deadline - Date.now())));
            }
            checks.media = { ok, attempts, active: lastMedia?.active ?? null };
            if (!ok) passed = false;
          }
        }
        stepResults.push({ step: i + 1, action, ok: passed, checks, duration_ms: Date.now() - t0 });
        if (!passed && step.strict !== false) {
          throw Object.assign(new Error('Verification failed at step ' + (i + 1) + ': ' + JSON.stringify(checks)), { code: 'VERIFY_FAILED', details: checks });
        }
        continue;
      }

      if (action === 'media') {
        if (!worker || typeof worker.media !== 'function') {
          throw Object.assign(new Error('Warm Win32 worker required for media action.'), { code: 'UNSUPPORTED_PLATFORM' });
        }
        const m = await worker.media({ action: step.mediaAction ?? 'status', app: step.app });
        stepResults.push({ step: i + 1, action, ok: true, media: m, duration_ms: Date.now() - t0 });
        continue;
      }

      throw Object.assign(new Error('Unknown act step action: ' + action), { code: 'INVALID_ARGS' });
    }

    if (finalInspect) {
      const fi = typeof finalInspect === 'object' ? finalInspect : {};
      const { image } = await captureInlineImage({
        ad, worker, win, tempDir,
        maxWidth: fi.maxWidth ?? maxWidth,
        grid: fi.grid ?? grid,
        gridStep: fi.gridStep ?? gridStep,
        format: fi.format ?? format,
        quality: fi.quality ?? quality,
        targetKb: fi.targetKb ?? targetKb,
        waitSettled: fi.waitSettled ?? fi.wait_settled ?? waitSettled,
        settleTimeoutMs: fi.settleTimeoutMs ?? fi.settle_timeout_ms ?? settleTimeoutMs,
        settlePollMs: fi.settlePollMs ?? fi.settle_poll_ms ?? settlePollMs,
        settleThreshold: fi.settleThreshold ?? fi.settle_threshold ?? settleThreshold,
        settleMinWaitMs: fi.settleMinWaitMs ?? fi.settle_min_wait_ms ?? settleMinWaitMs,
        allowNative: true,
      });
      lastImage = image;
    }
  } finally {
    if (reMinimize && ready.wasMinimized) {
      try {
        if (worker?.hide) await worker.hide([win.id]);
        else if (behind?.hide) await behind.hide([win.id]);
      } catch {}
    }
  }

  return {
    window: { id: win.id, pid: win.pid, app: win.app_name || win.process_name, title: win.title, bounds: win.bounds },
    matchedBy,
    strategy: profile,
    restored: ready.restored,
    duration_ms: Date.now() - started,
    steps: stepResults,
    ...(lastImage ? { image: lastImage } : {}),
  };
}

/** Fast Windows SMTC media query/control (~10ms via warm Win32 worker). */
async function runMedia({ worker }, { action = 'status', app } = {}) {
  const valid = ['status', 'play', 'pause', 'toggle', 'next', 'prev'];
  if (!valid.includes(action)) {
    throw Object.assign(new Error('Invalid media action "' + action + '". Use one of: ' + valid.join(', ')), { code: 'INVALID_ARGS' });
  }
  if (!worker || typeof worker.media !== 'function') {
    throw Object.assign(new Error('Windows SMTC media tool requires Windows.'), { code: 'UNSUPPORTED_PLATFORM' });
  }
  return worker.media({ action, app });
}

module.exports = { inspectWindow, runActPipeline, runMedia, summarizeTree };
