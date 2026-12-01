# Red child window visibility test with selectable process DPI awareness. WE window is hidden during the test to rule out occlusion.
# Usage: .\scripts\red-test2.ps1 -DpiAware none|pm|pmv2
param([string]$DpiAware = 'none')
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class RD {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowW")] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowExW")] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateWindowExW")] public static extern IntPtr CreateWindowExW(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr h, int color, byte alpha, int flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool UpdateWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool InvalidateRect(IntPtr h, IntPtr r, bool erase);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("gdi32.dll")] public static extern IntPtr CreateSolidBrush(int color);
  [DllImport("user32.dll")] public static extern ushort SetClassLongW(IntPtr h, int i, IntPtr v);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr GetModuleHandleW(string n);
  public static string Cls(IntPtr h){ var sb=new StringBuilder(256); GetClassNameW(h,sb,256); return sb.ToString(); }
}
"@
# DPI context handles are negative small values encoded as HANDLE; pass them as IntPtr from int.
$ctx = switch ($DpiAware) { 'pm' { [IntPtr](-3) } 'pmv2' { [IntPtr](-4) } 'unaware-gdiscaled' { [IntPtr](-5) } default { [IntPtr]::Zero } }
$setOk = $false; if ($ctx -ne [IntPtr]::Zero) { $setOk = [RD]::SetProcessDpiAwarenessContext($ctx) }
"DpiAware=$DpiAware set=$setOk awareness-now=$([RD]::GetAwarenessFromDpiAwarenessContext([RD]::GetThreadDpiAwarenessContext()))"
$N = [NullString]::Value
$prog = [RD]::FindWindowW('Progman', $N)
$wk = [RD]::FindWindowExW($prog, [IntPtr]::Zero, 'WorkerW', $N)
$we = [RD]::FindWindowExW($wk, [IntPtr]::Zero, 'WPEVideoWallpaper', $N)
$pr = New-Object RD+RECT; [void][RD]::GetWindowRect($prog, [ref]$pr); "Progman rect in this process's coords: $($pr.L),$($pr.T)-$($pr.R),$($pr.B)"
$WS_CHILD = [Convert]::ToUInt32('40000000', 16); $WS_VISIBLE = [Convert]::ToUInt32('10000000', 16); $WS_CLIPSIBLINGS = [Convert]::ToUInt32('04000000', 16)
$bmp = New-Object System.Drawing.Bitmap 1, 1; $g = [System.Drawing.Graphics]::FromImage($bmp)
function C() { $g.CopyFromScreen((New-Object System.Drawing.Point 960, 540), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size 1, 1)); $c = $bmp.GetPixel(0, 0); return "$($c.R),$($c.G),$($c.B)" }
$shell = New-Object -ComObject Shell.Application
$h = [IntPtr]::Zero; $shown = $false
try {
  for ($i = 0; $i -lt 4 -and -not $shown; $i++) { $shell.ToggleDesktop(); Start-Sleep -Milliseconds 1500; $fg = [RD]::Cls([RD]::GetForegroundWindow()); if ($fg -match 'Progman|WorkerW') { $shown = $true } }
  if (-not $shown) { throw 'desktop not visible' }
  if ($we -ne [IntPtr]::Zero) { [void][RD]::ShowWindow($we, 0) }
  Start-Sleep -Milliseconds 800
  "center without WE: $(C)"
  # parent client coords = screen coords minus virtual-screen origin (-2560,-183); target screen rect = (560,240)-(1360,840)
  $EX_LAYERED = 0x80000
  $h = [RD]::CreateWindowExW([uint32](0x80 -bor $EX_LAYERED), 'STATIC', 'AimDeskRed', [uint32]($WS_CHILD -bor $WS_VISIBLE -bor $WS_CLIPSIBLINGS), 2560 + 560, 183 + 240, 800, 600, $wk, [IntPtr]::Zero, [RD]::GetModuleHandleW($null), [IntPtr]::Zero)
  [void][RD]::SetLayeredWindowAttributes($h, 0, 255, 2)   # LWA_ALPHA, fully opaque
  if ($h -eq [IntPtr]::Zero) { "create-as-child failed err=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"; throw 'create failed' }
  [void][RD]::SetClassLongW($h, -10, [RD]::CreateSolidBrush(0x0000FF))
  [void][RD]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x0043)
  [void][RD]::InvalidateRect($h, [IntPtr]::Zero, $true); [void][RD]::UpdateWindow($h)
  $r = New-Object RD+RECT; [void][RD]::GetWindowRect($h, [ref]$r); "red rect=$($r.L),$($r.T)-$($r.R),$($r.B) parent=$([RD]::GetParent($h))"
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $prev = 0
  foreach ($t in 300, 900, 1800) {
    Start-Sleep -Milliseconds ($t - $prev); $prev = $t
    $fg = [RD]::Cls([RD]::GetForegroundWindow())
    $f = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $gg = [System.Drawing.Graphics]::FromImage($f); $gg.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $gg.Dispose()
    $f.Save("$PWD\.selftest\red3-$DpiAware-$t.png"); $f.Dispose()
    "  t+$t ms fg=$fg"
  }
} finally {
  if ($h -ne [IntPtr]::Zero) { [void][RD]::DestroyWindow($h) }
  if ($we -ne [IntPtr]::Zero) { [void][RD]::ShowWindow($we, 5) }
  if ($shown) { $shell.ToggleDesktop() }
  'done'
}