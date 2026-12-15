@echo off
setlocal
set "ROOT=%~dp0.."
where py >nul 2>&1 && py -3.11 -c "import venv" >nul 2>&1 && goto launcher
call :find_python
if defined PYTHON_EXE goto python
where winget >nul 2>&1 || goto missing
echo Installing Python 3.11 for the current Windows user...
winget install --id Python.Python.3.11 --exact --source winget --scope user --accept-package-agreements --accept-source-agreements --disable-interactivity
call :find_python
if defined PYTHON_EXE goto python
goto missing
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
