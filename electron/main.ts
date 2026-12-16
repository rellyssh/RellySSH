import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { encryptVaultV2, decryptAnyVault, writeVaultToFile, readVaultFromFile, SecurityProfile } from './crypto';
import { setupSSHHandlers } from './ssh';
import { createSSHHostTrust } from './sshHostTrust';
import { downloadVerifiedAsset } from './updateDownload';
import { setupLocalTerminalHandlers } from './localTerminal';
import { createMCPBridgeServer } from './mcpBridgeServer';
import type { VaultData, MCPConfig } from '../src/types';

const distPath = path.join(__dirname, '../dist');
process.env.DIST = distPath;
process.env.VITE_PUBLIC = app.isPackaged ? distPath : path.join(distPath, '../public');

let win: BrowserWindow | null;
let currentVaultPath: string | null = null;
let cachedMasterPassword: string | null = null;
let unlockedVaultData: VaultData | null = null;
let mcpBridge: ReturnType<typeof createMCPBridgeServer> | null = null;

const defaultVaultFile = path.join(app.getPath('userData'), 'relly_servers.vault');
const sshHostTrust = createSSHHostTrust(path.join(app.getPath('userData'), 'ssh-host-trust.json'));

function createWindow() {
  const iconPath = path.join(__dirname, '../public/icon.png');
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'Terminal RellySSH',
    icon: iconPath,
    backgroundColor: '#111113',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  const ssh = setupSSHHandlers(win, sshHostTrust);
  const localTerm = setupLocalTerminalHandlers(win);
  mcpBridge = createMCPBridgeServer({
    userDataDir: app.getPath('userData'),
    bridgeScriptPath: path.join(__dirname, 'mcpStdio.js'),
    nodeExecutablePath: process.execPath.endsWith('node') ? process.execPath : 'node',
    ssh,
    getVault: () => unlockedVaultData,
    onStatusChange: (status) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('mcp:status', status);
      }
    }
  });

  ipcMain.handle('mcp:getStatus', () => mcpBridge?.getStatus());
  ipcMain.handle('mcp:updateConfig', async (_, patch: Partial<MCPConfig>) => {
    return mcpBridge?.updateConfig(patch || {});
  });

  // Local Terminal Handlers
  ipcMain.handle('local:spawn', async (_, { sessionId, cols, rows, cwd }) => {
    return localTerm.spawn(sessionId, cols, rows, cwd);
  });

  ipcMain.on('local:data', (_, { sessionId, data }) => {
    localTerm.sendData(sessionId, data);
  });

  ipcMain.on('local:resize', (_, { sessionId, cols, rows }) => {
    localTerm.resize(sessionId, cols, rows);
  });

  ipcMain.on('local:kill', (_, { sessionId }) => {
    localTerm.kill(sessionId);
  });

  // SSH IPC Handlers
  ipcMain.handle('ssh:connect', async (_, { sessionId, server, key, cols, rows }) => {
    return ssh.connect(sessionId, server, key, cols, rows);
  });

  ipcMain.handle('ssh:verifyHostKey', (_, { sessionId, fingerprint }) => ssh.verifyHostKey(sessionId, { fingerprint }));
  ipcMain.handle('ssh:trustHostOnFirstUse', (_, sessionId) => ssh.verifyHostKey(sessionId, { firstUse: true }));

  ipcMain.on('ssh:data', (_, { sessionId, data }) => {
    ssh.sendData(sessionId, data);
  });

  ipcMain.on('ssh:resize', (_, { sessionId, cols, rows }) => {
    ssh.resize(sessionId, cols, rows);
  });

  ipcMain.on('ssh:disconnect', (_, { sessionId }) => {
    ssh.disconnect(sessionId);
  });

  // Vault IPC Handlers
  ipcMain.handle('vault:getDefaultPath', () => {
    return defaultVaultFile;
  });

  ipcMain.handle('vault:checkExists', async (_, targetPath?: string) => {
    const p = targetPath || defaultVaultFile;
    try {
      await fs.access(p);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('vault:unlock', async (_, { password, filePath }: { password: string; filePath?: string }) => {
    const p = filePath || currentVaultPath || defaultVaultFile;
    const pwd = password || cachedMasterPassword;
    if (!pwd) {
      return { success: false, error: 'Se requiere una contraseña maestra.' };
    }
    try {
      const payload = await readVaultFromFile(p);
      const { data, isLegacyV1 } = await decryptAnyVault<VaultData>(payload, pwd);
      currentVaultPath = p;
      cachedMasterPassword = pwd;
      unlockedVaultData = data;
      return { success: true, data, filePath: p, isLegacyV1 };
    } catch (err: any) {
      return { success: false, error: 'Contraseña incorrecta o archivo de bóveda corrupto.' };
    }
  });

  ipcMain.handle('vault:init', async (_, { password, filePath, profile }: { password: string; filePath?: string; profile?: SecurityProfile }) => {
    const p = filePath || defaultVaultFile;
    const initialData: VaultData = {
      version: 2,
      updatedAt: new Date().toISOString(),
      servers: [],
      keys: []
    };

    try {
      const encrypted = await encryptVaultV2(initialData, password, profile || 'strong');
      await writeVaultToFile(p, encrypted);
      currentVaultPath = p;
      cachedMasterPassword = password;
      unlockedVaultData = initialData;
      return { success: true, data: initialData, filePath: p };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('vault:save', async (_, { data, filePath, password, profile }: { data: VaultData; filePath?: string; password?: string; profile?: SecurityProfile }) => {
    const p = filePath || currentVaultPath || defaultVaultFile;
    const pwd = password || cachedMasterPassword;
    if (!pwd) {
      return { success: false, error: 'No hay contraseña maestra en sesión.' };
    }

    try {
      data.updatedAt = new Date().toISOString();
      const encrypted = await encryptVaultV2(data, pwd, profile || 'strong');
      await writeVaultToFile(p, encrypted);
      unlockedVaultData = data;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('vault:lock', async () => {
    unlockedVaultData = null;
    cachedMasterPassword = null;
    await mcpBridge?.updateConfig({ enabled: false });
    return { success: true };
  });

  ipcMain.handle('vault:getRaw', async (_, filePath?: string) => {
    const p = filePath || currentVaultPath || defaultVaultFile;
    try {
      return await fs.readFile(p, 'utf8');
    } catch {
      return null;
    }
  });

  ipcMain.handle('vault:saveRaw', async (_, { rawJson, filePath }: { rawJson: string; filePath?: string }) => {
    const p = filePath || currentVaultPath || defaultVaultFile;
    try {
      JSON.parse(rawJson);
      const tempPath = `${p}.tmp.${Date.now()}`;
      await fs.writeFile(tempPath, rawJson, 'utf8');
      await fs.rename(tempPath, p);
      currentVaultPath = p;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('vault:selectFileToOpen', async () => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: 'Abrir Bóveda Cifrada de RellySSH',
      filters: [
        { name: 'Bóveda Cifrada (*.vault, *.enc)', extensions: ['vault', 'enc', 'json'] },
        { name: 'Todos los archivos', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('vault:selectFileToSave', async () => {
    if (!win) return null;
    const res = await dialog.showSaveDialog(win, {
      title: 'Guardar/Exportar Bóveda Cifrada',
      defaultPath: 'servers.vault',
      filters: [
        { name: 'Bóveda Cifrada (*.vault)', extensions: ['vault'] },
        { name: 'Todos los archivos', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePath) return null;
    return res.filePath;
  });

  ipcMain.handle('file:readKey', async () => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: 'Seleccionar Llave Privada SSH (id_rsa, id_ed25519, etc.)',
      properties: ['openFile', 'showHiddenFiles']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const content = await fs.readFile(filePath, 'utf8');
    const name = path.basename(filePath);
    return { name, content };
  });

  // Shell & External URL Handler
  ipcMain.handle('shell:openExternal', async (_, url: string) => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  // GitHub Device Flow Handlers (CORS-immune Native Backend)
  ipcMain.handle('github:requestDeviceCode', async (_, { clientId, scopes }: { clientId: string; scopes?: string }) => {
    try {
      const res = await fetch('https://github.com/login/device/code', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          client_id: clientId,
          scope: scopes || 'repo,gist,read:user'
        })
      });
      const data = await res.json() as { error_description?: string; message?: string };
      if (!res.ok) {
        return { success: false, error: data.error_description || data.message || `Error ${res.status}` };
      }
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('github:pollDeviceToken', async (_, { clientId, deviceCode }: { clientId: string; deviceCode: string }) => {
    try {
      const res = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          client_id: clientId,
          device_code: deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        })
      });
      const data = await res.json();
      return data;
    } catch (err: any) {
      return { error: 'network_error', error_description: err.message };
    }
  });

  // App Version Handler
  ipcMain.handle('app:getVersion', () => {
    return app.getVersion();
  });

  // Updater & SHA-256 Hash Verification Handlers
  ipcMain.handle('updater:verifyFileHash', async (_, { filePath, expectedHash }: { filePath: string; expectedHash?: string }) => {
    try {
      const fileBuffer = await fs.readFile(filePath);
      const nodeCrypto = await import('node:crypto');
      const actualHash = nodeCrypto.createHash('sha256').update(fileBuffer).digest('hex').toLowerCase();
      const matches = actualHash === expectedHash?.trim().toLowerCase();
      return { success: true, actualHash, matches, filePath, fileName: path.basename(filePath) };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('updater:selectFileAndVerify', async (_, { expectedHash }: { expectedHash?: string }) => {
    if (!win) return { success: false, error: 'No hay ventana activa' };
    const res = await dialog.showOpenDialog(win, {
      title: 'Seleccionar archivo descargado para verificar hash SHA-256',
      filters: [
        { name: 'Paquetes de instalación (*.AppImage, *.deb, *.rpm, *.exe, *.dmg, *.zip, *.apk)', extensions: ['AppImage', 'deb', 'rpm', 'exe', 'dmg', 'zip', 'apk'] },
        { name: 'Todos los archivos', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { success: false, canceled: true };
    }
    const filePath = res.filePaths[0];
    const fileBuffer = await fs.readFile(filePath);
    const nodeCrypto = await import('node:crypto');
    const actualHash = nodeCrypto.createHash('sha256').update(fileBuffer).digest('hex').toLowerCase();
    const matches = actualHash === expectedHash?.trim().toLowerCase();
    return { success: true, actualHash, matches, filePath, fileName: path.basename(filePath) };
  });

  ipcMain.handle('updater:downloadAndVerify', async (_, { url, fileName, expectedHash }: { url: string; fileName: string; expectedHash?: string }) => {
    try {
      return await downloadVerifiedAsset(app.getPath('downloads'), url, fileName, expectedHash);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'No se pudo verificar el instalador.' };
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(distPath, 'index.html'));
  }
}

app.on('before-quit', () => {
  unlockedVaultData = null;
  cachedMasterPassword = null;
  void mcpBridge?.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
    win = null;
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.whenReady().then(createWindow);
