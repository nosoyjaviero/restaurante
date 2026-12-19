param([switch]$CheckOnly)

$ErrorActionPreference = "Stop"

function Test-SpanishVoice {
    try {
        $speaker = New-Object -ComObject SAPI.SpVoice
        foreach ($voice in $speaker.GetVoices()) {
            foreach ($language in ($voice.GetAttribute("Language") -split ";")) {
                if ($language -match "^[0-9a-fA-F]+$" -and
                    (([Convert]::ToInt32($language, 16) -band 0x3ff) -eq 0x0a)) {
                    return $true
                }
            }
        }
    }
    catch {
        Write-Warning "No se pudieron consultar las voces SAPI: $($_.Exception.Message)"
    }
    return $false
}

function Install-SpanishVoice {
    foreach ($name in @("Language.Basic~~~es-ES~0.0.1.0", "Language.TextToSpeech~~~es-ES~0.0.1.0")) {
        $capability = Get-WindowsCapability -Online -Name $name
        if (-not $capability) {
            throw "Windows no ofrece la caracteristica $name."
        }
        if ($capability.State -ne "Installed") {
            Write-Host "Instalando $name desde Windows Update..."
            Add-WindowsCapability -Online -Name $name | Out-Null
            $capability = Get-WindowsCapability -Online -Name $name
            if ($capability.State -ne "Installed") {
                throw "Windows no confirmo la instalacion de $name; puede ser necesario reiniciar."
            }
        }
    }
}

if (Test-SpanishVoice) {
    Write-Host "Ya hay una voz de Windows en espanol."
    exit 0
}
if ($CheckOnly) {
    exit 2
}

try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Host "Windows solicitara permiso de administrador para instalar la voz."
        $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $PSCommandPath
        $process = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
            -ArgumentList $arguments -Verb RunAs -Wait -PassThru
        exit $process.ExitCode
    }

    Install-SpanishVoice
    Write-Host "Voz instalada. Cierra y abre el navegador y activa los avisos en Mesa."
    exit 0
}
catch {
    Write-Error "No se pudo instalar la voz en espanol: $($_.Exception.Message)" -ErrorAction Continue
    exit 1
}
