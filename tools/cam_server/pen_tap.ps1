param(
    [int]$X = 240,
    [int]$Y = 700,
    [int]$TrackingId = 7,
    [string]$Serial = ""
)

$ErrorActionPreference = "Stop"
$adb = "adb"

function Build-InputEvent([uint16]$Type, [uint16]$Code, [int32]$Value) {
    $buf = New-Object byte[] 24
    # tv_sec (8 bytes) + tv_usec (8 bytes) stay 0
    [BitConverter]::GetBytes($Type).CopyTo($buf, 16)
    [BitConverter]::GetBytes($Code).CopyTo($buf, 18)
    [BitConverter]::GetBytes($Value).CopyTo($buf, 20)
    return $buf
}

$downList = New-Object System.Collections.Generic.List[byte]
$downList.AddRange([byte[]](Build-InputEvent 3 57 $TrackingId))
$downList.AddRange([byte[]](Build-InputEvent 3 53 $X))
$downList.AddRange([byte[]](Build-InputEvent 3 54 $Y))
$downList.AddRange([byte[]](Build-InputEvent 1 330 1))
$downList.AddRange([byte[]](Build-InputEvent 0 0 0))

$upList = New-Object System.Collections.Generic.List[byte]
$upList.AddRange([byte[]](Build-InputEvent 3 57 -1))
$upList.AddRange([byte[]](Build-InputEvent 1 330 0))
$upList.AddRange([byte[]](Build-InputEvent 0 0 0))

$tmpDown = Join-Path $env:TEMP "atri_tap_down.bin"
$tmpUp = Join-Path $env:TEMP "atri_tap_up.bin"
[IO.File]::WriteAllBytes($tmpDown, $downList.ToArray())
[IO.File]::WriteAllBytes($tmpUp, $upList.ToArray())

& $adb -s $Serial push $tmpDown /tmp/atri_tap_down.bin | Out-Null
& $adb -s $Serial push $tmpUp /tmp/atri_tap_up.bin | Out-Null
& $adb -s $Serial shell "cat /tmp/atri_tap_down.bin > /dev/input/event1; sleep 0.08; cat /tmp/atri_tap_up.bin > /dev/input/event1"
Write-Host "Tapped X=$X Y=$Y"
