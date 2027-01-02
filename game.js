const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const AdmZip = require('adm-zip');
const client = require('./client');

const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';

async function get(url, type = 'json') {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'KitsuLauncher/1.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return type === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new Error(`Download failed (${new URL(url).host}): ${error.message}. Press Play to retry.`);
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('hex');

async function download({ url, file, hash }) {
  if (fs.existsSync(file) && (!hash || sha1(fs.readFileSync(file)) === hash)) return;
  const data = await get(url, 'buffer');
  if (hash && sha1(data) !== hash) throw new Error(`Damaged download: ${path.basename(file)}. Press Play to retry.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.part', data);
  fs.renameSync(file + '.part', file);
}

async function all(label, jobs, progress) {
  let next = 0, done = 0, failed;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (next < jobs.length && !failed) {
      try {
        await download(jobs[next++]);
        progress(label, ++done, jobs.length);
      } catch (error) { failed = error; }
    }
  }));
  if (failed) throw failed;
}

// Mojang's rules: the last matching rule wins. Optional "features" are never enabled.
function allowed(rules) {
  if (!rules) return true;
  let result = false;
  for (const { action, os, features } of rules) {
    if (features) continue;
    if (os && ((os.name && os.name !== 'windows') || (os.arch && os.arch !== process.arch.replace('ia32', 'x86')))) continue;
    result = action === 'allow';
  }
  return result;
}

function mavenPath(name) {
  const [group, artifact, version, classifier] = name.split(':');
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}${classifier ? '-' + classifier : ''}.jar`;
}

const bundledFor = (inst, modsSource) => [...client.sources(modsSource).keys()]
  .filter((f) => inst.kind === 'kitsu' || (inst.kitsu && /^(kitsu-client|fabric-api)/.test(f)));

async function install(root, inst, modsSource, progress) {
  const { mc, loader, loaderVersion } = inst;
  progress('Checking versions', 0, 1);
  const manifest = await get('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  const version = await get(manifest.versions.find((v) => v.id === mc).url);

  const runtimes = await get('https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json');
  const component = version.javaVersion.component;
  const runtime = await get(runtimes[`windows-${ARCH}`][component][0].manifest.url);
  const javaDir = path.join(root, 'runtime', component);
  await all('Downloading Java', Object.entries(runtime.files).filter(([, f]) => f.type === 'file')
    .map(([name, f]) => ({ url: f.downloads.raw.url, hash: f.downloads.raw.sha1, file: path.join(javaDir, name) })), progress);

  const libDir = path.join(root, 'libraries');
  const gameJar = { url: version.downloads.client.url, hash: version.downloads.client.sha1,
    file: path.join(root, 'versions', mc, `${mc}.jar`) };
  await download(gameJar);
  let profile = { id: mc, mainClass: version.mainClass, libraries: [], arguments: {} };
  let jar = gameJar.file;
  if (loader === 'fabric') profile = await get(`https://meta.fabricmc.net/v2/versions/loader/${mc}/${loaderVersion}/profile/json`);
  if (loader === 'forge' || loader === 'neoforge') {
    const full = loader === 'forge' ? `${mc}-${loaderVersion}` : loaderVersion;
    const maven = loader === 'forge' ? 'https://maven.minecraftforge.net/net/minecraftforge/forge' : 'https://maven.neoforged.net/releases/net/neoforged/neoforge';
    const installer = path.join(root, 'installers', `${loader}-${full}.jar`);
    await download({ url: `${maven}/${full}/${loader}-${full}-installer.jar`, file: installer });
    const id = JSON.parse(new AdmZip(installer).readAsText('version.json')).id;
    const folder = path.join(root, 'versions', id);
    if (!fs.existsSync(path.join(folder, 'ready'))) {
      progress(`Installing ${loader} (this can take a few minutes)`, 0, 1);
      // The installer expects this file. It is inside our own folder, not the official launcher's.
      const dummy = path.join(root, 'launcher_profiles.json');
      if (!fs.existsSync(dummy)) fs.writeFileSync(dummy, '{"profiles":{}}');
      await promisify(execFile)(path.join(javaDir, 'bin', 'java.exe'), ['-jar', installer, '--installClient', root],
        { cwd: path.join(root, 'installers'), maxBuffer: 1 << 26 });
      fs.writeFileSync(path.join(folder, 'ready'), '');
    }
    profile = JSON.parse(fs.readFileSync(path.join(folder, `${id}.json`), 'utf8'));
    jar = path.join(folder, `${id}.jar`);
    fs.copyFileSync(gameJar.file, jar);
  }

  const libs = new Map();
  const key = (name) => name.split(':').filter((_, i) => i !== 2).join(':');
  for (const lib of [...version.libraries, ...profile.libraries]) {
    if (!allowed(lib.rules)) continue;
    const a = lib.downloads?.artifact;
    if (a) libs.set(key(lib.name), { url: a.url, hash: a.sha1, file: path.join(libDir, a.path) });
    else if (lib.url) libs.set(key(lib.name), { url: lib.url + mavenPath(lib.name), hash: lib.sha1, file: path.join(libDir, mavenPath(lib.name)) });
  }
  await all('Downloading libraries', [...libs.values()].filter((l) => l.url), progress);

  const assets = path.join(root, 'assets');
  const index = { url: version.assetIndex.url, hash: version.assetIndex.sha1,
    file: path.join(assets, 'indexes', `${version.assetIndex.id}.json`) };
  await download(index);
  const objects = Object.values(JSON.parse(fs.readFileSync(index.file)).objects);
  await all('Downloading game assets', objects.map(({ hash }) => ({ hash,
    url: `https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`,
    file: path.join(assets, 'objects', hash.slice(0, 2), hash) })), progress);

  const dir = path.join(root, inst.dir);
  const modsDir = path.join(dir, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  const record = path.join(dir, 'installed.json');
  if (fs.existsSync(record)) {
    for (const old of JSON.parse(fs.readFileSync(record, 'utf8'))) fs.rmSync(path.join(modsDir, path.basename(old)), { force: true });
  }
  const shaders = fs.readdirSync(modsDir).some((f) => /^(iris|sodium).*\.jar$/i.test(f));
  const off = path.join(dir, 'disabled.json');
  const disabled = fs.existsSync(off) ? JSON.parse(fs.readFileSync(off, 'utf8')) : [];
  const jars = bundledFor(inst, modsSource).filter((f) => !disabled.includes(f) && !(shaders && f.startsWith('VulkanMod')));
  const from = client.sources(modsSource);
  for (const f of jars) fs.writeFileSync(path.join(modsDir, f), fs.readFileSync(from.get(f)));
  fs.writeFileSync(record, JSON.stringify(jars));

  return { version, profile, libDir, assets, dir, java: path.join(javaDir, 'bin', 'javaw.exe'),
    classpath: [...[...libs.values()].map((l) => l.file), jar] };
}

function command(root, game, account, ram) {
  const { version, profile } = game;
  const values = {
    natives_directory: path.join(root, 'natives'), launcher_name: 'KitsuLauncher', launcher_version: '1.0.0',
    classpath: game.classpath.join(path.delimiter), classpath_separator: path.delimiter, library_directory: game.libDir,
    auth_player_name: account.name, auth_uuid: account.uuid, auth_access_token: account.token,
    auth_xuid: '0', clientid: '0', user_type: 'msa', version_name: profile.id, version_type: 'release',
    game_directory: game.dir, assets_root: game.assets, assets_index_name: version.assetIndex.id,
  };
  const fill = (list = []) => list.flatMap((a) => (typeof a === 'string' ? [a] : allowed(a.rules) ? [].concat(a.value) : []))
    .map((a) => a.replace(/\$\{(\w+)\}/g, (m, k) => values[k] ?? m));
  fs.mkdirSync(values.natives_directory, { recursive: true });
  return [`-Xmx${ram}G`, ...fill(version.arguments.jvm), ...fill(profile.arguments?.jvm), profile.mainClass,
    ...fill(version.arguments.game), ...fill(profile.arguments?.game)];
}

module.exports = { bundledFor, install, command, get, download, all };
