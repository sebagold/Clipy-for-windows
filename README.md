<div align="center">

# Clippy

**A Clipy-style clipboard history manager and snippet library for Windows.**

[![Latest release](https://img.shields.io/github/v/release/sebagold/Clippy-for-windows?label=release&style=flat-square)](https://github.com/sebagold/Clippy-for-windows/releases/latest)
[![Build status](https://img.shields.io/github/actions/workflow/status/sebagold/Clippy-for-windows/release.yml?label=build&style=flat-square)](https://github.com/sebagold/Clippy-for-windows/actions/workflows/release.yml)
[![Downloads](https://img.shields.io/github/downloads/sebagold/Clippy-for-windows/total?style=flat-square)](https://github.com/sebagold/Clippy-for-windows/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

Press a hotkey, get a native Windows menu at your cursor with the last things you copied — organised in sections of 10. Below that, your saved snippets. Pick one, it pastes itself into the app you were just in.

</div>

---

## Download

| Platform                 | File                                                                                                                                | SHA-256                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Windows 10 / 11 (x64)    | [**`Clippy-Setup-0.3.0.exe`**](https://github.com/sebagold/Clippy-for-windows/releases/latest) (NSIS installer, ~80 MB)             | `49ce22b69731a578c77ec179d9d67322ec1dd759caf026df58424840e4916b72`     |

The latest installer always lives on the [Releases page](https://github.com/sebagold/Clippy-for-windows/releases/latest).

### Verify the download (optional, recommended)

After downloading, you can confirm the file hasn't been tampered with:

```powershell
# PowerShell
Get-FileHash -Algorithm SHA256 .\Clippy-Setup-0.3.0.exe
```

The output should match the SHA-256 above. The release page also ships a `.sha256` file you can verify with `sha256sum -c` from Git Bash / WSL.

---

## Features

- 🪟 **Global hotkey** — `Ctrl + Shift + V` (configurable) shows a native Windows menu at the cursor.
- 📋 **Clipboard history** — last 1 to 100 items, deduped, trimmed automatically.
- 📁 **Sections of 10** derived from the cap: 30 items → 3 submenus, 100 → 10.
- ✂️ **Snippet library** with folders, full CRUD, drag-and-drop reordering and nesting.
- 🎯 **Auto-paste** into the previously focused window via Win32 `SendKeys`.
- 🌒 **Native Windows context menu** — proper Fluent look, real submenus, click-outside dismisses.
- ⚙️ **Editable hotkey**, launch on startup, max-items count.
- 📦 **JSON storage** at `%APPDATA%\Clippy\` — easy to back up, sync, or version.
- 🔒 **No telemetry, no network calls.** Everything runs locally.

## Usage

Right-click the tray icon for the full menu, or use these:

| Action                            | Shortcut                |
| --------------------------------- | ----------------------- |
| Show clipboard menu               | `Ctrl + Shift + V`      |
| New snippet (in editor)           | `Ctrl + N`              |
| New folder (in editor)            | `Ctrl + Shift + N`      |
| Rename selected (in editor)       | `F2`                    |
| Delete selected (in editor)       | `Del`                   |
| Save snippet (in editor)          | `Ctrl + S`              |

Inside the menu:

- Hover a section (`0 – 9`, `10 – 19`, …) to expand it.
- Hover a folder to see its snippets.
- Click any item — it gets copied to your clipboard and pasted into the app you were just in.

## How it works

| Layer            | Tech                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Shell & UI       | Electron 32 (Chromium renderer + Node main)                                                     |
| Native menu      | `Tray.popUpContextMenu(menu, cursor)` — real Windows menu, no custom popup                      |
| Hotkey           | `globalShortcut.register(accelerator, handler)`                                                 |
| Clipboard        | `clipboard.readText()` polled every 500 ms, hashed for dedup                                    |
| Auto-paste       | `clipboard.writeText(text)` then `WScript.Shell.SendKeys('^v')` via PowerShell                  |
| Persistence      | Plain JSON files in `%APPDATA%\Clippy\`                                                         |
| Installer        | electron-builder NSIS, x64                                                                      |

Everything that talks to Windows runs in the main process behind a small IPC contract; the editor and preferences UIs are static HTML/CSS/JS in `src/renderer/`.

## Run from source

Requirements: Node 20+ (Node 24 tested).

```bash
git clone https://github.com/sebagold/Clippy-for-windows.git
cd Clippy-for-windows
npm install
npm start
```

## Build the installer locally

```bash
npm run build
```

Produces `dist\Clippy-Setup-<version>.exe` plus its block map and a `.sha256` checksum.

> **Heads-up:** electron-builder caches Apple code-sign tools that contain macOS symlinks. On Windows, creating those requires either Developer Mode (Settings → Privacy → For developers → Developer Mode = ON) or running the build from an elevated shell. The release CI on GitHub uses `windows-latest` which has Dev Mode on, so no friction there.

For a portable single-file build (no installer, just a `.exe`):

```bash
npm run build:portable
```

## Storage

State is stored as plain JSON in `%APPDATA%\Clippy\`:

| File             | Contents                                          |
| ---------------- | ------------------------------------------------- |
| `history.json`   | Clipboard history (id, kind, text, timestamps)    |
| `snippets.json`  | Snippet folders and entries                       |
| `settings.json`  | Max items, hotkey, autostart                      |

Delete any of these to reset that area. They're plain text — easy to inspect, back up, or sync via Dropbox/OneDrive.

## Releasing

Tag and push:

```bash
git tag v0.3.1
git push origin v0.3.1
```

The `Build & Release` GitHub Action builds the installer on `windows-latest`, generates its SHA-256, and attaches both to the GitHub Release automatically.

## Donate

If Clippy saves you time and you'd like to say thanks:

- 🅿️ **PayPal** — [paypal.me/sgold12](https://paypal.me/sgold12)

You'll also find a "Support Clippy ♥" item inside the app's menu.

## License

[MIT](LICENSE) — do whatever you want, no warranty.
