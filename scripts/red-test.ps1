# Red window: sample z-order and screen pixel together, every 150ms after creation. ASCII only.
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class RW5 {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowW")] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowExW")] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateWindowExW")] public static extern IntPtr CreateWindowExW(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll", SetLastError=true)] public static extern int SetWindowLongW(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool UpdateWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool InvalidateRect(IntPtr h, IntPtr r, bool erase);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateSolidBrush(int color);
  [DllImport("user32.dll")] public static extern ushort SetClassLongW(IntPtr h, int i, IntPtr v);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr GetModuleHandleW(string n);
  public static string Cls(IntPtr h){ var sb=new StringBuilder(256); GetClassNameW(h,sb,256); return sb.ToString(); }
}
"@
$N = [NullString]::Value
$prog = [RW5]::FindWindowW('Progman', $N)
$wk = [RW5]::FindWindowExW($prog, [IntPtr]::Zero, 'WorkerW', $N)
$WS_POPUP = [Convert]::ToUInt32('80000000', 16); $WS_CHILD = [Convert]::ToUInt32('40000000', 16); $WS_VISIBLE = [Convert]::ToUInt32('10000000', 16); $WS_CLIPSIBLINGS = [Convert]::ToUInt32('04000000', 16)
function ZOrder($root) { $s = ''; $c = [IntPtr]::Zero; while (($c = [RW5]::FindWindowExW($root, $c, $N, $N)) -ne [IntPtr]::Zero) { $s += [RW5]::Cls($c) + '>' }; return $s }
function MeanOfScreen() {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap 480, 270
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size 480, 270)); $g.Dispose()
  $s = 0.0; for ($y = 0; $y -lt 270; $y += 6) { for ($x = 0; $x -lt 480; $x += 6) { $c = $bmp.GetPixel($x, $y); $s += ($c.R + $c.G + $c.B) / 3 } }
  $bmp.Dispose(); return $s / ([math]::Ceiling(270 / 6) * [math]::Ceiling(480 / 6))
}
$shell = New-Object -ComObject Shell.Application
$h = [IntPtr]::Zero
try {
  $shown = $false
  for ($i = 0; $i -lt 4 -and -not $shown; $i++) { $shell.ToggleDesktop(); Start-Sleep -Milliseconds 1200; $m = MeanOfScreen; "  toggle #$i sample-mean=$([math]::Round($m,1))"; if ($m -lt 232) { $shown = $true } }
  if (-not $shown) { throw 'desktop not visible' }
  "WorkerW z-order before: $(ZOrder $wk)"
  # Variant B: create directly as a WS_CHILD of WorkerW (parent at creation time), like Wallpaper Engine does.
  $h = [RW5]::CreateWindowExW(0x80, 'STATIC', 'AimDeskRed', [uint32]($WS_CHILD -bor $WS_VISIBLE -bor $WS_CLIPSIBLINGS), 2560 + 560, 183 + 240, 800, 600, $wk, [IntPtr]::Zero, [RW5]::GetModuleHandleW($null), [IntPtr]::Zero)
  "created-as-child hwnd=$h err=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
  if ($h -eq [IntPtr]::Zero) { throw 'CreateWindowEx as child failed' }
  [void][RW5]::SetClassLongW($h, -10, [RW5]::CreateSolidBrush(0x0000FF))
  # bring to top of the sibling z-order (HWND_TOP=0, SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW)
  [void][RW5]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x0043)
  [void][RW5]::InvalidateRect($h, [IntPtr]::Zero, $true); [void][RW5]::UpdateWindow($h)
  "red hwnd=$h parent=$([RW5]::GetParent($h)) ex=0x$('{0:X}' -f ([RW5]::GetWindowLongW($h,-20) -band 0xFFFF))"
  $bmp = New-Object System.Drawing.Bitmap 1, 1; $g = [System.Drawing.Graphics]::FromImage($bmp)
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 150
    $g.CopyFromScreen((New-Object System.Drawing.Point 960, 540), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size 1, 1)); $c = $bmp.GetPixel(0, 0)
    "  t+$([int]($i * 150 + 150))ms center=$($c.R),$($c.G),$($c.B)  z: $(ZOrder $wk)"
  }
  $g.Dispose(); $bmp.Dispose()
} finally {
  if ($h -ne [IntPtr]::Zero) { [void][RW5]::DestroyWindow($h) }
  if ($shown) { $shell.ToggleDesktop() }
  'done'
}