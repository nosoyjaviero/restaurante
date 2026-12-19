using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace MesaBootstrapper
{
    internal static class Program
    {
        private const string DefaultRepoUrl = "https://github.com/nosoyjaviero/mesa.git";
        private const string FallbackPythonUrl = "https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe";
        private const string FallbackNodeMsiUrl = "https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi";
        private const string FallbackVcRedistUrl = "https://aka.ms/vs/17/release/vc_redist.x64.exe";

        private static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            Console.Title = "Mesa - Instalador de Dependencias y Ejecucion";

            bool checkOnly = false;
            bool noLaunch = false;
            bool buildPackages = false;
            string repoArg = null;
            string dirArg = null;

            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg == "--help" || arg == "-h" || arg == "/?")
                {
                    PrintHelp();
                    return 0;
                }
                if (arg == "--check-only" || arg == "--dry-run")
                {
                    checkOnly = true;
                }
                else if (arg == "--no-launch")
                {
                    noLaunch = true;
                }
                else if (arg == "--build")
                {
                    buildPackages = true;
                }
                else if (arg == "--repo" && i + 1 < args.Length)
                {
                    repoArg = args[++i];
                }
                else if (arg == "--dir" && i + 1 < args.Length)
                {
                    dirArg = args[++i];
                }
            }

            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2

                PrintBanner();
                RefreshPathFromRegistry();

                string localProject = FindLocalProjectRoot();
                if (checkOnly)
                {
                    RunCheckOnly(localProject);
                    return 0;
                }

                Console.WriteLine("[1/5] Verificando software base necesario...");
                EnsureVcRedist();

                if (localProject == null)
                {
                    EnsureGit();
                    localProject = CloneOrUpdateRepository(repoArg, dirArg);
                }
                else
                {
                    Console.WriteLine("  [OK] Codigo fuente local detectado: " + localProject);
                }

                string pythonExe = EnsurePython();
                string nodeExe = EnsureNode();
                string npmCmd = ResolveNpmCommand(nodeExe);

                if (buildPackages)
                {
                    EnsureInnoSetupIfPossible();
                }

                Console.WriteLine();
                Console.WriteLine("[2/5] Preparando entorno aislado Python (.venv)...");
                string venvPython = EnsureVirtualEnv(pythonExe, localProject);

                Console.WriteLine();
                Console.WriteLine("[3/5] Instalando dependencias del backend y empaquetado...");
                RunChecked(
                    venvPython,
                    "-m pip install --upgrade pip",
                    localProject,
                    "No se pudo actualizar pip."
                );
                RunChecked(
                    venvPython,
                    "-m pip install -r backend\\requirements.txt -r packaging\\requirements.txt",
                    localProject,
                    "Fallo la instalacion de dependencias Python en backend\\requirements.txt."
                );

                Console.WriteLine();
                Console.WriteLine("[4/5] Instalando dependencias del frontend y compilando interfaz...");
                InstallAndBuildFrontend(npmCmd, localProject);

                Console.WriteLine();
                Console.WriteLine("Preparando voz local en espanol para los avisos...");
                string voiceScript = Path.Combine(localProject, "packaging", "windows", "install_spanish_voice.ps1");
                int voiceExit = RunProcess(
                    "powershell.exe",
                    "-NoProfile -ExecutionPolicy Bypass -File \"" + voiceScript + "\"",
                    localProject,
                    false
                );
                if (voiceExit != 0)
                {
                    Console.WriteLine("  [AVISO] No se pudo instalar la voz (codigo " + voiceExit + ").");
                    Console.WriteLine("  Instala Texto a voz en espanol en Configuracion > Hora e idioma y reinicia el navegador.");
                }

                RunChecked(
                    venvPython,
                    "packaging\\generate_icons.py",
                    localProject,
                    "No se pudieron generar los iconos de Mesa."
                );

                if (buildPackages)
                {
                    Console.WriteLine();
                    Console.WriteLine("Compilando instalador y ejecutable portable en release\\...");
                    RunChecked(
                        "powershell.exe",
                        "-NoProfile -ExecutionPolicy Bypass -File packaging\\build_windows.ps1 -SkipFrontendInstall -SkipPipInstall",
                        localProject,
                        "Fallo la compilacion de paquetes Windows."
                    );
                }

                Console.WriteLine();
                Console.WriteLine("[5/5] Creando accesos directos de Mesa...");
                CreateMesaShortcuts(localProject);

                if (!noLaunch)
                {
                    Console.WriteLine();
                    Console.WriteLine("Iniciando Mesa automaticamente...");
                    LaunchMesa(localProject);
                    Console.WriteLine("Mesa ya esta arrancando en segundo plano (revisa la bandeja del sistema y tu navegador).");
                }
                else
                {
                    Console.WriteLine("Instalacion completada (--no-launch activo).");
                }

                Console.WriteLine();
                Console.WriteLine("Proceso completado correctamente.");
                PauseIfInteractive();
                return 0;
            }
            catch (Exception ex)
            {
                Console.WriteLine();
                Console.WriteLine("ERROR: " + ex.Message);
                PauseIfInteractive();
                return 1;
            }
        }

        private static void PrintHelp()
        {
            Console.WriteLine("Instalador automatico de entorno y ejecucion para Mesa");
            Console.WriteLine("Opciones:");
            Console.WriteLine("  --repo <url>     URL del repositorio GitHub (si se ejecuta fuera del proyecto)");
            Console.WriteLine("  --dir <ruta>     Carpeta destino al clonar (por defecto %USERPROFILE%\\Mesa)");
            Console.WriteLine("  --build          Compilar tambien Mesa-Setup y Mesa-Portable tras instalar");
            Console.WriteLine("  --no-launch      Instalar todo sin iniciar Mesa al final");
            Console.WriteLine("  --check-only     Mostrar estado de requisitos sin hacer cambios");
        }

        private static void PrintBanner()
        {
            Console.WriteLine("============================================================");
            Console.WriteLine("  MESA - Instalador automatico de requisitos y aplicacion");
            Console.WriteLine("============================================================");
            Console.WriteLine();
        }

        private static void RunCheckOnly(string localProject)
        {
            Console.WriteLine("Proyecto local: " + (localProject ?? "(no encontrado en esta carpeta)"));
            Console.WriteLine("VC++ x64: " + (IsVcRedistInstalled() ? "OK" : "Falta"));
            Console.WriteLine("Git: " + (FindGitExecutable() ?? "Falta"));
            Console.WriteLine("Python 3.10+: " + (FindPythonExecutable() ?? "Falta"));
            Console.WriteLine("Node.js 18+: " + (FindNodeExecutable() ?? "Falta"));
            Console.WriteLine("winget: " + (FindOnPath("winget.exe") ?? "No disponible"));
        }

        private static string FindLocalProjectRoot()
        {
            var roots = new List<string>();
            roots.Add(Environment.CurrentDirectory);
            roots.Add(AppDomain.CurrentDomain.BaseDirectory);

            foreach (string start in roots)
            {
                if (string.IsNullOrEmpty(start))
                {
                    continue;
                }
                DirectoryInfo current = new DirectoryInfo(start.TrimEnd('\\'));
                for (int depth = 0; depth < 4 && current != null; depth++)
                {
                    string managePy = Path.Combine(current.FullName, "backend", "manage.py");
                    string pkgJson = Path.Combine(current.FullName, "frontend", "package.json");
                    if (File.Exists(managePy) && File.Exists(pkgJson))
                    {
                        return current.FullName;
                    }
                    current = current.Parent;
                }
            }
            return null;
        }

        private static void RefreshPathFromRegistry()
        {
            var merged = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            Action<string> addEntries = delegate(string raw)
            {
                if (string.IsNullOrEmpty(raw)) return;
                string[] parts = raw.Split(';');
                for (int i = 0; i < parts.Length; i++)
                {
                    string entry = parts[i].Trim();
                    if (entry.Length > 0 && seen.Add(entry))
                    {
                        merged.Add(entry);
                    }
                }
            };

            try
            {
                using (RegistryKey machineKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"))
                {
                    if (machineKey != null) addEntries(machineKey.GetValue("Path") as string);
                }
            }
            catch { }

            try
            {
                using (RegistryKey userKey = Registry.CurrentUser.OpenSubKey("Environment"))
                {
                    if (userKey != null) addEntries(userKey.GetValue("Path") as string);
                }
            }
            catch { }

            addEntries(Environment.GetEnvironmentVariable("PATH"));
            Environment.SetEnvironmentVariable("PATH", string.Join(";", merged.ToArray()));
        }

        private static string FindOnPath(string fileName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            string[] dirs = pathEnv.Split(';');
            for (int i = 0; i < dirs.Length; i++)
            {
                string dir = dirs[i].Trim();
                if (dir.Length == 0) continue;
                try
                {
                    string candidate = Path.Combine(dir, fileName);
                    if (File.Exists(candidate))
                    {
                        return candidate;
                    }
                }
                catch { }
            }
            return null;
        }

        private static bool IsVcRedistInstalled()
        {
            try
            {
                using (RegistryKey hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                using (RegistryKey key = hklm.OpenSubKey(@"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("Installed");
                        if (val is int && (int)val == 1)
                        {
                            return true;
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        private static void EnsureVcRedist()
        {
            if (IsVcRedistInstalled())
            {
                Console.WriteLine("  [OK] Microsoft Visual C++ Redistributable x64");
                return;
            }

            Console.WriteLine("  [Instalando] Microsoft Visual C++ Redistributable x64...");
            if (TryInstallWithWinget("Microsoft.VCRedist.2015+.x64"))
            {
                if (IsVcRedistInstalled()) return;
            }

            string installer = DownloadToTemp(FallbackVcRedistUrl, "vc_redist.x64.exe");
            int exit = RunProcess(installer, "/install /quiet /norestart", null, false);
            if (exit != 0 && exit != 3010 && !IsVcRedistInstalled())
            {
                throw new InvalidOperationException("No se pudo instalar Visual C++ Redistributable x64 (codigo " + exit + ").");
            }
        }

        private static string FindGitExecutable()
        {
            string onPath = FindOnPath("git.exe");
            if (onPath != null && RunProcessSilent(onPath, "--version") == 0)
            {
                return onPath;
            }
            string[] common = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git", "cmd", "git.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Git", "cmd", "git.exe")
            };
            for (int i = 0; i < common.Length; i++)
            {
                if (File.Exists(common[i]) && RunProcessSilent(common[i], "--version") == 0)
                {
                    return common[i];
                }
            }
            return null;
        }

        private static string EnsureGit()
        {
            string git = FindGitExecutable();
            if (git != null)
            {
                Console.WriteLine("  [OK] Git: " + git);
                return git;
            }

            Console.WriteLine("  [Instalando] Git para Windows...");
            if (TryInstallWithWinget("Git.Git"))
            {
                RefreshPathFromRegistry();
                git = FindGitExecutable();
                if (git != null) return git;
            }

            throw new InvalidOperationException(
                "Git no esta instalado y winget no pudo instalarlo automaticamente. " +
                "Instala Git desde https://git-scm.com/download/win o copia la carpeta del proyecto junto a este ejecutable."
            );
        }

        private static string CloneOrUpdateRepository(string repoArg, string dirArg)
        {
            string repoUrl = repoArg;
            if (string.IsNullOrEmpty(repoUrl))
            {
                Console.WriteLine();
                Console.WriteLine("No se detecto el codigo de Mesa en esta carpeta.");
                Console.Write("URL del repositorio GitHub [" + DefaultRepoUrl + "]: ");
                string input = Console.ReadLine();
                repoUrl = string.IsNullOrEmpty(input) ? DefaultRepoUrl : input.Trim();
            }

            string targetDir = dirArg;
            if (string.IsNullOrEmpty(targetDir))
            {
                string defaultDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Mesa");
                Console.Write("Carpeta donde instalar el proyecto [" + defaultDir + "]: ");
                string inputDir = Console.ReadLine();
                targetDir = string.IsNullOrEmpty(inputDir) ? defaultDir : inputDir.Trim();
            }

            string git = EnsureGit();
            if (Directory.Exists(Path.Combine(targetDir, ".git")))
            {
                Console.WriteLine("Actualizando repositorio existente en " + targetDir + "...");
                RunChecked(git, "-C \"" + targetDir + "\" pull --ff-only", null, "No se pudo actualizar el repositorio.");
            }
            else
            {
                if (Directory.Exists(targetDir) && Directory.GetFileSystemEntries(targetDir).Length > 0)
                {
                    throw new InvalidOperationException("La carpeta destino ya existe y no esta vacia: " + targetDir);
                }
                string parent = Path.GetDirectoryName(targetDir);
                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                Console.WriteLine("Clonando desde GitHub (si es privado, inicia sesion en la ventana de GitHub)...");
                RunChecked(git, "clone \"" + repoUrl + "\" \"" + targetDir + "\"", null, "Fallo al clonar el repositorio desde GitHub.");
            }

            if (!File.Exists(Path.Combine(targetDir, "backend", "manage.py")))
            {
                throw new InvalidOperationException("El repositorio clonado no contiene backend\\manage.py.");
            }
            return targetDir;
        }

        private static bool IsValidPython(string exePath)
        {
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath)) return false;
            if (exePath.IndexOf("\\WindowsApps\\", StringComparison.OrdinalIgnoreCase) >= 0) return false;

            string output;
            int exit = RunProcessCapture(exePath, "-c \"import sys; print(str(sys.version_info[0])+'.'+str(sys.version_info[1]))\"", out output);
            if (exit != 0 || string.IsNullOrEmpty(output)) return false;
            string[] parts = output.Trim().Split('.');
            int major, minor;
            if (parts.Length >= 2 && int.TryParse(parts[0], out major) && int.TryParse(parts[1], out minor))
            {
                return major > 3 || (major == 3 && minor >= 10);
            }
            return false;
        }

        private static string FindPythonExecutable()
        {
            var candidates = new List<string>();
            string onPath = FindOnPath("python.exe");
            if (onPath != null) candidates.Add(onPath);

            string localProg = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Python");
            string[] versions = new string[] { "Python313", "Python312", "Python311", "Python310" };
            for (int i = 0; i < versions.Length; i++)
            {
                candidates.Add(Path.Combine(localProg, versions[i], "python.exe"));
                candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), versions[i], "python.exe"));
                candidates.Add(@"C:\" + versions[i] + @"\python.exe");
            }

            for (int i = 0; i < candidates.Count; i++)
            {
                if (IsValidPython(candidates[i]))
                {
                    return candidates[i];
                }
            }
            return null;
        }

        private static string EnsurePython()
        {
            string python = FindPythonExecutable();
            if (python != null)
            {
                Console.WriteLine("  [OK] Python 3.10+: " + python);
                return python;
            }

            Console.WriteLine("  [Instalando] Python 3.12...");
            if (TryInstallWithWinget("Python.Python.3.12"))
            {
                RefreshPathFromRegistry();
                python = FindPythonExecutable();
                if (python != null) return python;
            }

            string installer = DownloadToTemp(FallbackPythonUrl, "python-3.12-amd64.exe");
            RunChecked(installer, "/quiet InstallAllUsers=0 PrependPath=1 Include_pip=1", null, "Fallo la instalacion de Python 3.12.");
            RefreshPathFromRegistry();
            python = FindPythonExecutable();
            if (python == null)
            {
                throw new InvalidOperationException("Python se instalo, pero no se encontro python.exe. Cierra y vuelve a abrir el instalador.");
            }
            return python;
        }

        private static bool IsValidNode(string exePath)
        {
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath)) return false;
            string output;
            int exit = RunProcessCapture(exePath, "-p \"process.versions.node\"", out output);
            if (exit != 0 || string.IsNullOrEmpty(output)) return false;
            string[] parts = output.Trim().Split('.');
            int major;
            return parts.Length >= 1 && int.TryParse(parts[0], out major) && major >= 18;
        }

        private static string FindNodeExecutable()
        {
            var candidates = new List<string>();
            string onPath = FindOnPath("node.exe");
            if (onPath != null) candidates.Add(onPath);
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"));

            for (int i = 0; i < candidates.Count; i++)
            {
                if (IsValidNode(candidates[i]))
                {
                    return candidates[i];
                }
            }
            return null;
        }

        private static string EnsureNode()
        {
            string node = FindNodeExecutable();
            if (node != null)
            {
                Console.WriteLine("  [OK] Node.js: " + node);
                return node;
            }

            Console.WriteLine("  [Instalando] Node.js LTS...");
            if (TryInstallWithWinget("OpenJS.NodeJS.LTS"))
            {
                RefreshPathFromRegistry();
                node = FindNodeExecutable();
                if (node != null) return node;
            }

            string msi = DownloadToTemp(FallbackNodeMsiUrl, "node-lts-x64.msi");
            RunChecked("msiexec.exe", "/i \"" + msi + "\" /qn /norestart", null, "Fallo la instalacion de Node.js LTS.");
            RefreshPathFromRegistry();
            node = FindNodeExecutable();
            if (node == null)
            {
                throw new InvalidOperationException("Node.js se instalo, pero no se encontro node.exe. Cierra y vuelve a abrir el instalador.");
            }
            return node;
        }

        private static string ResolveNpmCommand(string nodeExe)
        {
            string nodeDir = Path.GetDirectoryName(nodeExe);
            string npmAdjacent = Path.Combine(nodeDir, "npm.cmd");
            if (File.Exists(npmAdjacent)) return npmAdjacent;
            string npmOnPath = FindOnPath("npm.cmd");
            if (npmOnPath != null) return npmOnPath;
            throw new InvalidOperationException("No se encontro npm.cmd junto a Node.js.");
        }

        private static void EnsureInnoSetupIfPossible()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Inno Setup 6", "ISCC.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Inno Setup 6", "ISCC.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Inno Setup 6", "ISCC.exe")
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                if (File.Exists(candidates[i]))
                {
                    Console.WriteLine("  [OK] Inno Setup 6: " + candidates[i]);
                    return;
                }
            }
            Console.WriteLine("  [Instalando] Inno Setup 6...");
            TryInstallWithWinget("JRSoftware.InnoSetup");
        }

        private static string EnsureVirtualEnv(string basePython, string projectRoot)
        {
            string venvPython = Path.Combine(projectRoot, "backend", ".venv", "Scripts", "python.exe");
            if (!File.Exists(venvPython))
            {
                RunChecked(basePython, "-m venv backend\\.venv", projectRoot, "No se pudo crear el entorno virtual backend\\.venv.");
            }
            if (!File.Exists(venvPython))
            {
                throw new InvalidOperationException("No se encontro backend\\.venv\\Scripts\\python.exe.");
            }
            return venvPython;
        }

        private static void InstallAndBuildFrontend(string npmCmd, string projectRoot)
        {
            string lockFile = Path.Combine(projectRoot, "frontend", "package-lock.json");
            string installArgs = File.Exists(lockFile) ? "--prefix frontend ci" : "--prefix frontend install";
            int exit = RunProcess("cmd.exe", "/s /c \"\"" + npmCmd + "\" " + installArgs + "\"", projectRoot, false);
            if (exit != 0)
            {
                RunChecked("cmd.exe", "/s /c \"\"" + npmCmd + "\" --prefix frontend install\"", projectRoot, "Fallo npm install en frontend.");
            }
            RunChecked("cmd.exe", "/s /c \"\"" + npmCmd + "\" --prefix frontend run build\"", projectRoot, "Fallo npm run build en frontend.");
        }

        private static void CreateMesaShortcuts(string projectRoot)
        {
            string pythonw = Path.Combine(projectRoot, "backend", ".venv", "Scripts", "pythonw.exe");
            if (!File.Exists(pythonw))
            {
                pythonw = Path.Combine(projectRoot, "backend", ".venv", "Scripts", "python.exe");
            }
            string launcherPy = Path.Combine(projectRoot, "packaging", "launcher.py");
            string iconPath = Path.Combine(projectRoot, "packaging", "icons", "mesa.ico");
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs");

            CreateShortcut(Path.Combine(desktop, "Mesa.lnk"), pythonw, "\"" + launcherPy + "\"", projectRoot, iconPath);
            CreateShortcut(Path.Combine(startMenu, "Mesa.lnk"), pythonw, "\"" + launcherPy + "\"", projectRoot, iconPath);
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string arguments, string workingDir, string iconPath)
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                scType.InvokeMember("Arguments", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
                scType.InvokeMember("WorkingDirectory", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                if (File.Exists(iconPath))
                {
                    scType.InvokeMember("IconLocation", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { iconPath });
                }
                scType.InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);
                Marshal.FinalReleaseComObject(shortcut);
                Marshal.FinalReleaseComObject(shell);
            }
            catch (Exception ex)
            {
                Console.WriteLine("  [Aviso] No se pudo crear el acceso directo " + shortcutPath + ": " + ex.Message);
            }
        }

        private static void LaunchMesa(string projectRoot)
        {
            string pythonw = Path.Combine(projectRoot, "backend", ".venv", "Scripts", "pythonw.exe");
            if (!File.Exists(pythonw))
            {
                pythonw = Path.Combine(projectRoot, "backend", ".venv", "Scripts", "python.exe");
            }
            string launcherPy = Path.Combine(projectRoot, "packaging", "launcher.py");
            var psi = new ProcessStartInfo(pythonw, "\"" + launcherPy + "\"");
            psi.WorkingDirectory = projectRoot;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process proc = Process.Start(psi);
            Thread.Sleep(1500);
            if (proc != null && proc.HasExited && proc.ExitCode != 0)
            {
                throw new InvalidOperationException("Mesa se cerro al iniciar (codigo " + proc.ExitCode + "). Revisa %LOCALAPPDATA%\\Mesa\\logs\\mesa.log.");
            }
        }

        private static bool TryInstallWithWinget(string packageId)
        {
            string winget = FindOnPath("winget.exe");
            if (winget == null) return false;
            string arguments = string.Format(
                "install --id {0} -e --source winget --accept-package-agreements --accept-source-agreements --silent",
                packageId
            );
            int exit = RunProcess(winget, arguments, null, false);
            return exit == 0;
        }

        private static string DownloadToTemp(string url, string fileName)
        {
            string target = Path.Combine(Path.GetTempPath(), "mesa-bootstrap-" + fileName);
            Console.WriteLine("  Descargando " + fileName + "...");
            using (var client = new WebClient())
            {
                client.DownloadFile(url, target);
            }
            return target;
        }

        private static void RunChecked(string fileName, string arguments, string workingDir, string errorMessage)
        {
            int exit = RunProcess(fileName, arguments, workingDir, false);
            if (exit != 0)
            {
                throw new InvalidOperationException(errorMessage + " (codigo " + exit + ")");
            }
        }

        private static int RunProcess(string fileName, string arguments, string workingDir, bool hidden)
        {
            var psi = new ProcessStartInfo(fileName, arguments);
            if (!string.IsNullOrEmpty(workingDir)) psi.WorkingDirectory = workingDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = hidden;
            using (Process proc = Process.Start(psi))
            {
                proc.WaitForExit();
                return proc.ExitCode;
            }
        }

        private static int RunProcessSilent(string fileName, string arguments)
        {
            string ignored;
            return RunProcessCapture(fileName, arguments, out ignored);
        }

        private static int RunProcessCapture(string fileName, string arguments, out string output)
        {
            output = "";
            try
            {
                var psi = new ProcessStartInfo(fileName, arguments);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                using (Process proc = Process.Start(psi))
                {
                    output = proc.StandardOutput.ReadToEnd();
                    proc.WaitForExit();
                    return proc.ExitCode;
                }
            }
            catch
            {
                return -1;
            }
        }

        private static void PauseIfInteractive()
        {
            try
            {
                if (!Console.IsInputRedirected)
                {
                    Console.WriteLine("Presiona Enter para cerrar...");
                    Console.ReadLine();
                }
            }
            catch { }
        }
    }
}
