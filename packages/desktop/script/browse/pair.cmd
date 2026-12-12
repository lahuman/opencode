@echo off
setlocal
set "OPENCODE_BROWSER_AUTO_UPDATE=off"
set "OPENCODE_BROWSER_UPDATE_CHECK=0"
set "CHAI_BROWSE=%~dp0browse.exe"
echo Merge this configuration into your project's opencode.jsonc and restart CHAI:
powershell.exe -NoProfile -Command "@{mcp=@{servers=@{browse=@{type='local';command=@($env:CHAI_BROWSE,'mcp');environment=@{OPENCODE_BROWSER_AUTO_UPDATE='off';OPENCODE_BROWSER_UPDATE_CHECK='0'}}}}} | ConvertTo-Json -Depth 8"
if errorlevel 1 exit /b 1
"%CHAI_BROWSE%" pair
pause
