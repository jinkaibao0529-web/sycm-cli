@echo off
setlocal
set "DEST=%LOCALAPPDATA%\MarketWorkbenchMCP"
if exist "%DEST%\sycm-cli-main\scripts\install-workbuddy.cmd" goto install
if not exist "%DEST%" mkdir "%DEST%" || exit /b 1
curl.exe --fail --silent --show-error --location "https://codeload.github.com/jinkaibao0529-web/sycm-cli/zip/refs/heads/main" --output "%DEST%\source.zip" || exit /b 1
tar.exe -xf "%DEST%\source.zip" -C "%DEST%" || exit /b 1
:install
call "%DEST%\sycm-cli-main\scripts\install-workbuddy.cmd"
exit /b %errorlevel%
