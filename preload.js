const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (value) => ipcRenderer.invoke(name, value);
const on = (name) => (show) => ipcRenderer.on(name, (_event, data) => show(data));

contextBridge.exposeInMainWorld('kitsu', {
  state: call('state'), sync: call('sync'), set: call('set'), who: call('who'), news: call('news'), open: call('open'), ram: call('ram'), login: call('login'), cancelLogin: call('cancelLogin'), logout: call('logout'), play: call('play'), folder: call('folder'), mods: call('mods'), browse: call('browse'), categories: call('categories'), content: call('content'), toggle: call('toggle'), remove: call('remove'), add: call('add'), destroy: call('destroy'),
  versions: call('versions'), loaders: call('loaders'), search: call('search'), pickPack: call('pickPack'), create: call('create'), pick: call('pick'), reset: call('reset'),
  onStatus: on('status'), onWaiting: on('waiting'), onProgress: on('progress'),
});
