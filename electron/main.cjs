// 版权所有：波哥
const { app, BrowserWindow, Menu, protocol, session, dialog, shell } = require('electron');
const { readFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { join, resolve, sep, extname } = require('node:path');

const ROOT = app.isPackaged
  ? join(process.resourcesPath, 'dist-native')
  : join(__dirname, '..', 'dist-native');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
};

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);

const notFound = () => new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

function registerAppProtocol() {
  protocol.handle('app', async request => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url).pathname); }
    catch { return new Response('Bad Request', { status: 400 }); }
    if (!pathname || pathname === '/') pathname = '/index.html';
    const base = resolve(ROOT);
    const file = resolve(base, '.' + pathname);
    if (file !== base && !file.startsWith(base + sep)) return new Response('Forbidden', { status: 403 });
    if (!existsSync(file)) return notFound();
    const body = await readFile(file);
    return new Response(body, { headers: { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' } });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 360, minHeight: 520,
    title: '禅阅 · 让阅读回归宁静',
    backgroundColor: '#f7f7f2',
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, spellcheck: false },
  });
  Menu.setApplicationMenu(null);
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-fail-load', (_event, code, description) => console.error('[chanyue] load failed', code, description));
  win.webContents.on('did-finish-load', () => {
    void win.webContents.executeJavaScript('({title:document.title,children:document.querySelector("#root")?.children.length ?? -1})')
      .then(info => console.log('[chanyue] ready', JSON.stringify(info)))
      .catch(error => console.error('[chanyue] probe', error.message));
  });
  void win.loadURL('app://chanyue/index.html');
}

function enableDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    const target = dialog.showSaveDialogSync({ title: '保存文件', defaultPath: item.getFilename(), buttonLabel: '保存' });
    if (!target) { item.cancel(); return; }
    item.setSavePath(target);
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('app.chanyue.reader.desktop');
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => { enableDownloads(); registerAppProtocol(); createWindow(); });
  app.on('window-all-closed', () => app.quit());
}
