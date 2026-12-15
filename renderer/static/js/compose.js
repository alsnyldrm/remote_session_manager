import { tx } from './language.js';
import { confirmDialog, el, icon, openDialog, showDropdown, toast } from './ui.js';

const modes = {
  current: tx('Geçerli sekme'),
  group: tx('Geçerli sekme grubu'),
  all: tx('Tüm bağlı sekmeler'),
  visible: tx('Görünen sekmeler'),
  selected: tx('Seçili sekmeler'),
};

export function installCompose(app) {
  const box = document.getElementById('composebar');
  const label = el('span', { id: 'composeTargetLabel' }, modes.current);
  const target = el('button', { id: 'composeTarget', type: 'button', class: 'compose-target', title: tx('Gönderim hedefi'), 'aria-haspopup': 'menu' },
    icon('broadcast'), label, icon('chev-d', 'sm'));
  const broadcast = el('span', { class: 'compose-broadcast', role: 'status', hidden: true }, tx('Tüm terminallere tuş girişi'));
  const input = el('textarea', { id: 'composeInput', rows: 1, maxlength: 65534, spellcheck: false,
    placeholder: tx('Komut yazın · Enter gönderir, Shift+Enter yeni satır'), 'aria-label': tx('Gönderilecek komut') });
  const delay = el('input', { type: 'number', value: 0, min: 0, max: 10000, step: 50 });
  const enter = el('input', { type: 'checkbox', checked: true });
  const clear = el('input', { type: 'checkbox', checked: true });
  const settings = el('div', { class: 'compose-pane-opts', hidden: true },
    el('label', {}, tx('Satır gecikmesi (ms)'), delay),
    el('label', { class: 'check-row' }, enter, tx('Son satıra Enter ekle')),
    el('label', { class: 'check-row' }, clear, tx('Gönderince temizle')));
  let pinned = false;
  let sending = false;

  function mode(value) {
    app.composeMode = value;
    label.textContent = value === 'selected' ? tx('Seçili sekmeler (')+app.composeChosen.size+')' : modes[value];
    target.classList.toggle('multi', value !== 'current');
  }
  function pickTabs() {
    const chosen = new Set(app.composeChosen);
    const options = app.shellTabs().filter(t => t.status === 'connected').map(t => {
      const check = el('input', { type: 'checkbox', checked: chosen.has(t.id) });
      check.addEventListener('change', () => check.checked ? chosen.add(t.id) : chosen.delete(t.id));
      return el('label', { class: 'check-row' }, check, t.title);
    });
    if (!options.length) return toast(tx('Bağlı terminal bulunamadı.'), 'warn');
    openDialog({ title: tx('Gönderim hedefi'), icon: 'broadcast', body: el('div', { class: 'compose-tab-list' }, options),
      buttons: [{ label: tx('İptal') }, { label: tx('Tamam'), primary: true, onClick: () => {
        app.composeChosen = chosen;
        mode('selected');
      } }] });
  }

  app.toggleBroadcast = async () => {
    if (!app.broadcast && !await confirmDialog(tx('Tuş girişleri tüm bağlı SSH terminallerine gönderilsin mi?'), { okLabel: tx('Etkinleştir') })) return;
    if (app.lockMode) return;
    app.broadcast = !app.broadcast;
    broadcast.hidden = !app.broadcast;
  };
  target.addEventListener('click', () => showDropdown(target, [
    ...Object.entries(modes).map(([value, title]) => ({ label: title, checked: app.composeMode === value,
      action: value === 'selected' ? pickTabs : () => mode(value) })),
    '-', { label: tx('Tuş girişini tüm terminallere gönder'), checked: app.broadcast, action: app.toggleBroadcast },
  ]));
  function resize() {
    input.style.height = '26px';
    if (pinned || document.activeElement === input) input.style.height = Math.min(120, input.scrollHeight)+'px';
    app.refitAll();
  }
  input.addEventListener('focus', resize);
  input.addEventListener('blur', resize);
  input.addEventListener('input', resize);
  const send = async () => {
    if (sending || app.lockMode || box.hidden) return;
    const value = input.value;
    if (!value) return toast(tx('Gönderilecek komutu yazın.'), 'warn');
    const targets = app.getTargets(app.composeMode);
    if (!targets.length) return toast(tx('Gönderilecek bağlı terminal yok.'), 'warn');
    sending = true;
    try {
      if (targets.length > 1 && !await confirmDialog(targets.length+tx(' terminale gönderilsin mi?'), { okLabel: tx('Gönder') })) return;
      await app.sendLines(targets, value, { delay: Math.max(0, Math.min(10000, Number(delay.value)||0)), append: enter.checked });
      if (clear.checked && input.value === value) input.value = '';
      if (!pinned && !app.lockMode && !box.hidden) app.active?.focus();
      resize();
    } finally { sending = false; }
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  });
  const button = (name, glyph, onclick) => el('button', { class: 'tb-btn sm', type: 'button', title: name, 'aria-label': name, onclick }, icon(glyph));
  const options = button(tx('Gönderim seçenekleri'), 'settings', () => options.setAttribute('aria-expanded', String(!(settings.hidden = !settings.hidden))));
  const pin = button(tx('Komut alanını sabitle'), 'pin', () => {
    pinned = !pinned;
    pin.setAttribute('aria-pressed', String(pinned));
    resize();
  });
  pin.setAttribute('aria-pressed', 'false');
  options.setAttribute('aria-expanded', 'false');
  function closeOptions() { settings.hidden = true; options.setAttribute('aria-expanded', 'false'); }
  const row = el('div', { class: 'compose-input-wrap' }, input, button(tx('Gönder'), 'send', send));
  const collapse = button(tx('Komut alanını küçült veya genişlet'), 'chev-d', () => {
    row.hidden = !row.hidden;
    collapse.setAttribute('aria-expanded', String(!row.hidden));
    closeOptions();
    resize();
  });
  collapse.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', event => {
    if (!settings.hidden && !settings.contains(event.target) && !options.contains(event.target)) closeOptions();
  });
  app.resetCompose = () => {
    app.composeChosen.clear();
    mode('current');
    input.value = '';
    broadcast.hidden = true;
    closeOptions();
    resize();
  };
  app.focusCompose = async () => {
    if (app.active && !app.active.term) return toast(tx('Bir SSH sekmesi açın.'), 'warn');
    if (box.hidden) await app.toggleBar('show_compose');
    row.hidden = false;
    collapse.setAttribute('aria-expanded', 'true');
    input.focus();
  };
  box.replaceChildren(el('div', { class: 'compose-head' }, el('span', { class: 'compose-caption' }, tx('Komut alanı')),
    target, broadcast, el('span', { class: 'compose-spacer' }),
    button(tx('Dosyayı satır satır gönder'), 'upload', () => app.sendFileDialog()), options, pin, collapse), row, settings);
}
