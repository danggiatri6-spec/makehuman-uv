import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let mainWindow: BrowserWindow | null = null;

function getResourcesRoot(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'resources', 'makehuman');
  }
  return path.resolve(__dirname, '..', 'resources', 'makehuman');
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#0b1120',
    title: 'MakeHuman UV Studio — HEAD & BODY 1024×1024 Dual-UV Baker',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  if (process.env.MH_AUTO_VERIFY === '1') {
    const outDir = path.resolve(__dirname, '..', 'test-output', 'screenshots');
    fs.mkdirSync(outDir, { recursive: true });
    const errors: string[] = [];
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const snap = async (name: string) => {
        const img = await mainWindow!.webContents.capturePage();
        fs.writeFileSync(path.join(outDir, name), img.toPNG());
      };
      const clickBtn = async (text: string) => {
        await mainWindow!.webContents.executeJavaScript(`
          (() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const b = btns.find(el => el.textContent && el.textContent.trim() === ${JSON.stringify(text)})
              || btns.find(el => el.textContent && el.textContent.trim().includes(${JSON.stringify(text)}));
            if (b) b.click();
          })();
        `);
      };

      await wait(4500);
      await clickBtn('HEAD + BODY');
      await clickBtn('Face');
      await clickBtn('1024 Perf');
      await wait(500);
      await snap('01_dualres_1024_face.png');

      await clickBtn('2048 HD');
      await wait(500);
      await snap('02_dualres_2048_face.png');

      await clickBtn('Neck Seam');
      await wait(500);
      await snap('03_dualres_2048_neck.png');

      fs.writeFileSync(
        path.join(outDir, 'console_errors.json'),
        JSON.stringify({ errors }, null, 2),
        'utf8'
      );
      app.quit();
    });
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('mh:get-system-hardware', async () => {
  const freeSystemMemoryMB = Math.round(os.freemem() / (1024 * 1024));
  const totalSystemMemoryMB = Math.round(os.totalmem() / (1024 * 1024));
  let estimatedVramMB = 0;

  try {
    const gpuInfo = (await app.getGPUInfo('basic')) as {
      auxAttributes?: { glRenderer?: string };
      gpuDevice?: Array<{ videoMemory?: number }>;
    };
    const dev = gpuInfo?.gpuDevice?.[0];
    if (dev && typeof dev.videoMemory === 'number' && dev.videoMemory > 0) {
      // Electron reports videoMemory in bytes or MB depending on platform; normalize if > 100000
      estimatedVramMB =
        dev.videoMemory > 1_000_000
          ? Math.round(dev.videoMemory / (1024 * 1024))
          : Math.round(dev.videoMemory);
    }
  } catch {
    // Fallback to system memory heuristic if GPUInfo unavailable
  }

  if (estimatedVramMB <= 0) {
    // Conservative fallback based on total system RAM (shared/dedicated estimate)
    estimatedVramMB = Math.min(4096, Math.round(totalSystemMemoryMB * 0.25));
  }

  return {
    freeSystemMemoryMB,
    totalSystemMemoryMB,
    estimatedVramMB,
  };
});

ipcMain.handle('mh:get-builtin-resources', async () => {
  const root = getResourcesRoot();
  const skinsDir = path.join(root, 'skins');
  const skins: Array<{ id: string; name: string; fileName: string }> = [];

  if (fs.existsSync(skinsDir)) {
    const entries = fs.readdirSync(skinsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isFile() && /\.(png|jpg|jpeg)$/i.test(ent.name) && !ent.name.includes('thumb')) {
        skins.push({
          id: ent.name,
          name: ent.name.replace(/\.(png|jpg|jpeg)$/i, '').replace(/_/g, ' '),
          fileName: ent.name,
        });
      }
    }
  }

  return {
    root,
    models: [
      {
        id: 'female',
        name: 'MakeHuman Official Female (Young Caucasian, CC0)',
        targetFile: 'caucasian-female-young.target',
      },
      {
        id: 'male',
        name: 'MakeHuman Official Male (Young Caucasian, CC0)',
        targetFile: 'caucasian-male-young.target',
      },
      {
        id: 'base',
        name: 'MakeHuman Base Neutral (base.obj, CC0)',
        targetFile: null,
      },
    ],
    skins,
  };
});

ipcMain.handle('mh:load-builtin-model', async (_evt, modelId: string) => {
  const root = getResourcesRoot();
  const baseObj = fs.readFileSync(path.join(root, '3dobjs', 'base.obj'), 'utf8');
  let targetText: string | null = null;

  if (modelId === 'female') {
    const p = path.join(root, 'targets', 'caucasian-female-young.target');
    if (fs.existsSync(p)) targetText = fs.readFileSync(p, 'utf8');
  } else if (modelId === 'male') {
    const p = path.join(root, 'targets', 'caucasian-male-young.target');
    if (fs.existsSync(p)) targetText = fs.readFileSync(p, 'utf8');
  }

  return { baseObj, targetText };
});

ipcMain.handle('mh:load-builtin-skin', async (_evt, fileName: string) => {
  const root = getResourcesRoot();
  const fullPath = path.join(root, 'skins', path.basename(fileName));
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Skin file not found: ${fullPath}`);
  }
  const buf = fs.readFileSync(fullPath);
  const ext = path.extname(fullPath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  return {
    fileName,
    mime,
    base64: buf.toString('base64'),
  };
});

ipcMain.handle('mh:open-obj-dialog', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Import MakeHuman OBJ Model',
    filters: [{ name: 'Wavefront OBJ', extensions: ['obj'] }],
    properties: ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const filePath = res.filePaths[0];
  return {
    filePath,
    fileName: path.basename(filePath),
    content: fs.readFileSync(filePath, 'utf8'),
  };
});

ipcMain.handle('mh:open-texture-dialog', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Import Skin Texture (PNG / JPG)',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
    properties: ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const filePath = res.filePaths[0];
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  return {
    filePath,
    fileName: path.basename(filePath),
    mime: ext === '.png' ? 'image/png' : 'image/jpeg',
    base64: buf.toString('base64'),
  };
});

ipcMain.handle(
  'mh:export-bundle-dialog',
  async (_evt, files: Array<{ name: string; data: string | Uint8Array; isBinary: boolean }>) => {
    const res = await dialog.showOpenDialog({
      title: 'Select Export Directory',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const outDir = res.filePaths[0];
    for (const f of files) {
      const target = path.join(outDir, f.name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (f.isBinary) {
        fs.writeFileSync(target, Buffer.from(f.data as Uint8Array));
      } else {
        fs.writeFileSync(target, f.data as string, 'utf8');
      }
    }
    return { outDir, fileCount: files.length };
  }
);

ipcMain.handle('mh:save-project-dialog', async (_evt, projectJson: string) => {
  const res = await dialog.showSaveDialog({
    title: 'Save MakeHuman UV Project',
    defaultPath: 'project.mhuvproj.json',
    filters: [{ name: 'MakeHuman UV Project', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, projectJson, 'utf8');
  return res.filePath;
});

ipcMain.handle('mh:load-project-dialog', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Load MakeHuman UV Project',
    filters: [{ name: 'MakeHuman UV Project', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return {
    filePath: res.filePaths[0],
    content: fs.readFileSync(res.filePaths[0], 'utf8'),
  };
});
