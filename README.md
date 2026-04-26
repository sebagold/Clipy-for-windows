# Clippy

A Clipy-style clipboard history manager and snippet library for Windows, built on Electron.

Press a global hotkey, get a native Windows menu at your cursor with the last N things you copied, organised in sections of 10. Below that, your saved snippets — grouped in folders, drag-and-drop reorderable. Pick one and it pastes itself into the app you were just in.

## Features

- **Global hotkey** (default `Ctrl + Shift + V`) shows the menu at the cursor.
- **Clipboard history** — last 1–100 items, deduped and trimmed automatically.
- **Sections of 10** derived from the chosen size: 30 items → 3 submenus, 100 → 10.
- **Snippet library** with folders, full CRUD and drag-and-drop reordering.
- **Native Windows context menu** — proper Fluent look, real submenus, click-outside dismisses.
- **Auto-paste** into the previously focused window via `SendKeys`.
- **Tray icon**: left-click opens the menu, right-click for shortcuts.
- **Editable hotkey** in Preferences.
- **Launch on startup** toggle.
- **JSON storage** at `%APPDATA%\Clippy\` — easy to back up or sync.
- **No telemetry, no network calls.**

## Install

Grab the latest installer from the [Releases page](../../releases/latest):

- `Clippy-Setup-x.y.z.exe` — NSIS installer (recommended).

Or run from source — see below.

## Usage

| Action                         | Shortcut                |
| ------------------------------ | ----------------------- |
| Show clipboard menu            | `Ctrl + Shift + V`      |
| New snippet (in editor)        | `Ctrl + N`              |
| New folder (in editor)         | `Ctrl + Shift + N`      |
| Rename selected (in editor)    | `F2`                    |
| Delete selected (in editor)    | `Del`                   |
| Save snippet (in editor)       | `Ctrl + S`              |
| Open editor                    | Tray menu               |
| Open preferences               | Tray menu               |
| Quit                           | Tray menu               |

In the menu:

- Hover a section (`0 – 9`, `10 – 19`, …) to expand it.
- Hover a folder to see its snippets.
- Click an item to paste it into the app you were just in.

## Run from source

Requires Node 20 or newer.

```bash
git clone https://github.com/<your-username>/clippy.git
cd clippy
npm install
npm start
```

## Build a Windows installer locally

```bash
npm run build
```

Produces `dist\Clippy-Setup-<version>.exe`.

For a portable single-file build (no installer):

```bash
npm run build:portable
```

## Storage

State is stored as plain JSON in `%APPDATA%\Clippy\`:

- `history.json`  — clipboard history
- `snippets.json` — snippet folders and entries
- `settings.json` — preferences (max items, hotkey, autostart)

Delete any of these to reset that area.

## Releasing

Tag and push:

```bash
git tag v0.3.0
git push origin v0.3.0
```

The `Build & Release` GitHub Action builds the installer on `windows-latest` and attaches it to the release automatically.

## Donate

If Clippy saves you time and you'd like to say thanks:

- **PayPal**: [paypal.me/YOURUSER](https://paypal.me/YOURUSER)

Replace `YOURUSER` in `main.js` (`DONATE_URL`), `.github/FUNDING.yml`, and this README before publishing.

## License

MIT — see [LICENSE](LICENSE).
