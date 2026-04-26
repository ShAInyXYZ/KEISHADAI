import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execSync, spawn, ChildProcess } from 'child_process';

function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!process.env[m[1]]) process.env[m[1]] = v;
  }
}
loadDotEnv(path.resolve(__dirname, '..', '.env'));

let win: BrowserWindow | null = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../index.html'));
  }

  // Enable blur behind window on Linux (GNOME + blur-my-shell)
  win.once('ready-to-show', () => {
    enableBlurBehind(40, 1.0);
  });
}

// ── Blur via _MUTTER_HINTS (GNOME + blur-my-shell) ──
function enableBlurBehind(sigma: number, brightness: number) {
  if (process.platform !== 'linux') return;

  try {
    const handle = win?.getNativeWindowHandle();
    if (!handle) return;

    const windowId = handle.readUInt32LE(0);
    const hint = `blur-provider=sigma:${sigma},brightness:${brightness.toFixed(2)}`;

    execSync(
      `xprop -id 0x${windowId.toString(16)} -f _MUTTER_HINTS 8s -set _MUTTER_HINTS "${hint}"`,
      { stdio: 'ignore' }
    );
    console.log('Blur enabled via _MUTTER_HINTS');
  } catch (e) {
    console.warn('Could not enable blur:', e);
  }
}

// ── Auto-start Python servers ──
let gemmaProc: ChildProcess | null = null;
let falProc: ChildProcess | null = null;

function startPythonServers() {
  // In dev mode, app.getAppPath() might point to the wrong place
  const appRoot = process.env.VITE_DEV_SERVER_URL
    ? path.resolve(__dirname, '..')
    : app.getAppPath();
  const aiDir = path.join(appRoot, 'ai');
  console.log('[KEISHADAI] AI dir:', aiDir, 'exists:', fs.existsSync(aiDir));

  // Start Gemma server (port 8421)
  const gemmaScript = path.join(aiDir, 'server.py');
  if (fs.existsSync(gemmaScript)) {
    gemmaProc = spawn('python3', [gemmaScript], { cwd: appRoot, stdio: 'pipe' });
    gemmaProc.stdout?.on('data', (d: Buffer) => console.log('[Gemma]', d.toString().trim()));
    gemmaProc.stderr?.on('data', (d: Buffer) => console.error('[Gemma]', d.toString().trim()));
    gemmaProc.on('error', (e) => console.warn('[Gemma] Failed to start:', e.message));
    gemmaProc.on('exit', (code) => console.warn('[Gemma] Server exited with code:', code));
    console.log('[KEISHADAI] Gemma server starting...');
  }

  // Start fal.ai server (port 8422)
  const falScript = path.join(aiDir, 'fal_server.py');
  if (fs.existsSync(falScript)) {
    falProc = spawn('python3', [falScript], {
      cwd: appRoot,
      stdio: 'pipe',
      env: { ...process.env, FAL_KEY: process.env.FAL_KEY || '' },
    });
    falProc.stdout?.on('data', (d: Buffer) => console.log('[Fal]', d.toString().trim()));
    falProc.stderr?.on('data', (d: Buffer) => console.error('[Fal]', d.toString().trim()));
    falProc.on('error', (e) => console.warn('[Fal] Failed to start:', e.message));
    falProc.on('exit', (code) => console.warn('[Fal] Server exited with code:', code));
    console.log('[KEISHADAI] fal server starting...');
  }
}

function stopPythonServers() {
  if (gemmaProc) { gemmaProc.kill(); gemmaProc = null; }
  if (falProc) { falProc.kill(); falProc = null; }
}

app.whenReady().then(() => {
  startPythonServers();
  createWindow();

  // Auto-start bridge watcher if bridge.json exists
  const bridgePath = path.join(os.homedir(), '.keishadai', 'bridge.json');
  if (fs.existsSync(bridgePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(bridgePath, 'utf-8'));
      if (data.projectDir) startBridgeWatcher(data.projectDir);
    } catch {}
  }
});

app.on('window-all-closed', () => {
  stopPythonServers();
  app.quit();
});

app.on('before-quit', () => {
  stopPythonServers();
});

// Window controls
ipcMain.on('window:minimize', () => win?.minimize());
ipcMain.on('window:maximize', () => {
  if (win?.isMaximized()) win.unmaximize();
  else win?.maximize();
});
ipcMain.on('window:close', () => win?.close());

// ── App data: project registry ──
const APP_DATA_DIR = path.join(app.getPath('userData'), 'keishadai');
const REGISTRY_PATH = path.join(APP_DATA_DIR, 'projects.json');
const THUMBS_DIR = path.join(APP_DATA_DIR, 'thumbnails');

function ensureAppData() {
  if (!fs.existsSync(APP_DATA_DIR)) fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  if (!fs.existsSync(THUMBS_DIR)) fs.mkdirSync(THUMBS_DIR, { recursive: true });
  if (!fs.existsSync(REGISTRY_PATH)) fs.writeFileSync(REGISTRY_PATH, '[]');
}

interface ProjectEntry {
  id: string;
  name: string;
  path: string;
  format: string;
  thumbnail: string; // filename in thumbnails dir
  createdAt: string;
  updatedAt: string;
  revisions: number;
}

function loadRegistry(): ProjectEntry[] {
  ensureAppData();
  try { return JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8')); }
  catch { return []; }
}

function saveRegistry(entries: ProjectEntry[]) {
  ensureAppData();
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(entries, null, 2));
}

ipcMain.handle('registry:list', async () => {
  return loadRegistry();
});

ipcMain.handle('registry:add', async (_e, entry: ProjectEntry) => {
  const entries = loadRegistry();
  // Remove existing with same path
  const filtered = entries.filter(e => e.path !== entry.path);
  filtered.unshift(entry);
  saveRegistry(filtered);
  return true;
});

ipcMain.handle('registry:remove', async (_e, projectPath: string) => {
  const entries = loadRegistry().filter(e => e.path !== projectPath);
  saveRegistry(entries);
  return true;
});

ipcMain.handle('registry:update', async (_e, projectPath: string, updates: Partial<ProjectEntry>) => {
  const entries = loadRegistry();
  const entry = entries.find(e => e.path === projectPath);
  if (entry) Object.assign(entry, updates, { updatedAt: new Date().toISOString() });
  saveRegistry(entries);
  return true;
});

ipcMain.handle('registry:save-thumbnail', async (_e, projectPath: string, dataUrl: string) => {
  ensureAppData();
  const id = Buffer.from(projectPath).toString('base64url').substring(0, 32);
  const thumbPath = path.join(THUMBS_DIR, `${id}.png`);
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
  fs.writeFileSync(thumbPath, Buffer.from(base64, 'base64'));
  // Update registry
  const entries = loadRegistry();
  const entry = entries.find(e => e.path === projectPath);
  if (entry) entry.thumbnail = `${id}.png`;
  saveRegistry(entries);
  return `${id}.png`;
});

ipcMain.handle('registry:get-thumbnail', async (_e, filename: string) => {
  const thumbPath = path.join(THUMBS_DIR, filename);
  if (!fs.existsSync(thumbPath)) return null;
  const buffer = fs.readFileSync(thumbPath);
  return `data:image/png;base64,${buffer.toString('base64')}`;
});

// ── Create project with proper folder structure ──
ipcMain.handle('project:create', async (_e, parentDir: string, name: string, format: string) => {
  const projectDir = path.join(parentDir, name.replace(/[^a-zA-Z0-9_\- ]/g, ''));
  const dirs = ['scenario', 'bible', 'bible/assets', 'storyboard', 'manuscript', 'manuscript/exports', 'ai'];
  fs.mkdirSync(projectDir, { recursive: true });
  for (const d of dirs) fs.mkdirSync(path.join(projectDir, d), { recursive: true });

  // Write project.json
  const meta = {
    name,
    format,
    readingOrder: format === 'manga' ? 'rtl' : 'ltr',
    version: '1.0.0',
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify(meta, null, 2));

  // Write empty bible.json
  fs.writeFileSync(path.join(projectDir, 'bible', 'bible.json'), JSON.stringify({
    characters: [], environments: [], props: [], groups: []
  }, null, 2));

  // Write empty scenario
  fs.writeFileSync(path.join(projectDir, 'scenario', 'chapter-1.md'), '');
  fs.writeFileSync(path.join(projectDir, 'scenario', 'scenario.json'), JSON.stringify({
    chapters: [{ id: 1, label: 'Chapter 1', pages: [{ id: 2, label: 'Page 1', sequences: [{ id: 3, label: 'Seq 1', text: '' }] }] }]
  }, null, 2));

  // Register
  const entry: ProjectEntry = {
    id: Buffer.from(projectDir).toString('base64url').substring(0, 32),
    name,
    path: projectDir,
    format,
    thumbnail: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    revisions: 0,
  };

  const entries = loadRegistry();
  entries.unshift(entry);
  saveRegistry(entries);

  return projectDir;
});

// ── List templates ──
ipcMain.handle('templates:list', async () => {
  const templatesDir = path.join(app.getAppPath(), 'templates');
  if (!fs.existsSync(templatesDir)) return [];
  const dirs = fs.readdirSync(templatesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => {
      const projPath = path.join(templatesDir, d.name, 'project.json');
      let meta = { name: d.name, format: 'manga' };
      if (fs.existsSync(projPath)) {
        try { meta = JSON.parse(fs.readFileSync(projPath, 'utf-8')); } catch {}
      }
      return { id: d.name, name: (meta as any).name || d.name, format: (meta as any).format || 'manga' };
    });
  return dirs;
});

// ── Browse for folder ──
ipcMain.handle('dialog:open-folder', async () => {
  const result = await dialog.showOpenDialog(win!, {
    title: 'Choose Workspace Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// ── Get app path ──
ipcMain.handle('app:get-path', async () => {
  return app.getAppPath();
});

// ── Load template project ──
ipcMain.handle('template:load', async (_e, templateName: string) => {
  const templateDir = path.join(app.getAppPath(), 'templates', templateName);
  if (!fs.existsSync(templateDir)) return null;

  const result: Record<string, string> = {};

  // Read project.json
  const projectPath = path.join(templateDir, 'project.json');
  if (fs.existsSync(projectPath)) result['project.json'] = fs.readFileSync(projectPath, 'utf-8');

  // Read bible.json
  const biblePath = path.join(templateDir, 'bible', 'bible.json');
  if (fs.existsSync(biblePath)) result['bible.json'] = fs.readFileSync(biblePath, 'utf-8');

  // Read scenario data
  const scenarioDir = path.join(templateDir, 'scenario');
  if (fs.existsSync(scenarioDir)) {
    const scenarioJsonPath = path.join(scenarioDir, 'scenario.json');
    if (fs.existsSync(scenarioJsonPath)) {
      result['scenario.json'] = fs.readFileSync(scenarioJsonPath, 'utf-8');
    }
    const files = fs.readdirSync(scenarioDir).filter(f => f.endsWith('.md')).sort();
    for (const f of files) {
      result[`scenario/${f}`] = fs.readFileSync(path.join(scenarioDir, f), 'utf-8');
    }
  }

  // Read storyboard data
  const storyboardDir = path.join(templateDir, 'storyboard');
  if (fs.existsSync(storyboardDir)) {
    const sbJsonPath = path.join(storyboardDir, 'storyboard.json');
    if (fs.existsSync(sbJsonPath)) {
      result['storyboard.json'] = fs.readFileSync(sbJsonPath, 'utf-8');
    }
    const pagesDir = path.join(storyboardDir, 'pages');
    if (fs.existsSync(pagesDir)) {
      const pageFiles = fs.readdirSync(pagesDir).filter(f => f.endsWith('.json'));
      for (const f of pageFiles) {
        result[`storyboard/pages/${f}`] = fs.readFileSync(path.join(pagesDir, f), 'utf-8');
      }
    }
  }

  // Read bible images as data URLs (recursive to support subfolders)
  const assetsDir = path.join(templateDir, 'bible', 'assets');
  if (fs.existsSync(assetsDir)) {
    const readAssetsRecursive = (dir: string, prefix: string) => {
      const entries = fs.readdirSync(dir);
      for (const f of entries) {
        const filePath = path.join(dir, f);
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
          readAssetsRecursive(filePath, `${prefix}${f}/`);
        } else if (stat.isFile()) {
          const ext = path.extname(f).toLowerCase().replace('.', '') || 'png';
          const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
          const buffer = fs.readFileSync(filePath);
          result[`assets/${prefix}${f}`] = `data:${mime};base64,${buffer.toString('base64')}`;
        }
      }
    };
    readAssetsRecursive(assetsDir, '');
  }

  return result;
});

// ── Read image as data URL ──
ipcMain.handle('file:read-image', async (_e, filePath: string) => {
  if (!fs.existsSync(filePath)) return null;
  const buffer = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png';
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return `data:${mime};base64,${buffer.toString('base64')}`;
});

// ── Project save/load ──

ipcMain.handle('project:new', async () => {
  const result = await dialog.showSaveDialog(win!, {
    title: 'New Project',
    buttonLabel: 'Create',
    filters: [{ name: 'KEISHADAI Project', extensions: ['keishadai'] }],
  });
  if (result.canceled || !result.filePath) return null;

  // Create project folder structure
  const projectDir = result.filePath.replace('.keishadai', '');
  const dirs = ['scenario', 'bible', 'bible/assets', 'storyboard', 'manuscript', 'manuscript/exports', 'ai'];
  fs.mkdirSync(projectDir, { recursive: true });
  for (const d of dirs) fs.mkdirSync(path.join(projectDir, d), { recursive: true });

  // Write marker file
  fs.writeFileSync(result.filePath, JSON.stringify({ projectDir }));

  return projectDir;
});

ipcMain.handle('project:open', async () => {
  const result = await dialog.showOpenDialog(win!, {
    title: 'Open Project',
    filters: [{ name: 'KEISHADAI Project', extensions: ['keishadai'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const marker = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf-8'));
  return marker.projectDir;
});

// Write bridge state file for Krita/Blender plugins to auto-detect the active project
ipcMain.handle('bridge:set-project', async (_e, projectDir: string) => {
  const bridgeDir = path.join(os.homedir(), '.keishadai');
  if (!fs.existsSync(bridgeDir)) fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(path.join(bridgeDir, 'bridge.json'), JSON.stringify({
    projectDir,
    updatedAt: new Date().toISOString(),
  }));
  // Start watching bridge.json for sync events from Krita/Blender
  startBridgeWatcher(projectDir);
  return true;
});

// Watch bridge.json for live sync events (polling — reliable on all platforms)
let bridgePollInterval: ReturnType<typeof setInterval> | null = null;
let lastBridgeSyncAt = '';

function startBridgeWatcher(projectDir: string) {
  if (bridgePollInterval) clearInterval(bridgePollInterval);
  const bridgePath = path.join(os.homedir(), '.keishadai', 'bridge.json');

  bridgePollInterval = setInterval(() => {
    try {
      if (!fs.existsSync(bridgePath)) return;
      const data = JSON.parse(fs.readFileSync(bridgePath, 'utf-8'));
      if (data.sync && data.sync.syncedAt && data.sync.syncedAt !== lastBridgeSyncAt) {
        lastBridgeSyncAt = data.sync.syncedAt;
        const dir = data.projectDir || projectDir;

        // Multi-layer sync
        if (data.sync.layers && Array.isArray(data.sync.layers)) {
          const layersData: any[] = [];
          for (const sl of data.sync.layers) {
            const filePath = path.join(dir, sl.file);
            if (!fs.existsSync(filePath)) continue;
            const buffer = fs.readFileSync(filePath);
            const ext = path.extname(filePath).toLowerCase();
            const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : `image/${ext.slice(1)}`;
            layersData.push({
              layerName: sl.name,
              file: sl.file,
              imageData: `data:${mime};base64,${buffer.toString('base64')}`,
            });
          }
          win?.webContents.send('bridge:layer-synced', {
            frameId: data.sync.frameId,
            layers: layersData,
          });
        }
      }
    } catch {}
  }, 1000);  // poll every 1s
}

// Move a project file to .trash (for undo) or delete permanently
ipcMain.handle('project:trash-file', async (_e, projectDir: string, relativePath: string) => {
  const fullPath = path.join(projectDir, relativePath);
  if (!fs.existsSync(fullPath)) return false;
  const trashDir = path.join(projectDir, '.trash');
  if (!fs.existsSync(trashDir)) fs.mkdirSync(trashDir, { recursive: true });
  const trashPath = path.join(trashDir, path.basename(relativePath));
  fs.renameSync(fullPath, trashPath);
  return true;
});

// Restore a file from .trash back to its original location
ipcMain.handle('project:restore-file', async (_e, projectDir: string, relativePath: string) => {
  const trashDir = path.join(projectDir, '.trash');
  const trashPath = path.join(trashDir, path.basename(relativePath));
  if (!fs.existsSync(trashPath)) return false;
  const fullPath = path.join(projectDir, relativePath);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(trashPath, fullPath);
  return true;
});

ipcMain.handle('project:save-file', async (_e, projectDir: string, relativePath: string, content: string) => {
  const fullPath = path.join(projectDir, relativePath);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // If content is a data URL (image), save as binary
  if (content.startsWith('data:image/')) {
    const base64 = content.replace(/^data:image\/\w+;base64,/, '');
    fs.writeFileSync(fullPath, Buffer.from(base64, 'base64'));
  } else {
    fs.writeFileSync(fullPath, content, 'utf-8');
  }
  return true;
});

ipcMain.handle('project:load-file', async (_e, projectDir: string, relativePath: string) => {
  const fullPath = path.join(projectDir, relativePath);
  if (!fs.existsSync(fullPath)) return null;

  // Return images as data URLs, everything else as text
  const ext = path.extname(fullPath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
    const buffer = fs.readFileSync(fullPath);
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : `image/${ext.slice(1)}`;
    return `data:${mime};base64,${buffer.toString('base64')}`;
  }

  return fs.readFileSync(fullPath, 'utf-8');
});

ipcMain.handle('project:list-files', async (_e, projectDir: string, subDir: string) => {
  const fullDir = path.join(projectDir, subDir);
  if (!fs.existsSync(fullDir)) return [];
  return fs.readdirSync(fullDir);
});

// ── Checkpoints ──
ipcMain.handle('checkpoint:save', async (_e, projectDir: string, message: string, data: string) => {
  const cpDir = path.join(projectDir, '.checkpoints');
  if (!fs.existsSync(cpDir)) fs.mkdirSync(cpDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${timestamp}.json`;
  const checkpoint = {
    message,
    timestamp: Date.now(),
    date: new Date().toISOString(),
    data: JSON.parse(data),
  };
  fs.writeFileSync(path.join(cpDir, filename), JSON.stringify(checkpoint, null, 2));
  return { filename, timestamp: checkpoint.timestamp, message };
});

ipcMain.handle('checkpoint:list', async (_e, projectDir: string) => {
  const cpDir = path.join(projectDir, '.checkpoints');
  if (!fs.existsSync(cpDir)) return [];

  const files = fs.readdirSync(cpDir).filter(f => f.endsWith('.json')).sort().reverse();
  return files.map(f => {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(cpDir, f), 'utf-8'));
      return { filename: f, message: raw.message, timestamp: raw.timestamp, date: raw.date };
    } catch { return null; }
  }).filter(Boolean);
});

ipcMain.handle('checkpoint:restore', async (_e, projectDir: string, filename: string) => {
  const cpPath = path.join(projectDir, '.checkpoints', filename);
  if (!fs.existsSync(cpPath)) return null;
  const raw = JSON.parse(fs.readFileSync(cpPath, 'utf-8'));
  return raw.data;
});

// ── fal.ai env key (reads FAL_KEY from .env so the renderer can use it as a fallback) ──
ipcMain.handle('fal:get-env-key', async () => process.env.FAL_KEY || '');

// ── fal.ai upload (Node.js, no CORS) ──
ipcMain.handle('fal:upload', async (_e, dataUrl: string, filename: string, apiKey: string) => {
  const https = require('https');
  const http = require('http');

  // Convert data URL to buffer
  const base64Match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!base64Match) throw new Error('Invalid data URL');
  const contentType = base64Match[1];
  const buffer = Buffer.from(base64Match[2], 'base64');

  // Step 1: Initiate upload
  const initBody = JSON.stringify({ file_name: filename, content_type: contentType });
  const initRes: any = await new Promise((resolve, reject) => {
    const req = https.request('https://rest.alpha.fal.ai/storage/upload/initiate', {
      method: 'POST',
      headers: {
        'Authorization': `Key ${apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(initBody),
      },
    }, (res: any) => {
      let data = '';
      res.on('data', (c: string) => data += c);
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`Upload init: ${res.statusCode} ${data}`));
        else resolve(JSON.parse(data));
      });
    });
    req.on('error', reject);
    req.write(initBody);
    req.end();
  });

  // Step 2: Upload to presigned URL
  const uploadUrl = new URL(initRes.upload_url);
  const lib = uploadUrl.protocol === 'https:' ? https : http;
  await new Promise<void>((resolve, reject) => {
    const req = lib.request(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'Content-Length': buffer.length,
      },
    }, (res: any) => {
      res.on('data', () => {});
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`Upload PUT: ${res.statusCode}`));
        else resolve();
      });
    });
    req.on('error', reject);
    req.write(buffer);
    req.end();
  });

  return initRes.file_url;
});
