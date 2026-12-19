import os
import shutil
import subprocess
import unittest
from pathlib import Path


PACKAGING = Path(__file__).resolve().parents[1]
WINDOWS_SCRIPT = PACKAGING / "windows" / "install_spanish_voice.ps1"
LINUX_SCRIPT = PACKAGING / "bootstrap" / "install_linux_voice.sh"


@unittest.skipUnless(os.name == "nt", "Requiere PowerShell de Windows")
class WindowsVoiceSetupTests(unittest.TestCase):
    def test_detects_spanish_sapi_voices_without_confusing_english(self):
        script = r"""
        $ErrorActionPreference = 'Stop'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($env:VOICE_SCRIPT, [ref]$null, [ref]$null)
        $fn = $ast.Find({ param($item) $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq 'Test-SpanishVoice' }, $true)
        Invoke-Expression $fn.Extent.Text
        function New-Object {
            param($ComObject)
            $voice = [pscustomobject]@{}
            $voice | Add-Member -MemberType ScriptMethod -Name GetAttribute -Value { param($name) $script:language }
            $speaker = [pscustomobject]@{}
            $speaker | Add-Member -NotePropertyName voice -NotePropertyValue $voice
            $speaker | Add-Member -MemberType ScriptMethod -Name GetVoices -Value { return ,$this.voice }
            return $speaker
        }
        $script:language = '409'
        if (Test-SpanishVoice) { throw 'Ingles detectado como espanol' }
        $script:language = '80A;409'
        if (-not (Test-SpanishVoice)) { throw 'No detecto espanol' }
        """
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
            env={**os.environ, "VOICE_SCRIPT": str(WINDOWS_SCRIPT)},
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def run_mocked_install(self, body):
        setup = r"""
        $ErrorActionPreference = 'Stop'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($env:VOICE_SCRIPT, [ref]$null, [ref]$null)
        $fn = $ast.Find({ param($item) $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq 'Install-SpanishVoice' }, $true)
        Invoke-Expression $fn.Extent.Text
        $script:states = @{}
        $script:added = @()
        function Get-WindowsCapability {
            param([switch]$Online, [string]$Name)
            [pscustomobject]@{ State = $(if ($script:states[$Name]) { 'Installed' } else { 'NotPresent' }) }
        }
        function Add-WindowsCapability {
            param([switch]$Online, [string]$Name)
            $script:added += $Name
            if (-not $env:SIMULATE_FAILURE) { $script:states[$Name] = $true }
        }
        """
        env = {**os.environ, "VOICE_SCRIPT": str(WINDOWS_SCRIPT)}
        return subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", setup + body],
            env=env, capture_output=True, text=True, timeout=30,
        )

    def test_installs_basic_before_voice_and_is_idempotent(self):
        result = self.run_mocked_install(r"""
        Install-SpanishVoice
        Install-SpanishVoice
        if ($script:added.Count -ne 2 -or $script:added[0] -notlike 'Language.Basic*' -or
            $script:added[1] -notlike 'Language.TextToSpeech*') { throw 'Instalacion incorrecta' }
        """)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reports_when_windows_does_not_confirm_installation(self):
        result = self.run_mocked_install(r"""
        $env:SIMULATE_FAILURE = '1'
        try { Install-SpanishVoice; exit 4 }
        catch { if ($_.Exception.Message -notlike '*no confirmo*') { throw } }
        exit 0
        """)
        self.assertEqual(result.returncode, 0, result.stderr)


def find_bash():
    if os.name == "nt":
        candidate = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git" / "bin" / "bash.exe"
        return str(candidate) if candidate.is_file() else None
    return shutil.which("bash")


@unittest.skipUnless(find_bash(), "Requiere bash")
class LinuxVoiceSetupTests(unittest.TestCase):
    def run_mocked_install(self, installed=False, failure=False, manager="apt-get"):
        # All potentially privileged commands are shell functions, not system commands.
        commands = r"""
        command() {
            if [ "$1" = -v ]; then
                case "$2" in apt-get|dnf|pacman) [ "$2" = "$SIMULATE_MANAGER" ]; return ;; esac
            fi
            builtin command "$@"
        }
        apt-get() { printf 'APT %s\n' "$*"; if [ "$SIMULATE_FAILURE" = 1 ]; then return 42; fi; }
        dnf() { printf 'DNF %s\n' "$*"; }
        rpm() { if [ "$SIMULATE_INSTALLED" = 1 ]; then return 0; else return 1; fi; }
        pacman() { if [ "$1" = -Q ]; then [ "$SIMULATE_INSTALLED" = 1 ]; else printf 'PACMAN %s\n' "$*"; fi; }
        dpkg-query() { if [ "$SIMULATE_INSTALLED" = 1 ]; then printf 'install ok installed'; else return 1; fi; }
        id() { printf '0\n'; }
        export -f command apt-get dnf rpm pacman dpkg-query id
        bash "$1"
        """
        env = {
            **os.environ,
            "SIMULATE_INSTALLED": "1" if installed else "0",
            "SIMULATE_FAILURE": "1" if failure else "0",
            "SIMULATE_MANAGER": manager,
        }
        return subprocess.run(
            [find_bash(), "-c", commands, "voice-test", str(LINUX_SCRIPT)],
            env=env, capture_output=True, text=True, timeout=30,
        )

    def test_missing_packages_are_installed(self):
        result = self.run_mocked_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("APT update", result.stdout)
        self.assertIn("APT install -y speech-dispatcher speech-dispatcher-espeak-ng espeak-ng", result.stdout)

    def test_installed_packages_are_not_reinstalled(self):
        result = self.run_mocked_install(installed=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("APT ", result.stdout)

    def test_install_failure_is_not_reported_as_success(self):
        result = self.run_mocked_install(failure=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Componentes de voz instalados", result.stdout)

    def test_other_supported_linux_package_managers(self):
        for manager, expected in (
            ("dnf", "DNF install -y speech-dispatcher speech-dispatcher-espeak-ng espeak-ng"),
            ("pacman", "PACMAN -S --needed --noconfirm speech-dispatcher espeak-ng"),
        ):
            with self.subTest(manager=manager):
                result = self.run_mocked_install(manager=manager)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(expected, result.stdout)

    def test_unsupported_package_manager_fails_visibly(self):
        result = self.run_mocked_install(manager="unsupported")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Gestor de paquetes no soportado", result.stderr)


if __name__ == "__main__":
    unittest.main()
