@echo off
setlocal
set "DEST=%LOCALAPPDATA%\MarketWorkbenchMCP\v0.4.3"
if exist "%DEST%\sycm-cli-0.4.3\scripts\install-workbuddy.cmd" goto install
if not exist "%DEST%" mkdir "%DEST%" || exit /b 1
echo Downloading the Market Workbench installer...
curl.exe --fail --show-error --location --connect-timeout 15 --max-time 120 "https://codeload.github.com/jinkaibao0529-web/sycm-cli/zip/refs/tags/v0.4.3" --output "%DEST%\source.zip" || exit /b 1
tar.exe -xf "%DEST%\source.zip" -C "%DEST%" || exit /b 1
:install
call "%DEST%\sycm-cli-0.4.3\scripts\install-workbuddy.cmd"
exit /b %errorlevel%
