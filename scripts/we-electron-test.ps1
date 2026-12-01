# Hide Wallpaper Engine's window, run the Electron selftest (opaque variant) while the desktop is shown, capture, restore. ASCII only.
$ErrorActionPreference = 'Continue'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:ELECTRON_ENABLE_LOGGING = '1'; $env:AIMDESK_TEST_OPAQUE = '1'; Remove-Item Env:AIMDESK_TEST_RECT -ErrorAction SilentlyContinue
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 600
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class WE2 {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowW")] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowExW")] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SetParent(IntPtr c, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Cls(IntPtr h){ var sb=new StringBuilder(256); GetClassNameW(h,sb,256); return sb.ToString(); }
}
"@
$N = [NullString]::Value
$prog = [WE2]::FindWindowW('Progman', $N)
$wk = [WE2]::FindWindowExW($prog, [IntPtr]::Zero, 'WorkerW', $N)
$we = [WE2]::FindWindowExW($wk, [IntPtr]::Zero, 'WPEVideoWallpaper', $N)
function Sample($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $g.Dispose()
  $c = $bmp.GetPixel(960, 540); $bmp.Save("$PWD\.selftest\$name"); $bmp.Dispose()
  return "$name center=$($c.R),$($c.G),$($c.B)"
}
function ZOrder($root) { $s = ''; $c = [IntPtr]::Zero; while (($c = [WE2]::FindWindowExW($root, $c, $N, $N)) -ne [IntPtr]::Zero) { $pp = 0; [void][WE2]::GetWindowThreadProcessId($c, [ref]$pp); $s += [WE2]::Cls($c) + "(pid$pp)>" }; return $s }
$shell = New-Object -ComObject Shell.Application
$job = $null; $shown = $false
try {
  for ($i = 0; $i -lt 4 -and -not $shown; $i++) { $shell.ToggleDesktop(); Start-Sleep -Milliseconds 1500; $fg = [WE2]::Cls([WE2]::GetForegroundWindow()); "  toggle #$i fg=$fg"; if ($fg -match 'Progman|WorkerW') { $shown = $true } }
  if (-not $shown) { throw 'desktop not visible' }
  [void][WE2]::ShowWindow($we, 0)   # hide WE
  Start-Sleep -Milliseconds 800
  Sample 'wehide-0-no-we.png'
  $job = Start-Job -ScriptBlock { param($dir) Set-Location $dir; & .\node_modules\.bin\electron.cmd . --selftest 2>&1 } -ArgumentList "$PWD"
  foreach ($t in 2500, 3200, 4000, 5000, 6500) { Start-Sleep -Milliseconds ($t - ($last | ForEach-Object { if ($_) { $_ } else { 0 } })); $last = $t; Sample ("wehide-1-electron-{0:D4}.png" -f $t); "    z: $(ZOrder $wk)" }
  Wait-Job $job -Timeout 45 | Out-Null
  Receive-Job $job | Where-Object { "$_" -match 'attach|shown|Uncaught' } | ForEach-Object { "  [app] $_" }
} finally {
  if ($job) { Remove-Job $job -Force -ErrorAction SilentlyContinue }
  Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  [void][WE2]::ShowWindow($we, 5)   # restore WE
  if ($shown) { $shell.ToggleDesktop() }
  'done'
}