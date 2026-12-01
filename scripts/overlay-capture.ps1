# Overlay layer live test (no desktop toggle needed). Launch selftest in overlay mode and capture the screen
# at idle and during a session. Usage: .\scripts\overlay-capture.ps1 [-Shield]
# ASCII only.
param([switch]$Shield, [switch]$Secondary, [switch]$Packaged)
$ErrorActionPreference = 'Continue'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:ELECTRON_ENABLE_LOGGING = '1'; $env:AIMDESK_SELFTEST_LAYER = 'overlay'
if ($Packaged) {
  Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process AimDesk -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $histFile = Join-Path $env:TEMP 'aimdesk-selftest\data.json'
  $histBefore = 0; if (Test-Path $histFile) { $histBefore = ((Get-Content $histFile -Raw | ConvertFrom-Json).history | Measure-Object).Count }
  $proc = Start-Process -FilePath "$PWD\release\win-unpacked\AimDesk.exe" -ArgumentList '--selftest' -PassThru
  Start-Sleep -Seconds 16
  $alive = -not $proc.HasExited; if ($alive) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  $histAfter = 0; if (Test-Path $histFile) { $histAfter = ((Get-Content $histFile -Raw | ConvertFrom-Json).history | Measure-Object).Count }
  "packaged app: alive-after-16s=$alive  selftest history $histBefore -> $histAfter  (增长 1 = 一局完整跑完并提交了结果)"
  exit 0
}
if ($Shield) { Remove-Item Env:AIMDESK_TEST_CAPTURE -ErrorAction SilentlyContinue } else { $env:AIMDESK_TEST_CAPTURE = '0' }
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 600
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
New-Item -ItemType Directory -Force .selftest | Out-Null
$tag = if ($Shield) { 'shield' } else { 'noshield' }
if ($Secondary) { $tag = "$tag-2nd"; $env:AIMDESK_SELFTEST_DISPLAY = '3252296171' } else { Remove-Item Env:AIMDESK_SELFTEST_DISPLAY -ErrorAction SilentlyContinue }
Get-ChildItem .selftest -Filter "ov-$tag-*.png" -ErrorAction SilentlyContinue | ForEach-Object { $_.Delete() }
if ($Secondary) { $b = New-Object System.Drawing.Rectangle -2560, -183, 2560, 1600 } else { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds }
function Grab($name) {
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $g.Dispose()
  $bmp.Save("$PWD\.selftest\$name"); $bmp.Dispose()
}
$job = Start-Job -ScriptBlock { param($dir) Set-Location $dir; & .\node_modules\.bin\electron.cmd . --selftest 2>&1 } -ArgumentList "$PWD"
$t0 = Get-Date
foreach ($t in 3500, 7000, 8000, 9000, 10500) {
  $w = $t - ((Get-Date) - $t0).TotalMilliseconds; if ($w -gt 0) { Start-Sleep -Milliseconds ([int]$w) }
  Grab ("ov-{0}-{1:D5}.png" -f $tag, $t)
}
Wait-Job $job -Timeout 60 | Out-Null
Receive-Job $job | Where-Object { "$_" -match 'overlay|session|result|Uncaught|wall\]' } | ForEach-Object { "  [app] $_" }
Remove-Job $job -Force -ErrorAction SilentlyContinue
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
'done'