@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "PATH=C:\Program Files\nodejs;%APPDATA%\npm;%USERPROFILE%\.cargo\bin;%PATH%"

for /f "delims=" %%V in ('node -p "require('./src-tauri/tauri.conf.json').version"') do set "NOTCH_RELEASE_VERSION=%%V"
if not defined NOTCH_RELEASE_VERSION exit /b 1

set "NOTCH_VCVARS=C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%NOTCH_VCVARS%" (
    set "NOTCH_VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
)
if exist "%NOTCH_VCVARS%" call "%NOTCH_VCVARS%"

echo Building Notch %NOTCH_RELEASE_VERSION% x64 setup...
call npm run tauri -- build --bundles nsis || exit /b 1

set "NOTCH_SETUP=Notch_%NOTCH_RELEASE_VERSION%_x64-setup.exe"
set "NOTCH_BUNDLE=src-tauri\target\release\bundle\nsis\%NOTCH_SETUP%"
if not exist "%NOTCH_BUNDLE%" exit /b 1
if not exist "release" mkdir "release" || exit /b 1
copy /Y "%NOTCH_BUNDLE%" "release\%NOTCH_SETUP%" || exit /b 1
echo Installer: "%CD%\release\%NOTCH_SETUP%"
