/// <reference types="vite/client" />

interface BuiltinResources {
  root: string;
  models: Array<{ id: string; name: string; targetFile: string | null }>;
  skins: Array<{ id: string; name: string; fileName: string }>;
}

interface Window {
  mhApi?: {
    getBuiltinResources: () => Promise<BuiltinResources>;
    getSystemHardware: () => Promise<{
      freeSystemMemoryMB: number;
      totalSystemMemoryMB: number;
      estimatedVramMB: number;
    }>;
    loadBuiltinModel: (modelId: string) => Promise<{ baseObj: string; targetText: string | null }>;
    loadBuiltinSkin: (
      fileName: string
    ) => Promise<{ fileName: string; mime: string; base64: string }>;
    openObjDialog: () => Promise<{ filePath: string; fileName: string; content: string } | null>;
    openTextureDialog: () => Promise<{
      filePath: string;
      fileName: string;
      mime: string;
      base64: string;
    } | null>;
    exportBundleDialog: (
      files: Array<{ name: string; data: string | Uint8Array; isBinary: boolean }>
    ) => Promise<{ outDir: string; fileCount: number } | null>;
    saveProjectDialog: (projectJson: string) => Promise<string | null>;
    loadProjectDialog: () => Promise<{ filePath: string; content: string } | null>;
  };
}
