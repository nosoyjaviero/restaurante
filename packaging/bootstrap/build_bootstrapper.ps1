$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$releaseDir = Join-Path $root "release"
$versionFile = Join-Path $root "VERSION"
$version = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { "1.0.1" }
$sourceFile = Join-Path $PSScriptRoot "MesaBootstrapper.cs"
$iconFile = Join-Path $root "packaging\icons\mesa.ico"

New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

$csc = Get-ChildItem "${env:SystemRoot}\Microsoft.NET\Framework64" -Filter csc.exe -Recurse -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending |
    Select-Object -First 1
if (-not $csc) {
    $csc = Get-ChildItem "${env:SystemRoot}\Microsoft.NET\Framework" -Filter csc.exe -Recurse -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
}
if (-not $csc) {
    throw "No se encontró el compilador .NET Framework (csc.exe) en Windows."
}

if (-not (Test-Path $iconFile -PathType Leaf)) {
    python (Join-Path $root "packaging\generate_icons.py")
}

$outExe = Join-Path $releaseDir "Instalar-Mesa-Entorno-$version.exe"
$latestExe = Join-Path $releaseDir "Instalar-Mesa-Entorno.exe"

$cscArgs = @(
    "/nologo",
    "/target:exe",
    "/platform:anycpu",
    "/optimize+",
    "/out:$outExe"
)
if (Test-Path $iconFile -PathType Leaf) {
    $cscArgs += "/win32icon:$iconFile"
}
$cscArgs += $sourceFile

& $csc.FullName @cscArgs
if ($LASTEXITCODE -ne 0) {
    throw "Falló la compilación de Instalar-Mesa-Entorno.exe."
}

Copy-Item -Force $outExe $latestExe
Write-Host "Autoejecutable creado: release\Instalar-Mesa-Entorno-$version.exe (y release\Instalar-Mesa-Entorno.exe)"
