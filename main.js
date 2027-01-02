const { app, BrowserWindow, ipcMain, shell, dialog, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');
const { signIn, session } = require('./auth');
const { install, command, get } = require('./game');
const instances = require('./instances');
const modrinth = require('./modrinth');
const client = require('./client');
const options = require('./options');

const root = path.join(app.getPath('appData'), 'KitsuLauncher');
const tokenFile = path.join(root, 'account.bin');
const settingsFile = path.join(root, 'settings.json');
const profileFile = path.join(root, 'profile.json');
const remember = ({ name, skin }) => fs.writeFileSync(profileFile, JSON.stringify({ name, skin }));
const profile = () => { try { return JSON.parse(fs.readFileSync(profileFile, 'utf8')); } catch { return {}; } };
const artFile = path.join(root, 'background.img');
const background = () => (fs.existsSync(artFile) ? `data:image/png;base64,${fs.readFileSync(artFile, 'base64')}` : null);
let win, busy = false, running = false;
const send = (channel, data) => { if (!win.isDestroyed()) win.webContents.send(channel, data); };
const say = (text) => send('status', text);
const bundledDir = path.join(__dirname, 'mods');
client.init(root, require('./config.json').modRepo);
// A problem with shared settings must never stop the game from starting
const shareSettings = (run) => { try { run(); } catch (error) { console.log('Shared settings:', error.message); } };
const checkClient = () => client.check().then(() => send('client')).catch((error) => console.log(error.message));

function settings() {
  try { return { ram: 4, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch { return { ram: 4 }; }
}

async function task(run) {
  if (busy || running) return;
  busy = true;
  try { await run(); } catch (error) { say(error.message); }
  busy = false;
}

// Downloads new releases in the background; they install when the launcher closes
function checkForUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.on('error', (error) => console.log('Update failed:', error.message));
  autoUpdater.on('update-downloaded', async ({ version }) => {
    say(`Update ${version} downloaded. It installs when you close the launcher.`);
    if (busy || running) return;
    const { response } = await dialog.showMessageBox(win, { type: 'info', message: `Kitsu Launcher ${version} is ready.`,
      buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 });
    if (response === 0 && !busy && !running) autoUpdater.quitAndInstall();
  });
  autoUpdater.checkForUpdates().catch(() => {});
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  fs.mkdirSync(root, { recursive: true });
  win = new BrowserWindow({ icon: path.join(__dirname, 'icon.ico'), width: 1060, height: 700, minWidth: 900, minHeight: 640, backgroundColor: '#101014',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#F5F5F7', height: 32 }, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.loadFile('index.html');
  win.webContents.once('did-finish-load', () => {
    checkForUpdates();
    checkClient();
    setInterval(checkClient, 30 * 60 * 1000);
  });
});

ipcMain.handle('state', () => ({ ...settings(), ...profile(), root, background: background(), signedIn: fs.existsSync(tokenFile),
  clientUpdate: client.pending(root, instances.list(root), bundledDir),
  instances: instances.list(root).map((i) => ({ ...i, clientVersion: client.versionIn(root, i, bundledDir),
    installed: fs.existsSync(path.join(root, i.dir, 'installed.json')) })) }));
ipcMain.handle('updateClient', async () => {
  if (running) return say('Close Minecraft first, then press Update.');
  await task(async () => {
    say('Updating Kitsu Client...');
    await client.update(root, instances.list(root), bundledDir);
    say('Kitsu Client is up to date.');
  });
});
const store = (change) => fs.writeFileSync(settingsFile, JSON.stringify({ ...settings(), ...change }));
ipcMain.handle('ram', (_e, ram) => store({ ram: Math.min(16, Math.max(2, Number(ram) || 4)) }));
ipcMain.handle('set', (_e, o) => {
  const valid = { res: (v) => /^(\d{3,4}x\d{3,4})?$/.test(v), accent: (v) => ['pink', 'purple'].includes(v),
    minimize: (v) => typeof v === 'boolean', calm: (v) => typeof v === 'boolean' };
  store(Object.fromEntries(Object.entries(o).filter(([k, v]) => valid[k]?.(v))));
});
ipcMain.handle('news', async () => (await get('https://launchercontent.mojang.com/news.json')).entries
  .sort((x, y) => y.date.localeCompare(x.date)).slice(0, 20)
  .map(({ title, date, category, text, readMoreLink }) => ({ title, date, category, text, link: readMoreLink })));
ipcMain.handle('open', (_e, url) => { if (/^https:\/\/(www\.)?minecraft\.net\//.test(url)) shell.openExternal(url); });
ipcMain.handle('sync', () => task(async () => remember(await session(tokenFile))));
ipcMain.handle('login', () => task(async () => {
  await signIn(tokenFile, (code) => {
    clipboard.writeText(code.user_code);
    say(`Enter code ${code.user_code} on the Microsoft page that just opened (already copied, paste with Ctrl+V).`);
    shell.openExternal(code.verification_uri);
  });
  remember(await session(tokenFile));
  say('Signed in.');
}));
ipcMain.handle('who', () => task(async () => {
  say('Loading your profile...');
  remember(await session(tokenFile));
  say('Ready.');
}));
ipcMain.handle('logout', () => { if (!busy) for (const f of [tokenFile, profileFile]) fs.rmSync(f, { force: true }); });
ipcMain.handle('folder', (_e, id) => {
  const inst = id && instances.list(root).find((i) => i.id === id);
  const dir = inst ? path.join(root, inst.dir) : root;
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});
ipcMain.handle('pick', async () => {
  const picked = await dialog.showOpenDialog(win, { properties: ['openFile'],
    filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (!picked.canceled) fs.copyFileSync(picked.filePaths[0], artFile);
});
ipcMain.handle('reset', () => fs.rmSync(artFile, { force: true }));
for (const name of ['versions', 'loaders', 'search']) ipcMain.handle(name, (_e, value) => instances[name](value));
ipcMain.handle('pickPack', async () => (await dialog.showOpenDialog(win, { properties: ['openFile'],
  filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }] })).filePaths[0]);
ipcMain.handle('create', async (_e, options) => {
  try { return { id: await instances.create(root, options, (label, done, total) => send('progress', { label, done, total })) }; }
  catch (error) { return { error: error.message }; }
});
const find = (id) => instances.list(root).find((i) => i.id === id);
ipcMain.handle('browse', (_e, o) => modrinth.search(root, find(o.id), o));
ipcMain.handle('categories', (_e, type) => modrinth.categories(type));
ipcMain.handle('content', (_e, id) => modrinth.content(root, find(id), bundledDir));
ipcMain.handle('toggle', (_e, o) => { if (!busy && !running) modrinth.toggle(root, find(o.id), bundledDir, o); });
ipcMain.handle('remove', (_e, o) => { if (!busy && !running) modrinth.remove(root, find(o.id), o); });
ipcMain.handle('add', async (_e, o) => {
  let ok = false;
  await task(async () => {
    say('Installing from Modrinth...');
    await modrinth.add(root, find(o.id), o.type, o.project);
    say('Installed.');
    ok = true;
  });
  return ok;
});
ipcMain.handle('destroy', (_e, id) => task(() => instances.destroy(root, id, shell.trashItem)));
ipcMain.handle('play', (_e, id) => task(async () => {
  say('Signing in...');
  const account = await session(tokenFile);
  remember(account);
  const inst = instances.list(root).find((i) => i.id === id);
  const game = await install(root, inst, path.join(__dirname, 'mods'),
    (label, done, total) => send('progress', { label, done, total }));
  shareSettings(() => options.apply(root, instances.list(root), inst));
  say('Starting Minecraft...');
  const logFile = path.join(root, 'game-output.log');
  const log = fs.openSync(logFile, 'w');
  const { ram, res, minimize } = settings();
  const args = command(root, game, account, ram);
  if (res) { const [w, h] = res.split('x'); args.push('--width', w, '--height', h); }
  const child = spawn(game.java, args,
    { cwd: game.dir, stdio: ['ignore', log, log] });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  fs.closeSync(log);
  running = true;
  say('Minecraft is running.');
  if (minimize) win.minimize();
  child.once('exit', (code) => {
    running = false;
    shareSettings(() => options.remember(root, instances.list(root)));
    if (minimize && !win.isDestroyed()) win.restore();
    say(code ? `Minecraft closed with error ${code}. See ${logFile}` : 'Ready.');
  });
}));

app.on('window-all-closed', () => app.quit());
