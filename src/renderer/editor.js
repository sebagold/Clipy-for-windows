// Snippet editor renderer.
// Pure DOM + IPC; state lives in main, this view re-renders from snapshots.

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

let snippets   = { folders: [], snippets: [] };
let expanded   = new Set();      // folder ids that are expanded
let selectedId = null;           // 'f-<id>' or 's-<id>'
let ctxNode    = null;           // node target of context menu

// ---- Bootstrap -------------------------------------------------------------
init();
async function init() {
  snippets = await window.clippy.getSnippets();
  // Expand all top-level folders by default for first-run friendliness.
  snippets.folders.filter(f => f.parentId == null).forEach(f => expanded.add(f.id));
  render();

  $('#btn-new-folder').addEventListener('click',   () => newFolder());
  $('#btn-new-snippet').addEventListener('click',  () => newSnippet());
  $('#btn-save').addEventListener('click',         () => saveCurrent());
  $('#btn-delete').addEventListener('click',       () => deleteSelected());

  $('#title').addEventListener('input',   onEditorEdit);
  $('#content').addEventListener('input', onEditorEdit);

  document.addEventListener('keydown', onKeydown);
  document.addEventListener('click',    () => closeCtxMenu());
  $('#ctxmenu').addEventListener('click', onCtxAction);
}

// ---- Rendering -------------------------------------------------------------
function render() {
  const tree = $('#tree');
  tree.innerHTML = '';

  const folders  = snippets.folders.filter(f => f.parentId == null).sort(bySortOrder);
  const orphan   = snippets.snippets.filter(s => s.folderId == null).sort(bySortOrder);
  folders.forEach(f => tree.appendChild(renderFolder(f, 0)));
  orphan .forEach(s => tree.appendChild(renderSnippet(s, 0)));

  syncEditor();
}

function bySortOrder(a, b) { return (a.sortOrder || 0) - (b.sortOrder || 0); }

function renderFolder(folder, depth) {
  const wrap = document.createElement('div');
  const row  = makeRow({
    id:       'f-' + folder.id,
    indent:   depth,
    isFolder: true,
    label:    folder.name,
    count:    snippetsInFolder(folder.id),
    expanded: expanded.has(folder.id)
  });
  row.dataset.kind     = 'folder';
  row.dataset.folderId = folder.id;
  wrap.appendChild(row);

  if (expanded.has(folder.id)) {
    const subFolders  = snippets.folders.filter(f => f.parentId === folder.id).sort(bySortOrder);
    const subSnippets = snippets.snippets.filter(s => s.folderId === folder.id).sort(bySortOrder);
    subFolders .forEach(f => wrap.appendChild(renderFolder(f, depth + 1)));
    subSnippets.forEach(s => wrap.appendChild(renderSnippet(s, depth + 1)));
  }
  return wrap;
}

function renderSnippet(s, depth) {
  const row = makeRow({
    id:       's-' + s.id,
    indent:   depth + 1,             // snippets one indent past their folder
    isFolder: false,
    label:    s.title || '(untitled)',
  });
  row.dataset.kind      = 'snippet';
  row.dataset.snippetId = s.id;
  return row;
}

function makeRow({ id, indent, isFolder, label, count, expanded: open }) {
  const row = document.createElement('div');
  row.className = 'row-item indent-' + Math.min(indent, 3);
  row.dataset.id = id;
  if (selectedId === id) row.classList.add('selected');

  const chev = document.createElement('span');
  if (isFolder) {
    chev.className = 'chevron' + (open ? ' open' : '');
    chev.textContent = '▶';
    chev.addEventListener('click', (e) => {
      e.stopPropagation();
      const fid = +row.dataset.folderId;
      if (expanded.has(fid)) expanded.delete(fid); else expanded.add(fid);
      render();
    });
  } else {
    chev.className = 'chevron-spacer';
  }
  row.appendChild(chev);

  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.textContent = isFolder ? '📁' : '📄';
  row.appendChild(icon);

  const lbl = document.createElement('span');
  lbl.className = 'label';
  lbl.textContent = label;
  row.appendChild(lbl);

  if (typeof count === 'number') {
    const c = document.createElement('span');
    c.className = 'count';
    c.textContent = count;
    row.appendChild(c);
  }

  row.addEventListener('click',     (e) => { e.stopPropagation(); selectRow(row); });
  row.addEventListener('dblclick',  (e) => { if (isFolder) { e.stopPropagation(); chev.click(); } });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    selectRow(row);
    openCtxMenu(e.clientX, e.clientY, row);
  });

  // Drag-drop
  row.draggable = true;
  row.addEventListener('dragstart', onDragStart);
  row.addEventListener('dragover',  onDragOver);
  row.addEventListener('dragleave', onDragLeave);
  row.addEventListener('drop',      onDrop);
  row.addEventListener('dragend',   onDragEnd);

  return row;
}

function snippetsInFolder(folderId) {
  return snippets.snippets.filter(s => s.folderId === folderId).length;
}

// ---- Selection / editor sync ---------------------------------------------
function selectRow(row) {
  selectedId = row.dataset.id;
  $$('.row-item.selected').forEach(r => r.classList.remove('selected'));
  row.classList.add('selected');
  syncEditor();
}

function syncEditor() {
  const sel = currentSelection();
  if (sel?.kind === 'snippet') {
    $('#empty-state').style.display = 'none';
    $('#editor-form').style.display = 'flex';
    $('#title').value   = sel.snippet.title || '';
    $('#content').value = sel.snippet.content || '';
  } else {
    $('#empty-state').style.display = 'flex';
    $('#editor-form').style.display = 'none';
  }
}

function currentSelection() {
  if (!selectedId) return null;
  if (selectedId.startsWith('s-')) {
    const id = +selectedId.slice(2);
    const s = snippets.snippets.find(x => x.id === id);
    return s ? { kind: 'snippet', snippet: s } : null;
  }
  if (selectedId.startsWith('f-')) {
    const id = +selectedId.slice(2);
    const f = snippets.folders.find(x => x.id === id);
    return f ? { kind: 'folder', folder: f } : null;
  }
  return null;
}

let saveStatusTimer;
function onEditorEdit() {
  const status = $('#save-status');
  status.textContent = 'Unsaved changes';
  status.style.color = 'var(--fg-muted)';
}

async function saveCurrent() {
  const sel = currentSelection();
  if (sel?.kind !== 'snippet') return;
  const title   = $('#title').value;
  const content = $('#content').value;
  snippets = await window.clippy.updateSnippet(sel.snippet.id, title, content);
  flashSaved();
  render();
}

function flashSaved() {
  const status = $('#save-status');
  status.textContent = 'Saved';
  status.style.color = 'var(--accent)';
  clearTimeout(saveStatusTimer);
  saveStatusTimer = setTimeout(() => { status.textContent = ''; }, 1500);
}

// ---- Operations -----------------------------------------------------------
async function newFolder() {
  const name = await modalPrompt('New folder', '');
  if (!name) return;
  const parentId = parentForInsertion();
  snippets = await window.clippy.addFolder(parentId, name);
  if (parentId) expanded.add(parentId);
  // Select the freshly created folder.
  const newFolder = [...snippets.folders].sort((a,b)=>b.id-a.id).find(f => f.name === name.trim() && f.parentId === (parentId ?? null));
  if (newFolder) selectedId = 'f-' + newFolder.id;
  render();
}

async function newSnippet() {
  const parentId = parentForInsertion();
  snippets = await window.clippy.addSnippet(parentId, 'Untitled snippet', '');
  if (parentId) expanded.add(parentId);
  const last = [...snippets.snippets].sort((a,b)=>b.id-a.id)[0];
  selectedId = 's-' + last.id;
  render();
  $('#title').focus();
  $('#title').select();
}

function parentForInsertion() {
  const sel = currentSelection();
  if (sel?.kind === 'folder')  return sel.folder.id;
  if (sel?.kind === 'snippet') return sel.snippet.folderId ?? null;
  return null;
}

async function deleteSelected() {
  const sel = currentSelection();
  if (!sel) return;
  if (sel.kind === 'folder') {
    const ok = confirm(`Delete "${sel.folder.name}" and everything inside?`);
    if (!ok) return;
    snippets = await window.clippy.deleteFolder(sel.folder.id);
    selectedId = null;
  } else {
    snippets = await window.clippy.deleteSnippet(sel.snippet.id);
    selectedId = null;
  }
  render();
}

async function renameSelected() {
  const sel = currentSelection();
  if (!sel) return;
  if (sel.kind === 'folder') {
    const name = await modalPrompt('Rename folder', sel.folder.name);
    if (!name) return;
    snippets = await window.clippy.renameFolder(sel.folder.id, name);
    render();
  } else {
    $('#title').focus();
    $('#title').select();
  }
}

// ---- Keyboard -------------------------------------------------------------
function onKeydown(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
    if (e.key === 'Escape') (e.target).blur();
    if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveCurrent(); }
    return;
  }
  if (e.key === 'F2')                                    { e.preventDefault(); renameSelected(); }
  if (e.key === 'Delete')                                { e.preventDefault(); deleteSelected(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && !e.shiftKey) { e.preventDefault(); newSnippet(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && e.shiftKey)  { e.preventDefault(); newFolder(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's')               { e.preventDefault(); saveCurrent(); }
}

// ---- Context menu ---------------------------------------------------------
function openCtxMenu(x, y, row) {
  ctxNode = row;
  const m = $('#ctxmenu');
  m.style.left = x + 'px';
  m.style.top  = y + 'px';
  m.classList.add('open');
}
function closeCtxMenu() {
  $('#ctxmenu').classList.remove('open');
  ctxNode = null;
}
function onCtxAction(e) {
  const item = e.target.closest('.item');
  if (!item) return;
  const action = item.dataset.action;
  closeCtxMenu();
  if (action === 'rename')      renameSelected();
  if (action === 'delete')      deleteSelected();
  if (action === 'new-folder')  newFolder();
  if (action === 'new-snippet') newSnippet();
}

// ---- Drag and drop --------------------------------------------------------
let dragId = null;       // 'f-<id>' or 's-<id>'
let dragRow = null;

function onDragStart(e) {
  dragId  = e.currentTarget.dataset.id;
  dragRow = e.currentTarget;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragId);
  setTimeout(() => dragRow?.classList.add('dragging'), 0);
}

function onDragOver(e) {
  if (!dragId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const row = e.currentTarget;
  if (row.dataset.id === dragId) return;
  $$('.row-item').forEach(r => r.classList.remove('drop-before', 'drop-after', 'drop-into'));

  const targetIsFolder = row.dataset.kind === 'folder';
  const rect = row.getBoundingClientRect();
  const offsetY = e.clientY - rect.top;
  const ratio   = offsetY / rect.height;

  if (targetIsFolder && ratio > 0.25 && ratio < 0.75) row.classList.add('drop-into');
  else if (ratio < 0.5)                               row.classList.add('drop-before');
  else                                                row.classList.add('drop-after');
}

function onDragLeave(e) {
  e.currentTarget.classList.remove('drop-before', 'drop-after', 'drop-into');
}

async function onDrop(e) {
  e.preventDefault();
  const row = e.currentTarget;
  const dropPos = row.classList.contains('drop-into')   ? 'into'
                : row.classList.contains('drop-before') ? 'before'
                : 'after';
  $$('.row-item').forEach(r => r.classList.remove('drop-before', 'drop-after', 'drop-into'));

  if (!dragId || dragId === row.dataset.id) { dragId = null; return; }

  // Resolve new parent.
  let newParentId = null;
  if (dropPos === 'into' && row.dataset.kind === 'folder') {
    newParentId = +row.dataset.folderId;
  } else {
    if (row.dataset.kind === 'folder') {
      const f = snippets.folders.find(x => x.id === +row.dataset.folderId);
      newParentId = f?.parentId ?? null;
    } else {
      const s = snippets.snippets.find(x => x.id === +row.dataset.snippetId);
      newParentId = s?.folderId ?? null;
    }
  }

  if (dragId.startsWith('f-')) {
    snippets = await window.clippy.moveFolder(+dragId.slice(2), newParentId);
  } else {
    snippets = await window.clippy.moveSnippet(+dragId.slice(2), newParentId);
  }
  dragId = null;
  render();
}

function onDragEnd() {
  dragRow?.classList.remove('dragging');
  dragRow = null;
  $$('.row-item').forEach(r => r.classList.remove('drop-before', 'drop-after', 'drop-into'));
}

// ---- Modal prompt ---------------------------------------------------------
function modalPrompt(title, initial) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position: fixed; inset: 0; background: rgba(0,0,0,0.55);
      display: flex; align-items: center; justify-content: center; z-index: 1000;
    `;
    overlay.innerHTML = `
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;
                  padding:22px 22px 18px;width:380px;box-shadow:var(--shadow);">
        <div class="h2" style="margin-bottom:10px;">${title}</div>
        <input id="prompt-input" type="text" />
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;">
          <button id="prompt-cancel">Cancel</button>
          <button id="prompt-ok" class="primary">OK</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#prompt-input');
    input.value = initial;
    input.focus(); input.select();
    const close = (val) => { overlay.remove(); resolve(val); };
    overlay.querySelector('#prompt-ok').onclick     = () => close(input.value.trim());
    overlay.querySelector('#prompt-cancel').onclick = () => close(null);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  close(input.value.trim());
      if (e.key === 'Escape') close(null);
    });
  });
}
