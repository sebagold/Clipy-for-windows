// Clippy — Electron main process.
// Tray icon, global hotkey, native context menu at cursor, clipboard polling,
// JSON persistence and IPC handlers for the editor / preferences renderers.

const {
  app, BrowserWindow, Menu, Tray, globalShortcut, clipboard, screen, ipcMain, nativeTheme, shell
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Replace with your own PayPal link / sponsor URL.
const DONATE_URL = 'https://paypal.me/sgold12';

// Single-instance lock so a second clippy.exe just dies instead of stacking trays.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// Catch-and-log so a renderer / IPC error doesn't kill the tray app silently.
process.on('uncaughtException', (err) => log('uncaughtException:', err));
process.on('unhandledRejection', (err) => log('unhandledRejection:', err));

// ---- State & storage -------------------------------------------------------

const userData = app.getPath('userData');
const HISTORY_PATH  = path.join(userData, 'history.json');
const SNIPPETS_PATH = path.join(userData, 'snippets.json');
const SETTINGS_PATH = path.join(userData, 'settings.json');
const LOG_PATH      = path.join(userData, 'clippy.log');

let history  = { items: [] };
let snippets = { folders: [], snippets: [] }; // flat lists with parentId / folderId
let settings = {
  maxItems: 30,            // 1..100
  hotkey:   'Control+Shift+V',
  autostart: false
};

let lastClipHash      = '';
let suppressNextPoll  = false;
let tray;
let pollTimer;
let editorWin = null;
let prefsWin  = null;

// Logger that mirrors to stdout AND to %APPDATA%\Clippy\clippy.log so installed
// builds (with no console attached) leave a paper trail.
function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}`;
  console.log(line);
  try {
    if (!fs.existsSync(userData)) fs.mkdirSync(userData, { recursive: true });
    fs.appendFileSync(LOG_PATH, line + '\n');
  } catch { /* ignore */ }
}

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, value) {
  try { fs.writeFileSync(p, JSON.stringify(value, null, 2)); } catch (e) { log('write failed', p, e.message); }
}
function loadAll() {
  history  = readJson(HISTORY_PATH,  history)  || { items: [] };
  snippets = readJson(SNIPPETS_PATH, snippets) || { folders: [], snippets: [] };
  settings = { ...settings, ...readJson(SETTINGS_PATH, {}) };

  if (!Array.isArray(history.items))     history.items    = [];
  if (!Array.isArray(snippets.folders))  snippets.folders = [];
  if (!Array.isArray(snippets.snippets)) snippets.snippets = [];
  settings.maxItems = clamp(settings.maxItems | 0 || 30, 1, 100);
}
function saveHistory()  { writeJson(HISTORY_PATH,  history); }
function saveSnippets() { writeJson(SNIPPETS_PATH, snippets); }
function saveSettings() { writeJson(SETTINGS_PATH, settings); }

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const truncate = (s, n) => (s.length <= n ? s : s.slice(0, n) + '…');

// ---- Persistent PowerShell worker -----------------------------------------
//
// Long-lived PS process kept open over stdin/stdout. Two responsibilities:
//   1. `fg`             → returns the HWND currently in the foreground. We
//                         capture this BEFORE opening the menu, because the
//                         menu itself shifts focus.
//   2. `paste:<hwnd>`   → restores foreground to <hwnd> via SetForegroundWindow,
//                         then SendKeys.SendWait('^v'). With <hwnd> in hand we
//                         no longer rely on Windows auto-restoring focus after
//                         the menu closes — that was the v0.3.5 packaged-build
//                         failure mode.

const PS_WORKER_SCRIPT = `
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms | Out-Null
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
}
"@ | Out-Null
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $cmd = [Console]::In.ReadLine()
  if ($null -eq $cmd) { break }
  try {
    if ($cmd -eq 'fg') {
      $h = [W]::GetForegroundWindow()
      [Console]::Out.WriteLine('FG=' + $h.ToInt64())
    } elseif ($cmd.StartsWith('paste:')) {
      $hStr = $cmd.Substring(6)
      $h = [IntPtr][Convert]::ToInt64($hStr)
      if ($h -ne [IntPtr]::Zero) {
        # SW_SHOW = 5 — does nothing if window is already visible, but bumps
        # focus eligibility on minimised-but-then-restored cases.
        [W]::ShowWindow($h, 5) | Out-Null
        [W]::BringWindowToTop($h) | Out-Null
        [W]::SetForegroundWindow($h) | Out-Null
        Start-Sleep -Milliseconds 40
      }
      [System.Windows.Forms.SendKeys]::SendWait('^v')
      [Console]::Out.WriteLine('PASTED=' + $h.ToInt64())
    } elseif ($cmd -eq 'quit') {
      break
    }
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine('ERR=' + $_.Exception.Message)
    [Console]::Out.Flush()
  }
}
[Console]::Out.WriteLine('BYE')
`;

let psWorker  = null;
let psReady   = false;
let psPending = []; // FIFO of resolvers waiting for the next response line

function startPsWorker() {
  log('[ps] starting worker');
  psReady = false;
  psWorker = spawn('powershell.exe',
    ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  let buf = '';
  psWorker.stdout.on('data', (data) => {
    buf += data.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) handlePsLine(line);
    }
  });
  psWorker.stderr.on('data', (d) => log('[ps-stderr]', d.toString().trim()));
  psWorker.on('error', (err) => log('[ps] spawn error:', err.message));
  psWorker.on('exit', (code) => {
    log(`[ps] worker exited code=${code}, restarting in 1s`);
    psReady = false;
    psWorker = null;
    psPending.forEach(p => p.resolve(null));
    psPending = [];
    setTimeout(() => { if (!psWorker) startPsWorker(); }, 1000);
  });

  psWorker.stdin.write(PS_WORKER_SCRIPT + '\n');
}

function handlePsLine(line) {
  if (line === 'READY') {
    log('[ps] worker ready');
    psReady = true;
    return;
  }
  log('[ps]', line);
  // Pair the response with the oldest waiter, if any.
  if (psPending.length > 0) {
    const { resolve } = psPending.shift();
    resolve(line);
  }
}

function psRequest(cmd, timeoutMs = 800) {
  return new Promise((resolve) => {
    if (!psReady || !psWorker || !psWorker.stdin.writable) {
      log(`[ps] not ready when sending '${cmd}', resolving null`);
      resolve(null);
      return;
    }
    const entry = { resolve };
    psPending.push(entry);
    psWorker.stdin.write(cmd + '\n');
    setTimeout(() => {
      const idx = psPending.indexOf(entry);
      if (idx >= 0) {
        psPending.splice(idx, 1);
        log(`[ps] '${cmd}' timed out after ${timeoutMs}ms`);
        resolve(null);
      }
    }, timeoutMs);
  });
}

let prevHwnd = 0;

async function captureForegroundHwnd() {
  const resp = await psRequest('fg', 400);
  if (resp && resp.startsWith('FG=')) {
    return parseInt(resp.slice(3)) || 0;
  }
  return 0;
}

// ---- Clipboard polling -----------------------------------------------------

function startClipboardMonitor() {
  pollTimer = setInterval(() => {
    if (suppressNextPoll) { suppressNextPoll = false; return; }
    let kind = 'text';
    let text = clipboard.readText();
    if (!text) {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        text = `[Image ${size.width}×${size.height}]`;
        kind = 'image';
      } else return;
    }
    const hash = kind + ':' + text;
    if (hash === lastClipHash) return;
    lastClipHash = hash;
    addToHistory({
      id:        Date.now(),
      kind,
      text,
      createdAt: new Date().toISOString(),
      pinned:    false
    });
  }, 500);
}

function addToHistory(item) {
  const idx = history.items.findIndex(i => (i.text || '') === (item.text || '') && i.kind === item.kind);
  if (idx >= 0) {
    const [existing] = history.items.splice(idx, 1);
    existing.createdAt = item.createdAt;
    history.items.unshift(existing);
  } else {
    history.items.unshift(item);
  }
  const pinned   = history.items.filter(i => i.pinned);
  const unpinned = history.items.filter(i => !i.pinned);
  const slots    = Math.max(0, settings.maxItems - pinned.length);
  history.items  = [...pinned, ...unpinned.slice(0, slots)];
  saveHistory();
}

// ---- Clipy menu (built fresh each time) -----------------------------------

function buildClipyTemplate() {
  const tpl  = [];
  const max  = clamp(settings.maxItems, 1, 100);
  const items = history.items.slice(0, max);

  if (items.length === 0) {
    tpl.push({ label: '(empty — copy something to get started)', enabled: false });
  } else {
    const sections = Math.ceil(items.length / 10);
    for (let s = 0; s < sections; s++) {
      const start = s * 10;
      const end   = Math.min(start + 9, items.length - 1);
      const submenu = [];
      for (let i = start; i <= end; i++) {
        const local = i - start;
        const it    = items[i];
        submenu.push({
          label: `${local}\u2003${formatPreview(it)}`,
          click: () => pasteHistoryItem(it)
        });
      }
      tpl.push({ label: `${start} – ${end}`, submenu });
    }
  }

  tpl.push({ type: 'separator' });
  tpl.push({ label: 'Snippets', enabled: false });

  const rootFolders  = snippets.folders.filter(f => f.parentId == null);
  const rootSnippets = snippets.snippets.filter(s => s.folderId == null);
  if (rootFolders.length === 0 && rootSnippets.length === 0) {
    tpl.push({ label: '(no snippets)', enabled: false });
  } else {
    rootFolders.forEach(f => tpl.push(buildFolderMenu(f)));
    rootSnippets.forEach(s => tpl.push({
      label: snippetLabel(s),
      click: () => pasteText(s.content || '')
    }));
  }

  tpl.push({ type: 'separator' });
  tpl.push({ label: 'Clear history',     click: clearHistory });
  tpl.push({ label: 'Edit snippets…',    click: openEditor });
  tpl.push({ label: 'Preferences…',      click: openPreferences });
  tpl.push({ type: 'separator' });
  tpl.push({ label: 'Support Clippy ♥',  click: () => shell.openExternal(DONATE_URL) });
  tpl.push({ label: 'Quit Clippy',       click: () => app.quit() });

  return tpl;
}

function buildFolderMenu(folder) {
  const sub  = [];
  snippets.folders.filter(f => f.parentId === folder.id).forEach(f => sub.push(buildFolderMenu(f)));
  snippets.snippets.filter(s => s.folderId === folder.id).forEach(s => sub.push({
    label: snippetLabel(s),
    click: () => pasteText(s.content || '')
  }));
  if (sub.length === 0) sub.push({ label: '(empty)', enabled: false });
  return { label: folder.name, submenu: sub };
}

function snippetLabel(s) {
  return (s.title || '').trim() || truncate((s.content || '').replace(/\n/g, ' '), 50);
}

function formatPreview(item) {
  const text = (item.text || '').replace(/[\r\n\t]/g, ' ');
  return truncate(text, 55);
}

async function showClipyMenu() {
  try {
    // Capture HWND of the currently-focused app BEFORE the menu opens —
    // opening the menu shifts focus and we'd lose the original target.
    prevHwnd = await captureForegroundHwnd();
    log(`[menu] captured prevHwnd=${prevHwnd}`);

    const cursor = screen.getCursorScreenPoint();
    const menu = Menu.buildFromTemplate(buildClipyTemplate());
    if (tray && !tray.isDestroyed()) {
      tray.popUpContextMenu(menu, cursor);
    } else {
      menu.popup({ x: cursor.x, y: cursor.y });
    }
  } catch (err) {
    log('showClipyMenu failed:', err.message);
  }
}

// ---- Paste -----------------------------------------------------------------

function pasteHistoryItem(item) {
  pasteText(item.text || '');
}

function pasteText(text) {
  if (!text) return;
  suppressNextPoll = true;
  clipboard.writeText(text);
  log(`[paste] wrote ${text.length} chars, dispatching to hwnd=${prevHwnd}`);

  if (psWorker && psWorker.stdin.writable && psReady) {
    psWorker.stdin.write(`paste:${prevHwnd || 0}\n`);
  } else {
    log('[paste] PS worker not available — using fallback spawn');
    sendCtrlVFallback();
  }
}

// Used when the persistent worker is unavailable (initial moments after start
// or if it crashed and we're between the exit handler and the restart).
function sendCtrlVFallback() {
  const cmd = `
Add-Type -AssemblyName System.Windows.Forms
Start-Sleep -Milliseconds 250
[System.Windows.Forms.SendKeys]::SendWait('^v')
`;
  spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', cmd],
    { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
}

function clearHistory() {
  history.items = history.items.filter(i => i.pinned);
  saveHistory();
}

// ---- Tray ------------------------------------------------------------------

function createTray() {
  tray = new Tray(path.join(__dirname, 'assets/clippy.ico'));
  tray.setToolTip('Clippy — ' + settings.hotkey.replace(/Control/g, 'Ctrl'));

  const menu = Menu.buildFromTemplate([
    { label: 'Show clipboard menu',   click: showClipyMenu },
    { type: 'separator' },
    { label: 'Edit snippets…',        click: openEditor },
    { label: 'Preferences…',          click: openPreferences },
    { type: 'separator' },
    { label: 'Support Clippy ♥',      click: () => shell.openExternal(DONATE_URL) },
    { label: 'Quit Clippy',           click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => { showClipyMenu(); });
}

// ---- Hotkey ----------------------------------------------------------------

function registerHotkey() {
  globalShortcut.unregisterAll();
  try {
    const ok = globalShortcut.register(settings.hotkey, () => { showClipyMenu(); });
    if (!ok) log('Hotkey register returned false:', settings.hotkey);
  } catch (e) {
    log('Hotkey register threw:', e.message);
  }
  if (tray) tray.setToolTip('Clippy — ' + settings.hotkey.replace(/Control/g, 'Ctrl'));
}

// ---- Windows ---------------------------------------------------------------

function openEditor() {
  if (editorWin) { editorWin.show(); editorWin.focus(); return; }
  editorWin = new BrowserWindow({
    width: 980, height: 660,
    minWidth: 720, minHeight: 480,
    title: 'Snippets — Clippy',
    backgroundColor: '#0F1115',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets/clippy.ico'),
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false
    }
  });
  editorWin.loadFile('src/renderer/editor.html');
  editorWin.on('closed', () => { editorWin = null; });
}

function openPreferences() {
  if (prefsWin) { prefsWin.show(); prefsWin.focus(); return; }
  prefsWin = new BrowserWindow({
    width: 560, height: 520,
    resizable: false, maximizable: false,
    title: 'Preferences — Clippy',
    backgroundColor: '#0F1115',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets/clippy.ico'),
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false
    }
  });
  prefsWin.loadFile('src/renderer/preferences.html');
  prefsWin.on('closed', () => { prefsWin = null; });
}

// ---- IPC -------------------------------------------------------------------

ipcMain.handle('get-snippets', () => snippets);
ipcMain.handle('get-settings', () => settings);

ipcMain.handle('snippets:add-folder', (_e, parentId, name) => {
  snippets.folders.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    parentId: parentId ?? null,
    name: (name || 'New folder').trim(),
    sortOrder: snippets.folders.filter(f => f.parentId === (parentId ?? null)).length
  });
  saveSnippets();
  return snippets;
});

ipcMain.handle('snippets:add-snippet', (_e, folderId, title, content) => {
  snippets.snippets.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    folderId: folderId ?? null,
    title: title || 'Untitled snippet',
    content: content || '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sortOrder: snippets.snippets.filter(s => s.folderId === (folderId ?? null)).length
  });
  saveSnippets();
  return snippets;
});

ipcMain.handle('snippets:rename-folder', (_e, id, name) => {
  const f = snippets.folders.find(f => f.id === id);
  if (f) { f.name = (name || f.name).trim(); saveSnippets(); }
  return snippets;
});

ipcMain.handle('snippets:update-snippet', (_e, id, title, content) => {
  const s = snippets.snippets.find(s => s.id === id);
  if (s) {
    s.title = title ?? s.title;
    s.content = content ?? s.content;
    s.updatedAt = new Date().toISOString();
    saveSnippets();
  }
  return snippets;
});

ipcMain.handle('snippets:delete-folder', (_e, id) => {
  function remove(fid) {
    snippets.folders.filter(f => f.parentId === fid).map(f => f.id).forEach(remove);
    snippets.folders  = snippets.folders.filter(f => f.id !== fid);
    snippets.snippets = snippets.snippets.filter(s => s.folderId !== fid);
  }
  remove(id);
  saveSnippets();
  return snippets;
});

ipcMain.handle('snippets:delete-snippet', (_e, id) => {
  snippets.snippets = snippets.snippets.filter(s => s.id !== id);
  saveSnippets();
  return snippets;
});

ipcMain.handle('snippets:move-folder', (_e, id, newParentId) => {
  if (id === newParentId) return snippets;
  function isAncestor(ancestorId, targetId) {
    let cur = snippets.folders.find(f => f.id === targetId);
    while (cur) {
      if (cur.id === ancestorId) return true;
      cur = cur.parentId == null ? null : snippets.folders.find(f => f.id === cur.parentId);
    }
    return false;
  }
  if (isAncestor(id, newParentId)) return snippets;
  const f = snippets.folders.find(f => f.id === id);
  if (f) { f.parentId = newParentId ?? null; saveSnippets(); }
  return snippets;
});

ipcMain.handle('snippets:move-snippet', (_e, id, newFolderId) => {
  const s = snippets.snippets.find(s => s.id === id);
  if (s) { s.folderId = newFolderId ?? null; saveSnippets(); }
  return snippets;
});

ipcMain.handle('save-settings', (_e, partial) => {
  if (partial && typeof partial === 'object') {
    if (typeof partial.maxItems  === 'number') settings.maxItems  = clamp(partial.maxItems, 1, 100);
    if (typeof partial.hotkey    === 'string') settings.hotkey    = partial.hotkey;
    if (typeof partial.autostart === 'boolean') settings.autostart = partial.autostart;
  }
  saveSettings();
  registerHotkey();
  app.setLoginItemSettings({ openAtLogin: settings.autostart });
  return settings;
});

// ---- Lifecycle -------------------------------------------------------------

app.whenReady().then(() => {
  loadAll();
  log(`Clippy ${app.getVersion()} starting, userData=${userData}`);
  app.setLoginItemSettings({ openAtLogin: settings.autostart });
  nativeTheme.themeSource = 'dark';
  startPsWorker();
  createTray();
  registerHotkey();
  startClipboardMonitor();
});

// Tray app — don't quit when last window closes.
app.on('window-all-closed', (e) => { if (e?.preventDefault) e.preventDefault(); });

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (pollTimer) clearInterval(pollTimer);
  if (psWorker) {
    try { psWorker.stdin.write('quit\n'); psWorker.kill(); } catch {}
  }
  if (tray) tray.destroy();
});
