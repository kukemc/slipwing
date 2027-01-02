# Desktop apps: single commands and windows without controls

## Fast desktop path: click by control name, fall back to the grid

For a one-off desktop task (open a page in an app, click a button, play a song, type into a window), do not start
with a `run` script, a legacy `desktop snapshot`, or OCR. Use the fast path, normally in 1-2 calls:

1. **See the window first.** When control names are enough, use `slipwing inspect --app NAME --mode msaa --msaa-query WORD`
   (MCP: `desktop_inspect` with `mode: "msaa"` and optional `msaa_query`; omit the query to list all controls).
   This returns named controls and window-relative centers (`msaa_controls`, `cx`/`cy`) without an image, for both
   self-drawn apps (QQ Music, DirectUI) and Electron/Chromium apps (QQ NT). On Electron apps, explicitly select
   this mode to get named controls; their default inspection returns only a picture.
   For layout or unnamed canvas content, use `slipwing inspect --app NAME --grid` (MCP: `desktop_inspect`), which
   returns a fast ~160 ms compact (~36 KB) picture with a window-pixel coordinate grid.
   Inspection silently restores a minimized window behind the foreground. Prefer `--app` or `--pid` over `--title`
   when the app rewrites its title.
2. **Act** with `slipwing act --app NAME --steps JSON` (MCP: `desktop_act`), the primary tool for
   all interactive clicks, scrolling, hovering, fast IME-safe typing, navigation and verification.
   On self-drawn apps and Electron/Chromium apps, use `desktop_act` with `{"action":"click","name":"..."}`.
   If you already know the control's unique name, this can be your first call. Add `"role"` or `"nth"` (zero-based)
   to distinguish duplicate names. Do not use the older `desktop snapshot` / `desktop click` commands for these apps.
   For unnamed canvas or image content, read exact `(x, y)` from the default grid picture and click
   `{"action":"click","x":X,"y":Y}`. Avoid OCR text clicks first on Chinese UIs; Chinese OCR is often wrong.
   Background scrolling uses `{"action":"scroll","x":X,"y":Y,"direction":"down","lines":3}`
   (or raw `delta`), and hover uses `{"action":"hover","x":X,"y":Y}`.
   Batch all known steps into one `desktop_act` call. Add `--final-inspect` / `final_inspect: true` when you need
   a picture afterward to confirm the result. For typing, include `{"action":"type","x":X,"y":Y,"text":"..."}`;
   on Electron inputs it automatically tries fast typing, preserving the previous clipboard and restoring the
   previous foreground window. Leave `submit` off unless the user asked to send or submit.
3. **Network-loaded pages** (playlists, search results, recommendations) show a grey skeleton first. Add
   `--wait-settled` / `wait_settled: true` together with `--final-inspect` / `final_inspect: true`, so the picture
   that comes back is the loaded page and you never read coordinates off a skeleton.
4. **Media**: check and control playback with `slipwing media --action status|play|pause|toggle|next|prev --app NAME`
   (MCP: `desktop_media`, ~15 ms warm) before touching the UI. When the user asked for a specific song, confirm
   `active.title`; `status: "Playing"` alone only proves something is playing. In `act`, verify with
   `{"action":"verify","media":{"status":"Playing","titleContains":"SONG"}}`.
5. **Check the result of each click on self-drawn apps.** A song title can appear twice, a single click on a song
   row may only select it, and small icons beside a row can open another page (for example a song/video page) and
   pause playback. To start one song in a list, click its cover or the row itself, then confirm the title.
6. `slipwing run` / `workflow_run` is for reusable scripted routines and browser automation, not for one-off
   desktop clicks, where `inspect` + `act` are far faster and take pixel coordinates directly.

HTTP MCP for a resident server: `slipwing mcp --http --host 127.0.0.1 --port 3388 --token SECRET`.

`desktop.*` in a script covers most work. This file is for what scripts do not.

## Opening an app

`launch` takes a Start-menu name (`Calculator`, `计算器`, `Google Chrome`), an app id or a program file name (`chrome`).
Unsure of the name: `slipwing desktop list-apps --installed --app WORD`. A name with several matches is refused with
`AMBIGUOUS_TARGET` and the candidates; use one of their ids. An app that already runs is attached to, not started again.

## Single commands

Quote refs with single quotes, for example `'@s8f3k2p9:e1'`: PowerShell drops an unquoted one, and Bash keeps it either
way, so the lines below work in both.

```bash
slipwing desktop list-windows
slipwing desktop snapshot --window-id w-1234 -i --compact
slipwing desktop click '@s8f3k2p9:e5'
slipwing desktop set-value '@s8f3k2p9:e2' 'text'
slipwing desktop snapshot --window-id w-1234 -i --compact --since s8f3k2p9
```

- Use the same window and tree flags for `--since`. It returns a delta or `unchanged`. Run a plain snapshot to read the full tree again.
- By default nothing comes to the front and the pointer stays put; keep it that way when you can. Prefer `set-value`,
  then `click`.
- `type`, `double-click`, `right-click`, `focus`, `drag` and `mouse-*` need `--headed`: they bring the window forward and
  move the pointer, so ask the user first.
- Putting files into an app (its import area, a timeline, a folder, a chat box, an upload zone): in a script,
  `await desktop.drop(WINDOW, [FILES], TARGET)`, with TARGET a control name, text its picture shows, or `{x, y}` in
  picture pixels. It works like dragging the files out of File Explorer, in the background: the pointer stays with the
  user and the window may stay behind others. Files come from one folder; the app gets copies. It returns
  `{files, effect}`; read the window to see the result. A place that takes no files is refused before anything moves.
  Some apps bring their window to the front when files land; it is put back when Windows allows, otherwise the run
  stops with `FOREGROUND_TAKEN`.
- A drag inside an app has no background way. First look for what the drag does without dragging: a value
  (`set-value`), a button, a menu item or a key. For files, use `desktop.drop`. Only then drag with the real mouse
  (`drag --headed`), after the user agrees.
- `type --headed` sends real keys: text with line breaks needs `--entry-mode multiline`; text goes in at the caret, so
  append with `--at end`. To only put text into a field, use `set-value`, line breaks included; no input method interferes.
- A changed interface makes old refs stale: on `STALE_REF` take a new `snapshot`. Two identical controls give
  `AMBIGUOUS_TARGET`.
- A `snapshot` that says `"complete": false` was cut short and leaves controls out: read again with
  `--timeout-ms 15000`. Scripts do this by themselves.
- Chromium and Electron apps: prefer `desktop_inspect` with `mode: "msaa"`, because their web content can sit deeper than a legacy `desktop snapshot` reads. If a legacy snapshot still shows little right after opening, read again with `--timeout-ms 15000`.
- A minimized window works in a `run` script: a background click, fill, drop or picture read opens it behind the other
  windows, without taking the front, and the script minimizes it again when it ends; reading its controls leaves it
  minimized. A single `slipwing desktop` command does not do this. An app closed to the tray (its window hidden, not
  minimized) is not listed: ask the user to open it from the tray.
- `disposition.delivery` of a single command: `delivered_verified` took effect, `delivered_unverified` was sent but not
  confirmed, `not_delivered` was not sent. Retry directly only when `disposition.retry` is `safe`.
- An action that should produce a file: add `--expect-file PATH` and read `data.receipt.verified`.

## Named controls on self-drawn and Electron apps

Self-drawn apps like QQ Music (`TXGuiFoundation` / `GF.dll`) often expose almost nothing over Windows UIA, while still exposing full control names and bounding boxes over Windows MSAA (`oleacc.dll` / `IAccessible`).

- `desktop_inspect` automatically scans MSAA on self-drawn windows (or when UIA returns a drawn/empty tree) and attaches `msaa_controls` (`[{ name, role, cx, cy, bounds }]`) alongside the coordinate-grid image.
- Electron/Chromium apps such as QQ NT nest web controls deeper than the MSAA walk goes. `desktop_inspect` with
  `mode: "msaa"` automatically falls back to visible UI Automation descendants and returns them in `msaa_controls`.
  No restart of the app is needed. Use `msaa_query` to narrow the list on windows with many controls.
- `desktop_act` `{ action: "click", name: "..." }` (with optional `role` and `nth`) resolves matching controls on self-drawn and Electron windows and clicks their center via `win32_post` (`via: "msaa_post"`), falling back to UIA when appropriate.
- For offscreen web or canvas areas not exposed by MSAA, use `{ action: "click", x, y }` from the `desktop_inspect` grid.

## Windows without controls (self-drawn apps, canvases, remote desktops, images)

Write a `run` script with names as usual: a name no control has is looked for in the window's picture. A window whose
only control is its title bar is read from its picture straight away.

- Reading: `desktop.read(WINDOW)` lists the picture's text as `- text "..." [picture x,y]`; `{picture: true}` adds it for
  ordinary windows too. Reading moves nothing.
- `desktop.click` by picture first posts the click to the window in the background: the window stays where it is and
  the pointer stays with the user. A change to the chosen window's text, controls, title or directly owned popups
  returns `{via: "picture", background: true, text, x, y}`. A different document in the same app cannot confirm a click.
  `CLICK_UNCONFIRMED` means the click may have arrived. Check the application's result, such as the saved record or
  sent message, before deciding whether another click is needed. Only a confirmed refusal of the background method
  before delivery allows a real click, which requires `--allow-input`.
- `desktop.fill` by picture first posts a click at the text and then the text itself to the window as characters, in the
  background: the window stays where it is and the keyboard stays with the user. It counts when the picture then shows
  the text. WeChat takes text this way when its input box holds the focus, as it does after the user last typed there;
  the posted click does not move WeChat's focus, so with the focus elsewhere nothing arrives and the step returns
  `false`. Chromium and Electron windows (QQ, many chat apps) take none: there it brings the
  window forward, clicks with the real mouse and types, which needs `--allow-input`. A line break keeps it off the
  background, since Enter sends in a chat window. It does not clear the field first, and returns `false` with a
  warning when the text does not show: read the window before typing again, the text may be in another field.
- A field with no text to find it by, such as a chat input box: `desktop.fill(WINDOW, {x, y}, TEXT)` with a point inside
  it in the picture's pixels, from `slipwing view`.
- The same text in several places is refused with `AMBIGUOUS_TARGET` and the places; pick one with
  `{near: "text beside it"}` or `{nth: 2}` (top to bottom). `{picture: false}` keeps a step to controls.

Single commands:

```bash
slipwing view --window w-1234 --output a.png   # without --output it names a file; the reply has the path
slipwing desktop ocr --image a.png --find "Save"
slipwing tap --frame a.png --text "Save"
slipwing tap --frame a.png --at 812,604
slipwing desktop --headed type --window-id w-1234 "Build 1482 received"
```

- `tap` and `type --window-id` use the real mouse and keyboard; ask first.
- `slipwing desktop mouse-click --post --frame a.png --xy X,Y` posts one click to the window in the background, with no
  `--headed`. It reports `delivered_unverified`: compare the window before and after to know whether the app took it.
- Coordinates are picture pixels. A closed, resized or retitled window, or a changed patch around the point, refuses the
  action with `STALE_REF`; take a new `view`. Several matches need `--nth N`.
- `ocr --find` prefers a line that is exactly the text over the text inside a longer line, so "Send" lands on the button,
  not on "Send file".
- `type --window-id` types where the window's focus is and cannot read the result back; it is always
  `delivered_unverified`, so check with `ocr --find`.

## More

```bash
slipwing desktop skills get desktop
slipwing desktop skills get platform
```
