# Persistent warm Win32 / SMTC / System.Drawing NDJSON worker for Slipwing.
# Eliminates 500ms-1.4s PowerShell cold starts by staying alive across calls.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
# MemberDefinition is placed inside a generated class, so it cannot contain using directives.
# Windows PowerShell 5.1 compiles that literally and fails; qualify every type instead.
Add-Type -Namespace Slipwing -Name WinWorkerApi -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr h, int cmd);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr after, int x, int y, int cx, int cy, uint flags);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindow(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder lpClassName, int nMaxCount);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(System.IntPtr value);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT rect);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ScreenToClient(System.IntPtr h, ref POINT pt);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr ChildWindowFromPointEx(System.IntPtr parent, POINT pt, uint flags);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint msg, System.IntPtr wParam, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr h, System.IntPtr hdcBlt, uint nFlags);

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct POINT { public int X; public int Y; }

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

public class ClickResult {
  public long TargetHwnd;
  public int ClientX;
  public int ClientY;
  public int ScreenX;
  public int ScreenY;
}

public static void EnableDpiAwareness() {
  try {
    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
    if (SetProcessDpiAwarenessContext(new System.IntPtr(-4))) return;
  } catch (System.Exception) {}
  try { SetProcessDPIAware(); } catch (System.Exception) {}
}

static System.IntPtr PackPoint(POINT pt) {
  int packed = ((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF);
  return new System.IntPtr(packed);
}

static void Post(System.IntPtr h, uint msg, int wParam, System.IntPtr lParam) {
  if (!PostMessage(h, msg, new System.IntPtr(wParam), lParam)) {
    throw new System.InvalidOperationException("PostMessage failed for message 0x" + msg.ToString("X4"));
  }
}

public static ClickResult PostClick(long hwndValue, int x, int y, string button, int count) {
  System.IntPtr hwnd = new System.IntPtr(hwndValue);
  if (!IsWindow(hwnd)) throw new System.InvalidOperationException("Window handle is not valid.");
  if (IsIconic(hwnd)) throw new System.InvalidOperationException("Window is minimized.");
  RECT rect;
  if (!GetWindowRect(hwnd, out rect)) throw new System.InvalidOperationException("GetWindowRect failed.");
  int sx = rect.Left + x;
  int sy = rect.Top + y;
  System.IntPtr target = hwnd;
  for (int depth = 0; depth < 32; depth++) {
    POINT local = new POINT();
    local.X = sx;
    local.Y = sy;
    if (!ScreenToClient(target, ref local)) break;
    // CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT
    System.IntPtr child = ChildWindowFromPointEx(target, local, 0x0001 | 0x0002 | 0x0004);
    if (child == System.IntPtr.Zero || child == target) break;
    target = child;
  }
  POINT client = new POINT();
  client.X = sx;
  client.Y = sy;
  if (!ScreenToClient(target, ref client)) throw new System.InvalidOperationException("ScreenToClient failed.");
  System.IntPtr lp = PackPoint(client);
  string btn = button == null ? "left" : button.ToLowerInvariant();
  uint down, up, dbl;
  int downW;
  if (btn == "right") { down = 0x0204; up = 0x0205; dbl = 0x0206; downW = 0x0002; }
  else if (btn == "middle") { down = 0x0207; up = 0x0208; dbl = 0x0209; downW = 0x0010; }
  else if (btn == "left" || btn == "") { down = 0x0201; up = 0x0202; dbl = 0x0203; downW = 0x0001; }
  else throw new System.ArgumentException("Unknown mouse button: " + button);
  if (count < 1) count = 1;
  Post(target, 0x0200, 0, lp);
  for (int i = 0; i < count; i++) {
    if (i > 0) System.Threading.Thread.Sleep(15);
    uint press = (i == 0) ? down : dbl;
    Post(target, press, downW, lp);
    Post(target, up, 0, lp);
  }
  ClickResult result = new ClickResult();
  result.TargetHwnd = target.ToInt64();
  result.ClientX = client.X;
  result.ClientY = client.Y;
  result.ScreenX = sx;
  result.ScreenY = sy;
  return result;
}

public static double DiffRgbBytes(byte[] a, byte[] b, int pixelThreshold) {
  if (a == null || b == null || a.Length != b.Length || a.Length < 3) return 1.0;
  int pixels = a.Length / 3;
  int changed = 0;
  for (int i = 0; i <= a.Length - 3; i += 3) {
    int d = System.Math.Abs((int)a[i] - (int)b[i])
          + System.Math.Abs((int)a[i + 1] - (int)b[i + 1])
          + System.Math.Abs((int)a[i + 2] - (int)b[i + 2]);
    if (d > pixelThreshold) changed++;
  }
  return (double)changed / (double)pixels;
}

public static double InteriorEdgeDensity(byte[] rgb, int width, int height, int lumaThreshold) {
  if (rgb == null || width < 8 || height < 8 || rgb.Length < width * height * 3) return 1.0;
  int x0 = (int)(width * 0.18);
  int x1 = (int)(width * 0.90);
  int y0 = (int)(height * 0.12);
  int y1 = (int)(height * 0.85);
  int edges = 0;
  int total = 0;
  for (int y = y0; y < y1; y++) {
    for (int x = x0; x < x1; x++) {
      int i0 = (y * width + x) * 3;
      int iR = (y * width + x + 1) * 3;
      int iD = ((y + 1) * width + x) * 3;
      int l0 = (rgb[i0] + rgb[i0 + 1] + rgb[i0 + 2]) / 3;
      int lR = (rgb[iR] + rgb[iR + 1] + rgb[iR + 2]) / 3;
      int lD = (rgb[iD] + rgb[iD + 1] + rgb[iD + 2]) / 3;
      if (System.Math.Abs(l0 - lR) > lumaThreshold || System.Math.Abs(l0 - lD) > lumaThreshold) edges++;
      total++;
    }
  }
  return total > 0 ? (double)edges / (double)total : 1.0;
}
'@

$api = [Slipwing.WinWorkerApi]
[Slipwing.WinWorkerApi]::EnableDpiAwareness()

Add-Type -AssemblyName Accessibility
Add-Type -Namespace Slipwing -Name MsaaApi -ReferencedAssemblies 'Accessibility' -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("oleacc.dll")]
public static extern int AccessibleObjectFromWindow(
  System.IntPtr hwnd,
  uint dwId,
  ref System.Guid riid,
  [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Interface)] out object ppvObject
);

[System.Runtime.InteropServices.DllImport("oleacc.dll")]
public static extern int AccessibleChildren(
  Accessibility.IAccessible paccContainer,
  int iChildStart,
  int cChildren,
  [System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPArray, SizeParamIndex = 2)] object[] rgvarChildren,
  out int pcObtained
);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsWindow(System.IntPtr h);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr h);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool GetWindowRect(System.IntPtr h, out RECT rect);

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

public class MsaaControl {
  public string name;
  public string role;
  public int x;
  public int y;
  public int width;
  public int height;
  public int cx;
  public int cy;
}

public class MsaaTreeResult {
  public System.Collections.Generic.List<MsaaControl> controls = new System.Collections.Generic.List<MsaaControl>();
  public int elapsed_ms;
  public bool truncated;
}

static string RoleName(int role) {
  switch (role) {
    case 9: return "window";
    case 10: return "client";
    case 12: return "menu_item";
    case 16: return "pane";
    case 20: return "grouping";
    case 22: return "toolbar";
    case 30: return "link";
    case 33: return "list";
    case 34: return "list_item";
    case 35: return "tree";
    case 36: return "tree_item";
    case 40: return "graphic";
    case 41: return "text";
    case 42: return "edit";
    case 43: return "button";
    case 44: return "checkbox";
    case 45: return "radio";
    case 46: return "combobox";
    case 51: return "slider";
    case 60: return "tab";
    default: return "role_" + role;
  }
}

static void TryCollect(
  Accessibility.IAccessible acc,
  object childId,
  RECT winRect,
  int winW,
  int winH,
  string query,
  int maxNodes,
  System.Collections.Generic.Dictionary<string, bool> seen,
  MsaaTreeResult result
) {
  if (result.controls.Count >= maxNodes) {
    result.truncated = true;
    return;
  }
  string name = null;
  try { name = acc.get_accName(childId); } catch (System.Exception) { return; }
  if (string.IsNullOrEmpty(name)) return;
  name = name.Trim();
  if (name.Length == 0) return;

  if (!string.IsNullOrEmpty(query) && name.IndexOf(query, System.StringComparison.OrdinalIgnoreCase) < 0) {
    return;
  }

  try {
    object stObj = acc.get_accState(childId);
    if (stObj != null) {
      int st = System.Convert.ToInt32(stObj);
      // STATE_SYSTEM_INVISIBLE = 0x8000
      if ((st & 0x8000) != 0) return;
    }
  } catch (System.Exception) {}

  int sx = 0, sy = 0, sw = 0, sh = 0;
  try {
    acc.accLocation(out sx, out sy, out sw, out sh, childId);
  } catch (System.Exception) { return; }
  if (sw <= 0 || sh <= 0) return;

  int rx = sx - winRect.Left;
  int ry = sy - winRect.Top;
  int cx = rx + (sw / 2);
  int cy = ry + (sh / 2);
  if (cx < 0 || cy < 0 || cx > winW || cy > winH) return;

  int roleInt = 0;
  try {
    object rObj = acc.get_accRole(childId);
    if (rObj != null) roleInt = System.Convert.ToInt32(rObj);
  } catch (System.Exception) {}
  string role = RoleName(roleInt);

  string dedupKey = name + "|" + role + "|" + cx + "|" + cy;
  if (seen.ContainsKey(dedupKey)) return;
  seen[dedupKey] = true;

  MsaaControl ctrl = new MsaaControl();
  ctrl.name = name;
  ctrl.role = role;
  ctrl.x = rx;
  ctrl.y = ry;
  ctrl.width = sw;
  ctrl.height = sh;
  ctrl.cx = cx;
  ctrl.cy = cy;
  result.controls.Add(ctrl);
}

static void Walk(
  Accessibility.IAccessible acc,
  int depth,
  int maxDepth,
  int maxNodes,
  int timeoutMs,
  RECT winRect,
  int winW,
  int winH,
  string query,
  System.Diagnostics.Stopwatch sw,
  System.Collections.Generic.Dictionary<string, bool> seen,
  ref int visited,
  MsaaTreeResult result
) {
  if (acc == null) return;
  if (result.controls.Count >= maxNodes || sw.ElapsedMilliseconds >= timeoutMs || visited >= 4000) {
    result.truncated = true;
    return;
  }
  visited++;

  TryCollect(acc, 0, winRect, winW, winH, query, maxNodes, seen, result);
  if (result.controls.Count >= maxNodes || depth >= maxDepth || sw.ElapsedMilliseconds >= timeoutMs) {
    if (result.controls.Count >= maxNodes || sw.ElapsedMilliseconds >= timeoutMs) result.truncated = true;
    return;
  }

  int childCount = 0;
  try { childCount = acc.accChildCount; } catch (System.Exception) { return; }
  if (childCount <= 0) return;
  if (childCount > 500) {
    childCount = 500;
    result.truncated = true;
  }

  object[] children = new object[childCount];
  int obtained = 0;
  int hr = AccessibleChildren(acc, 0, childCount, children, out obtained);
  if ((hr != 0 && hr != 1) || obtained <= 0) return;

  for (int i = 0; i < obtained; i++) {
    if (result.controls.Count >= maxNodes || sw.ElapsedMilliseconds >= timeoutMs || visited >= 4000) {
      result.truncated = true;
      return;
    }
    object child = children[i];
    if (child == null) continue;
    Accessibility.IAccessible childAcc = child as Accessibility.IAccessible;
    if (childAcc != null) {
      Walk(childAcc, depth + 1, maxDepth, maxNodes, timeoutMs, winRect, winW, winH, query, sw, seen, ref visited, result);
    } else if (child is int) {
      visited++;
      TryCollect(acc, child, winRect, winW, winH, query, maxNodes, seen, result);
    }
  }
}

public static MsaaTreeResult Scan(long hwndValue, int maxNodes, int maxDepth, int timeoutMs, string query) {
  System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
  MsaaTreeResult result = new MsaaTreeResult();
  System.IntPtr hwnd = new System.IntPtr(hwndValue);
  if (!IsWindow(hwnd)) throw new System.InvalidOperationException("Window handle is not valid.");
  if (IsIconic(hwnd)) throw new System.InvalidOperationException("Window is minimized.");

  RECT rect;
  if (!GetWindowRect(hwnd, out rect)) throw new System.InvalidOperationException("GetWindowRect failed.");
  int winW = rect.Right - rect.Left;
  int winH = rect.Bottom - rect.Top;
  if (winW <= 0 || winH <= 0) {
    result.elapsed_ms = (int)sw.ElapsedMilliseconds;
    return result;
  }

  if (maxNodes < 1) maxNodes = 120;
  if (maxDepth < 1) maxDepth = 10;
  if (timeoutMs < 50) timeoutMs = 400;

  System.Guid iid = new System.Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
  object obj = null;
  int hr = AccessibleObjectFromWindow(hwnd, 0xFFFFFFFCu, ref iid, out obj);
  if (hr != 0 || obj == null) {
    result.elapsed_ms = (int)sw.ElapsedMilliseconds;
    return result;
  }
  Accessibility.IAccessible root = obj as Accessibility.IAccessible;
  if (root == null) {
    result.elapsed_ms = (int)sw.ElapsedMilliseconds;
    return result;
  }

  System.Collections.Generic.Dictionary<string, bool> seen = new System.Collections.Generic.Dictionary<string, bool>();
  int visited = 0;
  Walk(root, 0, maxDepth, maxNodes, timeoutMs, rect, winW, winH, query ?? "", sw, seen, ref visited, result);
  sw.Stop();
  result.elapsed_ms = (int)sw.ElapsedMilliseconds;
  return result;
}
'@

$msaa = [Slipwing.MsaaApi]

$script:SmtcLoaded = $false

function Ensure-Smtc {
  if ($script:SmtcLoaded) { return }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
  $script:SmtcLoaded = $true
}

function Await-WinRT($AsyncTask, [Type]$ResultType) {
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($AsyncTask))
  $netTask.Wait(5000) | Out-Null
  return $netTask.Result
}

function Wait-Iconic([IntPtr]$h, [bool]$want) {
  for ($i = 0; $i -lt 40 -and $api::IsIconic($h) -ne $want; $i++) { Start-Sleep -Milliseconds 25 }
  return $api::IsIconic($h) -eq $want
}

function Handle-Show($req) {
  $front = $api::GetForegroundWindow()
  $h = [IntPtr][long]$req.hwnd
  if (-not $api::IsWindow($h)) { $state = 'gone' }
  elseif (-not $api::IsIconic($h)) { $state = 'open' }
  else {
    [void]$api::ShowWindowAsync($h, 4)
    $state = if (Wait-Iconic $h $false) { 'restored' } else { 'still_minimized' }
    # HWND_BOTTOM (1) with SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE (0x13)
    [void]$api::SetWindowPos($h, [IntPtr]1, 0, 0, 0, 0, 0x13)
  }
  return @{ state = $state; foreground_kept = ($api::GetForegroundWindow() -eq $front) }
}

function Handle-Hide($req) {
  $front = $api::GetForegroundWindow()
  $results = @()
  foreach ($item in $req.hwnds) {
    $h = [IntPtr][long]$item
    if (-not $api::IsWindow($h)) { $state = 'gone' }
    elseif ($api::IsIconic($h)) { $state = 'minimized' }
    elseif ($h -eq $front) { $state = 'in_front' }
    else {
      [void]$api::ShowWindowAsync($h, 7)
      $state = if (Wait-Iconic $h $true) { 'minimized' } else { 'still_open' }
    }
    $results += @{ hwnd = [string]$item; state = $state }
  }
  return @{ windows = $results; foreground_kept = ($api::GetForegroundWindow() -eq $front) }
}

function Handle-WindowClass($req) {
  $h = [IntPtr][long]$req.hwnd
  if (-not $api::IsWindow($h)) { return @{ hwnd = [string]$req.hwnd; exists = $false; class_name = '' } }
  $sb = New-Object System.Text.StringBuilder 256
  $len = $api::GetClassName($h, $sb, $sb.Capacity)
  $pidOut = [uint32]0
  [void]$api::GetWindowThreadProcessId($h, [ref]$pidOut)
  return @{ hwnd = [string]$req.hwnd; exists = $true; class_name = $sb.ToString(0, $len); pid = [int]$pidOut; minimized = $api::IsIconic($h) }
}

function Handle-Media($req) {
  Ensure-Smtc
  $mgr = Await-WinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $allSessions = $mgr.GetSessions()
  $currentSession = $mgr.GetCurrentSession()
  $appFilter = if ($req.app) { [string]$req.app } else { '' }
  $action = if ($req.action) { [string]$req.action } else { 'status' }

  $target = $null
  $sessionsList = @()
  foreach ($s in $allSessions) {
    $appId = [string]$s.SourceAppUserModelId
    $pb = $s.GetPlaybackInfo()
    $tl = $s.GetTimelineProperties()
    $props = $null
    try {
      $props = Await-WinRT ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    } catch {}
    $item = @{
      app = $appId
      status = [string]$pb.PlaybackStatus
      title = if ($props) { [string]$props.Title } else { '' }
      artist = if ($props) { [string]$props.Artist } else { '' }
      album = if ($props) { [string]$props.AlbumTitle } else { '' }
      position_ms = [long]$tl.Position.TotalMilliseconds
      duration_ms = [long]$tl.EndTime.TotalMilliseconds
      is_current = ($null -ne $currentSession -and $s.SourceAppUserModelId -eq $currentSession.SourceAppUserModelId)
    }
    $sessionsList += $item
    if (-not $target -and $appFilter -and $appId.ToLower().Contains($appFilter.ToLower())) {
      $target = $s
    }
  }
  if (-not $target -and -not $appFilter) { $target = $currentSession }
  if (-not $target -and -not $appFilter -and $allSessions.Count -gt 0) { $target = $allSessions[0] }

  $acted = $false
  if ($action -ne 'status') {
    if (-not $target) { throw "No matching media session found." }
    switch ($action) {
      'play'   { $acted = Await-WinRT ($target.TryPlayAsync()) ([bool]) }
      'pause'  { $acted = Await-WinRT ($target.TryPauseAsync()) ([bool]) }
      'toggle' { $acted = Await-WinRT ($target.TryTogglePlayPauseAsync()) ([bool]) }
      'next'   { $acted = Await-WinRT ($target.TrySkipNextAsync()) ([bool]) }
      'prev'   { $acted = Await-WinRT ($target.TrySkipPreviousAsync()) ([bool]) }
      default  { throw "Unknown media action: $action" }
    }
  }

  $active = $null
  if ($target) {
    $pb = $target.GetPlaybackInfo()
    $tl = $target.GetTimelineProperties()
    $props = $null
    try {
      $props = Await-WinRT ($target.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    } catch {}
    $active = @{
      app = [string]$target.SourceAppUserModelId
      status = [string]$pb.PlaybackStatus
      title = if ($props) { [string]$props.Title } else { '' }
      artist = if ($props) { [string]$props.Artist } else { '' }
      album = if ($props) { [string]$props.AlbumTitle } else { '' }
      position_ms = [long]$tl.Position.TotalMilliseconds
      duration_ms = [long]$tl.EndTime.TotalMilliseconds
    }
  }
  return @{ action = $action; acted = [bool]$acted; active = $active; sessions = $sessionsList }
}

function Handle-ProcessImage($req) {
  $bytes = [Convert]::FromBase64String([string]$req.base64)
  $msIn = New-Object System.IO.MemoryStream(,$bytes)
  $src = [System.Drawing.Bitmap]::FromStream($msIn)
  $origW = $src.Width
  $origH = $src.Height
  $maxW = if ($req.max_width) { [int]$req.max_width } else { 1280 }
  $dstW = $origW
  $dstH = $origH
  if ($maxW -gt 0 -and $origW -gt $maxW) {
    $ratio = $maxW / [double]$origW
    $dstW = $maxW
    $dstH = [Math]::Max(1, [int][Math]::Round($origH * $ratio))
  }
  $bmp = New-Object System.Drawing.Bitmap($dstW, $dstH)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $dstW, $dstH)

  $winW = if ($req.window_width) { [double]$req.window_width } else { [double]$origW }
  $winH = if ($req.window_height) { [double]$req.window_height } else { [double]$origH }
  if ($req.grid) {
    $step = if ($req.grid_step) { [int]$req.grid_step } else { 100 }
    if ($step -lt 20) { $step = 20 }
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 0, 200, 255), 1)
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(185, 16, 20, 28))
    $fgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 120, 235, 255))
    $font = New-Object System.Drawing.Font('Consolas', 9, [System.Drawing.FontStyle]::Bold)
    for ($wx = $step; $wx -lt $winW; $wx += $step) {
      $px = [int][Math]::Round(($wx / $winW) * $dstW)
      $g.DrawLine($pen, $px, 0, $px, $dstH)
      $label = "$wx"
      $sz = $g.MeasureString($label, $font)
      $g.FillRectangle($bgBrush, $px + 2, 2, $sz.Width, $sz.Height)
      $g.DrawString($label, $font, $fgBrush, $px + 2, 2)
    }
    for ($wy = $step; $wy -lt $winH; $wy += $step) {
      $py = [int][Math]::Round(($wy / $winH) * $dstH)
      $g.DrawLine($pen, 0, $py, $dstW, $py)
      $label = "$wy"
      $sz = $g.MeasureString($label, $font)
      $g.FillRectangle($bgBrush, 2, $py + 2, $sz.Width, $sz.Height)
      $g.DrawString($label, $font, $fgBrush, 2, $py + 2)
    }
    $pen.Dispose(); $bgBrush.Dispose(); $fgBrush.Dispose(); $font.Dispose()
  }
  $g.Dispose()
  $src.Dispose()
  $msIn.Dispose()

  $format = if ($req.format) { [string]$req.format } else { 'jpeg' }
  $quality = if ($req.quality) { [long]$req.quality } else { 75 }
  $msOut = New-Object System.IO.MemoryStream
  if ($format -eq 'jpeg' -or $format -eq 'jpg') {
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $quality)
    $bmp.Save($msOut, $codec, $ep)
    $mime = 'image/jpeg'
  } else {
    $bmp.Save($msOut, [System.Drawing.Imaging.ImageFormat]::Png)
    $mime = 'image/png'
  }
  $bmp.Dispose()
  $outB64 = [Convert]::ToBase64String($msOut.ToArray())
  $msOut.Dispose()
  return @{
    data = $outB64
    mimeType = $mime
    width = $dstW
    height = $dstH
    originalWidth = $origW
    originalHeight = $origH
    windowWidth = [int][Math]::Round($winW)
    windowHeight = [int][Math]::Round($winH)
  }
}


function Parse-Hwnd($value) {
  $s = [string]$value
  if ($s -match '^w-(\d+)$') { return [long]$Matches[1] }
  if ($s -match '^-?\d+$') { return [long]$s }
  throw "Not a window id: $s"
}

function Handle-PostClick($req) {
  $hwnd = Parse-Hwnd $req.hwnd
  $x = [int][Math]::Round([double]$req.x)
  $y = [int][Math]::Round([double]$req.y)
  $button = if ($req.button) { [string]$req.button } else { 'left' }
  $count = if ($null -ne $req.count -and [string]$req.count -ne '') { [int]$req.count } else { 1 }
  $r = $api::PostClick($hwnd, $x, $y, $button, $count)
  return @{
    ok = $true
    target_hwnd = [string]$r.TargetHwnd
    client_x = [int]$r.ClientX
    client_y = [int]$r.ClientY
    screen_x = [int]$r.ScreenX
    screen_y = [int]$r.ScreenY
  }
}


function Render-ScaledWithGrid($srcBmp, [int]$winW, [int]$winH, [int]$targetMaxW, [bool]$drawGrid, [int]$step) {
  $outW = $winW
  $outH = $winH
  if ($targetMaxW -gt 0 -and $winW -gt $targetMaxW) {
    $outW = $targetMaxW
    $outH = [Math]::Max(1, [int][Math]::Round($winH * ($outW / [double]$winW)))
  }
  $bmp = New-Object System.Drawing.Bitmap($outW, $outH)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $g.DrawImage($srcBmp, 0, 0, $outW, $outH)

  if ($drawGrid) {
    if ($step -lt 20) { $step = 20 }
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(115, 0, 200, 255), 1)
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(195, 16, 20, 28))
    $fgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 120, 235, 255))
    $font = New-Object System.Drawing.Font('Consolas', 9, [System.Drawing.FontStyle]::Bold)
    for ($wx = $step; $wx -lt $winW; $wx += $step) {
      $px = [int][Math]::Round(($wx * $outW) / [double]$winW)
      $g.DrawLine($pen, $px, 0, $px, $outH)
      $label = "$wx"
      $sz = $g.MeasureString($label, $font)
      $g.FillRectangle($bgBrush, $px + 2, 2, $sz.Width, $sz.Height)
      $g.DrawString($label, $font, $fgBrush, $px + 2, 2)
    }
    for ($wy = $step; $wy -lt $winH; $wy += $step) {
      $py = [int][Math]::Round(($wy * $outH) / [double]$winH)
      $g.DrawLine($pen, 0, $py, $outW, $py)
      $label = "$wy"
      $sz = $g.MeasureString($label, $font)
      $g.FillRectangle($bgBrush, 2, $py + 2, $sz.Width, $sz.Height)
      $g.DrawString($label, $font, $fgBrush, 2, $py + 2)
    }
    $pen.Dispose(); $bgBrush.Dispose(); $fgBrush.Dispose(); $font.Dispose()
  }
  $g.Dispose()
  return @{ bmp = $bmp; width = $outW; height = $outH }
}

function Encode-BitmapBytes($bmp, [string]$format, [long]$q, $jpegCodec) {
  $ms = New-Object System.IO.MemoryStream
  try {
    if ($format -eq 'jpeg' -or $format -eq 'jpg') {
      $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $q)
      $bmp.Save($ms, $jpegCodec, $ep)
      $ep.Dispose()
    } else {
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    return $ms.ToArray()
  } finally {
    $ms.Dispose()
  }
}

$script:JpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1

function Capture-WindowRawBitmap([IntPtr]$hwnd, [int]$winW, [int]$winH) {
  $bmp = New-Object System.Drawing.Bitmap($winW, $winH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $captured = $false
  try {
    $gSrc = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $hdc = $gSrc.GetHdc()
      try {
        # PW_RENDERFULLCONTENT = 2; retry with 0 if unsupported.
        $captured = $api::PrintWindow($hwnd, $hdc, [uint32]2)
        if (-not $captured) {
          $captured = $api::PrintWindow($hwnd, $hdc, [uint32]0)
        }
      } finally {
        $gSrc.ReleaseHdc($hdc)
      }
    } finally {
      $gSrc.Dispose()
    }
    if (-not $captured) {
      $bmp.Dispose()
      return $null
    }
    return $bmp
  } catch {
    $bmp.Dispose()
    throw
  }
}

function Get-ThumbRgbBytes($srcBmp) {
  $tw = 64
  $th = 48
  $thumb = New-Object System.Drawing.Bitmap($tw, $th, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  try {
    $g = [System.Drawing.Graphics]::FromImage($thumb)
    try {
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Low
      $g.DrawImage($srcBmp, 0, 0, $tw, $th)
    } finally {
      $g.Dispose()
    }
    $rect = New-Object System.Drawing.Rectangle(0, 0, $tw, $th)
    $bd = $thumb.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $rowBytes = $tw * 3
      $bytes = New-Object byte[] ($rowBytes * $th)
      $stride = $bd.Stride
      if ($stride -eq $rowBytes) {
        [System.Runtime.InteropServices.Marshal]::Copy($bd.Scan0, $bytes, 0, $bytes.Length)
      } else {
        for ($y = 0; $y -lt $th; $y++) {
          $ptr = [IntPtr]::Add($bd.Scan0, $y * $stride)
          [System.Runtime.InteropServices.Marshal]::Copy($ptr, $bytes, $y * $rowBytes, $rowBytes)
        }
      }
      return ,$bytes
    } finally {
      $thumb.UnlockBits($bd)
    }
  } finally {
    $thumb.Dispose()
  }
}

function Handle-CaptureWindow($req) {
  $hwnd = Parse-Hwnd $req.hwnd
  if (-not $api::IsWindow($hwnd)) {
    return @{ ok = $false; fallback = $true; error = 'invalid_hwnd' }
  }
  $rect = New-Object Slipwing.WinWorkerApi+RECT
  if (-not $api::GetWindowRect($hwnd, [ref]$rect)) {
    return @{ ok = $false; fallback = $true; error = 'get_window_rect_failed' }
  }
  $winW = [int]($rect.Right - $rect.Left)
  $winH = [int]($rect.Bottom - $rect.Top)
  if ($winW -le 1 -or $winH -le 1) {
    return @{ ok = $false; fallback = $true; error = 'invalid_window_size' }
  }

  $maxW = if ($null -ne $req.maxWidth) { [int]$req.maxWidth } elseif ($null -ne $req.max_width) { [int]$req.max_width } else { 800 }
  $grid = if ($null -ne $req.grid) { [bool]$req.grid } else { $true }
  $gridStep = if ($null -ne $req.gridStep) { [int]$req.gridStep } elseif ($null -ne $req.grid_step) { [int]$req.grid_step } else { 100 }
  if ($gridStep -lt 20) { $gridStep = 20 }
  $quality = if ($null -ne $req.quality) { [int]$req.quality } else { 48 }
  $targetKb = if ($null -ne $req.targetKb) { [int]$req.targetKb } elseif ($null -ne $req.target_kb) { [int]$req.target_kb } else { 45 }
  $format = if ($req.format) { ([string]$req.format).ToLowerInvariant() } else { 'jpeg' }

  $waitSettled = if ($null -ne $req.waitSettled) { [bool]$req.waitSettled } elseif ($null -ne $req.wait_settled) { [bool]$req.wait_settled } else { $false }
  $settleTimeoutMs = if ($null -ne $req.settleTimeoutMs) { [int]$req.settleTimeoutMs } elseif ($null -ne $req.settle_timeout_ms) { [int]$req.settle_timeout_ms } else { 2000 }
  if ($settleTimeoutMs -lt 200) { $settleTimeoutMs = 200 }
  if ($settleTimeoutMs -gt 10000) { $settleTimeoutMs = 10000 }
  $settlePollMs = if ($null -ne $req.settlePollMs) { [int]$req.settlePollMs } elseif ($null -ne $req.settle_poll_ms) { [int]$req.settle_poll_ms } else { 150 }
  if ($settlePollMs -lt 50) { $settlePollMs = 50 }
  if ($settlePollMs -gt 1000) { $settlePollMs = 1000 }
  $settleThreshold = if ($null -ne $req.settleThreshold) { [double]$req.settleThreshold } elseif ($null -ne $req.settle_threshold) { [double]$req.settle_threshold } else { 0.02 }
  if ($settleThreshold -lt 0.0) { $settleThreshold = 0.0 }
  if ($settleThreshold -gt 1.0) { $settleThreshold = 1.0 }
  $settleMinWaitMs = if ($null -ne $req.settleMinWaitMs) { [int]$req.settleMinWaitMs } elseif ($null -ne $req.settle_min_wait_ms) { [int]$req.settle_min_wait_ms } else { 350 }
  if ($settleMinWaitMs -lt 0) { $settleMinWaitMs = 0 }
  if ($settleMinWaitMs -gt $settleTimeoutMs) { $settleMinWaitMs = $settleTimeoutMs }

  $src = $null
  $settled = $false
  $settleMs = 0
  $framesChecked = 1
  try {
    if (-not $waitSettled) {
      $src = Capture-WindowRawBitmap $hwnd $winW $winH
      if ($null -eq $src) {
        return @{ ok = $false; fallback = $true; error = 'print_window_failed' }
      }
    } else {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $src = Capture-WindowRawBitmap $hwnd $winW $winH
      if ($null -eq $src) {
        return @{ ok = $false; fallback = $true; error = 'print_window_failed' }
      }
      $prevThumb = Get-ThumbRgbBytes $src
      $stableCount = 0
      $sawContentChange = $false
      while ($sw.ElapsedMilliseconds -lt $settleTimeoutMs) {
        $remaining = $settleTimeoutMs - [int]$sw.ElapsedMilliseconds
        if ($remaining -le 0) { break }
        $sleepMs = [Math]::Min($settlePollMs, $remaining)
        [System.Threading.Thread]::Sleep($sleepMs)
        $nextBmp = Capture-WindowRawBitmap $hwnd $winW $winH
        if ($null -eq $nextBmp) { continue }
        $framesChecked++
        $curThumb = Get-ThumbRgbBytes $nextBmp
        $diffRatio = $api::DiffRgbBytes($prevThumb, $curThumb, 36)
        $edgeDensity = $api::InteriorEdgeDensity($curThumb, 64, 48, 20)
        $src.Dispose()
        $src = $nextBmp
        $prevThumb = $curThumb
        if ($diffRatio -gt $settleThreshold) {
          $stableCount = 0
          if ($edgeDensity -ge 0.008) { $sawContentChange = $true }
        } elseif ($edgeDensity -lt 0.008) {
          # Flat/monochrome skeleton or blank loading frame; keep waiting for real content up to timeout.
          $stableCount = 0
        } elseif ($sw.ElapsedMilliseconds -ge $settleMinWaitMs) {
          $stableCount++
          $neededStable = if ($sawContentChange) { 1 } else { 2 }
          if ($stableCount -ge $neededStable) {
            $settled = $true
            break
          }
        }
      }
      $sw.Stop()
      $settleMs = [int]$sw.ElapsedMilliseconds
    }

    # Quick 4x4 interior pixel sanity check for GPU-protected / blank PrintWindow frames.
    $allBlack = $true
    for ($iy = 1; $iy -le 4 -and $allBlack; $iy++) {
      $sy = [Math]::Min($winH - 1, [Math]::Max(0, [int][Math]::Floor($winH * ($iy / 5.0))))
      for ($ix = 1; $ix -le 4 -and $allBlack; $ix++) {
        $sx = [Math]::Min($winW - 1, [Math]::Max(0, [int][Math]::Floor($winW * ($ix / 5.0))))
        $px = $src.GetPixel($sx, $sy)
        if ($px.R -ne 0 -or $px.G -ne 0 -or $px.B -ne 0) { $allBlack = $false }
      }
    }
    if ($allBlack) {
      return @{ ok = $false; fallback = $true; error = 'blank_frame' }
    }

    $isJpeg = ($format -eq 'jpeg' -or $format -eq 'jpg')
    $mime = if ($isJpeg) { 'image/jpeg' } else { 'image/png' }
    $finalQ = [Math]::Max(22, [Math]::Min(100, $quality))
    $targetBytes = if ($targetKb -gt 0) { $targetKb * 1024 } else { 0 }

    $cur = Render-ScaledWithGrid $src $winW $winH $maxW $grid $gridStep
    try {
      $outBytes = Encode-BitmapBytes $cur.bmp $format $finalQ $script:JpegCodec
      if ($isJpeg -and $targetBytes -gt 0 -and $outBytes.Length -gt $targetBytes) {
        for ($try = 0; $try -lt 2 -and $outBytes.Length -gt $targetBytes -and $finalQ -gt 22; $try++) {
          $finalQ = [Math]::Max(22, $finalQ - 12)
          $outBytes = Encode-BitmapBytes $cur.bmp $format $finalQ $script:JpegCodec
        }
        if ($outBytes.Length -gt $targetBytes -and $cur.width -gt 480) {
          $ratio = [Math]::Sqrt($targetBytes / [double]$outBytes.Length)
          if ($ratio -lt 0.65) { $ratio = 0.65 }
          if ($ratio -gt 0.85) { $ratio = 0.85 }
          $newMaxW = [Math]::Max(480, [int][Math]::Round($cur.width * $ratio))
          if ($newMaxW -lt $cur.width) {
            $cur.bmp.Dispose()
            $cur = Render-ScaledWithGrid $src $winW $winH $newMaxW $grid $gridStep
            $outBytes = Encode-BitmapBytes $cur.bmp $format $finalQ $script:JpegCodec
          }
        }
      }
      $res = @{
        ok = $true
        base64 = [Convert]::ToBase64String($outBytes)
        mimeType = $mime
        bytes = [int]$outBytes.Length
        width = [int]$cur.width
        height = [int]$cur.height
        windowWidth = [int]$winW
        windowHeight = [int]$winH
        quality = [int]$finalQ
        grid = [bool]$grid
        gridStep = [int]$gridStep
      }
      if ($waitSettled) {
        $res.settled = [bool]$settled
        $res.settle_ms = [int]$settleMs
        $res.frames_checked = [int]$framesChecked
      }
      return $res
    } finally {
      if ($cur -and $cur.bmp) { $cur.bmp.Dispose() }
    }
  } finally {
    if ($null -ne $src) { $src.Dispose() }
  }
}

function Handle-MsaaTree($req) {
  $hwndVal = [long]$req.hwnd
  $maxNodes = if ($req.maxNodes) { [int]$req.maxNodes } else { 120 }
  $maxDepth = if ($req.maxDepth) { [int]$req.maxDepth } else { 10 }
  $timeoutMs = if ($req.timeoutMs) { [int]$req.timeoutMs } else { 400 }
  $query = if ($null -ne $req.query) { [string]$req.query } else { '' }
  $scan = $msaa::Scan($hwndVal, $maxNodes, $maxDepth, $timeoutMs, $query)
  $items = @()
  foreach ($c in $scan.controls) {
    $items += @{
      name   = [string]$c.name
      role   = [string]$c.role
      x      = [int]$c.x
      y      = [int]$c.y
      width  = [int]$c.width
      height = [int]$c.height
      cx     = [int]$c.cx
      cy     = [int]$c.cy
    }
  }
  return @{
    ok         = $true
    count      = [int]$items.Count
    elapsed_ms = [int]$scan.elapsed_ms
    truncated  = [bool]$scan.truncated
    controls   = @($items)
  }
}

# Signal readiness
[Console]::Out.WriteLine((@{ ready = $true; pid = $PID } | ConvertTo-Json -Compress))
[Console]::Out.Flush()

:workerLoop while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  $id = $null
  try {
    $req = $trimmed | ConvertFrom-Json
    $id = $req.id
    $op = [string]$req.op
    $data = switch ($op) {
      'ping'           { @{ pong = $true; pid = $PID } }
      'show'           { Handle-Show $req }
      'hide'           { Handle-Hide $req }
      'foreground'     { @{ hwnd = [string]$api::GetForegroundWindow().ToInt64() } }
      'set_foreground' {
        $h = [IntPtr][long]$req.hwnd
        [void]$api::AllowSetForegroundWindow(-1)
        $ok = $api::SetForegroundWindow($h)
        @{ hwnd = [string]$req.hwnd; restored = [bool]$ok }
      }
      'window_class'   { Handle-WindowClass $req }
      'media'          { Handle-Media $req }
      'process_image'  { Handle-ProcessImage $req }
      'post_click'     { Handle-PostClick $req }
      'capture_window' { Handle-CaptureWindow $req }
      'msaa_tree'      { Handle-MsaaTree $req }
      'exit'           {
        [Console]::Out.WriteLine((@{ id = $id; ok = $true; data = @{ bye = $true } } | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
        # break inside switch only leaves the switch; the label leaves the read loop so the process exits.
        break workerLoop
      }
      default          { throw "Unknown op: $op" }
    }
    [Console]::Out.WriteLine((@{ id = $id; ok = $true; data = $data } | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
