'use strict';

const { execFile } = require('node:child_process');
const { join } = require('node:path');

const SCRIPT = join(__dirname, 'window-behind.ps1');
const WAIT_MS = 15000;

/** The window handle in a window id from list-windows: `w-` and the handle in decimal. */
const handle = id => {
  const match = /^w-(\d+)$/.exec(String(id));
  if (!match) throw Object.assign(new Error('Not a window id: ' + id), { code: 'INVALID_ARGS' });
  return match[1];
};

/**
 * Opening a minimized window behind the others and minimizing it again, without activating any window. agent-desktop's
 * own restore activates the window and its minimize activates the next one, so this goes through user32 directly.
 * Uses the persistent warm Win32 worker (~10-20 ms) when supplied, falling back to a one-shot PowerShell call (~1.4 s).
 */
function createBehind({ run = execFile, worker } = {}) {
  const helper = args => new Promise((resolve, reject) => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
      { windowsHide: true, timeout: WAIT_MS, encoding: 'utf8' }, (err, out) => {
        if (err) return reject(err);
        try { resolve(JSON.parse(String(out).trim().split(/\r?\n/).pop())); } catch { reject(new Error('The window helper gave no answer.')); }
      });
  });
  return {
    show: id => {
      const h = handle(id);
      if (worker && typeof worker.show === 'function') {
        return worker.show(id).catch(() => helper(['-Show', h]));
      }
      return helper(['-Show', h]);
    },
    hide: ids => {
      const handles = ids.map(handle);
      if (worker && typeof worker.hide === 'function') {
        return worker.hide(ids).catch(() => helper(['-Hide', handles.join(',')]));
      }
      return helper(['-Hide', handles.join(',')]);
    },
  };
}

module.exports = { createBehind };
