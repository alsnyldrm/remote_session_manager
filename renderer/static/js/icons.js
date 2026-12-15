import { tx, language } from './language.js';
// Yerel SVG simge seti ve simge/renk seçici. CDN yok; simgeler /static/img/icons.svg içindedir.
import { state, post } from './api.js';
import { el, icon, openDialog, toast } from './ui.js';

export const COLORS = [
  ['', tx('Varsayılan')], ['#ad3042', tx('Kırmızı')], ['#e0533d', tx('Mercan')], ['#e0a15c', tx('Turuncu')], ['#d4b13b', tx('Altın')],
  ['#8fb842', tx('Fıstık')], ['#3f8060', tx('Yeşil')], ['#2c7f90', tx('Camgöbeği')], ['#3a8fd9', tx('Mavi')], ['#4d4c9e', tx('Çivit')],
  ['#7340a0', tx('Mor')], ['#b04d8f', tx('Pembe')], ['#8f263e', tx('Bordo')], ['#7a5a3a', tx('Kahve')], ['#667389', tx('Gri')], ['#142033', tx('Lacivert')],
];

export async function loadIcons() {
  const [svg, catalog] = await Promise.all([fetch('/static/img/icons.svg').then((r) => r.text()), fetch('/static/data/icons.json').then((r) => r.json())]);
  const holder = document.createElement('div');
  holder.style.display = 'none';
  holder.setAttribute('aria-hidden', 'true');
  holder.innerHTML = svg; // yerel, güvenilir statik dosya
  document.body.prepend(holder);
  state.icons = document.documentElement.lang === 'tr' ? catalog : catalog.map(row => ({
    ...row, group: tx(row.group), label: row.id.replaceAll('-', ' ').replace(/\b[a-z]/g, c => c.toUpperCase()),
  }));
}

function colorPicker(initial, onChange) {
  let value = initial || '';
  const custom = el('input', { type: 'color', value: value || '#8f263e', title: tx('Özel renk'), 'aria-label': tx('Özel renk') });
  const box = el('div', { class: 'swatches' });
  const render = () => {
    box.replaceChildren(...COLORS.map(([c, n]) => el('button', {
      type: 'button', class: `swatch ${value === c ? 'active' : ''} ${c ? '' : 'none'}`, title: n, 'aria-label': n,
      style: c ? { background: c } : null, onclick: () => { value = c; render(); onChange(value); },
    })), custom);
  };
  custom.addEventListener('input', () => { value = custom.value; render(); onChange(value); });
  render();
  return box;
}

/**
 * Simge ve renk seçici.
 * opts: { title, kind: 'folder'|'connection', icon, color, count, allowChildren }
 * Sonuç: { icon, color, include_children, include_connections } veya null
 */
export function styleDialog({ title, kind = 'folder', icon: initialIcon = '', color = '', count = 1, allowChildren = false }) {
  return new Promise((resolve) => {
    let selected = initialIcon || '';
    let chosenColor = color || '';
    let done = false;
    const fallback = kind === 'folder' ? 'folder' : 'monitor';
    const search = el('input', { type: 'search', class: 'field-input', placeholder: `${state.icons.length}${tx(" simge içinde ara…")}`, 'aria-label': tx('Simge ara') });
    const grid = el('div', { class: 'folder-icon-grid', role: 'group', 'aria-label': tx('Simgeler') });
    const preview = el('div', { class: 'folder-icon-preview' });
    const groupSel = el('select', { class: 'field-input', 'aria-label': tx('Simge grubu') },
      el('option', { value: '' }, tx('Tüm gruplar')),
      ...[...new Set(state.icons.map((i) => i.group))].map((g) => el('option', { value: g }, g)));
    const render = () => {
      const q = search.value.toLocaleLowerCase(language);
      const items = state.icons.filter((i) => (!groupSel.value || i.group === groupSel.value)
        && `${i.label} ${i.id} ${i.group}`.toLocaleLowerCase(language).includes(q));
      grid.replaceChildren(
        el('button', { type: 'button', class: `folder-icon-option ${selected === '' ? 'active' : ''}`, title: tx('Varsayılan'), onclick: () => { selected = ''; render(); } },
          icon(fallback), el('span', {}, tx('Varsayılan'))),
        ...items.map((i) => el('button', {
          type: 'button', class: `folder-icon-option ${selected === i.id ? 'active' : ''}`, title: i.label, 'aria-pressed': String(selected === i.id),
          style: chosenColor ? { color: chosenColor } : null, onclick: () => { selected = i.id; render(); },
        }, icon(i.id), el('span', {}, i.label))),
      );
      if (!items.length) grid.append(el('p', { class: 'hint' }, tx('Bu aramaya uygun simge bulunamadı.')));
      const pv = icon(selected || fallback);
      if (chosenColor) pv.style.color = chosenColor;
      preview.replaceChildren(pv, el('strong', {}, count > 1 ? `${count}${tx(" öğe")}` : title), el('span', { class: 'hint' }, state.icons.find((i) => i.id === selected)?.label || tx('Varsayılan simge')));
    };
    const children = el('input', { type: 'checkbox' });
    const conns = el('input', { type: 'checkbox' });
    search.addEventListener('input', render);
    groupSel.addEventListener('change', render);
    render();
    const body = el('div', { class: 'style-dialog' },
      preview,
      el('div', { class: 'style-row' }, el('span', { class: 'property-label' }, tx('Renk')), colorPicker(chosenColor, (c) => { chosenColor = c; render(); })),
      el('div', { class: 'style-row' }, search, groupSel),
      grid,
      allowChildren ? el('div', { class: 'style-row wrap' },
        el('label', { class: 'check-row' }, children, tx('Alt klasörlere de uygula')),
        el('label', { class: 'check-row' }, conns, tx('Rengi içindeki bağlantılara da uygula'))) : null);
    openDialog({
      title: count > 1 ? `${tx("Simge ve Renk — ")}${count}${tx(" öğe")}` : `${tx("Simge ve Renk — ")}${title}`, icon: 'palette', width: 860, body,
      buttons: [
        { label: tx('İptal'), onClick: () => { done = true; resolve(null); } },
        { label: tx('Uygula'), primary: true, onClick: () => { done = true; resolve({ icon: selected, color: chosenColor, include_children: children.checked, include_connections: conns.checked }); } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

export async function styleFolders(app, folders) {
  if (!folders.length) return;
  const f = folders[0];
  const r = await styleDialog({ title: f.name, kind: 'folder', icon: f.icon, color: f.color, count: folders.length, allowChildren: true });
  if (!r) return;
  const res = await post('/api/folders/bulk', { ids: folders.map((x) => x.id), action: 'style', ...r });
  await app.reloadTree();
  toast(`${res.count}${tx(" klasörün görünümü güncellendi.")}`, 'ok');
}

export async function styleConnections(app, conns) {
  if (!conns.length) return;
  const c = conns[0];
  const r = await styleDialog({ title: c.name, kind: 'connection', icon: c.icon, color: c.color, count: conns.length });
  if (!r) return;
  const res = await post('/api/connections/bulk', { ids: conns.map((x) => x.id), action: 'update', icon: r.icon, color: r.color });
  await app.reloadTree();
  toast(`${res.count}${tx(" bağlantının görünümü güncellendi.")}`, 'ok');
}
