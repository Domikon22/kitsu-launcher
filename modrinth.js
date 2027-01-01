const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { get, download, bundledFor } = require('./game');

const API = 'https://api.modrinth.com/v2';
const FOLDERS = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' };
const FABRIC_API = 'P7dR8mSH';
const record = (dir) => path.join(dir, 'modrinth.json');
const read = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const q = (value) => encodeURIComponent(JSON.stringify(value));

function loaderFor(inst, type) {
  if (type === 'resourcepack') return 'minecraft';
  if (inst.loader === 'vanilla') throw new Error('Vanilla cannot use mods or shaders. Pick a Fabric, Forge or NeoForge version.');
  if (type === 'shader') {
    if (inst.loader === 'forge') throw new Error('Shaders here need Iris, which supports Fabric and NeoForge only.');
    return 'iris';
  }
  return inst.loader;
}

async function search(root, inst, { type, query, category, sort, page }) {
  loaderFor(inst, type);
  const facets = [[`project_type:${type}`], [`versions:${inst.mc}`]];
  if (type === 'mod') facets.push([`categories:${inst.loader}`]);
  if (category) facets.push([`categories:${category}`]);
  const found = await get(`${API}/search?limit=20&offset=${page * 20}&index=${encodeURIComponent(sort)}&query=${encodeURIComponent(query)}&facets=${q(facets)}`);
  const have = read(record(path.join(root, inst.dir)), {});
  const present = (id) => have[id] && ['', '.disabled'].some((end) => fs.existsSync(path.join(root, inst.dir, have[id] + end)));
  return { total: found.total_hits, hits: found.hits.map((h) => ({ id: h.project_id, title: h.title, description: h.description,
    author: h.author, downloads: h.downloads, icon: h.icon_url, banner: h.featured_gallery || h.gallery?.[0],
    state: h.project_id === FABRIC_API && (inst.kind === 'kitsu' || inst.kitsu) ? 'Bundled' : present(h.project_id) ? 'Installed' : '' })) };
}

const categories = async (type) => (await get(`${API}/tag/category`))
  .filter((c) => c.project_type === (type === 'shader' ? 'shader' : type) && c.header === 'categories').map((c) => c.name);

// Installs a project and everything it requires
async function add(root, inst, type, project, seen = new Set()) {
  if (seen.has(project)) return;
  seen.add(project);
  if (project === FABRIC_API && (inst.kind === 'kitsu' || inst.kitsu)) return;
  const dir = path.join(root, inst.dir);
  const found = await get(`${API}/project/${encodeURIComponent(project)}/version?loaders=${q([loaderFor(inst, type)])}&game_versions=${q([inst.mc])}`);
  const version = found.find((v) => v.version_type === 'release') || found[0];
  if (!version) throw new Error(`Nothing on Modrinth for Minecraft ${inst.mc} and this loader.`);
  if (type === 'shader') await add(root, inst, 'mod', 'YL57xq9U', seen); // Iris
  for (const dep of version.dependencies) {
    if (dep.dependency_type === 'required' && dep.project_id) await add(root, inst, 'mod', dep.project_id, seen);
  }
  const file = version.files.find((f) => f.primary) || version.files[0];
  const name = path.join(FOLDERS[type], path.basename(file.filename));
  await download({ url: file.url, hash: file.hashes.sha1, file: path.join(dir, name) });
  const all = read(record(dir), {});
  if (all[version.project_id] && all[version.project_id] !== name) fs.rmSync(path.join(dir, all[version.project_id]), { force: true });
  fs.rmSync(path.join(dir, `${name}.disabled`), { force: true });
  if (all[version.project_id]) fs.rmSync(path.join(dir, `${all[version.project_id]}.disabled`), { force: true });
  all[version.project_id] = name;
  fs.writeFileSync(record(dir), JSON.stringify(all, null, 2));
}

async function content(root, inst, modsSource) {
  const dir = path.join(root, inst.dir);
  const bundled = bundledFor(inst, modsSource);
  const written = read(path.join(dir, 'installed.json'), []);
  const disabled = read(path.join(dir, 'disabled.json'), []);
  const items = bundled.map((file) => ({ folder: 'mods', file, bundled: true, removable: inst.kind !== 'kitsu' && file.startsWith('kitsu-client-'), enabled: !disabled.includes(file), path: path.join(modsSource, file) }));
  for (const folder of Object.values(FOLDERS)) {
    if (!fs.existsSync(path.join(dir, folder))) continue;
    for (const name of fs.readdirSync(path.join(dir, folder))) {
      const file = name.replace(/\.disabled$/, '');
      if (!/\.(jar|zip)$/.test(file) || (folder === 'mods' && (bundled.includes(file) || written.includes(file)))) continue;
      items.push({ folder, file, enabled: file === name, path: path.join(dir, folder, name) });
    }
  }
  for (const item of items) {
    item.hash = crypto.createHash('sha1').update(fs.readFileSync(item.path)).digest('hex');
    item.title = item.file.replace(/\.(jar|zip)$/, '');
  }
  // Names and icons from Modrinth; offline the file names are shown
  try {
    const res = await fetch(`${API}/version_files`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'KitsuLauncher/1.0' },
      body: JSON.stringify({ hashes: items.map((i) => i.hash), algorithm: 'sha1' }) });
    const found = await res.json();
    const ids = [...new Set(Object.values(found).map((v) => v.project_id))];
    const projects = ids.length ? await get(`${API}/projects?ids=${q(ids)}`) : [];
    for (const item of items) {
      const version = found[item.hash];
      const project = version && projects.find((p) => p.id === version.project_id);
      if (project) Object.assign(item, { title: project.title, icon: project.icon_url, version: version.version_number });
    }
  } catch { /* keep file names */ }
  return items.map(({ path: _, hash, ...item }) => item);
}

// Only plain file names inside the three content folders are touched
function target(root, inst, folder, file) {
  if (!Object.values(FOLDERS).includes(folder) || file !== path.basename(file)) throw new Error('Unknown file.');
  return path.join(root, inst.dir, folder, file);
}

function toggle(root, inst, modsSource, { folder, file, enabled }) {
  const on = target(root, inst, folder, file);
  if (folder === 'mods' && bundledFor(inst, modsSource).includes(file)) {
    const list = path.join(root, inst.dir, 'disabled.json');
    const rest = read(list, []).filter((f) => f !== file);
    fs.mkdirSync(path.dirname(list), { recursive: true });
    fs.writeFileSync(list, JSON.stringify(enabled ? rest : [...rest, file]));
  } else fs.renameSync(enabled ? `${on}.disabled` : on, enabled ? on : `${on}.disabled`);
}

function remove(root, inst, { folder, file }) {
  const on = target(root, inst, folder, file);
  for (const f of [on, `${on}.disabled`]) fs.rmSync(f, { force: true });
}

module.exports = { categories, search, add, content, toggle, remove };
