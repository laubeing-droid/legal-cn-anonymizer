@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_DEBUG="
set "NODE_USE_ENV_PROXY="
set "NODE_COMPILE_CACHE="
set "LCA_NODE=%LOCALAPPDATA%\Programs\LegalCNAnonymizer\node.exe"
if not exist "%LCA_NODE%" goto missing
"%LCA_NODE%" "%~dp0check.mjs" --interactive
set "ret=%errorlevel%"
echo.
pause
exit /b %ret%
:missing
echo 未找到桌面版。请先按默认位置安装当前版本。
pause
exit /b 2
