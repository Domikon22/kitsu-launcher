const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
let versions = [], selected = null, signedIn = false, working = false, clientVersion = null, synced = false;
let waiting = false; // the browser sign-in page is open

const loaderName = (v) => (v.loader === 'vanilla' ? 'Vanilla' : `${v.loader[0].toUpperCase()}${v.loader.slice(1)} ${v.loaderVersion}`);
const clientName = (v) => (v.kind === 'kitsu' || (v.kitsu && !v.noClient) ? clientVersion || 'Included' : 'Not included');

function show(page) {
  document.body.classList.toggle('away', page !== 'home');
  const tab = document.querySelector(`.tab[data-page="${page}"]`);
  if (tab) document.querySelector('nav').style.setProperty('--y', `${tab.offsetTop}px`);
  for (const s of document.querySelectorAll('section')) s.classList.toggle('on', s.id === page);
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.page === page);
}
function choose(version) {
  selected = version;
  $('version').value = version.id;
  $('title').textContent = version.name;
  $('sub').textContent = version.description || `Minecraft ${version.mc}`;
  $('loader').textContent = loaderName(version);
  $('client').textContent = clientName(version);
  $('installed').textContent = version.installed ? 'Installed' : 'Downloads on first play';
  list();
}
function list() {
  $('list').replaceChildren(...versions.map((v) => {
    const note = el('small', { textContent: `Minecraft ${v.mc}, ${loaderName(v)}, Kitsu Client: ${clientName(v).toLowerCase()}. ${v.installed ? 'Installed.' : 'Not installed yet.'}` });
    const button = (textContent, onclick, extra = '') => el('button', { className: `btn ${extra}`, textContent, onclick });
    const row = el('div', { className: `row${v.id === selected.id ? ' on' : ''}` }, el('div', {}, el('b', { textContent: v.name }), note),
      button(v.id === selected.id ? 'Selected' : 'Select', () => choose(v)),
      button('Content', () => { choose(v); window.openBrowse('installed'); }),
      button('Open folder', () => window.kitsu.folder(v.id)));
    if (v.loader === 'fabric') row.append(button('Check Fabric', async () => {
      note.textContent = 'Checking...';
      try {
        const { fabric } = await window.kitsu.loaders(v.mc);
        note.textContent = !fabric ? 'Could not reach Fabric. Try again.' : fabric === v.loaderVersion ? `Fabric ${fabric} is the newest.`
          : `Fabric ${fabric} exists. This version stays on ${v.loaderVersion}.`;
      } catch { note.textContent = 'Could not reach Fabric. Try again.'; }
    }));
    if (v.dir.startsWith('instances')) {
      let armed;
      const bin = button('Delete', async () => {
        if (!armed) {
          bin.textContent = 'Confirm: deletes worlds too';
          armed = setTimeout(() => { armed = null; bin.textContent = 'Delete'; }, 4000);
          return;
        }
        clearTimeout(armed);
        await window.kitsu.destroy(v.id);
        await refresh('kitsu');
      });
      row.append(bin);
    }
    return row;
  }));
}
function face(url) {
  const pen = $('face').getContext('2d');
  pen.clearRect(0, 0, 8, 8);
  if (!url) return;
  const skin = new Image();
  skin.onload = () => { pen.drawImage(skin, 8, 8, 8, 8, 0, 0, 8, 8); pen.drawImage(skin, 40, 8, 8, 8, 0, 0, 8, 8); };
  skin.src = url;
}
function look(s) {
  document.body.style.setProperty('--accent', s.accent === 'purple' ? 'var(--violet)' : 'var(--pink)');
  document.body.classList.toggle('calm', !!s.calm);
}
function lock() {
  $('logout').disabled = working;
  $('go').disabled = working && !waiting;
  $('go').classList.toggle('busy', working && !waiting);
  $('go').textContent = waiting ? 'Cancel sign-in' : working ? 'Working' : signedIn ? 'Play' : 'Sign in to play';
}
async function refresh(pick) {
  const state = await window.kitsu.state();
  const jar = (await window.kitsu.mods()).find((f) => f.startsWith('kitsu-client-'));
  clientVersion = jar?.replace(/^kitsu-client-|\.jar$/g, '');
  versions = state.instances;
  signedIn = state.signedIn;
  $('version').replaceChildren(...versions.map((v) => {
    const o = el('option', { value: v.id, textContent: v.name });
    o.dataset.sub = `Minecraft ${v.mc}, ${loaderName(v)}`;
    return o;
  }));
  $('art').src = state.background || 'assets/hero.png';
  $('root').textContent = state.root;
  $('ram').value = state.ram;
  $('ramOut').textContent = `${state.ram} GB`;
  $('res').value = state.res || '';
  $('accent').value = state.accent || 'pink';
  $('minimize').checked = !!state.minimize;
  $('calm').checked = !!state.calm;
  $('name').textContent = signedIn ? state.name || 'Account' : 'Sign in';
  $('who').textContent = signedIn ? state.name || 'Signed in' : 'Not signed in';
  $('acct').textContent = signedIn ? 'Signed in' : 'Microsoft';
  $('logout').hidden = !signedIn;
  look(state);
  face(state.skin);
  lock();
  choose(versions.find((v) => v.id === (pick || selected?.id)) || versions[0]);
  // Load name and skin once per start
  if (signedIn && !synced) { synced = true; run(() => window.kitsu.sync()); }
}
async function run(action) {
  working = true; lock();
  try { await action(); } finally { working = false; $('bar').hidden = true; await refresh(); }
}
async function news() {
  $('feed').textContent = 'Loading...';
  try {
    $('feed').replaceChildren(...(await window.kitsu.news()).map((n) => el('article', { className: 'news' },
      el('b', { textContent: n.title }), el('small', { textContent: `${n.date}, ${n.category}` }), el('p', { textContent: n.text }),
      ...(n.link ? [el('button', { textContent: 'Read on minecraft.net', onclick: () => window.kitsu.open(n.link) })] : []))));
  } catch { $('feed').textContent = 'News could not be loaded. Check your connection, then press Refresh.'; }
}
let newsLoaded = false;
for (const t of document.querySelectorAll('.tab')) t.onclick = () => {
  if (t.dataset.page === 'browse') return window.openBrowse('mod');
  show(t.dataset.page);
  if (t.dataset.page === 'news' && !newsLoaded) { newsLoaded = true; news(); }
};
window.kitsu.onStatus((text) => { $('status').textContent = $('status').title = text; });
window.kitsu.onProgress(({ label, done, total }) => {
  Object.assign($('bar'), { hidden: false, max: total, value: done });
  $('status').textContent = `${label}: ${done} / ${total}`;
});
const login = () => run(() => window.kitsu.login());
window.kitsu.onWaiting((open) => { waiting = open; lock(); });
$('go').onclick = () => (waiting ? window.kitsu.cancelLogin() : signedIn ? run(() => window.kitsu.play(selected.id)) : login());
$('account').onclick = () => (signedIn ? show('settings') : !working && login());
$('version').onchange = () => choose(versions.find((v) => v.id === $('version').value));
$('new').onclick = () => window.openWizard();
$('reload').onclick = news;
$('logout').onclick = () => run(() => window.kitsu.logout());
$('folder').onclick = () => window.kitsu.folder();
$('pick').onclick = async () => { await window.kitsu.pick(); refresh(); };
$('reset').onclick = async () => { await window.kitsu.reset(); refresh(); };
$('ram').oninput = () => { $('ramOut').textContent = `${$('ram').value} GB`; };
$('ram').onchange = () => window.kitsu.ram($('ram').value);
for (const id of ['res', 'accent', 'minimize', 'calm']) $(id).onchange = async () => {
  const field = $(id);
  await window.kitsu.set({ [id]: field.type === 'checkbox' ? field.checked : field.value });
  look({ accent: $('accent').value, calm: $('calm').checked });
};
