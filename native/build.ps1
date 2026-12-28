param(
  [switch]$Selftest
)
$ErrorActionPreference = 'Stop'

$nativeDir = $PSScriptRoot
$root = Split-Path -Parent $nativeDir
$zig = $env:ZIG_EXE
if (-not $zig) {
  $cand = Join-Path $root 'tools\zig\ziglang\zig.exe'
  if (Test-Path $cand) { $zig = $cand }
}
if (-not $zig -or -not (Test-Path $zig)) {
  throw "zig.exe not found at tools\zig\ziglang\zig.exe (set ZIG_EXE)"
}

$cache = if ($env:ZIG_CACHE) { $env:ZIG_CACHE } else { Join-Path $env:TEMP 'atri-zig-cache' }
$env:ZIG_GLOBAL_CACHE_DIR = $cache
$env:ZIG_LOCAL_CACHE_DIR = $cache + '-local'

$sdkInc = Join-Path $nativeDir 'iot-miniapp-sdk\include'
$stubDir = Join-Path $nativeDir 'stubs-aarch64'
$csrc = Join-Path $nativeDir 'csrc'
$outDir = Join-Path $root 'libs'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$outSo = Join-Path $outDir 'libjsapi_atri.so'

$common = @(
  'cc', '-target', 'aarch64-linux-gnu.2.17',
  '-O2', '-g0', '-Wl,-s', '-fPIC', '-shared', '-fvisibility=hidden',
  '-I', $sdkInc,
  '-I', $csrc,
  '-Wall', '-Wextra', '-Wno-unused-parameter', '-Wno-sign-compare'
)

$soArgs = $common + @(
  (Join-Path $csrc 'atri_jsapi.c'),
  (Join-Path $csrc 'atri_kms.c'),
  (Join-Path $csrc 'atri_gfx.c'),
  (Join-Path $csrc 'atri_audio.c'),
  (Join-Path $stubDir 'libquickjs.so'),
  (Join-Path $stubDir 'libopus.so.0'),
  (Join-Path $stubDir 'libasound.so.2'),
  '-lm', '-lpthread',
  '-Wl,-soname,libjsapi_atri.so',
  '-o', $outSo
)

Write-Host "Building libjsapi_atri.so with zig $(& $zig version)..."
& $zig @soArgs
if ($LASTEXITCODE -ne 0) { throw "build libjsapi_atri.so failed ($LASTEXITCODE)" }

# Mirror into arm64* subdirs expected by Falcon AMR packager
foreach ($sub in @('arm64', 'arm64-y01_1', 'arm64-y01', 'arm64-y02_1', 'arm64-y02')) {
  $d = Join-Path $outDir $sub
  New-Item -ItemType Directory -Force -Path $d | Out-Null
  Copy-Item -Force $outSo (Join-Path $d 'libjsapi_atri.so')
}

$py = 'python'
if (-not (Test-Path $py)) { $py = 'python' }
& $py (Join-Path $nativeDir 'check_elf.py') $outSo $stubDir
if ($LASTEXITCODE -ne 0) { throw "ELF check failed" }

if ($Selftest) {
  $outBin = Join-Path $nativeDir 'atri_selftest'
  $binArgs = @(
    'cc', '-target', 'aarch64-linux-gnu.2.17',
    '-O2', '-g0', '-Wl,-s', '-Wl,--allow-shlib-undefined', '-I', $csrc,
    (Join-Path $csrc 'atri_selftest.c'),
    (Join-Path $csrc 'atri_kms.c'),
    (Join-Path $csrc 'atri_gfx.c'),
    (Join-Path $csrc 'atri_audio.c'),
    (Join-Path $stubDir 'libopus.so.0'),
    (Join-Path $stubDir 'libasound.so.2'),
    '-lm', '-lpthread',
    '-o', $outBin
  )
  Write-Host "Building atri_selftest..."
  & $zig @binArgs
  if ($LASTEXITCODE -ne 0) { throw "build atri_selftest failed ($LASTEXITCODE)" }
  & $py (Join-Path $nativeDir 'check_elf.py') $outBin $stubDir --bin
  if ($LASTEXITCODE -ne 0) { throw "selftest ELF check failed" }
}
