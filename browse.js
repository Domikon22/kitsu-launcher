(() => {
  const section = $('browse');
  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const kinds = [['mod', 'Mods', 'mods'], ['resourcepack', 'Texture packs', 'resourcepacks'], ['shader', 'Shaders', 'shaderpacks'], ['installed', 'Installed']];
  let kind = 'mod', category = '', page = 0, request = 0;
  const clean = (error) => error.message.replace(/^Error invoking.*?Error: /, '');

  const target = make('span', { className: 'chipline' });
  const input = make('input', { placeholder: 'Search, then press Enter' });
  const tabs = make('div', { className: 'kinds' }, ...kinds.map(([id, text]) => make('button', { textContent: text, onclick: () => open(id) })));
  const cats = make('div', { className: 'cats' });
  const sort = make('select', {}, ...[['relevance', 'Relevance'], ['downloads', 'Downloads'], ['newest', 'Newest'], ['updated', 'Recently updated']]
    .map(([value, textContent]) => make('option', { value, textContent })));
  const count = make('span', { className: 'chipline' });
  const grid = make('div', { className: 'grid' });
  const prev = make('button', { className: 'glass', textContent: 'Previous', onclick: () => { page--; load(); } });
  const next = make('button', { className: 'glass', textContent: 'Next', onclick: () => { page++; load(); } });
  const split = make('div', { className: 'split' }, cats, make('div', { className: 'content' },
    make('div', { className: 'pager' }, count, sort), grid, make('div', { className: 'pager' }, prev, next)));
  const mine = make('div', { className: 'installed' });
  section.append(make('div', { className: 'top' }, make('h1', { textContent: 'Content' }), target, input), tabs, split, mine);

  function card(hit) {
    const button = make('button', { className: 'glass', textContent: hit.state || 'Install', disabled: !!hit.state });
    button.onclick = async () => {
      button.disabled = true;
      button.textContent = 'Installing...';
      const ok = await window.kitsu.add({ id: selected.id, type: kind, project: hit.id });
      $('bar').hidden = true;
      button.textContent = ok ? 'Installed' : 'Retry';
      button.disabled = ok;
    };
    return make('div', { className: 'item' }, make('img', { src: hit.icon || 'data:,', alt: '' }),
      make('div', { className: 'info' }, make('b', { textContent: hit.title }),
        make('small', { textContent: `by ${hit.author} · ${Intl.NumberFormat('en', { notation: 'compact' }).format(hit.downloads)} downloads` }),
        make('p', { textContent: hit.description })), button);
  }

  async function load() {
    const call = ++request, id = selected.id, installed = kind === 'installed';
    split.hidden = input.hidden = installed;
    mine.hidden = !installed;
    const out = installed ? mine : grid;
    if (!installed) out.textContent = 'Loading...';
    count.textContent = '';
    prev.disabled = next.disabled = true;
    try {
      if (installed) {
        await window.renderContent(mine, id);
      } else {
        const found = await window.kitsu.browse({ id, type: kind, query: input.value, category, sort: sort.value, page });
        if (call !== request) return;
        grid.replaceChildren(...found.hits.map(card));
        if (!found.hits.length) grid.textContent = 'No results.';
        const pages = Math.max(1, Math.ceil(found.total / 20));
        count.textContent = `${found.total} results · page ${page + 1} of ${pages}`;
        prev.disabled = page === 0;
        next.disabled = page + 1 >= pages;
      }
    } catch (error) {
      if (call === request) out.textContent = clean(error);
    }
  }

  async function open(id) {
    kind = id; category = ''; page = 0;
    target.textContent = `Installing to ${selected.name} · ${selected.mc}`;
    kinds.forEach(([k], n) => tabs.children[n].classList.toggle('on', k === id));
    load();
    cats.replaceChildren();
    if (id === 'installed') return;
    const names = await window.kitsu.categories(id).catch(() => []);
    if (kind !== id) return;
    cats.replaceChildren(...['', ...names].map((name) => make('button', { textContent: name || 'All', className: name ? '' : 'on',
      onclick: (e) => {
        category = name; page = 0;
        for (const b of cats.children) b.classList.toggle('on', b === e.target);
        load();
      } })));
  }
  const restart = () => { page = 0; load(); };
  sort.onchange = restart;
  input.onkeydown = (e) => { if (e.key === 'Enter') restart(); };
  window.openBrowse = (id) => { show('browse'); open(id); };
})();
