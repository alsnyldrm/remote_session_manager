// Yerel SVG simge seti ve simge/renk seçici. CDN yok; simgeler /static/img/icons.svg içindedir.
import { state, post } from './api.js';
import { el, icon, openDialog, toast } from './ui.js';

export const COLORS = [
  ['', 'Varsayılan'], ['#ad3042', 'Kırmızı'], ['#e0533d', 'Mercan'], ['#e0a15c', 'Turuncu'], ['#d4b13b', 'Altın'],
  ['#8fb842', 'Fıstık'], ['#3f8060', 'Yeşil'], ['#2c7f90', 'Camgöbeği'], ['#3a8fd9', 'Mavi'], ['#4d4c9e', 'Çivit'],
  ['#7340a0', 'Mor'], ['#b04d8f', 'Pembe'], ['#8f263e', 'Bordo'], ['#7a5a3a', 'Kahve'], ['#667389', 'Gri'], ['#142033', 'Lacivert'],
];

export async function loadIcons() {
  const [svg, catalog] = await Promise.all([fetch('/static/img/icons.svg').then((r) => r.text()), fetch('/static/data/icons.json').then((r) => r.json())]);
  const holder = document.createElement('div');
  holder.style.display = 'none';
  holder.setAttribute('aria-hidden', 'true');
  holder.innerHTML = svg; // yerel, güvenilir statik dosya
  document.body.prepend(holder);
  state.icons = catalog;
}

function colorPicker(initial, onChange) {
  let value = initial || '';
  const custom = el('input', { type: 'color', value: value || '#8f263e', title: 'Özel renk', 'aria-label': 'Özel renk' });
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
    const search = el('input', { type: 'search', class: 'field-input', placeholder: `${state.icons.length} simge içinde ara…`, 'aria-label': 'Simge ara' });
    const grid = el('div', { class: 'folder-icon-grid', role: 'group', 'aria-label': 'Simgeler' });
    const preview = el('div', { class: 'folder-icon-preview' });
    const groupSel = el('select', { class: 'field-input', 'aria-label': 'Simge grubu' },
      el('option', { value: '' }, 'Tüm gruplar'),
      ...[...new Set(state.icons.map((i) => i.group))].map((g) => el('option', { value: g }, g)));
    const render = () => {
      const q = search.value.toLocaleLowerCase('tr');
      const items = state.icons.filter((i) => (!groupSel.value || i.group === groupSel.value)
        && `${i.label} ${i.id} ${i.group}`.toLocaleLowerCase('tr').includes(q));
      grid.replaceChildren(
        el('button', { type: 'button', class: `folder-icon-option ${selected === '' ? 'active' : ''}`, title: 'Varsayılan', onclick: () => { selected = ''; render(); } },
          icon(fallback), el('span', {}, 'Varsayılan')),
        ...items.map((i) => el('button', {
          type: 'button', class: `folder-icon-option ${selected === i.id ? 'active' : ''}`, title: i.label, 'aria-pressed': String(selected === i.id),
          style: chosenColor ? { color: chosenColor } : null, onclick: () => { selected = i.id; render(); },
        }, icon(i.id), el('span', {}, i.label))),
      );
      if (!items.length) grid.append(el('p', { class: 'hint' }, 'Bu aramaya uygun simge bulunamadı.'));
      const pv = icon(selected || fallback);
      if (chosenColor) pv.style.color = chosenColor;
      preview.replaceChildren(pv, el('strong', {}, count > 1 ? `${count} öğe` : title), el('span', { class: 'hint' }, state.icons.find((i) => i.id === selected)?.label || 'Varsayılan simge'));
    };
    const children = el('input', { type: 'checkbox' });
    const conns = el('input', { type: 'checkbox' });
    search.addEventListener('input', render);
    groupSel.addEventListener('change', render);
    render();
    const body = el('div', { class: 'style-dialog' },
      preview,
      el('div', { class: 'style-row' }, el('span', { class: 'property-label' }, 'Renk'), colorPicker(chosenColor, (c) => { chosenColor = c; render(); })),
      el('div', { class: 'style-row' }, search, groupSel),
      grid,
      allowChildren ? el('div', { class: 'style-row wrap' },
        el('label', { class: 'check-row' }, children, 'Alt klasörlere de uygula'),
        el('label', { class: 'check-row' }, conns, 'Rengi içindeki bağlantılara da uygula')) : null);
    openDialog({
      title: count > 1 ? `Simge ve Renk — ${count} öğe` : `Simge ve Renk — ${title}`, icon: 'palette', width: 860, body,
      buttons: [
        { label: 'İptal', onClick: () => { done = true; resolve(null); } },
        { label: 'Uygula', primary: true, onClick: () => { done = true; resolve({ icon: selected, color: chosenColor, include_children: children.checked, include_connections: conns.checked }); } },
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
  toast(`${res.count} klasörün görünümü güncellendi.`, 'ok');
}

export async function styleConnections(app, conns) {
  if (!conns.length) return;
  const c = conns[0];
  const r = await styleDialog({ title: c.name, kind: 'connection', icon: c.icon, color: c.color, count: conns.length });
  if (!r) return;
  const res = await post('/api/connections/bulk', { ids: conns.map((x) => x.id), action: 'update', icon: r.icon, color: r.color });
  await app.reloadTree();
  toast(`${res.count} bağlantının görünümü güncellendi.`, 'ok');
}
