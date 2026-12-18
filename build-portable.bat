@echo off
chcp 65001 >nul
setlocal
echo ============================================================
echo   Q-Email Windows 便携版 (.exe) 一键环境检测与构建
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-portable.ps1" %*
set EXIT_CODE=%ERRORLEVEL%

echo.
if %EXIT_CODE% NEQ 0 (
    echo [错误] 构建或环境检测未通过（退出码: %EXIT_CODE%）。
) else (
    echo [完成] 便携版产物已输出至 release-portable\ 目录。
)
pause
exit /b %EXIT_CODE%
