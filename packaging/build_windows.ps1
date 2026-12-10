param(
    [switch]$SkipFrontendInstall,
    [switch]$SkipPipInstall,
    [switch]$SkipPortable,
    [switch]$SkipInstaller,
    [switch]$SkipBootstrapper
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$frontendDist = Join-Path $root "frontend\dist"
$versionFile = Join-Path $root "VERSION"
$version = if (Test-Path $versionFile) { (Get-Content $versionFile -Raw).Trim() } else { "1.0.3" }
$releaseDir = Join-Path $root "release"
$packagingDistDir = Join-Path $root "packaging\dist"

function Find-InnoSetupCompiler {
    $fromPath = Get-Command "ISCC.exe" -ErrorAction SilentlyContinue
    if ($fromPath) {
        return $fromPath.Source
    }
    $candidates = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate -PathType Leaf)) {
            return $candidate
        }
    }
    return $null
}

Push-Location $root

try {
    New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
    New-Item -ItemType Directory -Force -Path $packagingDistDir | Out-Null

    if (-not $SkipFrontendInstall -and -not (Test-Path (Join-Path $root "frontend\node_modules"))) {
        npm --prefix frontend ci
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la instalación de dependencias del frontend."
        }
    }

    npm --prefix frontend run build
    if ($LASTEXITCODE -ne 0) {
        throw "Falló la compilación del frontend."
    }

    if (-not $SkipPipInstall) {
        python -m pip install -r backend\requirements.txt
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la instalación de dependencias del backend."
        }

        python -m pip install -r packaging\requirements.txt
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la instalación de dependencias de empaquetado."
        }
    }

    python packaging\generate_icons.py
    if ($LASTEXITCODE -ne 0) {
        throw "Falló la generación de íconos."
    }

    $iconPath = Join-Path $root "packaging\icons\mesa.ico"
    $basePyInstallerArgs = @(
        "--clean",
        "--noconfirm",
        "--windowed",
        "--icon", $iconPath,
        "--add-data", "$frontendDist;frontend\dist",
        "--add-data", "$root\backend\config;backend\config",
        "--add-data", "$root\backend\apps;backend\apps",
        "--add-data", "$root\packaging\icons;packaging\icons",
        "--add-data", "$versionFile;.",
        "--collect-all", "django",
        "--collect-all", "rest_framework",
        "--collect-all", "corsheaders",
        "--collect-all", "dotenv",
        "--collect-all", "cheroot",
        "--collect-all", "cryptography",
        "--collect-all", "PIL",
        "--collect-all", "pystray",
        "--exclude-module", "numpy",
        "--exclude-module", "scipy",
        "--exclude-module", "torch",
        "--exclude-module", "matplotlib",
        "--specpath", "packaging",
        "--workpath", "packaging\build"
    )

    if (-not $SkipInstaller) {
        python -m PyInstaller `
            --onedir `
            --name Mesa `
            @basePyInstallerArgs `
            --distpath $packagingDistDir `
            packaging\launcher.py
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la creación del paquete onedir para el instalador."
        }

        $iscc = Find-InnoSetupCompiler
        if ($iscc) {
            $issPath = Join-Path $root "packaging\windows\Mesa.iss"
            & $iscc "/DMyAppVersion=$version" $issPath
            if ($LASTEXITCODE -ne 0) {
                throw "Falló la compilación del instalador con Inno Setup."
            }
            Write-Host "Instalador creado: release\Mesa-Setup-$version.exe"
        }
        else {
            Write-Warning "Inno Setup 6 (ISCC.exe) no está instalado. Se omitió Mesa-Setup-$version.exe."
            Write-Warning "Instálalo con: winget install JRSoftware.InnoSetup"
        }
    }

    if (-not $SkipPortable) {
        $portableName = "Mesa-Portable-$version"
        python -m PyInstaller `
            --onefile `
            --name $portableName `
            @basePyInstallerArgs `
            --distpath $releaseDir `
            packaging\launcher.py
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la creación de release\$portableName.exe."
        }
        try {
            Copy-Item -Force (Join-Path $releaseDir "$portableName.exe") (Join-Path $releaseDir "Mesa.exe")
            Write-Host "Ejecutable portable creado: release\$portableName.exe (y release\Mesa.exe)"
        }
        catch [System.IO.IOException] {
            Write-Warning "No se pudo actualizar release\Mesa.exe; cierra la instancia en uso. El portable nuevo sí está en release\$portableName.exe."
        }
    }

    if (-not $SkipBootstrapper) {
        & (Join-Path $root "packaging\bootstrap\build_bootstrapper.ps1")
        if ($LASTEXITCODE -ne 0) {
            throw "Falló la creación de release\Instalar-Mesa-Entorno-$version.exe."
        }
    }
}
finally {
    Pop-Location
}
