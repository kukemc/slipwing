'use strict';

const { spawn: defaultSpawn } = require('node:child_process');
const { join } = require('node:path');

const WORKER_SCRIPT = join(__dirname, 'win-worker.ps1');
const DEFAULT_TIMEOUT_MS = 15000;

/** Extracts decimal HWND string from a Slipwing window id ("w-12345") or raw numeric handle. */
function hwndOf(id) {
  if (/^\d+$/.test(String(id))) return String(id);
  const match = /^w-(\d+)$/.exec(String(id));
  if (!match) throw Object.assign(new Error('Not a window id: ' + id), { code: 'INVALID_ARGS' });
  return match[1];
}

/**
 * Persistent warm Win32 / SMTC / System.Drawing PowerShell worker communicating over stdin/stdout NDJSON.
 * Stays alive across MCP or daemon calls so silent restore, foreground save/restore, window class lookup,
 * SMTC media control, and JPEG/grid rendering run in ~10-40ms instead of 500ms-1.4s cold PowerShell starts.
 */
function createWinWorker({
  spawn = defaultSpawn,
  scriptPath = WORKER_SCRIPT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  platform = process.platform,
  unref = false,
} = {}) {
  let child = null;
  let readyPromise = null;
  let nextId = 1;
  let buffer = '';
  const inflight = new Map();

  function failAll(err) {
    for (const [id, entry] of inflight.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      inflight.delete(id);
    }
  }

  function cleanup() {
    child = null;
    readyPromise = null;
    buffer = '';
  }

  function start() {
    if (readyPromise) return readyPromise;
    if (platform !== 'win32' && spawn === defaultSpawn) {
      return Promise.reject(Object.assign(new Error('Warm Win32 worker requires Windows.'), { code: 'UNSUPPORTED_PLATFORM' }));
    }
    readyPromise = new Promise((resolve, reject) => {
      const proc = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child = proc;
      if (unref && typeof proc.unref === 'function') proc.unref();
      let ready = false;
      const startTimer = setTimeout(() => {
        if (!ready) {
          try { proc.kill(); } catch {}
          cleanup();
          reject(new Error('Win32 worker timed out waiting for ready signal.'));
        }
      }, timeoutMs);

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (!ready && msg.ready) {
            ready = true;
            clearTimeout(startTimer);
            resolve(proc);
            continue;
          }
          const entry = inflight.get(msg.id);
          if (!entry) continue;
          clearTimeout(entry.timer);
          inflight.delete(msg.id);
          if (msg.ok) entry.resolve(msg.data);
          else entry.reject(new Error(msg.error || 'Win32 worker error'));
        }
      });

      proc.on('error', err => {
        clearTimeout(startTimer);
        cleanup();
        if (!ready) reject(err);
        failAll(err);
      });

      proc.on('close', code => {
        clearTimeout(startTimer);
        cleanup();
        const err = new Error('Win32 worker exited unexpectedly (code ' + code + ').');
        if (!ready) reject(err);
        failAll(err);
      });
    });
    return readyPromise;
  }

  async function call(op, payload = {}, { timeout = timeoutMs } = {}) {
    const proc = await start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        inflight.delete(id);
        reject(new Error('Win32 worker timed out on op: ' + op));
      }, timeout);
      inflight.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ id, op, ...payload }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        inflight.delete(id);
        reject(err);
      }
    });
  }

  async function close() {
    if (!child) return;
    const proc = child;
    try {
      await call('exit', {}, { timeout: 1500 });
    } catch {
      // Fall through and force the child down.
    } finally {
      // A worker that ignores exit keeps its stdio pipes open, which keeps this Node process alive.
      try { proc.stdin.end(); } catch {}
      try { proc.kill(); } catch {}
      cleanup();
    }
  }

  return {
    isAlive: () => Boolean(child && !child.killed),
    call,
    ping: () => call('ping'),
    show: id => call('show', { hwnd: hwndOf(id) }),
    hide: ids => call('hide', { hwnds: ids.map(hwndOf) }),
    getForeground: () => call('foreground'),
    setForeground: hwnd => call('set_foreground', { hwnd: hwndOf(hwnd) }),
    listWindows: () => call('list_windows'),
    getWindowClass: id => call('window_class', { hwnd: hwndOf(id) }),
    fastType: ({ hwnd, text = '', clear = false, submit = false, restoreFocus = true } = {}) => call('fast_type', {
      hwnd: hwndOf(hwnd),
      text: String(text ?? ''),
      clear: Boolean(clear),
      submit: Boolean(submit),
      restoreFocus: restoreFocus !== false,
    }),
    postScroll: ({ hwnd, x, y, delta = -360, horizontal = false } = {}) => call('post_scroll', {
      hwnd: hwndOf(hwnd),
      x: Math.round(Number(x)),
      y: Math.round(Number(y)),
      delta: Math.round(Number(delta ?? -360)),
      horizontal: Boolean(horizontal),
    }),
    postHover: ({ hwnd, x, y } = {}) => call('post_hover', {
      hwnd: hwndOf(hwnd),
      x: Math.round(Number(x)),
      y: Math.round(Number(y)),
    }),
    media: ({ action = 'status', app } = {}) => call('media', { action, ...(app ? { app } : {}) }),
    processImage: opts => call('process_image', opts),
    postClick: ({ hwnd, x, y, button = 'left', count = 1 } = {}) => call('post_click', {
      hwnd: hwndOf(hwnd),
      x: Math.round(Number(x)),
      y: Math.round(Number(y)),
      button: button || 'left',
      count: Number(count) > 0 ? Number(count) : 1,
    }),
    captureWindow: ({
      hwnd,
      maxWidth = 800,
      grid = true,
      gridStep = 100,
      quality = 48,
      targetKb = 45,
      format = 'jpeg',
      waitSettled = false,
      settleTimeoutMs,
      settlePollMs,
      settleThreshold,
      settleMinWaitMs,
    } = {}) => {
      const wait = Boolean(waitSettled);
      const stTimeout = settleTimeoutMs !== undefined && settleTimeoutMs !== null
        ? Math.max(200, Math.min(10000, Math.round(Number(settleTimeoutMs))))
        : undefined;
      const callTimeout = wait ? Math.max(timeoutMs, (stTimeout ?? 2000) + 10000) : timeoutMs;
      return call('capture_window', {
        hwnd: hwndOf(hwnd),
        maxWidth: Number(maxWidth) > 0 ? Math.round(Number(maxWidth)) : 800,
        grid: Boolean(grid),
        gridStep: Number(gridStep) > 0 ? Math.round(Number(gridStep)) : 100,
        quality: Number(quality) > 0 ? Math.round(Number(quality)) : 48,
        targetKb: targetKb === undefined || targetKb === null ? 45 : Math.max(0, Math.round(Number(targetKb))),
        format: format || 'jpeg',
        waitSettled: wait,
        ...(stTimeout !== undefined ? { settleTimeoutMs: stTimeout } : {}),
        ...(settlePollMs !== undefined && settlePollMs !== null ? { settlePollMs: Math.max(50, Math.min(1000, Math.round(Number(settlePollMs)))) } : {}),
        ...(settleThreshold !== undefined && settleThreshold !== null ? { settleThreshold: Number(settleThreshold) } : {}),
        ...(settleMinWaitMs !== undefined && settleMinWaitMs !== null ? { settleMinWaitMs: Math.max(0, Math.round(Number(settleMinWaitMs))) } : {}),
      }, { timeout: callTimeout });
    },
    msaaTree: ({ hwnd, maxNodes = 120, maxDepth = 10, timeoutMs: msaaTimeoutMs = 400, query = '' } = {}) => {
      const budget = Math.max(50, Math.min(5000, Math.round(Number(msaaTimeoutMs) || 400)));
      return call('msaa_tree', {
        hwnd: hwndOf(hwnd),
        maxNodes: Number(maxNodes) > 0 ? Math.round(Number(maxNodes)) : 120,
        maxDepth: Number(maxDepth) > 0 ? Math.round(Number(maxDepth)) : 10,
        timeoutMs: budget,
        query: query ? String(query) : '',
      }, { timeout: Math.max(timeoutMs, budget + 5000) });
    },
    close,
  };
}

module.exports = { createWinWorker, hwndOf, WORKER_SCRIPT };
