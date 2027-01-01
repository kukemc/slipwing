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
'@

$api = [Slipwing.WinWorkerApi]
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
