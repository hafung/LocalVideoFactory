[CmdletBinding()]
param(
  [string]$AppDir = 'release\win-unpacked',
  [switch]$Export
)
$ErrorActionPreference = 'Stop'
$app = (Resolve-Path $AppDir).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ('frameskiff-demo-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
Write-Host "Smoke artifacts: $work"
$vars = @{
  VOXWEAVE_TEST_USER_DATA = Join-Path $work 'profile'
  VOXWEAVE_COMPOSITION_SMOKE_RESULT = Join-Path $work 'result.json'
  VOXWEAVE_DEMO_SMOKE = '1'
  VOXWEAVE_RESOURCE_ROOT = Join-Path $app 'resources'
  VOXWEAVE_EXPORT_SMOKE_OUTPUT = $(if ($Export) { Join-Path $work 'demo.mp4' })
}
$before = @{}
try {
  foreach ($key in $vars.Keys) {
    $before[$key] = [Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key, $vars[$key])
  }
  foreach ($name in @('frameskiff', 'voxweave')) {
    $cmd = Join-Path $app "resources\cli\$name.cmd"
    & $cmd demo -o (Join-Path $work $name) --json
    if ($LASTEXITCODE -ne 0 -or !(Test-Path (Join-Path $work "$name\edit-plan.json"))) {
      throw "Packaged $name CLI failed"
    }
  }
  $process = Start-Process -FilePath (Join-Path $app 'FrameSkiff.exe') -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "FrameSkiff failed. See $work" }
  $result = Get-Content $env:VOXWEAVE_COMPOSITION_SMOKE_RESULT -Raw -Encoding UTF8 | ConvertFrom-Json
  if (!$result.ok -or !$result.playerReadyObserved -or $result.durationMs -ne 15400 -or !$result.captionTokens) {
    throw "Unexpected demo result. See $work"
  }
  if ($Export -and !(Test-Path $env:VOXWEAVE_EXPORT_SMOKE_OUTPUT)) { throw 'Demo MP4 missing' }
  Write-Host "Packaged CLI aliases and offline demo passed."
} finally {
  foreach ($key in $before.Keys) { [Environment]::SetEnvironmentVariable($key, $before[$key]) }
}
