// Modrinth-style list of everything in a version, with on/off switches
window.renderContent = async (box, id) => {
  const make = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  box.textContent = 'Loading...';
  const items = await window.kitsu.content(id);
  if (selected.id !== id) return;
  let folder = box.dataset.folder || 'mods';
  const search = make('input', { placeholder: 'Search installed content' });
  const list = make('div');
  const tabs = make('div', { className: 'kinds' }, ...[['mods', 'Mods'], ['resourcepacks', 'Texture packs'], ['shaderpacks', 'Shaders']].map(([key, label]) =>
    make('button', { textContent: `${label} (${items.filter((i) => i.folder === key).length})`, value: key,
      onclick: () => { folder = box.dataset.folder = key; draw(); } })));
  function draw() {
    for (const tab of tabs.children) tab.classList.toggle('on', tab.value === folder);
    const rows = items.filter((i) => i.folder === folder && `${i.title} ${i.file}`.toLowerCase().includes(search.value.toLowerCase()));
    list.replaceChildren(...rows.map((item) => {
      const toggle = make('input', { type: 'checkbox', className: 'switch', checked: item.enabled, title: 'Enable or disable' });
      const act = async (action) => {
        await window.kitsu[action]({ id, folder: item.folder, file: item.file, enabled: toggle.checked });
        if (item.removable && action === 'remove') await refresh(); // updates the Kitsu Client label
        window.renderContent(box, id);
      };
      toggle.onchange = () => act('toggle');
      const bin = item.bundled && !item.removable ? make('small', { textContent: 'Included' })
        : make('button', { className: 'glass', textContent: 'Delete', onclick: () => act('remove') });
      return make('div', { className: 'entry' },
        make('img', { src: item.icon || (item.file.startsWith('kitsu') ? 'logo.png' : 'data:,'), alt: '' }),
        make('div', {}, make('b', { textContent: item.title }), make('small', { textContent: [item.version, item.file].filter(Boolean).join(' · ') })),
        toggle, bin);
    }));
    if (!rows.length) list.textContent = 'Nothing here yet.';
  }
  search.oninput = draw;
  box.replaceChildren(tabs, search, list);
  draw();
};
