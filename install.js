const fs = require('fs');
const path = require('path');

const MC = '1.21.11';
const LOADER = '0.18.2';

async function install(mcDir, modsSource, say) {
  const profileFiles = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json']
    .map((name) => path.join(mcDir, name))
    .filter((file) => fs.existsSync(file));
  if (!profileFiles.length) {
    throw new Error('Open the Minecraft Launcher once, close it, then try again.');
  }

  const jars = fs.readdirSync(modsSource).filter((f) => f.endsWith('.jar'));
  if (!jars.length) throw new Error('This installer was built without any mods.');

  say('Downloading Fabric...');
  const url = `https://meta.fabricmc.net/v2/versions/loader/${MC}/${LOADER}/profile/json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Fabric download failed. Check your internet.');
  const fabric = await response.json();
  const versionDir = path.join(mcDir, 'versions', fabric.id);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, `${fabric.id}.json`), JSON.stringify(fabric, null, 2));

  say('Adding mods...');
  const gameDir = path.join(mcDir, 'kitsu');
  const modsDir = path.join(gameDir, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  // Remove only the files an earlier install added
  const list = path.join(gameDir, 'installed.json');
  if (fs.existsSync(list)) {
    for (const old of JSON.parse(fs.readFileSync(list, 'utf8'))) {
      fs.rmSync(path.join(modsDir, path.basename(old)), { force: true });
    }
  }
  for (const jar of jars) {
    fs.writeFileSync(path.join(modsDir, jar), fs.readFileSync(path.join(modsSource, jar)));
  }
  fs.writeFileSync(list, JSON.stringify(jars));

  say('Creating the profile...');
  const now = new Date().toISOString();
  for (const file of profileFiles) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.copyFileSync(file, file + '.backup');
    data.profiles = data.profiles || {};
    data.profiles['kitsu-client'] = {
      name: 'Kitsu Client',
      type: 'custom',
      icon: 'Furnace',
      created: now,
      lastUsed: now,
      lastVersionId: fabric.id,
      gameDir,
      javaArgs: '-Xmx4G',
    };
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  }
  say('Done! Open the Minecraft Launcher, pick Kitsu Client and press Play.');
}

module.exports = { install };
