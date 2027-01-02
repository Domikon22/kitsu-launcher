// Keeps Minecraft's own settings (video, controls, sound...) the same in every version
const fs = require('fs');
const path = require('path');

// version is the file's format number; resource packs differ from pack to pack
const OWN = new Set(['version', 'resourcePacks', 'incompatibleResourcePacks']);

// Older Minecraft writes this file differently, so only 1.21 and newer take part
const supported = (mc) => {
  const [major, minor = 0] = String(mc).split('.').map(Number);
  return major > 1 || (major === 1 && minor >= 21);
};

const parse = (file) => new Map(fs.readFileSync(file, 'utf8').split(/\r?\n/)
  .filter((line) => line.includes(':'))
  .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)]));

const stateFile = (root) => path.join(root, 'shared-options.json');
function load(root) {
  try { return JSON.parse(fs.readFileSync(stateFile(root), 'utf8')); } catch { return { options: {}, seen: {} }; }
}
function save(root, state) {
  fs.writeFileSync(`${stateFile(root)}.part`, JSON.stringify(state, null, 2));
  fs.renameSync(`${stateFile(root)}.part`, stateFile(root));
}

// Takes over what the player changed in game since the last look, newest last
function collect(root, all, state) {
  const first = !Object.keys(state.options).length;
  const changed = all.filter((i) => supported(i.mc)).map((i) => {
    const dir = path.join(root, i.dir);
    const file = path.join(dir, 'options.txt');
    if (!fs.existsSync(file)) return null;
    // A new modpack's defaults must not replace your settings. At the very start, played versions count.
    const linked = i.dir in state.seen || (first && fs.existsSync(path.join(dir, 'installed.json')));
    const time = fs.statSync(file).mtimeMs;
    return linked && state.seen[i.dir] !== time ? { dir: i.dir, file, time } : null;
  }).filter(Boolean).sort((a, b) => a.time - b.time);

  for (const { dir, file, time } of changed) {
    for (const [key, value] of parse(file)) {
      if (!OWN.has(key)) state.options[key] = value;
      else if (key === 'version') state.version = Math.max(Number(value) || 0, state.version || 0);
    }
    state.seen[dir] = time;
  }
}

// Call after the game closes
function remember(root, all) {
  const state = load(root);
  collect(root, all, state);
  save(root, state);
}

// Call before the game starts
function apply(root, all, inst) {
  const state = load(root);
  collect(root, all, state);
  if (supported(inst.mc)) {
    const dir = path.join(root, inst.dir);
    const file = path.join(dir, 'options.txt');
    state.seen[inst.dir] ??= 0;
    if (Object.keys(state.options).length) {
      const own = fs.existsSync(file) ? parse(file) : new Map(state.version ? [['version', String(state.version)]] : []);
      for (const [key, value] of Object.entries(state.options)) own.set(key, value);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, [...own].map(([key, value]) => `${key}:${value}\n`).join(''));
      state.seen[inst.dir] = fs.statSync(file).mtimeMs;
    }
  }
  save(root, state);
}

module.exports = { apply, remember };
