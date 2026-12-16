@echo off
chcp 936 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title EPUB Reader 便携版

set "APP_DIR=%~dp0"
set "NODE_EXE=%APP_DIR%runtime\node.exe"
if not exist "!NODE_EXE!" (
  set "NODE_EXE="
  for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%~fI"
  if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
)
if not defined NODE_EXE (
  echo.
  echo [错误] 未找到 Node.js 运行时（runtime\node.exe）。
  echo 请重新解压完整的便携版压缩包，不要只复制部分文件。
  echo.
  pause
  exit /b 1
)

set "PY_EXE=%APP_DIR%libre\python\python.exe"
set "HAS_CURL="
where curl.exe >nul 2>nul
if not errorlevel 1 set "HAS_CURL=1"

if not exist "%APP_DIR%data" mkdir "%APP_DIR%data"
if not exist "%APP_DIR%libre" mkdir "%APP_DIR%libre"
if not exist "%APP_DIR%libre\data" mkdir "%APP_DIR%libre\data"
if not exist "%APP_DIR%libre\config" mkdir "%APP_DIR%libre\config"
if not exist "%APP_DIR%libre\cache" mkdir "%APP_DIR%libre\cache"

REM ================= 本地翻译引擎 LibreTranslate（内置 Python + Argos 模型） =================
set "LIBRE_RUNNING="
if not exist "%PY_EXE%" goto :libre_check_done
if not defined HAS_CURL goto :libre_check_done
curl.exe -s -o nul --max-time 1 http://127.0.0.1:5000/languages >nul 2>nul
if not errorlevel 1 set "LIBRE_RUNNING=1"
:libre_check_done

if defined LIBRE_RUNNING goto :libre_started
if not exist "%PY_EXE%" goto :libre_started
echo 正在启动本地翻译引擎 LibreTranslate（加载语言模型约需 10-30 秒）...
set "ARGOS_PACKAGES_DIR=%APP_DIR%libre\models"
set "XDG_DATA_HOME=%APP_DIR%libre\data"
set "XDG_CONFIG_HOME=%APP_DIR%libre\config"
set "XDG_CACHE_HOME=%APP_DIR%libre\cache"
set "MINISBD_CACHE_DIR=%APP_DIR%libre\minisbd"
set "PYTHONUNBUFFERED=1"
set "PYTHONWARNINGS=ignore"
start "LibreTranslate Engine" /min cmd /c ""!PY_EXE!" -m libretranslate.main --host 127.0.0.1 --port 5000 --load-only en,zh --disable-files-translation --disable-web-ui >> "!APP_DIR!data\libre.log" 2>&1"
:libre_started

REM ================= 阅读器本地服务 =================
set "READER_RUNNING="
if defined HAS_CURL (
  curl.exe -s -o nul --max-time 1 http://127.0.0.1:8787/api/health >nul 2>nul
  if not errorlevel 1 set "READER_RUNNING=1"
)
if defined READER_RUNNING goto :reader_ready

echo 正在启动 EPUB 阅读器本地服务...
start "EPUB Reader Server" /min cmd /c ""!NODE_EXE!" server.js >> "!APP_DIR!data\server.log" 2>&1"

if not defined HAS_CURL (
  ping -n 4 127.0.0.1 >nul
  goto :reader_ready
)

set /a TRIES=0
:wait_reader
set /a TRIES+=1
ping -n 2 127.0.0.1 >nul
curl.exe -s -o nul --max-time 1 http://127.0.0.1:8787/api/health >nul 2>nul
if not errorlevel 1 goto :reader_ready
if !TRIES! lss 12 goto :wait_reader

echo.
echo [启动失败] 阅读器服务没有在 8787 端口就绪，最近日志如下：
type "%APP_DIR%data\server.log" 2>nul
echo.
pause
exit /b 1

:reader_ready
REM ================= 等待本地翻译引擎就绪（最多约 60 秒） =================
set "LIBRE_OK="
if not exist "%PY_EXE%" goto :after_libre_wait
if not defined HAS_CURL goto :after_libre_wait
echo 等待本地翻译引擎就绪...
set /a LTRIES=0
:wait_libre
curl.exe -s -o nul --max-time 1 http://127.0.0.1:5000/languages >nul 2>nul
if not errorlevel 1 set "LIBRE_OK=1"
if defined LIBRE_OK goto :after_libre_wait
set /a LTRIES+=1
if !LTRIES! geq 60 goto :after_libre_wait
ping -n 2 127.0.0.1 >nul
goto :wait_libre

:after_libre_wait
if not defined EPUB_NO_OPEN start "" "http://127.0.0.1:8787"
echo.
echo 阅读器已启动：http://127.0.0.1:8787
if not exist "%PY_EXE%" goto :no_libre
if defined LIBRE_OK (
  echo 本地翻译引擎：已就绪（http://127.0.0.1:5000，离线英汉互译）
) else (
  echo 本地翻译引擎：尚未就绪或启动失败，请查看 data\libre.log；阅读器仍可切换到在线翻译。
)
goto :bat_done
:no_libre
echo 本地翻译引擎：未安装（缺少 libre\python），当前仅可使用在线翻译。
:bat_done
echo 后台最小化窗口 "EPUB Reader Server" 与 "LibreTranslate Engine" 请勿关闭。
echo 本窗口 8 秒后自动关闭，之后可随时再次双击本文件打开页面。
ping -n 9 127.0.0.1 >nul
exit /b 0
