import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowMaximize: () => ipcRenderer.send('window:maximize'),
  windowClose: () => ipcRenderer.send('window:close'),

  // Files
  getAppPath: () => ipcRenderer.invoke('app:get-path'),
  readImageAsDataUrl: (filePath: string) => ipcRenderer.invoke('file:read-image', filePath),
  loadTemplate: (name: string) => ipcRenderer.invoke('template:load', name),

  // Registry
  registryList: () => ipcRenderer.invoke('registry:list'),
  registryAdd: (entry: any) => ipcRenderer.invoke('registry:add', entry),
  registryRemove: (path: string) => ipcRenderer.invoke('registry:remove', path),
  registryUpdate: (path: string, updates: any) => ipcRenderer.invoke('registry:update', path, updates),
  registrySaveThumbnail: (path: string, dataUrl: string) => ipcRenderer.invoke('registry:save-thumbnail', path, dataUrl),
  registryGetThumbnail: (filename: string) => ipcRenderer.invoke('registry:get-thumbnail', filename),

  // Templates
  templatesList: () => ipcRenderer.invoke('templates:list'),

  // Project
  projectCreate: (parentDir: string, name: string, format: string) =>
    ipcRenderer.invoke('project:create', parentDir, name, format),
  projectNew: () => ipcRenderer.invoke('project:new'),
  projectOpen: () => ipcRenderer.invoke('project:open'),
  projectSaveFile: (dir: string, path: string, content: string) =>
    ipcRenderer.invoke('project:save-file', dir, path, content),
  projectTrashFile: (dir: string, path: string) =>
    ipcRenderer.invoke('project:trash-file', dir, path),
  projectRestoreFile: (dir: string, path: string) =>
    ipcRenderer.invoke('project:restore-file', dir, path),
  bridgeSetProject: (dir: string) =>
    ipcRenderer.invoke('bridge:set-project', dir),
  onBridgeLayerSynced: (callback: (data: any) => void) =>
    ipcRenderer.on('bridge:layer-synced', (_e: any, data: any) => callback(data)),
  projectLoadFile: (dir: string, path: string) =>
    ipcRenderer.invoke('project:load-file', dir, path),
  projectListFiles: (dir: string, subDir: string) =>
    ipcRenderer.invoke('project:list-files', dir, subDir),

  // Checkpoints
  checkpointSave: (dir: string, message: string, data: string) =>
    ipcRenderer.invoke('checkpoint:save', dir, message, data),
  checkpointList: (dir: string) => ipcRenderer.invoke('checkpoint:list', dir),
  checkpointRestore: (dir: string, filename: string) =>
    ipcRenderer.invoke('checkpoint:restore', dir, filename),

  // Dialogs
  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),

  // fal.ai
  getFalEnvKey: () => ipcRenderer.invoke('fal:get-env-key'),
});
