# Changelog

All notable changes to Clippy are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.6] - 2026-04-26

### Fixed
- **Auto-paste in installed builds**: replaced the per-paste `spawn powershell + setTimeout` with a long-lived PowerShell worker started at app launch. The worker stays open over stdin/stdout. Two commands:
  - `fg` — run BEFORE the menu opens to capture the foreground HWND while the user's app still has focus.
  - `paste:<hwnd>` — run on click; the worker calls `BringWindowToTop` + `SetForegroundWindow(hwnd)` to forcibly restore the original target, then `SendKeys.SendWait('^v')`. We no longer rely on Windows auto-restoring focus after the menu closes — the failure mode of v0.3.5 packaged builds.
- **File logging**: every paste, every PS worker line and every error is mirrored to `%APPDATA%\Clippy\clippy.log`, so installed-build issues are diagnosable without a console.
- **Window icons**: editor and preferences windows now explicitly point at `assets/clippy.ico` (previously fell back to the default Electron logo on some Windows versions).

## [0.3.5] - 2026-04-26

### Fixed
- **Auto-paste actually works in packaged builds now.** v0.3.4's `setTimeout(sendCtrlV, 150)` on the Electron side wasn't long enough once PowerShell startup time was added in. Moved the wait INSIDE PowerShell (`Start-Sleep -Milliseconds 100` after `Add-Type System.Windows.Forms`), which means by the time `SendKeys.SendWait` runs the native menu is fully closed, focus has been restored to the previous app, and WinForms is already loaded. Verified locally pasting into Notepad and a browser-based chat: target HWND matches the previously-focused window every time.

## [0.3.4] - 2026-04-26

### Fixed
- **Auto-paste**: switched `sendCtrlV` from `WScript.Shell.SendKeys` to `System.Windows.Forms.SendKeys.SendWait` (synchronous, more reliable on packaged builds) and increased the post-click delay from 60 ms to 150 ms so the native menu has time to fully close before keystrokes are injected.

### Changed
- **Installer icon**: explicitly set `nsis.installerIcon`, `nsis.uninstallerIcon` and `nsis.installerHeaderIcon` to `assets/clippy.ico` so the NSIS installer, uninstaller and header banner all show the Clippy icon (previously NSIS sometimes fell back to a generic icon).
- **Publisher metadata**: added `win.publisherName` = `Clippy` so the .exe properties show "Clippy" instead of an empty publisher field.
- **README**: added a section explaining the SmartScreen "unknown publisher" warning, why it appears, how to bypass it safely, and the available paths to a signed build (paid certs or SignPath.io for open source).

## [0.3.3] - 2026-04-26

### Fixed
- Pass `--publish never` to `electron-builder` so it doesn't try to upload the installer to GitHub on its own and fail for lack of `GH_TOKEN`. Uploading is now handled solely by `softprops/action-gh-release` using the workflow's built-in `GITHUB_TOKEN`.
- Removed `continue-on-error: true` from the build step — failures fail loudly again, with `build.log` still uploaded as an artifact for diagnosis.

## [0.3.2] - 2026-04-26

### Fixed
- Release workflow: tee build output to `build.log` and upload it as a `build-log` artifact so failures are diagnosable without a GitHub token. Added a diagnostics step that prints versions of node/npm/electron/electron-builder and relevant env vars.

## [0.3.1] - 2026-04-26

### Fixed
- Release workflow: removed `signtoolOptions: null` from electron-builder config (rejected by recent schema versions) and enabled `DEBUG=electron-builder` so build failures show full diagnostics.

## [0.3.0] - 2026-04-25

### Added
- Tray icon with native Windows context menu (`Tray.popUpContextMenu(menu, cursor)`).
- Global hotkey (default `Ctrl + Shift + V`) shows the clipboard menu at the cursor.
- Clipboard history with deduplication and automatic trimming (1–100 items).
- Sections of 10 derived from the configured maximum (30 → 3 submenus, 100 → 10).
- Snippet library: folders, full CRUD, drag-and-drop reordering, drag-into-folder.
- Auto-paste via `WScript.Shell.SendKeys('^v')` after writing the clipboard.
- Editable global hotkey in Preferences (live capture).
- Launch-on-startup toggle (HKCU\Run via `app.setLoginItemSettings`).
- "Support Clippy" menu item linking to PayPal donate.
- NSIS installer via electron-builder (`Clippy-Setup-<version>.exe`).
- GitHub Actions workflow for tagged releases — builds the installer, generates a SHA-256 checksum, and uploads both to the GitHub Release.

### Storage
- JSON files in `%APPDATA%\Clippy\` (`history.json`, `snippets.json`, `settings.json`).

[0.3.0]: https://github.com/sebagold/Clippy-for-windows/releases/tag/v0.3.0
