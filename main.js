// Clippy — Electron main process.
// Tray icon, global hotkey, native context menu at cursor, clipboard polling,
// JSON persistence and IPC handlers for the editor / preferences renderers.

const {
  app, BrowserWindow, Menu, Tray, globalShortcut, clipboard, screen, ipcMain, nativeTheme, shell
} = require('electron');

// Replace with your own PayPal link / sponsor URL.
const DONATE_URL = 'https://paypal.me/sgold12';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Single-instance lock so a second clippy.exe just dies instead of stacking trays.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// Catch-and-log so a renderer / IPC error doesn't kill the tray app silently.
process.on('uncaughtException', (err) => console.error('uncaughtException:', err));
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err));

// ---- State & storage -------------------------------------------------------

const userData = app.getPath('userData');
const HISTORY_PATH  = path.join(userData, 'history.json');
const SNIPPETS_PATH = path.join(userData, 'snippets.json');
const SETTINGS_PATH = path.join(userData, 'settings.json');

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

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, value) {
  try { fs.writeFileSync(p, JSON.stringify(value, null, 2)); } catch (e) { console.error('write failed', p, e); }
}
function loadAll() {
  history  = readJson(HISTORY_PATH,  history)  || { items: [] };
  snippets = readJson(SNIPPETS_PATH, snippets) || { folders: [], snippets: [] };
  settings = { ...settings, ...readJson(SETTINGS_PATH, {}) };

  // Defensive: tolerate manually-edited or partial JSON.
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

// ---- Clipboard polling -----------------------------------------------------

function startClipboardMonitor() {
  pollTimer = setInterval(() => {
    if (suppressNextPoll) { suppressNextPoll = false; return; }
    let kind = 'text';
    let text = clipboard.readText();
    if (!text) {
      // Try image fallback (capture only — we don't restore image payloads).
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
  // Move-to-front dedup by exact text match.
  const idx = history.items.findIndex(i => (i.text || '') === (item.text || '') && i.kind === item.kind);
  if (idx >= 0) {
    const [existing] = history.items.splice(idx, 1);
    existing.createdAt = item.createdAt;
    history.items.unshift(existing);
  } else {
    history.items.unshift(item);
  }
  // Trim non-pinned beyond cap.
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

function showClipyMenu() {
  try {
    const cursor = screen.getCursorScreenPoint();
    const menu = Menu.buildFromTemplate(buildClipyTemplate());
    // tray.popUpContextMenu uses the tray's window context, which is more reliable
    // than Menu.popup() when invoked from a global hotkey (no focused window).
    if (tray && !tray.isDestroyed()) {
      tray.popUpContextMenu(menu, cursor);
    } else {
      menu.popup({ x: cursor.x, y: cursor.y });
    }
  } catch (err) {
    console.error('showClipyMenu failed:', err);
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
  // 150 ms gives the native menu time to fully close so focus is restored to
  // the original app before we inject keystrokes. 60 ms was too tight on
  // installed builds (PowerShell startup takes ~100-200 ms by itself).
  setTimeout(sendCtrlV, 150);
}

function sendCtrlV() {
  // System.Windows.Forms SendKeys.SendWait is synchronous and much more
  // reliable than WScript.Shell.SendKeys (which has known timing/focus issues
  // on packaged builds). The Add-Type call costs ~200 ms the first time and
  // is then cached by the .NET runtime for subsequent paste operations.
  const cmd =
    "Add-Type -AssemblyName System.Windows.Forms;" +
    "[System.Windows.Forms.SendKeys]::SendWait('^v')";
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  }).unref();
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
  tray.on('click', showClipyMenu);
}

// ---- Hotkey ----------------------------------------------------------------

function registerHotkey() {
  globalShortcut.unregisterAll();
  try {
    const ok = globalShortcut.register(settings.hotkey, showClipyMenu);
    if (!ok) console.warn('Hotkey register returned false:', settings.hotkey);
  } catch (e) {
    console.warn('Hotkey register threw:', e);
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
  // Cycle prevention.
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
  app.setLoginItemSettings({ openAtLogin: settings.autostart });
  nativeTheme.themeSource = 'dark';
  createTray();
  registerHotkey();
  startClipboardMonitor();
});

// Tray app — don't quit when last window closes.
app.on('window-all-closed', (e) => { if (e?.preventDefault) e.preventDefault(); });

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (pollTimer) clearInterval(pollTimer);
  if (tray) tray.destroy();
});
