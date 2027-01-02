'use strict';

const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const { COMMAND_OPTIONS } = require('./cli-options');
const { stateDir } = require('./routine-store');
const { INSTRUCTIONS, guideText } = require('./mcp-guide');
const { parts } = require('./skill-command');
const { bundle } = require('./bundle-version');
const { createWinWorker } = require('./win-worker');
const { createBehind } = require('./window-behind');
const { inspectWindow, runActPipeline, runMedia } = require('./desktop-act');
const { serveHttp } = require('./mcp-http');

/**
 * MCP server (stdio and Streamable HTTP) for Slipwing.
 * Workflow tools run through the CLI surface so refusals and preferences stay identical.
 * Fast desktop tools (desktop_inspect, desktop_act, desktop_media) run in-process against a shared
 * persistent warm Win32 worker and window strategy cache, returning inline MCP image blocks.
 */
const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_CONCURRENT_CALLS = 4;
const WAIT_DEFAULT_MS = 50000;
const MODES = ['background', 'watch', 'record', 'direct'];
const BROWSERS = ['clean', 'chrome', 'space'];

const text = description => ({ type: 'string', description });
const flag = description => ({ type: 'boolean', description });
const number = description => ({ type: 'integer', minimum: 1, description });
const json = description => ({ type: 'object', description, additionalProperties: true });

const RUN_SHARED = {
  mode: { type: 'string', enum: MODES, description: 'How the user sees the work: background (default, mouse and keyboard untouched), watch (on screen at a human pace, amber pointer), record (on screen at a human pace, the user\'s own pointer), direct (real input whenever a step needs it). Leave it out unless the user asked for one; saved preferences apply otherwise.' },
  browser: { type: 'string', enum: BROWSERS, description: 'Which browser web steps use, separate from mode: clean (a private window with no sign-ins), chrome (the user\'s own Chrome with their sign-ins, in its own tab; it stays behind unless mode puts work on screen; workflow_connect once), space (the agent\'s own profile signed in once). Leave it out to use the saved preference.' },
  session: text('A named agent-browser session instead of browser; never one that was connected to the user\'s Chrome.'),
  allow_input: flag('Let steps use the real mouse and keyboard. Only after the user agreed in this chat, or said so in this request.'),
  allow_final: flag('Let send, submit, pay, delete and post steps go through. Only when the user asked for that step in this request or agreed in this chat.'),
  args: json('Values the script reads as args.NAME.'),
  timeout_ms: number('How long the script may run, default 120000.'),
  detach: flag('Hand the work to the resident host and get a job id at once; follow it with workflow_job (action wait). Use it for work longer than about 20 seconds.'),
};

const TARGET_PROPS = {
  window: text('Exact window id (e.g. w-12345).'),
  pid: number('Target process PID (preferred over volatile titles).'),
  app: text('Target app or process name (case-insensitive, .exe optional, e.g. QQMusic, QQ, Code).'),
  title: text('Window title substring or /regex/flags fallback.'),
};

const TOOLS = [
  { name: 'workflow_guide', command: ['skill'], optional: ['part'], local: true, description: 'Read-only. Returns the Slipwing guide as Markdown: which tool does what the guide writes as a command, the order of routes from fastest to slowest, the script helpers, and the rules for the mouse, keyboard and final steps. Read it once before the first workflow_run; part reads one of the other parts it names.',
    properties: { part: { type: 'string', enum: parts(), description: 'A part of the guide: chrome, desktop, human, jobs, routines or watches. Leave it out for the main part.' } } },
  { name: 'desktop_inspect', command: ['inspect'], inProcess: true, description: 'Use this FIRST to see any desktop window. For named controls without an image, set mode: "msaa" (optional msaa_query); this supports both self-drawn apps and Electron/Chromium apps such as QQ NT, whose default inspection returns only an image. By default returns a fast ~160ms compact (~36KB) inline JPEG with a window-pixel coordinate grid (grid: true by default). On self-drawn apps (QQ Music, DirectUI, etc.), automatically scans Windows MSAA (oleacc.dll) and returns msaa_controls with exact control names and window-relative (cx, cy) alongside the grid image; for offscreen web regions not in MSAA, read exact (x, y) from the grid instead of OCR. Resolves the window by window id, PID, app/process name, or title; silently restores minimized windows behind the foreground; auto-detects strategy (self-drawn, electron, uia). After opening a page that loads over the network, set wait_settled: true so a grey skeleton screen is not returned.',
    properties: {
      ...TARGET_PROPS,
      mode: { type: 'string', enum: ['auto', 'visual', 'uia', 'msaa', 'both'], description: 'Inspection mode: auto (default, picks visual for self-drawn/Electron and uia for standard apps), visual, uia, msaa (zero-image named controls for self-drawn apps and Electron/Chromium apps such as QQ NT), or both.' },
      msaa_query: text('Optional case-insensitive substring filter for MSAA control names (works with mode: "msaa" or auto MSAA scan).'),
      ocr: flag('Run OCR on the captured screenshot and return text lines with bounds.'),
      grid: flag('Draw a window-pixel coordinate grid overlay on the returned image (default true).'),
      grid_step: number('Coordinate grid spacing in window pixels (default 100).'),
      max_width: number('Max output image width in pixels (default 800).'),
      format: { type: 'string', enum: ['jpeg', 'png'], description: 'Image format (default jpeg on Windows, png fallback).' },
      quality: number('JPEG quality 1-100 (default 48).'),
      target_kb: number('Target max inline JPEG size in KB (default 45; adaptive quality down to 22).'),
      wait_settled: flag('Wait until the window stops actively rendering (e.g. skeleton loaders finish) before capturing. Default false.'),
      settle_timeout_ms: number('Max ms to wait for frame stability when wait_settled is true (default 2000, range 200-10000).'),
      max_depth: number('Max UIA snapshot depth override.'),
      restore_minimized: flag('Silently restore the target window behind the foreground if minimized (default true).'),
      re_minimize: flag('Re-minimize the window after inspection if it was minimized.'),
      strategy: { type: 'string', enum: ['self-drawn', 'electron', 'uia'], description: 'Optional strategy override.' },
    } },
  { name: 'desktop_act', command: ['act'], inProcess: true, description: 'Primary tool for ALL interactive desktop clicks, typing, navigation, and verification (1-5ms native Win32 background clicks). On self-drawn apps (e.g. QQ Music) and Electron/Chromium apps (e.g. QQ NT), { action: "click", name: "..." } resolves named controls directly and clicks via win32_post, and { action: "click", x, y } from the desktop_inspect grid handles offscreen/canvas regions; avoid OCR text clicks on Chinese UIs. Set final_inspect: true and wait_settled: true when clicking into network-loaded pages so you never get a grey skeleton screen. When playing a specific track, verify active.title via SMTC media, e.g. { action: "verify", media: { status: "Playing", titleContains: "SONG" } }, rather than only status: "Playing". Resolves the target window once (PID/process-first), silently restores it if minimized, and auto-routes clicks/typing/keys per window strategy.',
    properties: {
      ...TARGET_PROPS,
      steps: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Ordered steps to execute. Each step has action: inspect|view|click|scroll|hover|type|press|wait|verify|media and its step fields (e.g. x/y, count, delta, lines, direction: "up"|"down"|"left"|"right", horizontal, text, clear, submit, ref, name, key, ms, titleContains, ocrContains, pixelChange, pixelRegion, media: { status, titleContains, artistContains, timeoutMs, pollMs }). For clicks prefer name (MSAA/UIA) or x/y from the desktop_inspect grid.' },
      restore_minimized: flag('Silently restore minimized target behind foreground (default true).'),
      re_minimize: flag('Re-minimize target after pipeline finishes if it started minimized.'),
      allow_brief_focus: flag('Allow saving foreground, briefly focusing to type in Electron/custom inputs, and immediately restoring foreground (default true).'),
      strategy: { type: 'string', enum: ['self-drawn', 'electron', 'uia'], description: 'Optional strategy override.' },
      final_inspect: flag('Capture and return a final inline screenshot (with optional grid) after all steps complete.'),
      grid: flag('Draw coordinate grid on captured images (default true).'),
      grid_step: number('Coordinate grid spacing in window pixels (default 100).'),
      max_width: number('Max output image width in pixels (default 800).'),
      format: { type: 'string', enum: ['jpeg', 'png'], description: 'Image format (default jpeg on Windows, png fallback).' },
      quality: number('JPEG quality 1-100 (default 48).'),
      target_kb: number('Target max inline JPEG size in KB (default 45; adaptive quality down to 22).'),
      wait_settled: flag('Wait until the window stops actively rendering (e.g. skeleton loaders finish) before capturing inspect/final_inspect screenshots. Default false.'),
      settle_timeout_ms: number('Max ms to wait for frame stability when wait_settled is true (default 2000, range 200-10000).'),
    }, required: ['steps'] },
  { name: 'desktop_media', command: ['media'], inProcess: true, description: 'Always use this first for media playback status/play/pause/next/prev (~15ms warm) without touching the UI, and verify active.title when confirming a specific song: status "Playing" alone does not prove the requested track is playing. Optional app filter (e.g. QQMusic).',
    properties: {
      action: { type: 'string', enum: ['status', 'play', 'pause', 'toggle', 'next', 'prev'], description: 'Media action (default status).' },
      app: text('Optional app filter matching SourceAppUserModelId (e.g. QQMusic, Spotify).'),
    } },
  { name: 'workflow_run', command: ['run'], description: 'For reusable scripted routines and browser automation: one JavaScript script that does many web and desktop steps in one call (web.*, desktop.*, visible.*). NOT for one-off desktop clicks, typing or navigation: use desktop_inspect + desktop_act for those, which are far faster and take pixel coordinates directly. Write the whole task as one script; return the value you need. Use args for values that change. save keeps a script that succeeded as a named routine.',
    properties: { script: text('The script body (JavaScript, top-level await allowed).'), ...RUN_SHARED,
      save: text('Save the script as a routine under this name after it succeeds.'), about: text('One sentence on what the saved routine does.'),
      params: json('For save: argument name to a short description of what it is.'), replace: flag('For save: replace a routine with the same name.') },
    required: ['script'] },
  { name: 'workflow_routine_list', command: ['routine', 'list'], description: 'List saved routines, one line each, optionally filtered by app, site or words. Check this before writing a new script.', properties: { for: text('Filter text: a site host, window name or words.') } },
  { name: 'workflow_routine_show', command: ['routine', 'show'], positional: ['name'], description: 'Show a saved routine: its arguments, steps and script.', properties: { name: text('Routine name.') }, required: ['name'] },
  { name: 'workflow_routine_run', command: ['routine', 'run'], positional: ['name'], description: 'Run a saved routine. It stops at the first step whose effect differs from the saved runs (EFFECT_MISMATCH); then finish the rest with workflow_run.', properties: { name: text('Routine name.'), ...RUN_SHARED }, required: ['name'] },
  { name: 'workflow_routine_manage', command: ['routine'], description: 'Remove a saved routine (ask the user first), or manage standing approvals: allow only after the user said in this chat that this routine may always do its final steps; permissions lists trusted routines and protected apps and sites; revoke takes the trust back.',
    properties: { action: { type: 'string', enum: ['remove', 'allow', 'permissions', 'revoke'] }, name: text('Routine name; not for permissions.') }, required: ['action'] },
  { name: 'workflow_prefs', command: ['prefs'], description: 'Read-only. Shows the way of working that applies in a folder (mode, pointer and browser) and where each value comes from: this run, the routine, the project folder, everywhere, or the built-in default. Use it when the user asks how Slipwing is set up; workflow_prefs_set changes a value and workflow_prefs_unset forgets one.', properties: { dir: text('Show it for this folder instead of the server\'s working folder.') } },
  { name: 'workflow_prefs_set', command: ['prefs', 'set'], description: 'Remember how the user wants to work, only when the user said so ("from now on in this project ...", "from now on ...", "this routine always ..."). Writes the user\'s own settings file and returns what changed and what applies now. Tell the user what changed and that workflow_prefs_unset undoes it.',
    properties: { mode: { type: 'string', enum: MODES, description: 'The way of working: background, watch, record or direct, as in workflow_run.' }, pointer: text('amber, red, green, off, or the path of a square PNG.'), browser: { type: 'string', enum: BROWSERS, description: 'Where web steps run: clean, chrome or space, as in workflow_run.' },
      scope: { type: 'string', enum: ['project', 'always', 'routine'], description: 'project: the folder in dir; always: everywhere; routine: the routine named in routine.' },
      dir: text('The project folder (scope project).'), routine: text('The routine name (scope routine).') }, required: ['scope'] },
  { name: 'workflow_prefs_unset', command: ['prefs', 'unset'], description: 'Forget saved settings in one scope, so the next one applies again: a routine, then the project folder, then everywhere, then the built-in default. Use it only when the user asks to undo a setting. Returns what was removed and what applies now; tell the user.',
    properties: { keys: { type: 'array', items: { type: 'string', enum: ['mode', 'pointer', 'browser'] }, description: 'The settings to forget.' }, scope: { type: 'string', enum: ['project', 'always', 'routine'], description: 'project: the folder in dir; always: everywhere; routine: the routine named in routine.' }, dir: text('The project folder (scope project).'), routine: text('The routine name (scope routine).') }, required: ['keys', 'scope'] },
  { name: 'workflow_job', command: ['job'], description: 'Follow and fix work started with detach. list shows every job and show one; wait returns when the job finishes or needs you (state done, waiting with reason fix, approval, hands or user, failed), so call it again while it is still running; stop cancels it; report gives its steps; retry, do and skip fix a failed step. approve lets a waiting final step through and grant lends the mouse and keyboard, both only after the user agreed in this chat. For something that has not happened yet, use workflow_watch.',
    properties: { action: { type: 'string', enum: ['list', 'show', 'wait', 'stop', 'report', 'retry', 'do', 'skip', 'approve', 'grant'], description: 'What to do with the job; every action takes id except list, and grant with all.' }, id: text('Job id.'),
      timeout_ms: number('For wait: how long to wait, default 50000.'), target: text('For retry: the name to use now.'), options: json('For retry: step options such as {"timeout": 15000}.'),
      patch: text('For do: a script to run before the failed step is tried again. It sees args, scene and the helpers, not the script\'s variables.'), value: { description: 'For skip: the value the skipped step returns.' },
      seconds: number('For grant: how long the job may use the mouse and keyboard.'), all: flag('For grant: every job waiting for the hands.') }, required: ['action'] },
  { name: 'workflow_watch', command: ['watch'], description: 'Let the resident host watch for something that has not happened yet, then tell you or start a routine: a window opening or closing, text in a window, a notification, a file finishing. add returns an id at once; wait returns when it fires; list and show report watches; remove ends one. Watch only windows and notifications the user named. To follow work you started, use workflow_job.',
    properties: { action: { type: 'string', enum: ['add', 'list', 'show', 'wait', 'remove'], description: 'add takes one of window, text with in, notification or file; show, wait and remove take id.' }, id: text('Watch id.'), window: text('Window title part.'), text: text('Text to watch for (with in).'),
      in: text('Window whose text to watch.'), gone: flag('Fire when it goes away instead.'), notification: text('Notification text part.'), file: text('File path that should finish downloading.'),
      then: text('Routine to start when it fires.'), args: json('Arguments for then; {match}, {file}, {title} are filled in.'), allow_final: flag('The user agreed now to the routine\'s final steps.'),
      timeout_ms: number('For wait: how long to wait, default 50000.') }, required: ['action'] },
  { name: 'workflow_read_url', command: ['read'], description: 'Read-only. The text of a public web page, from a plain request and a background browser with no sign-ins, whichever answers fully first; nothing is clicked. Fastest when only the text is needed. For a page behind the user\'s sign-in, or one that needs clicks or typing, use workflow_run.', properties: { url: text('http or https address.') }, required: ['url'] },
  { name: 'workflow_current', command: ['current'], description: 'Read-only. The page in one of the user\'s Chrome windows: address, text and a page handle, and whether it is reachable in the background (route web) or only with the real mouse and keyboard (route desktop). Use it when the user says "this page" or "the page I have open".', properties: { window: text('Window id from a desktop read.'), visible: flag('Bind the visible tab for the real mouse and keyboard only.') } },
  { name: 'workflow_connect', command: ['connect'], description: 'Connect to the user\'s running Chrome once, so browser chrome works in the background. Chrome shows an approval prompt the user must accept; tell them first.', properties: { cdp: text('A DevTools address instead of finding the running Chrome.') } },
];

/** Maps each tool argument to the command-line option it becomes. */
const OPTION_OF = {
  allow_input: 'allow-input', allow_final: 'allow-final', timeout_ms: 'timeout-ms', detach: 'detach', session: 'session', mode: 'mode', save: 'save', about: 'about',
  replace: 'replace', for: 'for', dir: 'dir', target: 'target', all: 'all', window: 'window', text: 'text', in: 'in', gone: 'gone', notification: 'notification',
  file: 'file', then: 'then', url: 'url', visible: 'visible', cdp: 'cdp',
  pid: 'pid', app: 'app', title: 'title', msaa_query: 'msaa-query', ocr: 'ocr', grid: 'grid', grid_step: 'grid-step', max_width: 'max-width', format: 'format', quality: 'quality', target_kb: 'target-kb',
  max_depth: 'max-depth', restore_minimized: 'restore-minimized', re_minimize: 're-minimize', strategy: 'strategy',
  allow_brief_focus: 'allow-brief-focus', final_inspect: 'final-inspect', wait_settled: 'wait-settled', settle_timeout_ms: 'settle-timeout-ms', action: 'action',
};

function invalid(message) {
  return Object.assign(new Error(message), { invalid: true });
}

/** Writes a value the command reads from a file; the server removes it after the call. */
function tempFile(files, extension, content) {
  const dir = join(stateDir(), 'mcp');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, randomUUID() + extension);
  writeFileSync(path, content, 'utf8');
  files.push(path);
  return path;
}

/** The command line for one tool call, and the temporary files it uses. */
function toArgv(tool, input) {
  for (const name of Object.keys(input)) {
    if (!Object.hasOwn(tool.properties, name)) throw invalid(tool.name + ' has no argument ' + name + '.');
  }
  const files = [];
  const argv = [...tool.command];
  const command = tool.command[0];
  const allowed = new Set(COMMAND_OPTIONS[command]);
  const add = (option, value) => {
    if (!allowed.has(option)) throw invalid(tool.name + ' cannot pass --' + option + '.');
    if (value === true) argv.push('--' + option);
    else if (value !== false && value !== undefined && value !== null) argv.push('--' + option, String(value));
  };
  for (const name of tool.positional ?? []) {
    if (typeof input[name] !== 'string' || !input[name]) throw invalid(tool.name + ' needs ' + name + '.');
    argv.push(input[name]);
  }
  for (const name of tool.optional ?? []) if (input[name] !== undefined) argv.push(String(input[name]));
  if (tool.name === 'workflow_routine_manage') {
    if (!input.action) throw invalid(tool.name + ' needs action.');
    if (input.action !== 'permissions' && !input.name) throw invalid(tool.name + ' needs name for ' + input.action + '.');
    argv.push(input.action, ...(input.action !== 'permissions' ? [input.name] : []));
  }
  if (tool.name === 'workflow_job' || tool.name === 'workflow_watch') {
    if (!input.action) throw invalid(tool.name + ' needs action.');
    argv.push(input.action);
    if (input.id) argv.push(input.id);
    if (input.action === 'wait') add('timeout-ms', input.timeout_ms ?? WAIT_DEFAULT_MS);
  }
  if (tool.name === 'workflow_prefs_set' || tool.name === 'workflow_prefs_unset') {
    if (tool.name === 'workflow_prefs_set') {
      const pairs = ['mode', 'pointer', 'browser'].filter(key => input[key] !== undefined).map(key => key + '=' + input[key]);
      if (!pairs.length) throw invalid('workflow_prefs_set needs at least one of mode, pointer, browser.');
      argv.push(...pairs);
    } else {
      if (!Array.isArray(input.keys) || !input.keys.length) throw invalid('workflow_prefs_unset needs keys.');
      argv.push(...input.keys);
    }
    if (input.scope === 'always') add('always', true);
    else if (input.scope === 'routine') add('routine', input.routine);
    else if (input.scope === 'project') { if (input.dir) add('dir', input.dir); else add('project', true); }
    else throw invalid('scope is project, always or routine.');
  }
  for (const fixed of tool.fixed ?? []) argv.push(fixed);
  if (input.script !== undefined) add('file', tempFile(files, '.js', String(input.script)));
  if (input.args !== undefined) add('args-file', tempFile(files, '.json', JSON.stringify(input.args)));
  if (input.steps !== undefined) add('steps-file', tempFile(files, '.json', JSON.stringify(input.steps)));
  if (input.patch !== undefined) add('file', tempFile(files, '.js', String(input.patch)));
  if (input.options !== undefined) add('options', JSON.stringify(input.options));
  if (input.value !== undefined) add('value', JSON.stringify(input.value));
  if (input.seconds !== undefined) add('for', input.seconds);
  if (input.params !== undefined) for (const [name, about] of Object.entries(input.params)) add('param', name + '=' + about);
  if (input.browser === 'chrome') add('chrome', true);
  if (input.browser === 'space') add('space', true);
  const handled = new Set([
    'script', 'args', 'steps', 'patch', 'options', 'value', 'seconds', 'params', 'browser', 'id', 'keys', 'scope', 'pointer',
    ...(tool.positional ?? []), ...(tool.optional ?? []),
    ...(tool.name === 'desktop_media' ? [] : ['action']),
    ...(tool.name === 'workflow_routine_manage' ? ['name'] : []),
    ...(tool.name === 'workflow_prefs_set' ? ['mode', 'routine', 'dir'] : []),
    ...(tool.name === 'workflow_prefs_unset' ? ['routine', 'dir'] : []),
  ]);
  for (const [name, value] of Object.entries(input)) {
    if (handled.has(name) || (name === 'timeout_ms' && input.action === 'wait')) continue;
    if (!Object.hasOwn(tool.properties, name)) throw invalid(tool.name + ' has no argument ' + name + '.');
    add(OPTION_OF[name] ?? name, value);
  }
  return { argv, files };
}

function defaultNativeBinary() {
  return process.env.AGENT_DESKTOP_BIN ?? join(__dirname, '..', 'bin', 'agent-desktop-win32-' + process.arch + '.exe');
}

function createAsyncNativeRunner(binary = defaultNativeBinary()) {
  return (args, { timeout = 15000 } = {}) => new Promise((resolve, reject) => {
    const maxBuffer = args[0] === 'screenshot' ? 96 * 1024 * 1024 : 8 * 1024 * 1024;
    execFile(binary, args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer }, (err, stdout) => {
      const out = stdout || err?.stdout;
      if (!out) return reject(new Error('Cannot execute ' + basename(binary) + ' (' + (err?.code ?? 'command failed') + ')'));
      let reply;
      try { reply = JSON.parse(out); } catch { return reject(new Error('Invalid JSON from ' + basename(binary))); }
      if (!(reply.ok ?? reply.success)) {
        const message = reply.error?.message ?? reply.error ?? 'Command refused';
        const error = new Error(String(message));
        if (reply.error?.code) Object.assign(error, { code: reply.error.code, details: reply.error.details });
        return reject(error);
      }
      resolve(reply.data);
    });
  });
}

function buildTarget(input) {
  if (input.window || input.pid || input.app || input.title) {
    return {
      ...(input.window ? { windowId: input.window } : {}),
      ...(input.pid ? { pid: input.pid } : {}),
      ...(input.app ? { app: input.app } : {}),
      ...(input.title ? { title: input.title } : {}),
    };
  }
  return undefined;
}

/** Formats an in-process smart tool result, attaching inline MCP image blocks when present. */
function formatSmartResult(data) {
  const image = data?.image;
  const clean = image ? { ...data, image: undefined, image_meta: { mimeType: image.mimeType, width: image.width, height: image.height, windowWidth: image.windowWidth, windowHeight: image.windowHeight, ...(image.bytes !== undefined ? { bytes: image.bytes } : {}), ...(image.quality !== undefined ? { quality: image.quality } : {}), ...(image.via ? { via: image.via } : {}), ...(image.gridStep ? { gridStep: image.gridStep } : {}), ...(image.settled !== undefined ? { settled: image.settled } : {}), ...(image.settle_ms !== undefined ? { settle_ms: image.settle_ms } : {}), ...(image.frames_checked !== undefined ? { frames_checked: image.frames_checked } : {}) } } : data;
  if (clean && Object.hasOwn(clean, 'image') && clean.image === undefined) delete clean.image;
  const envelope = { ok: true, data: clean };
  const content = [{ type: 'text', text: JSON.stringify(envelope) }];
  if (image?.data && image?.mimeType) {
    content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
  }
  return { content, structuredContent: envelope, isError: false };
}

/** Runs one workflow command and turns its envelope into an MCP tool result. */
function runCommand({ workflowPath, argv, register }) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [workflowPath, ...argv], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    register?.(child);
    const out = [], err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('close', code => {
      const stdout = Buffer.concat(out).toString('utf8').trim();
      const stderr = Buffer.concat(err).toString('utf8').trim();
      const last = (stdout || stderr).split('\n').reverse().find(line => line.startsWith('{'));
      let envelope;
      try { envelope = last ? JSON.parse(last) : undefined; } catch { envelope = undefined; }
      if (!envelope) { resolve({ content: [{ type: 'text', text: (stderr || stdout || 'The command ended without a reply (exit ' + code + ').') }], isError: true }); return; }
      resolve({ content: [{ type: 'text', text: JSON.stringify(envelope) }], structuredContent: envelope, isError: envelope.ok !== true });
    });
    child.on('error', error => resolve({ content: [{ type: 'text', text: error.message }], isError: true }));
  });
}

function definition(tool) {
  return { name: tool.name, description: tool.description,
    inputSchema: { type: 'object', properties: tool.properties, ...(tool.required ? { required: tool.required } : {}), additionalProperties: false } };
}

function initialize(params) {
  const version = LEGACY_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : LEGACY_VERSIONS[0];
  return { protocolVersion: version, capabilities: { tools: {} }, serverInfo: serverInfo(), instructions: INSTRUCTIONS };
}

/** The version of the Slipwing bundle. */
function serverInfo() {
  return { name: 'slipwing', version: bundle().version };
}

/** workflow_guide answers from the guide files and the helper list, without starting a command. */
function guideResult(input) {
  try {
    const textOut = guideText(input.part ?? 'main', input.part ? '' : require('./script-run').api);
    return { content: [{ type: 'text', text: textOut }], isError: false };
  } catch (error) {
    return { content: [{ type: 'text', text: error.message }], isError: true };
  }
}

/**
 * Shared JSON-RPC 2.0 dispatcher used by both stdio MCP and Streamable HTTP MCP.
 * Keeps one warm Win32 worker and window strategy cache alive across requests.
 */
function createDispatcher({ workflowPath, ad, worker, behind, strategyCache = new Map() } = {}) {
  const running = new Map();
  const ownWorker = worker ?? (process.platform === 'win32' ? createWinWorker() : null);
  const effectiveBehind = behind ?? createBehind({ worker: ownWorker });
  const effectiveAd = ad ?? createAsyncNativeRunner();

  async function runInProcess(tool, input) {
    const deps = { ad: effectiveAd, worker: ownWorker, behind: effectiveBehind, strategyCache };
    try {
      if (tool.name === 'desktop_inspect') {
        const data = await inspectWindow(deps, {
          target: buildTarget(input),
          mode: input.mode,
          msaaQuery: input.msaa_query,
          ocr: input.ocr,
          grid: input.grid,
          gridStep: input.grid_step,
          maxWidth: input.max_width,
          format: input.format,
          quality: input.quality,
          targetKb: input.target_kb,
          waitSettled: input.wait_settled,
          settleTimeoutMs: input.settle_timeout_ms,
          maxDepth: input.max_depth,
          restoreMinimized: input.restore_minimized,
          reMinimize: input.re_minimize,
          strategy: input.strategy,
        });
        return formatSmartResult(data);
      }
      if (tool.name === 'desktop_act') {
        const data = await runActPipeline(deps, {
          target: buildTarget(input),
          steps: input.steps,
          restoreMinimized: input.restore_minimized,
          reMinimize: input.re_minimize,
          allowBriefFocus: input.allow_brief_focus,
          strategy: input.strategy,
          finalInspect: input.final_inspect,
          grid: input.grid,
          gridStep: input.grid_step,
          maxWidth: input.max_width,
          format: input.format,
          quality: input.quality,
          targetKb: input.target_kb,
          waitSettled: input.wait_settled,
          settleTimeoutMs: input.settle_timeout_ms,
        });
        return formatSmartResult(data);
      }
      if (tool.name === 'desktop_media') {
        const data = await runMedia(deps, { action: input.action ?? 'status', app: input.app });
        return formatSmartResult(data);
      }
      throw invalid('Unsupported in-process tool: ' + tool.name);
    } catch (error) {
      const envelope = { ok: false, error: error.message, code: error.code ?? 'INTERNAL_ERROR', ...(error.details ? { details: error.details } : {}) };
      return { content: [{ type: 'text', text: JSON.stringify(envelope) }], structuredContent: envelope, isError: true };
    }
  }

  async function handle(message) {
    if (message.method === 'notifications/cancelled') {
      running.get(JSON.stringify(message.params?.requestId))?.kill();
      return undefined;
    }
    if (message.id === undefined) return undefined;
    const { id, method, params = {} } = message;
    const reply = result => ({ jsonrpc: '2.0', id, result: { ...result, resultType: 'complete' } });
    const fail = (code, msg) => ({ jsonrpc: '2.0', id, error: { code, message: msg } });

    if (method === 'initialize') return reply(initialize(params));
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS.map(definition) });
    if (method !== 'tools/call') return fail(-32601, 'Method not found: ' + method);

    const tool = TOOLS.find(t => t.name === params.name);
    if (!tool) return fail(-32602, 'Unknown tool: ' + params.name);
    if (running.size >= MAX_CONCURRENT_CALLS) {
      return reply({ content: [{ type: 'text', text: MAX_CONCURRENT_CALLS + ' tool calls are already running; retry when one finishes' }], isError: true });
    }
    const args = params.arguments ?? {};
    let call;
    try { call = toArgv(tool, args); } catch (error) {
      return reply({ content: [{ type: 'text', text: error.message }], isError: true });
    }
    if (tool.local) {
      for (const path of call.files) rmSync(path, { force: true });
      return reply(guideResult(args));
    }
    if (tool.inProcess) {
      for (const path of call.files) rmSync(path, { force: true });
      return reply(await runInProcess(tool, args));
    }
    const key = JSON.stringify(id);
    let result;
    try {
      result = await runCommand({ workflowPath, argv: call.argv, register: child => running.set(key, child) });
    } finally {
      running.delete(key);
      for (const path of call.files) rmSync(path, { force: true });
    }
    return reply(result);
  }

  return {
    handle,
    health: () => ({ ...serverInfo(), workerAlive: Boolean(ownWorker?.isAlive?.()), cachedStrategies: strategyCache.size }),
    close: async () => {
      if (!worker && ownWorker?.close) await ownWorker.close();
    },
  };
}

/**
 * Serves MCP over newline-delimited JSON-RPC until the input closes. Tool calls run concurrently, at most
 * MAX_CONCURRENT_CALLS at once; a cancelled call has its command stopped.
 */
function serve({ workflowPath, input = process.stdin, output = process.stdout, ad, worker, behind, strategyCache }) {
  const dispatcher = createDispatcher({ workflowPath, ad, worker, behind, strategyCache });
  const write = message => output.write(JSON.stringify(message) + '\n');
  let buffer = '';
  const pending = [];
  input.setEncoding('utf8');
  input.on('data', chunk => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch (error) { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: ' + error.message } }); continue; }
      pending.push(dispatcher.handle(message).then(res => { if (res !== undefined) write(res); }));
    }
  });
  return new Promise(resolve => input.on('end', () => Promise.allSettled(pending).then(() => dispatcher.close()).then(resolve)));
}

/** Serves MCP over Streamable HTTP (POST /mcp, GET /health) with persistent warm worker & Bearer auth. */
async function serveHttpMode({ workflowPath, host = '127.0.0.1', port = 3388, token, ad, worker, behind, strategyCache } = {}) {
  const dispatcher = createDispatcher({ workflowPath, ad, worker, behind, strategyCache });
  return serveHttp({
    handleMessage: dispatcher.handle,
    health: dispatcher.health,
    host,
    port,
    token,
    onClose: dispatcher.close,
  });
}

module.exports = { serve, serveHttpMode, createDispatcher, toArgv, TOOLS, definition, serverInfo };
