@echo off
chcp 65001 >nul
title LLM Usage Monitor
cd /d "%~dp0"
echo ============================================
echo  LLM 用量监控服务（可见控制台）
echo  关闭此窗口 = 停止监控，请勿最小化后误关
echo  页面: http://127.0.0.1:5590
echo ============================================
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js，请先安装 22.13 及以上版本：https://nodejs.org
  echo.
  pause
  exit /b 1
)
node server\index.js %*
echo.
echo [服务已退出] 按任意键关闭窗口...
pause >nul
