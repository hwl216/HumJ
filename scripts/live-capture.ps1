# 屏幕实测（连拍版）：切到桌面 → 启动自检 → 高频截图 → 切回桌面
param([switch]$Opaque)
$ErrorActionPreference = 'Continue'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:ELECTRON_ENABLE_LOGGING = '1'
Remove-Item Env:AIMDESK_TEST_OPAQUE -ErrorAction SilentlyContinue
if ($Opaque) { $env:AIMDESK_TEST_OPAQUE = '1' }
Remove-Item Env:AIMDESK_TEST_RECT -ErrorAction SilentlyContinue
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
New-Item -ItemType Directory -Force .selftest | Out-Null
$tag = if ($Opaque) { 'opaque' } else { 'transparent' }
Get-ChildItem .selftest -Filter "burst-$tag-*.png" -ErrorAction SilentlyContinue | Remove-Object
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
function Grab($name) {
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$PWD\.selftest\$name"); $g.Dispose(); $bmp.Dispose()
}

$shell = New-Object -ComObject Shell.Application
$job = Start-Job -ScriptBlock { param($dir) Set-Location $dir; & .\node_modules\.bin\electron.cmd . --selftest 2>&1 } -ArgumentList "$PWD"
try {
  $shell.ToggleDesktop()
  $t0 = Get-Date
  # burst: one frame every 0.4s, 18 frames (~7s). Early frames = plain desktop baseline; app should be attached by ~3s.
  for ($i = 0; $i -lt 18; $i++) {
    $target = $t0.AddMilliseconds(400 * $i); $wait = ($target - (Get-Date)).TotalMilliseconds; if ($wait -gt 0) { Start-Sleep -Milliseconds ([int]$wait) }
    Grab ("burst-{0}-{1:D2}.png" -f $tag, $i)
  }
  Wait-Job $job -Timeout 40 | Out-Null
  Receive-Job $job | Where-Object { "$_" -match 'attach|shown|corrected|Uncaught|test' } | ForEach-Object { "  [app] $_" }
} finally {
  Remove-Job $job -Force -ErrorAction SilentlyContinue
  $shell.ToggleDesktop()
  "desktop restored"
}
