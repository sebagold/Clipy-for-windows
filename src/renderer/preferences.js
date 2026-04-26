// Preferences renderer.
const $ = (sel) => document.querySelector(sel);

let current = { maxItems: 30, hotkey: 'Control+Shift+V', autostart: false };
let pendingHotkey = current.hotkey;
let capturing = false;

init();
async function init() {
  current = await window.clippy.getSettings();
  $('#max-items').value         = current.maxItems;
  $('#autostart').checked       = !!current.autostart;
  pendingHotkey                 = current.hotkey;
  $('#hotkey-btn').textContent  = formatHotkey(pendingHotkey);

  $('#btn-cancel').addEventListener('click', () => window.close());
  $('#btn-save').addEventListener('click',   save);

  $('#hotkey-btn').addEventListener('click', startCapture);
  $('#hotkey-btn').addEventListener('blur',  () => endCapture(false));

  document.addEventListener('keydown', onKey, true);
}

function startCapture() {
  capturing = true;
  $('#hotkey-btn').classList.add('capturing');
  $('#hotkey-btn').textContent = 'Press keys…';
}

function endCapture(accepted) {
  capturing = false;
  $('#hotkey-btn').classList.remove('capturing');
  $('#hotkey-btn').textContent = formatHotkey(pendingHotkey);
}

function onKey(e) {
  if (!capturing) return;

  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    endCapture(false);
    return;
  }

  // Ignore standalone modifiers and lock keys
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Tab'].includes(e.key)) return;

  e.preventDefault(); e.stopPropagation();

  const parts = [];
  if (e.ctrlKey)  parts.push('Control');
  if (e.altKey)   parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey)  parts.push('Super');

  // Convert e.key to Electron accelerator-friendly token.
  const key = normalizeKey(e.key, e.code);
  if (!key) return;
  parts.push(key);
  pendingHotkey = parts.join('+');

  endCapture(true);
}

function normalizeKey(key, code) {
  // Letters / digits → uppercase.
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key))    return key;
  // Function keys come through as "F1".."F24".
  if (/^F\d{1,2}$/.test(key)) return key;
  // Special keys
  const map = {
    ' ': 'Space',
    'ArrowUp': 'Up', 'ArrowDown': 'Down', 'ArrowLeft': 'Left', 'ArrowRight': 'Right',
    'PageUp': 'PageUp', 'PageDown': 'PageDown',
    'Home': 'Home', 'End': 'End',
    'Insert': 'Insert', 'Delete': 'Delete',
    'Enter': 'Return', 'Backspace': 'Backspace',
    '+': 'Plus', '-': 'Minus', '=': 'Equal',
    ',': 'Comma', '.': 'Period', '/': 'Slash', '\\': 'Backslash',
    ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight'
  };
  if (map[key]) return map[key];
  // Use Code as fallback (e.g., "Numpad5").
  if (code?.startsWith('Numpad')) return 'num' + code.slice(6);
  return null;
}

function formatHotkey(accel) {
  if (!accel) return '';
  return accel
    .replace(/Control|CommandOrControl/gi, 'Ctrl')
    .replace(/Super/gi, 'Win')
    .split('+').join(' + ');
}

async function save() {
  const max = parseInt($('#max-items').value, 10) || 30;
  const partial = {
    maxItems:  Math.max(1, Math.min(100, max)),
    autostart: $('#autostart').checked,
    hotkey:    pendingHotkey
  };
  await window.clippy.saveSettings(partial);
  window.close();
}
