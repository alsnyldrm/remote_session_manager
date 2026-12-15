import { tx, paletteLabels } from './language.js';
import { state, post, put, del } from './api.js';
import { ANSI_COLORS, DEFAULT_SCHEMES } from './schemes.js';
import { confirmDialog, el, icon, openDialog, toast } from './ui.js';

const names = [tx('Siyah'), tx('Kırmızı'), tx('Yeşil'), tx('Sarı'), tx('Mavi'), tx('Mor'), tx('Camgöbeği'), tx('Beyaz')];

function selectionValues(value) {
  if (value.startsWith('#')) return [value.slice(0, 7), value.length === 9 ? Math.round(parseInt(value.slice(7), 16) / 2.55) : 100];
  const [red, green, blue, opacity] = value.slice(5, -1).split(',').map(Number);
  return ['#' + [red, green, blue].map((component) => component.toString(16).padStart(2, '0')).join(''), Math.round(opacity * 100)];
}

function paletteEditor(row, save) {
  const original = row?.theme ?? DEFAULT_SCHEMES[0].theme;
  const name = el('input', { value: row?.name ?? '', maxlength: 100, 'aria-label': tx('Palet adı') });
  const colors = [['background', tx('Arka plan')], ['foreground', tx('Metin')], ['cursor', tx('İmleç')], ['cursorAccent', tx('İmleç içindeki metin')]];
  const input = (label, value) => el('input', { type: 'color', value, 'aria-label': label });
  const fields = colors.map(([field, label]) => [field, label, input(label, original[field] ?? original.background)]);
  const ansi = ANSI_COLORS.map((field, index) => {
    const label = (index < 8 ? '' : tx('Parlak ')) + names[index % 8];
    return [field, label, input(label, original[field])];
  });
  const [selection, opacity] = selectionValues(original.selectionBackground);
  const selectionInput = input(tx('Seçim rengi'), selection);
  const alpha = el('input', { type: 'number', min: 0, max: 100, value: opacity, 'aria-label': tx('Seçim opaklığı (%)') });
  const sample = el('div', { class: 'terminal-preview full' }, tx('user@server:~$ ğüşiöç 0123456789'));
  const paint = () => { sample.style.background = fields[0][2].value; sample.style.color = fields[1][2].value; };
  fields.forEach(([, , element]) => element.addEventListener('input', paint));
  paint();
  const form = el('div', { class: 'form-grid terminal-palette-editor' }, el('label', {}, tx('Palet adı')), name,
    ...fields.flatMap(([, label, element]) => [el('label', {}, label), element]),
    el('label', {}, tx('Seçim rengi')), selectionInput, el('label', {}, tx('Seçim opaklığı (%)')), alpha,
    el('fieldset', { class: 'full terminal-ansi' }, el('legend', {}, tx('ANSI renkleri')),
      el('div', {}, ...ansi.map(([, label, element]) => el('label', {}, element, label)))), sample);
  openDialog({ title: row ? tx('Terminal Renk Paletini Düzenle') : tx('Yeni Terminal Renk Paleti'), icon: 'palette', width: 620, body: form,
    buttons: [{ label: tx('İptal') }, { label: tx('Kaydet'), primary: true, onClick: async () => {
      if (!name.value.trim()) { name.focus(); toast(tx('Palet adı zorunludur.'), 'warn'); return false; }
      if (!alpha.value || !alpha.checkValidity()) { alpha.focus(); toast(tx('Seçim opaklığını 0 ile 100 arasında girin.'), 'warn'); return false; }
      const channels = selectionInput.value.slice(1).match(/../g).map((component) => parseInt(component, 16));
      const theme = Object.fromEntries([...fields, ...ansi].map(([field, , element]) => [field, element.value]));
      theme.selectionBackground = `rgba(${channels.join(',')},${Number(alpha.value) / 100})`;
      await save({ name: name.value.trim(), theme });
      return true;
    } }] });
}

export function paletteManager(app) {
  const table = el('tbody');
  const edit = (row = null) => paletteEditor(row, async (values) => refresh(row
    ? await put('/api/terminal-palettes/' + row.id, values) : await post('/api/terminal-palettes', values)));
  const remove = async (row) => {
    if (!await confirmDialog(`“${row.name}${tx("” paleti silinsin mi? Bu paleti kullanan oturumlar genel terminal paletine döner.")}`,
      { title: tx('Terminal Renk Paletini Sil'), okLabel: tx('Sil'), danger: true })) return;
    await refresh(await del('/api/terminal-palettes/' + row.id));
  };
  async function refresh(result) {
    state.terminalPalettes = paletteLabels(result.palettes, DEFAULT_SCHEMES);
    if (result.active) state.prefs.color_scheme = result.active;
    else delete state.prefs.color_scheme;
    await app.reloadTree();
    draw();
  }
  const button = (label, ic, action, primary = false) => el('button', {
    type: 'button', title: label, 'aria-label': label, class: primary ? 'btn primary' : 'tb-btn sm',
    onclick: () => Promise.resolve().then(action).catch((error) => toast(error.message, 'err')),
  }, icon(ic), primary ? label : null);
  function draw() {
    table.replaceChildren(...(state.terminalPalettes ?? DEFAULT_SCHEMES).map((row) => el('tr', {},
      el('td', {}, row.name),
      el('td', {}, el('span', { class: 'terminal-palette-sample', style: { backgroundColor: row.theme.background, color: row.theme.foreground } }, 'Aa 0123')),
      el('td', { class: 'actions' }, button(tx('Düzenle'), 'edit', () => edit(row)), button(tx('Sil'), 'trash', () => remove(row))))));
    if (!table.children.length) table.append(el('tr', {}, el('td', { colspan: 3, class: 'hint' }, tx('Kayıtlı terminal renk paleti yok.'))));
  }
  draw();
  openDialog({ title: tx('Terminal Renk Paleti'), icon: 'palette', width: 660,
    body: el('div', {}, el('div', { class: 'list-toolbar' }, button(tx('Yeni palet'), 'plus', () => edit(), true)),
      el('div', { class: 'table-wrap' }, el('table', { class: 'grid' },
        el('thead', {}, el('tr', {}, ...[tx('Palet'), tx('Önizleme'), tx('İşlemler')].map((title) => el('th', {}, title)))), table))),
    buttons: [{ label: tx('Kapat') }],
  });
}
