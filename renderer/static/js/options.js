
import { emit, state, post, put, savePrefs, unwrap } from './api.js';
import { el, icon, openDialog, toast } from './ui.js';
import { githubBackupPanel } from './github-backup.js';
import { PALETTE_STYLES, paletteChrome } from './palette-data.js';
import { UI_FONTS, availablePalettes, applyPersonalization } from './personalization.js';

function settingsWindow({ title, icon: ic, pages, initial, save, onClose }) {
  const nav = el('nav', { class: 'props-nav', 'aria-label': title });
  const panel = el('div', { class: 'props-panel' });
  function show(key) {
    for (const b of nav.children) {
      b.classList.toggle('active', b.dataset.page === key);
      b.setAttribute('aria-current', b.dataset.page === key ? 'page' : 'false');
    }
    const page = pages[key];
    panel.replaceChildren(el('h3', {}, icon(page.icon), page.title), page.node);
    panel.scrollTop = 0;
  }
  for (const [key, page] of Object.entries(pages)) {
    nav.append(el('button', { type: 'button', autofocus: key === initial, dataset: { page: key }, onclick: () => show(key) },
      icon(page.icon), page.title));
  }
  show(initial);
  const dialog = openDialog({ title, icon: ic, width: 900, body: el('div', { class: 'props' }, nav, panel),
    buttons: [{ label: 'İptal' }, { label: 'Kaydet', primary: true, onClick: save }], onClose });
  dialog.el.classList.add('options-dialog');
}

function profilePicture(app) {
  const lockView = app.lockView;
  const picture = el('div', { class: 'profile-photo', 'aria-hidden': 'true' });
  const choose = el('button', { class: 'btn', type: 'button', onclick: () => change('choose') }, icon('upload'), 'Resim ekle…');
  const remove = el('button', { class: 'btn', type: 'button', onclick: () => change('remove') }, 'Resmi kaldır');
  function paint() {
    picture.replaceChildren(state.avatar ? el('img', { src: 'data:image/png;base64,' + state.avatar, alt: '' }) : icon('user'));
    choose.lastChild.textContent = state.avatar ? 'Resmi değiştir…' : 'Resim ekle…';
    remove.hidden = !state.avatar;
  }
  async function change(action) {
    choose.disabled = remove.disabled = true;
    try {
      const result = await unwrap(window.desktop.photo(action));
      if (result) setAvatar(result.avatar);
    } catch (error) { toast(error.message, 'err'); }
    finally { choose.disabled = remove.disabled = false; }
  }
  function setAvatar(avatar) {
    if (app.lockView !== lockView) return;
    app.setAvatar(avatar);
    paint();
  }
  const presets = el('div', { class: 'avatar-presets', 'aria-label': 'Hazır profil resimleri' });
  fetch('/static/data/avatars.json').then((r) => r.json()).then(({ characters }) => {
    presets.replaceChildren(...characters.map((item) => el('button', { type: 'button', class: 'avatar-preset',
      title: item.name, onclick: () => change('preset:' + item.id) }, el('img', { src: item.src, alt: item.name }))));
  }).catch(() => {});
  paint();
  return el('div', {},
    el('div', { class: 'profile-identity' }, picture, el('div', {},
      el('p', { class: 'hint' }, 'PNG veya JPEG · En fazla 10 MB'),
      el('div', { class: 'list-toolbar' }, choose, remove))),
    el('p', { class: 'hint' }, 'Yerel hazır portreler'), presets, githubBackupPanel(setAvatar));
}

export function profileDialog(app) {
  const draft = { ...state.prefs };
  const preview = () => applyPersonalization(draft);
  const theme = el('div', { class: 'seg' }, ...[['dark', 'Koyu', 'moon'], ['light', 'Açık', 'sun']].map(([value, name, ic]) =>
    el('button', { type: 'button', class: 'btn', onclick: () => { draft.theme = value; paint(); preview(); },
      dataset: { theme: value } }, icon(ic), name)));
  const palettes = availablePalettes();
  const groups = el('div', { class: 'palette-groups' }, ...Object.entries(PALETTE_STYLES).flatMap(([style, name]) => {
    const rows = palettes.filter((row) => row.style === style);
    return rows.length ? [el('details', { class: 'palette-group', name: 'profile-palette-groups' },
      el('summary', {}, name), el('div', { class: 'palette-grid' }, ...rows.map((row) => el('button', {
        type: 'button', class: 'palette-option', title: row.name, dataset: { palette: row.id },
        onclick: () => { draft.ui_palette = row.id; paint(); preview(); },
      }, el('span', { class: 'palette-color', style: { background: paletteChrome(row) } }), row.name))))] : [];
  }));
  function paint() {
    for (const b of theme.children) b.classList.toggle('primary', b.dataset.theme === (draft.theme || 'dark'));
    for (const b of groups.querySelectorAll('[data-palette]')) {
      b.setAttribute('aria-pressed', String(b.dataset.palette === (draft.ui_palette || 'gradient-burgundy')));
    }
  }
  paint();
  const font = el('select', { class: 'field-input', 'aria-label': 'Arayüz yazı tipi' }, ...UI_FONTS.map((f) =>
    el('option', { value: f, selected: (draft.ui_font || 'Urbanist') === f }, f)));
  font.addEventListener('change', () => { draft.ui_font = font.value; preview(); });
  settingsWindow({
    title: 'Profil', icon: 'user', initial: 'picture',
    pages: {
      picture: { title: 'Profil resmi', icon: 'user', node: profilePicture(app) },
      appearance: { title: 'Görünüm', icon: 'palette', node: el('div', { class: 'form-grid' },
        el('label', {}, 'Tema'), theme, el('label', {}, 'Renk paleti'),
        palettes.length ? groups : el('p', { class: 'hint' }, 'Varsayılan profil paleti etkin.'),
        el('label', {}, 'Arayüz yazı tipi'), font) },
    },
    save: async () => {
      await savePrefs({ theme: draft.theme || 'dark', ui_font: font.value,
        ...(draft.ui_palette ? { ui_palette: draft.ui_palette } : {}) });
      app.applyPrefs();
      toast('Profil kaydedildi.', 'ok');
    },
    onClose: () => app.refreshPalette(),
  });
}

export function settingsDialog(app) {
  const p = state.prefs;
  const side = el('select', { class: 'field-input', 'aria-label': 'Bağlantı yöneticisi' },
    el('option', { value: 'right', selected: p.sidebar_side !== 'left' }, 'Sağda'),
    el('option', { value: 'left', selected: p.sidebar_side === 'left' }, 'Solda'));
  const checks = [
    ['sidebar_autohide', 'Paneli otomatik gizle (üzerine gelince aç)', p.sidebar_autohide === true],
    ['show_details', 'Seçili öğe ayrıntılarını göster', p.show_details !== false],
    ['show_addressbar', 'Adres çubuğunu göster', p.show_addressbar !== false],
    ['confirm_close', 'Açık oturum varken uygulamadan çıkmadan önce sor', p.confirm_close !== false],
  ].map(([name, label, checked]) => ({ name, label, input: el('input', { type: 'checkbox', checked }) }));
  const panel = el('div', { class: 'form-grid' }, el('label', {}, 'Bağlantı yöneticisi'), side,
    ...checks.flatMap(({ label, input }) => [el('span'), el('label', { class: 'check-row' }, input, label)]));
  settingsWindow({ title: 'Ayarlar', icon: 'settings', initial: 'panel',
    pages: { panel: { title: 'Pencere ve panel', icon: 'sidebar', node: panel } },
    save: async () => {
      await savePrefs({ sidebar_side: side.value, ...Object.fromEntries(checks.map(({ name, input }) => [name, input.checked])) });
      app.applyPrefs();
      toast('Ayarlar kaydedildi.', 'ok');
    },
  });
}

export function vaultSettingsDialog() {
  const password = (label) => el('input', { type: 'password', maxlength: 512, autocomplete: 'off', 'aria-label': label });
  const current = password('Mevcut kasa şifresi');
  const next = password('Yeni şifre (en az 12 karakter)');
  const repeat = password('Yeni şifre (tekrar)');
  const timeout = el('input', { type: 'number', min: 0, max: 1440, step: 1, required: true, value: state.prefs.vault_timeout ?? 15,
    'aria-label': 'Kasa zaman aşımı (dk)' });
  const systemLock = el('input', { type: 'checkbox', checked: state.prefs.vault_lock_on_system !== false });
  const change = el('button', { class: 'btn', type: 'button', onclick: async () => {
    if (next.value !== repeat.value) { toast('Kasa şifreleri eşleşmiyor.', 'warn'); return; }
    const values = { current: current.value, password: next.value };
    current.value = next.value = repeat.value = '';
    change.disabled = true;
    try { await post('/api/vault/change-password', values); toast('Kasa şifresi değiştirildi.', 'ok'); }
    catch (error) { toast(error.message, 'err'); }
    finally { change.disabled = false; }
  } }, icon('key'), 'Şifreyi değiştir');
  openDialog({ title: 'Güvenlik ve kasa', icon: 'shield', width: 610,
    body: el('div', { class: 'form-grid' },
      el('label', {}, 'Kasa zaman aşımı (dk)'), timeout,
      el('span'), el('div', { class: 'hint' }, 'Hareketsizlikten sonra kasa kilitlenir (0 = süresiz).'),
      el('label', { class: 'check-row full' }, systemLock, 'Windows kilitlendiğinde veya uykuya geçtiğinde kasayı hemen kilitle'),
      el('div', { class: 'full section-title' }, 'Kasa şifresi'),
      ...[current, next, repeat].flatMap((input) => [el('label', {}, input.getAttribute('aria-label')), input]),
      el('span'), el('div', {}, change)),
    buttons: [{ label: 'İptal' }, { label: 'Kaydet', primary: true, onClick: async () => {
      if (!timeout.reportValidity()) return false;
      const saved = await put('/api/profile/preferences', { prefs: {
        vault_timeout: timeout.valueAsNumber, vault_lock_on_system: systemLock.checked,
      } });
      state.prefs.vault_timeout = saved.vault_timeout;
      state.prefs.vault_lock_on_system = saved.vault_lock_on_system;
      emit('vault-status-check');
      toast('Kasa ayarları kaydedildi.', 'ok');
    } }],
  });
}

