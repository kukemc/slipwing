'use strict';

/**
 * Smart window resolution (PID/process-first, resilient to dynamic titles like QQ Music song names)
 * and automatic per-window interaction strategy detection & caching (self-drawn vs electron vs uia).
 */

const SELF_DRAWN_CLASSES = new Set([
  'txguifoundation', 'directuihwnd', 'qt5qwindowicon', 'qt6qwindowicon',
  'flutter_runner_win32_window', 'sdl_app', 'unitywndclass', 'unrealwindow', 'glfw30',
]);

// Versioned Qt classes such as Qt6120QWindowIcon or Qt5152QWindowIcon.
const QT_CLASS_RE = /^qt[56]\d*qwindow/i;

const SELF_DRAWN_PROCESSES = new Set([
  'qqmusic', 'cloudmusic', 'kugou', 'kuwo', 'wechat', 'weixin',
  'tim', 'dingtalk', 'feishu', 'lark', 'kwmusic', 'potplayer', 'potplayermini64',
]);

const ELECTRON_CLASSES = new Set([
  'chrome_widgetwin_1', 'chrome_widgetwin_0', 'mozillawindowclass',
  'tauri window', 'wry_webview',
]);

const ELECTRON_PROCESSES = new Set([
  'qq', 'code', 'cursor', 'orca', 'discord', 'slack', 'notion', 'obsidian',
  'spotify', 'chrome', 'msedge', 'brave', 'tabbit', 'electron', 'firefox', 'vivaldi', 'arc',
]);

function normalizeProcess(name) {
  return String(name ?? '').trim().toLowerCase().replace(/\.exe$/i, '');
}

function windowArea(win) {
  const w = Number(win?.bounds?.width ?? 0);
  const h = Number(win?.bounds?.height ?? 0);
  return Math.max(0, w) * Math.max(0, h);
}

/** Scores candidate windows so main non-minimized windows win over hidden/helper tool windows. */
function rankCandidates(candidates) {
  return [...candidates].sort((a, b) => {
    const aVis = a.visible && !a.minimized ? 1 : 0;
    const bVis = b.visible && !b.minimized ? 1 : 0;
    if (aVis !== bVis) return bVis - aVis;
    const aHasTitle = a.title?.trim() ? 1 : 0;
    const bHasTitle = b.title?.trim() ? 1 : 0;
    if (aHasTitle !== bHasTitle) return bHasTitle - aHasTitle;
    return windowArea(b) - windowArea(a);
  });
}

function matchesTitle(title, pattern) {
  const text = String(title ?? '');
  if (pattern instanceof RegExp) return pattern.test(text);
  const str = String(pattern);
  const reMatch = /^\/(.+)\/([gimsuy]*)$/.exec(str);
  if (reMatch) {
    try { return new RegExp(reMatch[1], reMatch[2]).test(text); } catch {}
  }
  return text.toLowerCase().includes(str.toLowerCase());
}

/**
 * Resolves a target window from a list-windows array.
 * Precedence:
 *   1. Exact windowId ("w-12345")
 *   2. Exact PID
 *   3. Process / app name (exact normalized match, then substring)
 *   4. Title (RegExp or case-insensitive substring)
 *   5. Combined string target (checks windowId -> numeric PID -> process -> title)
 */
function resolveWindow(windows, target) {
  const list = Array.isArray(windows) ? windows : [];
  if (!target) {
    const focused = list.find(w => w.is_focused && w.visible && !w.minimized);
    if (focused) return { window: focused, matchedBy: 'focused', candidates: [focused] };
    throw Object.assign(new Error('No window target provided and no focused window found.'), { code: 'INVALID_ARGS' });
  }

  let spec = typeof target === 'string' || typeof target === 'number' ? {} : { ...target };
  if (typeof target === 'number') {
    spec.pid = target;
  } else if (typeof target === 'string') {
    const trimmed = target.trim();
    if (/^w-\d+$/.test(trimmed)) spec.windowId = trimmed;
    else if (/^\d+$/.test(trimmed)) spec.pid = Number(trimmed);
    else spec.query = trimmed;
  }

  if (spec.windowId) {
    const hit = list.find(w => w.id === spec.windowId);
    if (!hit) throw Object.assign(new Error('Window not found: ' + spec.windowId), { code: 'WINDOW_NOT_FOUND' });
    return { window: hit, matchedBy: 'windowId', candidates: [hit] };
  }

  if (spec.pid !== undefined && spec.pid !== null && spec.pid !== '') {
    const pidNum = Number(spec.pid);
    const hits = rankCandidates(list.filter(w => Number(w.pid) === pidNum));
    if (!hits.length) throw Object.assign(new Error('No window found for PID ' + pidNum), { code: 'WINDOW_NOT_FOUND' });
    return { window: hits[0], matchedBy: 'pid', candidates: hits };
  }

  const appQuery = spec.process ?? spec.app;
  if (appQuery) {
    const norm = normalizeProcess(appQuery);
    let hits = list.filter(w => normalizeProcess(w.app_name || w.process_name) === norm);
    if (!hits.length) hits = list.filter(w => normalizeProcess(w.app_name || w.process_name).includes(norm));
    if (spec.title) hits = hits.filter(w => matchesTitle(w.title, spec.title));
    hits = rankCandidates(hits);
    if (!hits.length) {
      throw Object.assign(new Error('No window found for app/process "' + appQuery + '"' + (spec.title ? ' matching title "' + spec.title + '"' : '') + '.'), { code: 'WINDOW_NOT_FOUND' });
    }
    return { window: hits[0], matchedBy: 'process', candidates: hits };
  }

  if (spec.title) {
    const hits = rankCandidates(list.filter(w => matchesTitle(w.title, spec.title)));
    if (!hits.length) throw Object.assign(new Error('No window found matching title "' + spec.title + '".'), { code: 'WINDOW_NOT_FOUND' });
    return { window: hits[0], matchedBy: 'title', candidates: hits };
  }

  if (spec.query) {
    const norm = normalizeProcess(spec.query);
    let hits = list.filter(w => normalizeProcess(w.app_name || w.process_name) === norm);
    if (hits.length) return { window: rankCandidates(hits)[0], matchedBy: 'process', candidates: rankCandidates(hits) };
    hits = list.filter(w => normalizeProcess(w.app_name || w.process_name).includes(norm));
    if (hits.length) return { window: rankCandidates(hits)[0], matchedBy: 'process_substring', candidates: rankCandidates(hits) };
    hits = list.filter(w => matchesTitle(w.title, spec.query));
    if (hits.length) return { window: rankCandidates(hits)[0], matchedBy: 'title', candidates: rankCandidates(hits) };
    throw Object.assign(new Error('No window found matching "' + spec.query + '".'), { code: 'WINDOW_NOT_FOUND' });
  }

  throw Object.assign(new Error('Invalid window target.'), { code: 'INVALID_ARGS' });
}

function strategyKey(win) {
  return String(win?.id ?? '') + ':' + String(win?.process_instance ?? win?.pid ?? '');
}

const STRATEGY_PROFILES = {
  'self-drawn': {
    kind: 'self-drawn',
    skipUia: true,
    inspect: 'visual',
    click: 'post',
    type: 'post_or_brief_focus',
    uiaMaxDepth: 2,
  },
  electron: {
    kind: 'electron',
    skipUia: false,
    inspect: 'visual',
    click: 'post',
    type: 'brief_focus',
    uiaMaxDepth: 3,
  },
  uia: {
    kind: 'uia',
    skipUia: false,
    inspect: 'uia',
    click: 'uia',
    type: 'uia',
    uiaMaxDepth: 12,
  },
};

/**
 * Detects the fastest reliable interaction strategy for a window and optionally caches it.
 * Heuristics use Win32 class name, process name, and observed UIA snapshot density.
 */
function detectStrategy(win, { className, snapshot, cache, override } = {}) {
  if (override && STRATEGY_PROFILES[override]) {
    const profile = { ...STRATEGY_PROFILES[override], reason: 'override' };
    cache?.set(strategyKey(win), profile);
    return profile;
  }

  const key = strategyKey(win);
  if (cache?.has(key) && !snapshot && !className) return cache.get(key);

  const cls = String(className ?? win?.class_name ?? '').trim().toLowerCase();
  const proc = normalizeProcess(win?.app_name || win?.process_name);

  let kind = 'uia';
  let reason = 'default_uia';

  if (SELF_DRAWN_CLASSES.has(cls) || QT_CLASS_RE.test(cls)) {
    kind = 'self-drawn';
    reason = 'class:' + cls;
  } else if (SELF_DRAWN_PROCESSES.has(proc)) {
    kind = 'self-drawn';
    reason = 'process:' + proc;
  } else if (ELECTRON_CLASSES.has(cls)) {
    kind = 'electron';
    reason = 'class:' + cls;
  } else if (ELECTRON_PROCESSES.has(proc)) {
    kind = 'electron';
    reason = 'process:' + proc;
  }

  // Upgrade to self-drawn if a real UIA snapshot yielded an empty/titlebar-only tree.
  if (snapshot && snapshot.drawn === true) {
    kind = 'self-drawn';
    reason = 'snapshot:drawn';
  }

  const profile = { ...STRATEGY_PROFILES[kind], reason, ...(cls ? { className: cls } : {}) };
  cache?.set(key, profile);
  return profile;
}

/** Upgrades a cached window strategy when a runtime action reveals UIA or --post limitations. */
function rememberStrategy(cache, win, kind, reason) {
  if (!cache || !STRATEGY_PROFILES[kind]) return;
  cache.set(strategyKey(win), { ...STRATEGY_PROFILES[kind], reason });
}

/**
 * Ensures a target window is not minimized by silently restoring it behind the foreground window.
 * Uses the warm Win32 worker (~10-20ms) when available, falling back to window-behind.
 */
async function ensureWindowReady(win, { worker, behind, restoreMinimized = true } = {}) {
  if (!win?.minimized || !restoreMinimized) {
    return { wasMinimized: Boolean(win?.minimized), restored: false, foregroundKept: true };
  }
  if (worker && typeof worker.show === 'function') {
    try {
      const res = await worker.show(win.id);
      return { wasMinimized: true, restored: res.state === 'restored' || res.state === 'open', state: res.state, foregroundKept: Boolean(res.foreground_kept) };
    } catch {
      // Fall back to behind helper if warm worker failed
    }
  }
  if (behind && typeof behind.show === 'function') {
    const res = await behind.show(win.id);
    return { wasMinimized: true, restored: res.state === 'restored' || res.state === 'open', state: res.state, foregroundKept: Boolean(res.foreground_kept) };
  }
  return { wasMinimized: true, restored: false, foregroundKept: true };
}

module.exports = {
  resolveWindow,
  detectStrategy,
  rememberStrategy,
  ensureWindowReady,
  normalizeProcess,
  strategyKey,
  STRATEGY_PROFILES,
};
