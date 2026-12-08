@echo off
setlocal DisableDelayedExpansion

pushd "%~dp0" || exit /b 1
set "VENV_PY=.venv\Scripts\python.exe"
set "PY_OK=sys.implementation.name == 'cpython' and (3, 10) <= sys.version_info[:2] <= (3, 13) and struct.calcsize('P') == 8"
set "CHECK_PY=import sys, struct; sys.exit(not (%PY_OK%))"
set "CHECK_BASE=import sys, struct, pathlib; sys.exit(not (%PY_OK%) or (pathlib.Path(sys.base_prefix) / 'conda-meta').is_dir())"

echo [1/4] Checking Windows build tools...
call :check_node
if not errorlevel 1 goto :node_ready
call :install_tool OpenJS.NodeJS.LTS "Node.js LTS with npm, version 20 or newer"
if errorlevel 1 goto :failed
call :check_node
if errorlevel 1 (
  echo [ERROR] Node.js 20+ and npm.cmd must be available. Reopen setup after installing Node.js LTS.
  goto :failed
)

:node_ready
reg.exe query "HKLM\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" /v Installed /reg:64 2>nul | findstr.exe /i /r /c:"0x1$" >nul
if not errorlevel 1 goto :runtime_ready
call :install_tool Microsoft.VCRedist.2015+.x64 "Microsoft Visual C++ x64 Redistributable"
if errorlevel 1 goto :failed

:runtime_ready
echo [2/4] Preparing the private Python environment...
if exist "%VENV_PY%" goto :validate_venv
if exist ".venv" goto :invalid_venv
call :find_python
if not errorlevel 1 goto :create_venv
call :install_tool Python.Python.3.11 "64-bit Python 3.11 with the Python launcher"
if errorlevel 1 goto :failed
call :find_python
if errorlevel 1 (
  echo [ERROR] Cannot find 64-bit Python. Install Python 3.11 with the launcher and reopen setup.
  goto :failed
)

:create_venv
%BASE_PY% -m venv ".venv"
if errorlevel 1 goto :failed

:validate_venv
"%VENV_PY%" -c "%CHECK_PY%"
if errorlevel 1 goto :invalid_venv
"%VENV_PY%" -c "import sys, pathlib; sys.exit(sys.prefix == sys.base_prefix or pathlib.Path(sys.prefix).resolve() != pathlib.Path('.venv').resolve())"
if errorlevel 1 goto :invalid_venv

echo [3/4] Installing and checking inspection libraries. The first download can take several minutes.
"%VENV_PY%" -m pip install --upgrade pip
if errorlevel 1 goto :failed
"%VENV_PY%" -m pip install -r requirements.txt
if errorlevel 1 goto :failed
"%VENV_PY%" -m pip check
if errorlevel 1 goto :failed
"%VENV_PY%" -c "import fastapi, uvicorn, multipart, cv2, ezdxf, pymupdf, pydantic_settings, torch, torchvision, imagingcontrol4; from segment_anything import SamPredictor"
if errorlevel 1 (
  echo [ACTION] Check the library error above. For Windows DLL errors, verify the Visual C++ x64 runtime
  echo          and use a venv created from standalone 64-bit Python rather than a Conda installation.
  goto :failed
)

echo [4/4] Restoring the locked frontend packages and building the workstation...
call npm.cmd --prefix frontend ci --include=dev --no-audit --no-fund
if errorlevel 1 goto :failed
call npm.cmd --prefix frontend run build
if errorlevel 1 goto :failed
if not exist "frontend\dist\index.html" goto :failed

echo [OK] Software prepared. Use launch_operator.bat for daily startup.
if not exist "models\sam_vit_b_01ec64.pth" echo [ACTION] SAM needs models\sam_vit_b_01ec64.pth before segmentation will work.
echo [CHECK] For live capture, install the vendor camera driver and verify the DFK on this PC.
popd
exit /b 0

:check_node
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" >nul 2>nul
if errorlevel 1 exit /b 1
call npm.cmd --version >nul 2>nul
exit /b %errorlevel%

:find_python
for %%V in (3.11 3.12 3.13 3.10) do (
  py.exe -%%V -c "%CHECK_BASE%" >nul 2>nul
  if not errorlevel 1 (
    set "BASE_PY=py.exe -%%V"
    exit /b 0
  )
)
set "BASE_PY=python.exe"
%BASE_PY% -c "%CHECK_BASE%" >nul 2>nul
exit /b %errorlevel%

:install_tool
where.exe winget.exe >nul 2>nul
if errorlevel 1 (
  echo [ACTION] WinGet is unavailable. Install %~2 using your approved installer, then rerun setup.
  exit /b 1
)
echo [SETUP] Installing %~2 with Windows Package Manager. Approve Windows prompts if permitted.
winget.exe install --id "%~1" --exact --source winget
if errorlevel 1 exit /b 1
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path"`) do set "PATH=%%P"
exit /b 0

:invalid_venv
echo [ERROR] Existing .venv is incomplete or incompatible. It was not removed.
echo         Use a fresh application folder or move the old .venv aside. Use 64-bit Python 3.11.
:failed
echo [ERROR] Preparation stopped. Correct the error above and run setup again.
popd
exit /b 1