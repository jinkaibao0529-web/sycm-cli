@echo off
setlocal
set "ROOT=%~dp0.."
if defined MARKET_MCP_MANAGED_PYTHON goto managed
where py >nul 2>&1 && py -3.11 -c "import venv" >nul 2>&1 && goto launcher
call :find_python
if defined PYTHON_EXE goto python
:managed
echo Preparing a private Python 3.11 runtime...
set "UV_HOME=%LOCALAPPDATA%\MarketWorkbenchMCP-runtime"
if not exist "%UV_HOME%" mkdir "%UV_HOME%" || exit /b 1
if not exist "%UV_HOME%\uv.exe" (
  curl.exe --fail --silent --show-error --location "https://github.com/astral-sh/uv/releases/download/0.13.15/uv-x86_64-pc-windows-msvc.zip" --output "%UV_HOME%\uv.zip" || exit /b 1
  tar.exe -xf "%UV_HOME%\uv.zip" -C "%UV_HOME%" || exit /b 1
)
set "UV_PYTHON_INSTALL_DIR=%UV_HOME%\python"
"%UV_HOME%\uv.exe" run --no-project --python 3.11 --managed-python "%ROOT%\scripts\install_workbuddy.py"
exit /b %errorlevel%
:launcher
py -3.11 "%ROOT%\scripts\install_workbuddy.py"
exit /b %errorlevel%
:python
"%PYTHON_EXE%" "%ROOT%\scripts\install_workbuddy.py"
exit /b %errorlevel%
:find_python
set "PYTHON_EXE="
if exist "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" set "PYTHON_EXE=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
if defined PYTHON_EXE exit /b
python -c "import sys,venv; sys.exit(sys.version_info[:2] != (3,11))" >nul 2>&1 && set "PYTHON_EXE=python"
exit /b
:missing
echo Python 3.11 not found. Install Python 3.11 from python.org, then run this script again.
exit /b 1
