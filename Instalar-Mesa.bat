@echo off
setlocal
set "ROOT=%~dp0"
set "EXE=%ROOT%release\Instalar-Mesa-Entorno.exe"

if exist "%EXE%" (
    "%EXE%" %*
    exit /b %ERRORLEVEL%
)

set "CSC="
for /f "delims=" %%F in ('dir /b /s "%SystemRoot%\Microsoft.NET\Framework64\csc.exe" 2^>nul') do set "CSC=%%F"
if "%CSC%"=="" (
    for /f "delims=" %%F in ('dir /b /s "%SystemRoot%\Microsoft.NET\Framework\csc.exe" 2^>nul') do set "CSC=%%F"
)

if "%CSC%"=="" (
    echo No se encontro csc.exe en Windows.
    pause
    exit /b 1
)

set "TEMP_EXE=%TEMP%\Instalar-Mesa-Entorno.exe"
"%CSC%" /nologo /target:exe /platform:anycpu /optimize+ /out:"%TEMP_EXE%" "%ROOT%packaging\bootstrap\MesaBootstrapper.cs"
if errorlevel 1 (
    echo Error al preparar el instalador.
    pause
    exit /b 1
)

"%TEMP_EXE%" %*
exit /b %ERRORLEVEL%
