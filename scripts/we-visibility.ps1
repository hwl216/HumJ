# Is Wallpaper Engine's window actually what is on screen? Hide it briefly while the desktop is shown and sample pixels.
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class WE {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowW")] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="FindWindowExW")] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  public static string Cls(IntPtr h){ var sb=new StringBuilder(256); GetClassNameW(h,sb,256); return sb.ToString(); }
}
"@
$N = [NullString]::Value
$prog = [WE]::FindWindowW('Progman', $N)
$wk = [WE]::FindWindowExW($prog, [IntPtr]::Zero, 'WorkerW', $N)
$we = [WE]::FindWindowExW($wk, [IntPtr]::Zero, 'WPEVideoWallpaper', $N)
"WE video hwnd = $we"
function Sample($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $g.Dispose()
  $bmp.Save("$PWD\.selftest\$name"); $bmp.Dispose()
}
$shell = New-Object -ComObject Shell.Application
$shown = $false
try {
  for ($i = 0; $i -lt 4 -and -not $shown; $i++) { $shell.ToggleDesktop(); Start-Sleep -Milliseconds 1500; $fg = [WE]::Cls([WE]::GetForegroundWindow()); "  toggle #$i fg=$fg"; if ($fg -match 'Progman|WorkerW') { $shown = $true } }
  if (-not $shown) { throw 'desktop not visible' }
  Start-Sleep -Milliseconds 800
  Sample 'we-0-with.png'
  [void][WE]::ShowWindow($we, 0)       # SW_HIDE
  Start-Sleep -Milliseconds 1000
  Sample 'we-1-hidden.png'
  [void][WE]::ShowWindow($we, 5)       # SW_SHOW
  Start-Sleep -Milliseconds 1000
  Sample 'we-2-restored.png'
} finally {
  [void][WE]::ShowWindow($we, 5)
  if ($shown) { $shell.ToggleDesktop() }
  'done'
}