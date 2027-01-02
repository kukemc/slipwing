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
public delegate bool EnumWindowsProc(System.IntPtr hWnd, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetWindowTextLength(System.IntPtr hWnd);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool OpenClipboard(System.IntPtr hWndNewOwner);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool CloseClipboard();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EmptyClipboard();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsClipboardFormatAvailable(uint format);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetClipboardData(uint uFormat);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetClipboardData(uint uFormat, System.IntPtr hMem);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GlobalAlloc(uint uFlags, System.UIntPtr dwBytes);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GlobalLock(System.IntPtr hMem);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool GlobalUnlock(System.IntPtr hMem);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GlobalFree(System.IntPtr hMem);
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool BringWindowToTop(System.IntPtr hWnd);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)] public static extern System.IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(System.IntPtr hObject);
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)] public static extern bool QueryFullProcessImageName(System.IntPtr hProcess, uint dwFlags, System.Text.StringBuilder lpExeName, ref uint lpdwSize);

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct POINT { public int X; public int Y; }

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct MOUSEINPUT {
  public int dx;
  public int dy;
  public uint mouseData;
  public uint dwFlags;
  public uint time;
  public System.IntPtr dwExtraInfo;
}

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct KEYBDINPUT {
  public ushort wVk;
  public ushort wScan;
  public uint dwFlags;
  public uint time;
  public System.IntPtr dwExtraInfo;
}

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct HARDWAREINPUT {
  public uint uMsg;
  public ushort wParamL;
  public ushort wParamH;
}

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Explicit)]
public struct INPUTUNION {
  [System.Runtime.InteropServices.FieldOffset(0)] public MOUSEINPUT mi;
  [System.Runtime.InteropServices.FieldOffset(0)] public KEYBDINPUT ki;
  [System.Runtime.InteropServices.FieldOffset(0)] public HARDWAREINPUT hi;
}

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct INPUT {
  public uint type;
  public INPUTUNION u;
}

public class ClickResult {
  public long TargetHwnd;
  public int ClientX;
  public int ClientY;
  public int ScreenX;
  public int ScreenY;
}

public class WindowInfo {
  public string Id;
  public uint Pid;
  public string AppName;
  public string Title;
  public string ClassName;
  public bool Visible;
  public bool Minimized;
  public int X;
  public int Y;
  public int Width;
  public int Height;
}

public class FastTypeResult {
  public bool Ok;
  public bool RestoredFocus;
  public bool RestoredClipboard;
  public int Length;
  public bool Submit;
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

static System.IntPtr ResolveTargetChild(long hwndValue, int x, int y, out int sx, out int sy, out POINT client) {
  System.IntPtr hwnd = new System.IntPtr(hwndValue);
  if (!IsWindow(hwnd)) throw new System.InvalidOperationException("Window handle is not valid.");
  if (IsIconic(hwnd)) throw new System.InvalidOperationException("Window is minimized.");
  RECT rect;
  if (!GetWindowRect(hwnd, out rect)) throw new System.InvalidOperationException("GetWindowRect failed.");
  sx = rect.Left + x;
  sy = rect.Top + y;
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
  client = new POINT();
  client.X = sx;
  client.Y = sy;
  if (!ScreenToClient(target, ref client)) throw new System.InvalidOperationException("ScreenToClient failed.");
  return target;
}

public static WindowInfo[] ListWindows() {
  System.Collections.Generic.List<WindowInfo> list = new System.Collections.Generic.List<WindowInfo>();
  System.Collections.Generic.Dictionary<uint, string> procCache = new System.Collections.Generic.Dictionary<uint, string>();
  EnumWindows(delegate(System.IntPtr h, System.IntPtr lp) {
    if (!IsWindowVisible(h)) return true;
    int tlen = GetWindowTextLength(h);
    string title = "";
    if (tlen > 0) {
      System.Text.StringBuilder sb = new System.Text.StringBuilder(tlen + 1);
      GetWindowText(h, sb, sb.Capacity);
      title = sb.ToString();
    }
    RECT r;
    if (!GetWindowRect(h, out r)) return true;
    int w = r.Right - r.Left;
    int hgt = r.Bottom - r.Top;
    bool minimized = IsIconic(h);
    if (title.Length == 0 && (w <= 1 || hgt <= 1)) return true;
    System.Text.StringBuilder cls = new System.Text.StringBuilder(256);
    int clen = GetClassName(h, cls, cls.Capacity);
    string className = clen > 0 ? cls.ToString() : "";
    uint pid = 0;
    GetWindowThreadProcessId(h, out pid);
    string appName;
    if (!procCache.TryGetValue(pid, out appName)) {
      appName = "";
      System.IntPtr hProc = OpenProcess(0x1000u, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
      if (hProc != System.IntPtr.Zero) {
        try {
          System.Text.StringBuilder pathBuf = new System.Text.StringBuilder(512);
          uint size = (uint)pathBuf.Capacity;
          if (QueryFullProcessImageName(hProc, 0u, pathBuf, ref size) && size > 0) {
            appName = System.IO.Path.GetFileName(pathBuf.ToString());
          }
        } finally {
          CloseHandle(hProc);
        }
      }
      procCache[pid] = appName;
    }
    WindowInfo info = new WindowInfo();
    info.Id = "w-" + h.ToInt64().ToString();
    info.Pid = pid;
    info.AppName = appName;
    info.Title = title;
    info.ClassName = className;
    info.Visible = true;
    info.Minimized = minimized;
    info.X = r.Left;
    info.Y = r.Top;
    info.Width = w;
    info.Height = hgt;
    list.Add(info);
    return true;
  }, System.IntPtr.Zero);
  return list.ToArray();
}

static bool TryOpenClipboard() {
  for (int i = 0; i < 6; i++) {
    if (OpenClipboard(System.IntPtr.Zero)) return true;
    System.Threading.Thread.Sleep(10);
  }
  return false;
}

static string GetClipboardUnicodeText() {
  if (!TryOpenClipboard()) return null;
  try {
    if (!IsClipboardFormatAvailable(13)) return null;
    System.IntPtr hData = GetClipboardData(13);
    if (hData == System.IntPtr.Zero) return null;
    System.IntPtr ptr = GlobalLock(hData);
    if (ptr == System.IntPtr.Zero) return null;
    try {
      return System.Runtime.InteropServices.Marshal.PtrToStringUni(ptr);
    } finally {
      GlobalUnlock(hData);
    }
  } finally {
    CloseClipboard();
  }
}

static bool SetClipboardUnicodeText(string text) {
  if (!TryOpenClipboard()) return false;
  try {
    EmptyClipboard();
    string s = text == null ? "" : text;
    byte[] utf16 = System.Text.Encoding.Unicode.GetBytes(s);
    uint bytes = (uint)(utf16.Length + 2);
    // GMEM_MOVEABLE (0x0002) | GMEM_ZEROINIT (0x0040)
    System.IntPtr hMem = GlobalAlloc(0x0042, new System.UIntPtr(bytes));
    if (hMem == System.IntPtr.Zero) return false;
    System.IntPtr ptr = GlobalLock(hMem);
    if (ptr == System.IntPtr.Zero) {
      GlobalFree(hMem);
      return false;
    }
    try {
      if (utf16.Length > 0) System.Runtime.InteropServices.Marshal.Copy(utf16, 0, ptr, utf16.Length);
    } finally {
      GlobalUnlock(hMem);
    }
    if (SetClipboardData(13, hMem) == System.IntPtr.Zero) {
      GlobalFree(hMem);
      return false;
    }
    return true;
  } finally {
    CloseClipboard();
  }
}

static INPUT MakeKeyInput(ushort vk, bool keyUp) {
  INPUT inp = new INPUT();
  inp.type = 1; // INPUT_KEYBOARD
  inp.u.ki.wVk = vk;
  inp.u.ki.wScan = 0;
  inp.u.ki.dwFlags = keyUp ? 0x0002u : 0u;
  inp.u.ki.time = 0;
  inp.u.ki.dwExtraInfo = System.IntPtr.Zero;
  return inp;
}

static void SendSingleKey(ushort vk) {
  INPUT[] inputs = new INPUT[2];
  inputs[0] = MakeKeyInput(vk, false);
  inputs[1] = MakeKeyInput(vk, true);
  SendInput((uint)inputs.Length, inputs, System.Runtime.InteropServices.Marshal.SizeOf(typeof(INPUT)));
}

static void SendKeyCombo(ushort modVk, ushort keyVk) {
  INPUT[] inputs = new INPUT[4];
  inputs[0] = MakeKeyInput(modVk, false);
  inputs[1] = MakeKeyInput(keyVk, false);
  inputs[2] = MakeKeyInput(keyVk, true);
  inputs[3] = MakeKeyInput(modVk, true);
  SendInput((uint)inputs.Length, inputs, System.Runtime.InteropServices.Marshal.SizeOf(typeof(INPUT)));
}

static bool ForceForeground(System.IntPtr target) {
  if (target == System.IntPtr.Zero || !IsWindow(target)) return false;
  if (GetForegroundWindow() == target) return true;
  AllowSetForegroundWindow(-1);
  if (SetForegroundWindow(target) && GetForegroundWindow() == target) return true;
  System.IntPtr curFg = GetForegroundWindow();
  uint dummy;
  uint myTid = GetCurrentThreadId();
  uint fgTid = curFg != System.IntPtr.Zero ? GetWindowThreadProcessId(curFg, out dummy) : 0u;
  uint tgtTid = GetWindowThreadProcessId(target, out dummy);
  bool attachedFg = false;
  bool attachedTgt = false;
  try {
    if (fgTid != 0 && fgTid != myTid) attachedFg = AttachThreadInput(myTid, fgTid, true);
    if (tgtTid != 0 && tgtTid != myTid) attachedTgt = AttachThreadInput(myTid, tgtTid, true);
    BringWindowToTop(target);
    SetForegroundWindow(target);
  } finally {
    if (attachedTgt) AttachThreadInput(myTid, tgtTid, false);
    if (attachedFg) AttachThreadInput(myTid, fgTid, false);
  }
  return GetForegroundWindow() == target;
}

public static FastTypeResult FastType(long hwndValue, string text, bool clear, bool submit, bool restoreFocus) {
  System.IntPtr hwnd = new System.IntPtr(hwndValue);
  if (!IsWindow(hwnd)) throw new System.InvalidOperationException("Window handle is not valid.");
  if (IsIconic(hwnd)) throw new System.InvalidOperationException("Window is minimized.");
  string s = text == null ? "" : text;
  string prevClip = GetClipboardUnicodeText();
  if (s.Length > 0 && !SetClipboardUnicodeText(s)) {
    throw new System.InvalidOperationException("Failed to set clipboard for fast_type.");
  }
  System.IntPtr prevFg = GetForegroundWindow();
  bool restoredFocus = false;
  bool restoredClip = false;
  try {
    ForceForeground(hwnd);
    System.Threading.Thread.Sleep(25);
    if (clear) {
      SendKeyCombo(0x11, 0x41); // Ctrl+A
      System.Threading.Thread.Sleep(15);
      SendSingleKey(0x08);      // Backspace
      System.Threading.Thread.Sleep(15);
    }
    if (s.Length > 0) {
      SendKeyCombo(0x11, 0x56); // Ctrl+V
      System.Threading.Thread.Sleep(35);
    }
    if (submit) {
      SendSingleKey(0x0D);      // Return
      System.Threading.Thread.Sleep(15);
    }
  } finally {
    if (restoreFocus && prevFg != System.IntPtr.Zero && prevFg != hwnd) {
      restoredFocus = ForceForeground(prevFg);
    }
    if (prevClip != null) {
      restoredClip = SetClipboardUnicodeText(prevClip);
    }
  }
  FastTypeResult res = new FastTypeResult();
  res.Ok = true;
  res.RestoredFocus = restoredFocus;
  res.RestoredClipboard = restoredClip;
  res.Length = s.Length;
  res.Submit = submit;
  return res;
}

public static ClickResult PostScroll(long hwndValue, int x, int y, int delta, bool horizontal) {
  int sx, sy;
  POINT client;
  System.IntPtr target = ResolveTargetChild(hwndValue, x, y, out sx, out sy, out client);
  POINT screenPt = new POINT();
  screenPt.X = sx;
  screenPt.Y = sy;
  Post(target, 0x0200, 0, PackPoint(client));
  uint msg = horizontal ? 0x020Eu : 0x020Au;
  int wParam = ((int)(short)delta) << 16;
  Post(target, msg, wParam, PackPoint(screenPt));
  ClickResult result = new ClickResult();
  result.TargetHwnd = target.ToInt64();
  result.ClientX = client.X;
  result.ClientY = client.Y;
  result.ScreenX = sx;
  result.ScreenY = sy;
  return result;
}

public static ClickResult PostHover(long hwndValue, int x, int y) {
  int sx, sy;
  POINT client;
  System.IntPtr target = ResolveTargetChild(hwndValue, x, y, out sx, out sy, out client);
  Post(target, 0x0200, 0, PackPoint(client));
  ClickResult result = new ClickResult();
  result.TargetHwnd = target.ToInt64();
  result.ClientX = client.X;
  result.ClientY = client.Y;
  result.ScreenX = sx;
  result.ScreenY = sy;
  return result;
}

public static ClickResult PostClick(long hwndValue, int x, int y, string button, int count) {
  int sx, sy;
  POINT client;
  System.IntPtr target = ResolveTargetChild(hwndValue, x, y, out sx, out sy, out client);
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

public delegate bool EnumChildProc(System.IntPtr h, System.IntPtr l);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool EnumChildWindows(System.IntPtr parent, EnumChildProc cb, System.IntPtr l);

[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int GetClassNameW(System.IntPtr h, System.Text.StringBuilder sb, int n);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint msg, System.IntPtr wp, System.IntPtr lp, uint flags, uint timeout, out System.IntPtr res);

[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);

[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern System.IntPtr OpenProcess(uint access, bool inherit, uint pid);

[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool CloseHandle(System.IntPtr h);

[System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError = true)]
public static extern bool OpenProcessToken(System.IntPtr proc, uint access, out System.IntPtr token);

[System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError = true)]
public static extern bool GetTokenInformation(System.IntPtr token, int infoClass, out uint info, int len, out int retLen);

[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern System.IntPtr GetCurrentProcess();

public class WindowFrameworkInfo {
  public string topClass = "";
  public string framework = "win32";
  public long renderHwnd = 0;
  public bool hasChromium = false;
  public bool hasXaml = false;
  public bool isQt = false;
  public bool isFlutter = false;
  public bool isWpf = false;
  public bool isWinForms = false;
  public bool isSelfDrawnMsaa = false;
}

static System.Collections.Generic.Dictionary<long, WindowFrameworkInfo> frameworkCache = new System.Collections.Generic.Dictionary<long, WindowFrameworkInfo>();
static System.Collections.Generic.Dictionary<uint, bool> elevatedPidCache = new System.Collections.Generic.Dictionary<uint, bool>();
static System.Collections.Generic.Dictionary<long, int> activated = new System.Collections.Generic.Dictionary<long, int>();
static int selfElevatedState = -1;

static bool IsCurrentProcessElevated() {
  if (selfElevatedState >= 0) return selfElevatedState == 1;
  System.IntPtr tok;
  bool elev = false;
  if (OpenProcessToken(GetCurrentProcess(), 0x0008, out tok)) {
    try {
      uint val = 0; int ret = 0;
      if (GetTokenInformation(tok, 20, out val, 4, out ret)) elev = (val != 0);
    } finally { CloseHandle(tok); }
  }
  selfElevatedState = elev ? 1 : 0;
  return elev;
}

// Detects whether the target window belongs to an elevated (Administrator) process while this worker is non-elevated (UIPI).
public static bool IsWindowElevated(long hwndValue) {
  if (IsCurrentProcessElevated()) return false;
  uint pid = 0;
  GetWindowThreadProcessId(new System.IntPtr(hwndValue), out pid);
  if (pid == 0) return false;
  bool cached;
  if (elevatedPidCache.TryGetValue(pid, out cached)) return cached;
  bool isElev = false;
  System.IntPtr hProc = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (hProc == System.IntPtr.Zero) {
    int err = System.Runtime.InteropServices.Marshal.GetLastWin32Error();
    if (err == 5) isElev = true; // ERROR_ACCESS_DENIED on protected/elevated process
  } else {
    try {
      System.IntPtr tok;
      if (OpenProcessToken(hProc, 0x0008, out tok)) {
        try {
          uint val = 0; int ret = 0;
          if (GetTokenInformation(tok, 20, out val, 4, out ret)) isElev = (val != 0);
        } finally { CloseHandle(tok); }
      } else if (System.Runtime.InteropServices.Marshal.GetLastWin32Error() == 5) {
        isElev = true;
      }
    } finally { CloseHandle(hProc); }
  }
  elevatedPidCache[pid] = isElev;
  return isElev;
}

// Classifies any top-level window's UI framework by inspecting its class and child bridge HWNDs (cached per HWND).
public static WindowFrameworkInfo InspectFramework(long hwndValue) {
  WindowFrameworkInfo cached;
  if (frameworkCache.TryGetValue(hwndValue, out cached)) {
    if (IsWindow(new System.IntPtr(hwndValue)) && (cached.renderHwnd == 0 || IsWindow(new System.IntPtr(cached.renderHwnd)))) {
      return cached;
    }
    frameworkCache.Remove(hwndValue);
  }
  System.IntPtr top = new System.IntPtr(hwndValue);
  WindowFrameworkInfo info = new WindowFrameworkInfo();
  System.Text.StringBuilder sb = new System.Text.StringBuilder(128);
  GetClassNameW(top, sb, 128);
  string topCls = sb.ToString();
  string topLow = topCls.ToLowerInvariant();
  info.topClass = topCls;

  bool topIsChromium = topLow.StartsWith("chrome_widgetwin_") || topLow == "chrome_renderwidgethosthwnd" || topLow == "mozillawindowclass";
  if (topIsChromium) info.hasChromium = true;
  if (topLow == "chrome_renderwidgethosthwnd") info.renderHwnd = hwndValue;
  if (topLow == "applicationframewindow" || topLow == "cascadia_hosting_window_class" || topLow == "cabinetwclass" || topLow == "notepad") {
    info.hasXaml = true;
  }
  if ((topLow.StartsWith("qt5") || topLow.StartsWith("qt6")) && topLow.Contains("qwindow")) {
    info.isQt = true;
  }
  if (topLow == "flutter_runner_win32_window") {
    info.isFlutter = true;
  }
  if (topLow.StartsWith("hwndwrapper[")) {
    info.isWpf = true;
  }
  if (topLow.StartsWith("windowsforms10.")) {
    info.isWinForms = true;
  }

  int childCount = 0;
  EnumChildWindows(top, delegate(System.IntPtr h, System.IntPtr l) {
    childCount++;
    System.Text.StringBuilder cs = new System.Text.StringBuilder(128);
    GetClassNameW(h, cs, 128);
    string c = cs.ToString();
    string cl = c.ToLowerInvariant();
    if (cl == "chrome_renderwidgethosthwnd") {
      if (info.renderHwnd == 0) info.renderHwnd = h.ToInt64();
      info.hasChromium = true;
    } else if (cl == "wry_webview" || cl.StartsWith("chrome_widgetwin_")) {
      info.hasChromium = true;
    } else if (cl == "windows.ui.core.corewindow"
      || cl == "microsoft.ui.content.desktopchildsitebridge"
      || cl == "windows.ui.composition.desktopwindowcontentbridge"
      || cl == "desktopwindowxamlsource") {
      info.hasXaml = true;
    } else if (cl == "flutterview") {
      info.isFlutter = true;
    }
    return childCount < 48;
  }, System.IntPtr.Zero);

  if (topLow == "txguifoundation" && !info.hasChromium && !info.hasXaml) {
    info.isSelfDrawnMsaa = true;
  }

  if (info.isSelfDrawnMsaa) info.framework = "self_drawn_msaa";
  else if (info.hasChromium && !topIsChromium) info.framework = "webview2";
  else if (info.hasChromium) info.framework = "chromium";
  else if (info.isFlutter) info.framework = "flutter";
  else if (info.isQt) info.framework = "qt";
  else if (info.hasXaml) info.framework = "xaml";
  else if (info.isWpf) info.framework = "wpf";
  else if (info.isWinForms) info.framework = "winforms";
  else info.framework = "win32";

  frameworkCache[hwndValue] = info;
  return info;
}

// Returns the Chrome_RenderWidgetHostHWND descendant (Chromium/Electron/WebView2 content) or 0.
public static long ChromiumRenderHwnd(long hwndValue) {
  return InspectFramework(hwndValue).renderHwnd;
}

// Chromium builds its web accessibility tree lazily: it turns on when an assistive-technology client asks
// via WM_GETOBJECT (OBJID_CLIENT for MSAA, UiaRootObjectId -25 for UIA). Done once per HWND.
public static bool ActivateChromium(long hwndValue, long renderValue) {
  if (activated.ContainsKey(hwndValue)) return false;
  activated[hwndValue] = 1;
  System.IntPtr res;
  System.IntPtr top = new System.IntPtr(hwndValue);
  System.IntPtr render = renderValue != 0 ? new System.IntPtr(renderValue) : top;
  SendMessageTimeout(render, 0x003D, System.IntPtr.Zero, new System.IntPtr(-4), 0x0002, 300, out res);
  SendMessageTimeout(render, 0x003D, System.IntPtr.Zero, new System.IntPtr(-25), 0x0002, 300, out res);
  if (render != top) {
    SendMessageTimeout(top, 0x003D, System.IntPtr.Zero, new System.IntPtr(-4), 0x0002, 300, out res);
    SendMessageTimeout(top, 0x003D, System.IntPtr.Zero, new System.IntPtr(-25), 0x0002, 300, out res);
  }
  return true;
}
'@

$msaa = [Slipwing.MsaaApi]

$script:UiaLoaded = $false
$script:UiaFailed = $false

function Ensure-Uia {
  if ($script:UiaLoaded) { return $true }
  if ($script:UiaFailed) { return $false }
  try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -AssemblyName WindowsBase
    Add-Type -Namespace Slipwing -Name UiaScan -ReferencedAssemblies 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase' -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool GetWindowRect(System.IntPtr h, out RECT rect);

[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

// On-screen UIA descendants of a Chromium/Electron window, as window-relative controls.
// FindAll with IsOffscreen=false lets the provider skip off-screen subtrees; caching only the
// returned elements' properties avoids per-property cross-process calls.
public class UiaControl {
  public string name;
  public string role;
  public int x;
  public int y;
  public int width;
  public int height;
  public int cx;
  public int cy;
}

public class UiaTreeResult {
  public System.Collections.Generic.List<UiaControl> controls = new System.Collections.Generic.List<UiaControl>();
  public int elapsed_ms;
  public bool truncated;
}

public static UiaTreeResult Scan(long hwndValue, int maxNodes, int timeoutMs, string query) {
  System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
  UiaTreeResult result = new UiaTreeResult();
  System.IntPtr hwnd = new System.IntPtr(hwndValue);
  RECT wr;
  if (!GetWindowRect(hwnd, out wr)) return result;
  int winW = wr.Right - wr.Left;
  int winH = wr.Bottom - wr.Top;
  if (maxNodes < 1) maxNodes = 300;
  query = query ?? "";

  System.Windows.Automation.AutomationElement root = System.Windows.Automation.AutomationElement.FromHandle(hwnd);
  System.Windows.Automation.Condition cond = new System.Windows.Automation.PropertyCondition(System.Windows.Automation.AutomationElement.IsOffscreenProperty, false);
  System.Windows.Automation.CacheRequest cr = new System.Windows.Automation.CacheRequest();
  cr.Add(System.Windows.Automation.AutomationElement.NameProperty);
  cr.Add(System.Windows.Automation.AutomationElement.BoundingRectangleProperty);
  cr.Add(System.Windows.Automation.AutomationElement.ControlTypeProperty);
  cr.TreeScope = System.Windows.Automation.TreeScope.Element;
  System.Windows.Automation.AutomationElementCollection all;
  System.IDisposable act = cr.Activate();
  try {
    all = root.FindAll(System.Windows.Automation.TreeScope.Descendants, cond);
  } finally {
    act.Dispose();
  }

  System.Collections.Generic.Dictionary<string, bool> seen = new System.Collections.Generic.Dictionary<string, bool>();
  foreach (System.Windows.Automation.AutomationElement e in all) {
    if (result.controls.Count >= maxNodes || sw.ElapsedMilliseconds >= timeoutMs) { result.truncated = true; break; }
    try {
      System.Windows.Automation.AutomationElement.AutomationElementInformation c = e.Cached;
      string name = c.Name;
      if (string.IsNullOrEmpty(name)) continue;
      name = name.Trim();
      if (name.Length == 0) continue;
      if (query.Length > 0 && name.IndexOf(query, System.StringComparison.OrdinalIgnoreCase) < 0) continue;
      System.Windows.Rect b = c.BoundingRectangle;
      if (double.IsInfinity(b.Width) || double.IsInfinity(b.Height) || b.Width <= 0 || b.Height <= 0) continue;
      int rx = (int)System.Math.Round(b.X) - wr.Left;
      int ry = (int)System.Math.Round(b.Y) - wr.Top;
      int w = (int)System.Math.Round(b.Width);
      int h = (int)System.Math.Round(b.Height);
      int cx = rx + w / 2;
      int cy = ry + h / 2;
      if (cx < 0 || cy < 0 || cx > winW || cy > winH) continue;
      string role = "unknown";
      try { role = c.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant(); } catch (System.Exception) {}
      string key = name + "|" + role + "|" + cx + "|" + cy;
      if (seen.ContainsKey(key)) continue;
      seen[key] = true;
      UiaControl ctrl = new UiaControl();
      ctrl.name = name; ctrl.role = role; ctrl.x = rx; ctrl.y = ry; ctrl.width = w; ctrl.height = h; ctrl.cx = cx; ctrl.cy = cy;
      result.controls.Add(ctrl);
    } catch (System.Exception) {}
  }
  result.elapsed_ms = (int)sw.ElapsedMilliseconds;
  return result;
}
'@
    $script:UiaLoaded = $true
    return $true
  } catch {
    $script:UiaFailed = $true
    return $false
  }
}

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

function Handle-ListWindows($req) {
  $items = $api::ListWindows()
  $out = New-Object System.Collections.ArrayList
  foreach ($w in $items) {
    [void]$out.Add(@{
      id = $w.Id
      pid = [int]$w.Pid
      app_name = $w.AppName
      title = $w.Title
      class_name = $w.ClassName
      visible = [bool]$w.Visible
      minimized = [bool]$w.Minimized
      bounds = @{
        x = [int]$w.X
        y = [int]$w.Y
        width = [int]$w.Width
        height = [int]$w.Height
      }
    })
  }
  return @{ ok = $true; windows = @($out.ToArray()) }
}

function Handle-FastType($req) {
  $hwnd = Parse-Hwnd $req.hwnd
  $text = if ($null -ne $req.text) { [string]$req.text } else { '' }
  $clear = [bool]$req.clear
  $submit = [bool]$req.submit
  $restoreFocus = if ($null -ne $req.restoreFocus) { [bool]$req.restoreFocus } else { $true }
  $r = $api::FastType($hwnd, $text, $clear, $submit, $restoreFocus)
  return @{
    ok = [bool]$r.Ok
    via = 'win32_fast_type'
    length = [int]$r.Length
    submit = [bool]$r.Submit
    restored_focus = [bool]$r.RestoredFocus
    restored_clipboard = [bool]$r.RestoredClipboard
  }
}

function Handle-PostScroll($req) {
  $hwnd = Parse-Hwnd $req.hwnd
  $x = [int][Math]::Round([double]$req.x)
  $y = [int][Math]::Round([double]$req.y)
  $delta = if ($null -ne $req.delta -and [string]$req.delta -ne '') { [int][Math]::Round([double]$req.delta) } else { -360 }
  $horizontal = [bool]$req.horizontal
  $r = $api::PostScroll($hwnd, $x, $y, $delta, $horizontal)
  return @{
    ok = $true
    target_hwnd = [string]$r.TargetHwnd
    client_x = [int]$r.ClientX
    client_y = [int]$r.ClientY
    screen_x = [int]$r.ScreenX
    screen_y = [int]$r.ScreenY
    delta = $delta
    horizontal = $horizontal
  }
}

function Handle-PostHover($req) {
  $hwnd = Parse-Hwnd $req.hwnd
  $x = [int][Math]::Round([double]$req.x)
  $y = [int][Math]::Round([double]$req.y)
  $r = $api::PostHover($hwnd, $x, $y)
  return @{
    ok = $true
    target_hwnd = [string]$r.TargetHwnd
    client_x = [int]$r.ClientX
    client_y = [int]$r.ClientY
    screen_x = [int]$r.ScreenX
    screen_y = [int]$r.ScreenY
  }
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

function Test-BitmapHasContent($bmp, [int]$winW, [int]$winH) {
  if ($null -eq $bmp -or $winW -le 0 -or $winH -le 0) { return $false }
  for ($iy = 1; $iy -le 4; $iy++) {
    $sy = [Math]::Min($winH - 1, [Math]::Max(0, [int][Math]::Floor($winH * ($iy / 5.0))))
    for ($ix = 1; $ix -le 4; $ix++) {
      $sx = [Math]::Min($winW - 1, [Math]::Max(0, [int][Math]::Floor($winW * ($ix / 5.0))))
      $px = $bmp.GetPixel($sx, $sy)
      if ($px.R -ne 0 -or $px.G -ne 0 -or $px.B -ne 0) { return $true }
    }
  }
  return $false
}

function Capture-WindowRawBitmap([IntPtr]$hwnd, [int]$winW, [int]$winH) {
  $bmp = New-Object System.Drawing.Bitmap($winW, $winH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $captured = $false
  $hasContent = $false
  try {
    # Try PW_RENDERFULLCONTENT (2), then default GDI (0), then PW_CLIENTONLY|PW_RENDERFULLCONTENT (3).
    foreach ($pwFlag in @([uint32]2, [uint32]0, [uint32]3)) {
      $gSrc = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $hdc = $gSrc.GetHdc()
        try {
          $ok = $api::PrintWindow($hwnd, $hdc, $pwFlag)
        } finally {
          $gSrc.ReleaseHdc($hdc)
        }
      } finally {
        $gSrc.Dispose()
      }
      if ($ok) {
        $captured = $true
        if (Test-BitmapHasContent $bmp $winW $winH) {
          $hasContent = $true
          break
        }
      }
    }
    # If PrintWindow produced a blank GPU/overlay frame and the window is currently foreground & unminimized,
    # fall back to CopyFromScreen on its exact rect without moving the mouse or stealing focus.
    if (-not $hasContent -and -not $api::IsIconic($hwnd) -and $api::GetForegroundWindow() -eq $hwnd) {
      $r = New-Object Slipwing.WinWorkerApi+RECT
      if ($api::GetWindowRect($hwnd, [ref]$r)) {
        $gScreen = [System.Drawing.Graphics]::FromImage($bmp)
        try {
          $gScreen.CopyFromScreen([int]$r.Left, [int]$r.Top, 0, 0, (New-Object System.Drawing.Size($winW, $winH)))
          $captured = $true
        } catch {} finally {
          $gScreen.Dispose()
        }
      }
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

    if (-not (Test-BitmapHasContent $src $winW $winH)) {
      $isElev = $false
      try { $isElev = [bool]$msaa::IsWindowElevated($hwnd.ToInt64()) } catch {}
      $errObj = @{ ok = $false; fallback = $true; error = 'blank_frame' }
      if ($isElev) { $errObj.elevated = $true }
      return $errObj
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

  $fw = $null
  try { $fw = $msaa::InspectFramework($hwndVal) } catch { $fw = $null }
  $fwName = if ($null -ne $fw) { [string]$fw.framework } else { 'win32' }
  $isElevated = $false
  try { $isElevated = [bool]$msaa::IsWindowElevated($hwndVal) } catch { $isElevated = $false }

  $scan = $null
  $source = 'msaa'
  $activatedNow = $false
  $totalElapsed = 0

  # Route 1: Legacy self-drawn MSAA-only frameworks (e.g. TXGuiFoundation / QQ Music).
  # MSAA is fast (~130ms) and rich, while UIA FindAll(Descendants) hangs for >2s returning 0 nodes.
  if ($null -ne $fw -and $fw.isSelfDrawnMsaa) {
    $scan = $msaa::Scan($hwndVal, $maxNodes, $maxDepth, $timeoutMs, $query)
    $totalElapsed = [int]$scan.elapsed_ms
    $source = 'msaa'
    $needsUiaFallback = if ([string]::IsNullOrEmpty($query)) { $scan.controls.Count -le 2 } else { $scan.controls.Count -eq 0 }
    if ($needsUiaFallback -and (Ensure-Uia)) {
      $deep = $null
      try { $deep = [Slipwing.UiaScan]::Scan($hwndVal, [Math]::Min(400, [Math]::Max($maxNodes, 200)), [Math]::Max($timeoutMs, 1200), $query) } catch { $deep = $null }
      if ($null -ne $deep) {
        $totalElapsed += [int]$deep.elapsed_ms
        if ($deep.controls.Count -gt $scan.controls.Count) {
          $scan = $deep
          $source = 'uia'
        }
      }
    }
  } else {
    # Route 2: Modern UIA-native frameworks (Chromium/Electron, WebView2/Tauri, WinUI3/UWP/XAML, Qt5/Qt6,
    # Flutter, WPF, WinForms, Explorer/Shell, standard Win32). Cached UIA FindAll(IsOffscreen=false) is
    # both much richer and 3-6x faster than recursive MSAA walking.
    $uiaCap = [Math]::Min(400, [Math]::Max($maxNodes, 200))
    $uiaBudget = [Math]::Max($timeoutMs, 1200)
    $uiaSource = switch ($fwName) {
      'chromium' { 'uia_chromium' }
      'webview2' { 'uia_webview2' }
      'xaml'     { 'uia_xaml' }
      'qt'       { 'uia_qt' }
      'flutter'  { 'uia_flutter' }
      default    { 'uia' }
    }
    $deep = $null
    if (Ensure-Uia) {
      try { $deep = [Slipwing.UiaScan]::Scan($hwndVal, $uiaCap, $uiaBudget, $query) } catch { $deep = $null }
    }
    if ($null -ne $deep) { $totalElapsed += [int]$deep.elapsed_ms }

    # Lazy Chromium/Electron/WebView2 a11y activation: if the web tree has not been built yet,
    # unfiltered UIA typically sees only 0-6 window-chrome controls. Wake it once with WM_GETOBJECT.
    if ($null -ne $fw -and $fw.hasChromium) {
      $treeMissing = ($null -eq $deep)
      if (-not $treeMissing) {
        if ([string]::IsNullOrEmpty($query)) { $treeMissing = $deep.controls.Count -le 6 }
        elseif ($deep.controls.Count -eq 0 -and (Ensure-Uia)) {
          try { $treeMissing = ([Slipwing.UiaScan]::Scan($hwndVal, 10, $uiaBudget, '')).controls.Count -le 6 } catch { $treeMissing = $false }
        }
      }
      if ($treeMissing -and $msaa::ActivateChromium($hwndVal, [long]$fw.renderHwnd)) {
        $activatedNow = $true
        Start-Sleep -Milliseconds 250
        if (Ensure-Uia) {
          $retried = $null
          try { $retried = [Slipwing.UiaScan]::Scan($hwndVal, $uiaCap, $uiaBudget, $query) } catch { $retried = $null }
          if ($null -ne $retried) {
            $totalElapsed += [int]$retried.elapsed_ms
            if ($null -eq $deep -or $retried.controls.Count -ge $deep.controls.Count) {
              $deep = $retried
            }
          }
        }
      }
    }

    if ($null -ne $deep) {
      $scan = $deep
      $source = $uiaSource
    }

    # MSAA fallback when UIA failed or yielded a very sparse tree.
    $scanSparse = $false
    if ($null -ne $scan) {
      $scanSparse = if ([string]::IsNullOrEmpty($query)) { $scan.controls.Count -le 3 } else { $scan.controls.Count -eq 0 }
    }
    $needsMsaaFallback = ($null -eq $scan) -or $scanSparse
    if ($needsMsaaFallback) {
      $msaaScan = $msaa::Scan($hwndVal, $maxNodes, $maxDepth, $timeoutMs, $query)
      $totalElapsed += [int]$msaaScan.elapsed_ms
      if ($null -eq $scan -or $msaaScan.controls.Count -gt $scan.controls.Count) {
        $scan = $msaaScan
        $source = 'msaa'
      }
    }
  }

  $items = @()
  if ($null -ne $scan) {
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
  }
  $res = @{
    ok         = $true
    count      = [int]$items.Count
    elapsed_ms = [int]$totalElapsed
    truncated  = if ($null -ne $scan) { [bool]$scan.truncated } else { $false }
    source     = $source
    framework  = $fwName
    activated  = $activatedNow
    controls   = @($items)
  }
  if ($isElevated) {
    $res.elevated = $true
    if ($items.Count -eq 0) { $res.warning = 'target_window_elevated_uipi' }
  }
  return $res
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
      'list_windows'   { Handle-ListWindows $req }
      'fast_type'      { Handle-FastType $req }
      'post_scroll'    { Handle-PostScroll $req }
      'post_hover'     { Handle-PostHover $req }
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
