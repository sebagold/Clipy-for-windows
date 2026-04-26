// Preload — exposes a small typed-ish surface to renderers.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clippy', {
  // Snippets
  getSnippets:    ()                       => ipcRenderer.invoke('get-snippets'),
  addFolder:      (parentId, name)         => ipcRenderer.invoke('snippets:add-folder',    parentId, name),
  addSnippet:     (folderId, title, body)  => ipcRenderer.invoke('snippets:add-snippet',   folderId, title, body),
  renameFolder:   (id, name)               => ipcRenderer.invoke('snippets:rename-folder', id, name),
  updateSnippet:  (id, title, body)        => ipcRenderer.invoke('snippets:update-snippet', id, title, body),
  deleteFolder:   (id)                     => ipcRenderer.invoke('snippets:delete-folder', id),
  deleteSnippet:  (id)                     => ipcRenderer.invoke('snippets:delete-snippet', id),
  moveFolder:     (id, newParentId)        => ipcRenderer.invoke('snippets:move-folder',   id, newParentId),
  moveSnippet:    (id, newFolderId)        => ipcRenderer.invoke('snippets:move-snippet',  id, newFolderId),

  // Settings
  getSettings:    ()                       => ipcRenderer.invoke('get-settings'),
  saveSettings:   (partial)                => ipcRenderer.invoke('save-settings', partial)
});
