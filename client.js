// Keeps Kitsu Client up to date in every version that has it
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const MOD_ID = 'domikon-client';
let store, repo, latest = null;
const init = (root, releaseRepo) => { store = path.join(root, 'client'); repo = releaseRepo; };

const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

// { version, mc } if the jar is Kitsu Client, otherwise null. Cached because packs have many jars.
const cache = new Map();
function inspect(file) {
  const { size, mtimeMs } = fs.statSync(file);
  const key = `${file}|${size}|${mtimeMs}`;
  if (!cache.has(key)) {
    let info = null;
    try {
      const mod = JSON.parse(new AdmZip(file).readAsText('fabric.mod.json'));
      if (mod.id === MOD_ID) info = { version: mod.version, mc: JSON.stringify(mod.depends?.minecraft) };
    } catch { /* not a readable Fabric mod */ }
    cache.set(key, info);
  }
  return cache.get(key);
}

// The jars the launcher ships, with Kitsu Client replaced by a newer downloaded one
function sources(bundledDir) {
  const jars = new Map(list(bundledDir).filter((f) => f.endsWith('.jar')).map((f) => [f, path.join(bundledDir, f)]));
  let best;
  for (const file of [...jars.values(), ...list(store).filter((f) => f.endsWith('.jar')).map((f) => path.join(store, f))]) {
    const info = inspect(file);
    if (info && (!best || newer(info.version, best.version))) best = { ...info, file };
  }
  if (best) {
    for (const name of jars.keys()) if (name.startsWith('kitsu-client')) jars.delete(name);
    jars.set(path.basename(best.file), best.file);
  }
  return jars;
}
const shipped = (bundledDir) => [...sources(bundledDir).values()].map(inspect).find(Boolean);
const usesShipped = (inst) => inst.kind === 'kitsu' || !!inst.kitsu;

// Copies of Kitsu Client the player (or a modpack) put in the mods folder
function copies(root, inst) {
  const dir = path.join(root, inst.dir, 'mods');
  const managed = read(path.join(root, inst.dir, 'installed.json'), []);
  return list(dir).filter((f) => /\.jar(\.disabled)?$/.test(f) && !managed.includes(f))
    .map((name) => ({ name, file: path.join(dir, name), ...inspect(path.join(dir, name)) }))
    .filter((c) => c.version);
}

const versionIn = (root, inst, bundledDir) => (usesShipped(inst) ? shipped(bundledDir) : copies(root, inst)[0])?.version;

async function check() {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`,
    { headers: { 'User-Agent': 'KitsuLauncher' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Could not check for Kitsu Client updates (HTTP ${res.status}).`);
  const release = await res.json();
  const asset = release.assets.find((a) => a.name.endsWith('.jar') && !/-(sources|dev)\.jar$/.test(a.name));
  latest = asset ? { version: release.tag_name.replace(/^v/, ''), url: asset.browser_download_url, digest: asset.digest } : null;
}

// What the Update button would change, or null
function pending(root, all, bundledDir) {
  if (!latest) return null;
  const old = (v) => v && newer(latest.version, v);
  const { mc } = shipped(bundledDir) || {};
  const names = all.filter((i) => (usesShipped(i) ? old(shipped(bundledDir)?.version) : copies(root, i).some((c) => c.mc === mc && old(c.version))))
    .map((i) => i.name);
  return names.length ? { version: latest.version, names } : null;
}

async function update(root, all, bundledDir) {
  const res = await fetch(latest.url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`Kitsu Client download failed (HTTP ${res.status}). Try again.`);
  const data = Buffer.from(await res.arrayBuffer());
  if (latest.digest && latest.digest !== `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`) {
    throw new Error('Kitsu Client download was damaged. Try again.');
  }
  const name = `kitsu-client-${latest.version}.jar`;
  const saved = path.join(store, name);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(`${saved}.part`, data);
  const info = inspect(`${saved}.part`);
  const current = shipped(bundledDir);
  // A wrong version number would make the button come back forever
  const problem = !info ? 'is not a Kitsu Client jar' : info.version !== latest.version ? `says it is version ${info.version}`
    : current && info.mc !== current.mc ? 'is for a different Minecraft version, so the launcher needs an update first' : '';
  if (problem) {
    fs.rmSync(`${saved}.part`);
    throw new Error(`Release ${latest.version} ${problem}. Nothing was changed.`);
  }
  fs.renameSync(`${saved}.part`, saved);

  for (const inst of all) {
    const dir = path.join(root, inst.dir);
    // Keep the on/off switch when the file name changes
    const off = path.join(dir, 'disabled.json');
    const disabled = read(off, null);
    if (disabled) fs.writeFileSync(off, JSON.stringify(disabled.map((f) => (f.startsWith('kitsu-client') ? name : f))));

    const found = copies(root, inst);
    if (!found.length) continue;
    // These get the new jar on Play, so a second copy would stop Fabric from starting
    if (usesShipped(inst)) { for (const c of found) fs.rmSync(c.file); continue; }
    if (!found.some((c) => newer(latest.version, c.version))) continue;
    if (found.some((c) => c.mc !== info.mc)) continue; // built for another Minecraft version
    const target = path.join(dir, 'mods', found.every((c) => c.name.endsWith('.disabled')) ? `${name}.disabled` : name);
    fs.copyFileSync(saved, `${target}.part`);
    for (const c of found) fs.rmSync(c.file);
    fs.renameSync(`${target}.part`, target);
  }
}

module.exports = { init, sources, versionIn, check, pending, update };
