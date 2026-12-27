@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === 正在同步最新台股三大法人、期權散戶與美國總經數據 ===
node scripts/fetch-data.mjs
echo.
echo 完成！可重新整理網頁查看最新數據。
pause
