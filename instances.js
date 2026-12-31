const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { get, download, all } = require('./game');

const MODRINTH = 'https://api.modrinth.com/v2';
const base = { mc: '1.21.11', loader: 'fabric', loaderVersion: '0.18.2', kind: 'kitsu', dir: 'game' };
const builtIn = [
  { ...base, id: 'kitsu', name: 'Kitsu 1.21.11' },
  { ...base, id: 'vanilla', name: 'Vanilla', kind: 'scratch', loader: 'vanilla' },
];
const list = (root) => {
  try { return [...builtIn, ...JSON.parse(fs.readFileSync(path.join(root, 'instances.json'), 'utf8'))]; }
  catch (error) { if (error.code === 'ENOENT') return builtIn; throw error; }
};

async function versions() {
  const { versions: all_ } = await get('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  return all_.filter((v) => v.type === 'release' && v.releaseTime >= all_.find((x) => x.id === '1.21').releaseTime).map((v) => v.id);
}

// Newest build of each loader for a Minecraft version, or null
async function loaders(mc) {
  const parts = mc.split('.');
  const prefix = parts[0] === '1' ? `${parts[1]}.${parts[2] || 0}.` : `${mc}${parts.length < 3 ? '.0' : ''}.`;
  const safe = (p) => p.catch(() => null);
  const [fabric, forge, neo] = await Promise.all([
    safe(get(`https://meta.fabricmc.net/v2/versions/loader/${mc}`)),
    safe(get('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json')),
    safe(get('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge')),
  ]);
  return { fabric: fabric?.[0]?.loader.version || null,
    forge: forge?.promos[`${mc}-recommended`] || forge?.promos[`${mc}-latest`] || null,
    neoforge: neo?.versions.filter((v) => v.startsWith(prefix)).pop() || null, vanilla: 'none' };
}

const search = async (query) => (await get(`${MODRINTH}/search?limit=20&query=${encodeURIComponent(query)}&facets=${encodeURIComponent('[["project_type:modpack"]]')}`))
  .hits.map((h) => ({ id: h.project_id, title: h.title, description: h.description }));

function inside(dir, name) {
  const target = path.resolve(dir, name);
  if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('This modpack contains an unsafe file path.');
  return target;
}

function readIndex(zip) {
  const index = JSON.parse(zip.readAsText('modrinth.index.json') || 'null');
  if (!index) throw new Error('That file is not a Modrinth modpack (.mrpack).');
  return index;
}

// Kitsu Client only runs on the same Minecraft version and loader as the built-in Kitsu version
const fitsClient = (deps) => deps.minecraft === base.mc && !!deps['fabric-loader'];
const versionsOf = (project, filter = '') => get(`${MODRINTH}/project/${encodeURIComponent(project)}/version${filter}`);
const clientFilter = `?${new URLSearchParams({ loaders: '["fabric"]', game_versions: JSON.stringify([base.mc]) })}`;

// Asked before creating: can Kitsu Client go into this pack, and does the pack's default version already fit?
async function packInfo({ kind, project, file }) {
  if (kind === 'import') {
    const usable = fitsClient(readIndex(new AdmZip(file)).dependencies);
    return { usable, latest: usable };
  }
  const [[latest], fitting] = await Promise.all([versionsOf(project), versionsOf(project, clientFilter)]);
  return { usable: fitting.length > 0, latest: fitting.some((v) => v.id === latest.id) };
}

async function unpack(file, dir, progress) {
  const zip = new AdmZip(file);
  const index = readIndex(zip);
  const deps = index.dependencies;
  const loader = deps['fabric-loader'] ? 'fabric' : deps.neoforge ? 'neoforge' : deps.forge ? 'forge' : deps['quilt-loader'] ? null : 'vanilla';
  if (!loader) throw new Error('Quilt modpacks are not supported.');
  await all('Downloading modpack', index.files.filter((f) => f.env?.client !== 'unsupported').map((f) => {
    if (!f.downloads[0].startsWith('https://')) throw new Error('This modpack has an unsafe download link.');
    return { url: f.downloads[0], hash: f.hashes.sha1, file: inside(dir, f.path) };
  }), progress);
  for (const folder of ['overrides/', 'client-overrides/']) {
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory || !entry.entryName.startsWith(folder)) continue;
      const target = inside(dir, entry.entryName.slice(folder.length));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.getData());
    }
  }
  return { mc: deps.minecraft, loader, loaderVersion: deps['fabric-loader'] || deps.neoforge || deps.forge };
}

// The pack's own copies would clash with the ones the launcher bundles
function dropDuplicates(dir) {
  const mods = path.join(dir, 'mods');
  if (!fs.existsSync(mods)) return;
  for (const name of fs.readdirSync(mods)) {
    if (/^(fabric-api|kitsu-client)-.*\.jar$/i.test(name)) fs.rmSync(path.join(mods, name));
  }
}

async function create(root, options, progress) {
  const id = crypto.randomUUID();
  const entry = { id, dir: path.join('instances', id), kind: options.kind, name: options.name.trim() || 'New version',
    description: options.description, mc: options.mc, loader: options.loader, loaderVersion: options.loaderVersion, kitsu: options.kitsu };
  const dir = path.join(root, entry.dir);
  fs.mkdirSync(dir, { recursive: true });
  if (options.kind === 'kitsu') Object.assign(entry, base, { dir: entry.dir });
  if (options.kind === 'modpack' || options.kind === 'import') {
    let file = options.file;
    if (options.kind === 'modpack') {
      const [latest] = await versionsOf(options.project, options.kitsu ? clientFilter : '');
      if (!latest) throw new Error('This modpack has no version that works with Kitsu Client.');
      const pack = latest.files.find((f) => f.primary) || latest.files[0];
      file = path.join(dir, 'pack.mrpack');
      await download({ url: pack.url, hash: pack.hashes.sha1, file });
    }
    if (options.kitsu && !fitsClient(readIndex(new AdmZip(file)).dependencies)) {
      throw new Error(`Kitsu Client needs a Fabric ${base.mc} modpack.`);
    }
    Object.assign(entry, await unpack(file, dir, progress));
    if (options.kitsu) {
      dropDuplicates(dir);
      // Older packs may pin a Fabric loader that is too old for the client
      if (entry.loaderVersion.localeCompare(base.loaderVersion, undefined, { numeric: true }) < 0) entry.loaderVersion = base.loaderVersion;
    }
  }
  const saved = list(root).slice(builtIn.length);
  fs.writeFileSync(path.join(root, 'instances.json'), JSON.stringify([...saved, entry], null, 2));
  return id;
}

// Only player-created versions; the folder goes to the Recycle Bin
async function destroy(root, id, trash) {
  const saved = list(root).slice(builtIn.length);
  const entry = saved.find((i) => i.id === id);
  if (!entry) return;
  const dir = path.join(root, 'instances', path.basename(entry.id));
  if (fs.existsSync(dir)) await trash(dir);
  fs.writeFileSync(path.join(root, 'instances.json'), JSON.stringify(saved.filter((i) => i !== entry), null, 2));
}

module.exports = { destroy, list, versions, loaders, search, packInfo, create };
