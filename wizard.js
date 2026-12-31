(() => {
  const box = document.createElement('div');
  box.id = 'wizard';
  box.hidden = true;
  document.body.append(box);
  let choice, trail;
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text || '', className: cls || '' });
  const option = (title, text, pick, off) => {
    const b = el('button', '', 'option');
    b.append(el('b', title), el('small', text));
    b.disabled = !!off;
    b.onclick = pick;
    return b;
  };
  async function page(title, build) {
    const dialog = el('div', '', 'dialog');
    const body = el('div', '', 'body');
    const note = el('p', 'Loading...');
    const back = el('button', trail.length ? 'Back' : 'Cancel', 'glass');
    back.onclick = () => { const last = trail.pop(); if (last) last(); else box.hidden = true; };
    dialog.append(el('h2', title), body, note, back);
    box.replaceChildren(dialog);
    try { note.textContent = ''; await build(body, note, dialog); }
    catch (error) { note.textContent = error.message; }
  }
  const go = (from, to) => () => { trail.push(from); to(); };

  const type = () => page('Choose a type', (body) => {
    const start = (kind, next) => () => { choice = { kind }; go(type, next)(); };
    body.append(option('Kitsu Client', 'Minecraft 1.21.11 with all Kitsu mods, in its own folder.', start('kitsu', name)),
      option('Start from scratch', 'Pick the version and loader yourself.', start('scratch', version)),
      option('Modpack', 'Install a modpack from Modrinth.', start('modpack', packs)),
      option('Import', 'Open a .mrpack file you downloaded.', start('import', async () => {
        choice.file = await window.kitsu.pickPack();
        if (choice.file) name(); else trail.pop();
      })));
  });
  const version = () => page('Choose a version', async (body) => {
    for (const mc of await window.kitsu.versions()) body.append(option(mc, '', () => { choice.mc = mc; go(version, loader)(); }));
  });
  const loader = () => page('Choose a mod loader', async (body) => {
    const found = await window.kitsu.loaders(choice.mc);
    for (const [id, title] of [['fabric', 'Fabric'], ['forge', 'Forge'], ['neoforge', 'NeoForge'], ['vanilla', 'Vanilla']]) {
      body.append(option(title, found[id] ? (id === 'vanilla' ? 'No mods.' : found[id]) : `Not available for ${choice.mc}.`, () => {
        Object.assign(choice, { loader: id, loaderVersion: found[id] });
        go(loader, name)();
      }, !found[id]));
    }
  });
  const packs = () => page('Choose a modpack', (body) => {
    const input = el('input');
    input.placeholder = 'Search Modrinth, then press Enter';
    const results = el('div', '', 'body');
    const load = async () => {
      results.textContent = 'Searching...';
      try {
        const hits = await window.kitsu.search(input.value);
        results.replaceChildren(...hits.map((h) => option(h.title, h.description, () => {
          Object.assign(choice, { project: h.id, title: h.title });
          go(packs, name)();
        })));
      } catch (error) { results.textContent = error.message; }
    };
    input.onkeydown = (e) => { if (e.key === 'Enter') load(); };
    body.append(input, results);
    load();
  });
  const name = () => page('Name your version', async (body, note, dialog) => {
    const title = el('input');
    title.placeholder = 'Name';
    title.value = choice.title || '';
    const description = el('textarea');
    description.placeholder = 'What is it for? (optional)';
    body.append(title, description);
    const mod = el('input');
    mod.type = 'checkbox';
    mod.disabled = true;
    const text = el('span');
    const label = el('label');
    label.append(mod, text);
    const offer = (usable, checked, message) => {
      mod.disabled = !usable;
      mod.checked = usable && checked;
      text.textContent = ` ${message}`;
    };
    const fromPack = choice.kind === 'modpack' || choice.kind === 'import';
    if (fromPack || choice.kind === 'scratch') body.append(label);
    if (choice.kind === 'scratch') {
      const usable = choice.mc === '1.21.11' && choice.loader === 'fabric';
      offer(usable, true, usable ? 'Include Kitsu Client' : 'Kitsu Client needs Fabric 1.21.11');
    }
    const make = el('button', 'Create', 'primary');
    make.onclick = async () => {
      for (const b of dialog.querySelectorAll('button')) b.disabled = true;
      note.textContent = 'Creating. Modpacks can take a few minutes...';
      const result = await window.kitsu.create({ ...choice, name: title.value, description: description.value, kitsu: mod.checked });
      if (result.error) {
        note.textContent = result.error;
        for (const b of dialog.querySelectorAll('button')) b.disabled = false;
      } else { box.hidden = true; refresh(result.id); }
    };
    dialog.append(make);
    if (!fromPack) return;
    // Create waits for this check, so the choice can't be skipped by clicking early
    make.disabled = true;
    offer(false, false, 'Checking Kitsu Client support...');
    try {
      const info = await window.kitsu.packInfo(choice);
      offer(info.usable, info.latest, !info.usable ? 'Kitsu Client needs a Fabric 1.21.11 modpack'
        : info.latest ? 'Include Kitsu Client' : "Include Kitsu Client (uses the pack's 1.21.11 version)");
    } catch { offer(false, false, "Couldn't check Kitsu Client support"); }
    make.disabled = false;
  });
  window.openWizard = () => { trail = []; box.hidden = false; type(); };
})();
