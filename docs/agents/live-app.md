# Stopping and restarting ChattyPop
- Close gracefully: send WM_CLOSE to the main window and wait. A bare WM_CLOSE quits even with Settings → Desktop → Close to the tray on (only the title-bar close hides). A window hidden in the tray has no `MainWindowHandle`: raise it first. The first close is often ignored, so try twice (run from the checkout):
  ```powershell
  foreach ($i in 1..2) { $p = Get-Process electron -EA 0 | ? { $_.Path -like "$PWD\*" -and $_.MainWindowHandle -ne 0 }; if (-not $p) { break }; [void]$p.CloseMainWindow(); $t = 0; while ($t -lt 12 -and (Get-Process -Id $p.Id -EA 0)) { Start-Sleep 1; $t++ } }
  ```
- macOS: send SIGTERM to the main process and wait. It runs the same graceful close whether or not the window is hidden in the menu bar; never `kill -9`. From the checkout:
  ```sh
  pid=$(pgrep -f "$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \\." | head -1); [ -n "$pid" ] && kill -TERM "$pid" && while kill -0 "$pid" 2>/dev/null; do sleep 1; done
  ```

## Relaunch, debugging and profile
- Confirm no ChattyPop `electron` process remains, then relaunch with `pnpm dev`. Unpackaged dev runs enable loopback CDP on an ephemeral port by default and write `<userData>/DevToolsActivePort` (line 1: port, line 2: WebSocket path); override with `CHATTYPOP_CDP_PORT=<port|0|off>` or `pnpm dev -- --remote-debugging-port=<port>`. Re-run `pnpm dev:shortcut` once on Windows to update older shortcuts that baked in port `9337`.
- The app profile (settings, Discord login, keys, whisper models) lives in `CHATTYPOP_PROFILE_DIR` when set, else AppData (`~/Library/Application Support/chattypop` on macOS).
