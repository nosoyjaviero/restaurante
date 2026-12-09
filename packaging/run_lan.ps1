$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$installedExe = "${env:ProgramFiles}\Mesa\Mesa.exe"
$localInstalledExe = "${env:LOCALAPPDATA}\Programs\Mesa\Mesa.exe"
$portableExe = Join-Path $root "release\Mesa.exe"

$executable = $null
foreach ($candidate in @($portableExe, $installedExe, $localInstalledExe)) {
    if (Test-Path $candidate -PathType Leaf) {
        $executable = $candidate
        break
    }
}

if (-not $executable) {
    throw "No se encontró Mesa.exe. Ejecuta .\packaging\build_windows.ps1 o instala Mesa primero."
}

Write-Host "Mesa detectará una IP privada y habilitará los QR automáticamente."
& $executable
if ($LASTEXITCODE -ne 0) {
    throw "Mesa terminó con un error."
}
