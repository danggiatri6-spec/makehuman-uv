import { contextBridge, ipcRenderer } from 'electron';

export interface BuiltinResources {
  root: string;
  models: Array<{ id: string; name: string; targetFile: string | null }>;
  skins: Array<{ id: string; name: string; fileName: string }>;
}

contextBridge.exposeInMainWorld('mhApi', {
  getBuiltinResources: (): Promise<BuiltinResources> =>
    ipcRenderer.invoke('mh:get-builtin-resources'),
  getSystemHardware: (): Promise<{
    freeSystemMemoryMB: number;
    totalSystemMemoryMB: number;
    estimatedVramMB: number;
  }> => ipcRenderer.invoke('mh:get-system-hardware'),
  loadBuiltinModel: (modelId: string): Promise<{ baseObj: string; targetText: string | null }> =>
    ipcRenderer.invoke('mh:load-builtin-model', modelId),
  loadBuiltinSkin: (
    fileName: string
  ): Promise<{ fileName: string; mime: string; base64: string }> =>
    ipcRenderer.invoke('mh:load-builtin-skin', fileName),
  openObjDialog: (): Promise<{ filePath: string; fileName: string; content: string } | null> =>
    ipcRenderer.invoke('mh:open-obj-dialog'),
  openTextureDialog: (): Promise<{
    filePath: string;
    fileName: string;
    mime: string;
    base64: string;
  } | null> => ipcRenderer.invoke('mh:open-texture-dialog'),
  exportBundleDialog: (
    files: Array<{ name: string; data: string | Uint8Array; isBinary: boolean }>
  ): Promise<{ outDir: string; fileCount: number } | null> =>
    ipcRenderer.invoke('mh:export-bundle-dialog', files),
  saveProjectDialog: (projectJson: string): Promise<string | null> =>
    ipcRenderer.invoke('mh:save-project-dialog', projectJson),
  loadProjectDialog: (): Promise<{ filePath: string; content: string } | null> =>
    ipcRenderer.invoke('mh:load-project-dialog'),
});
