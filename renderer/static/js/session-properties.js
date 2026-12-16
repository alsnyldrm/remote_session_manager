import { tx } from './language.js';
// SSH oturumu ve klasör özellikleri.
import { state, get, post, put } from './api.js';
import { el, icon, openDialog, formDialog, confirmDialog, toast, fmtDate, pickFile } from './ui.js';
import { DEFAULT_SCHEMES, FONTS, schemeTheme } from './schemes.js';
import { credentialManager, credentialsFor } from './credentials.js';
import { sshKeySelect } from './ssh-keys.js';
import { folderOptions } from './connection-dialog.js';

const AUTH = { password: tx('Parola'), publickey: tx('SSH anahtarı'), keyboard: tx('Klavye etkileşimli'), ask: tx('Bağlanırken parola sor') };
const HOST_KEY_POLICIES = [
  ['reject', tx('Anahtar uyarısı ver, bağlantıyı reddet')],
  ['ask', tx('Anahtar uyarısı ver, kullanıcıya sor')],
  ['accept', tx('Anahtar uyarısı verme, bağlan')],
];
let seq = 0;
const choose = (choices, value) => el('select', {}, ...choices.map(([v, text]) => el('option', { value: v, selected: String(v) === String(value ?? '') }, text)));
const number = (value, min, max, step = 1) => el('input', { type: 'number', value, min, max, step });
const check = (value) => el('input', { type: 'checkbox', checked: !!value });
const inheritance = (v) => choose([['inherit', tx('Genel ayarı kullan')], ['on', tx('Açık', 'On')], ['off', tx('Kapalı')]], v);
const button = (label, action, ic = null) => el('button', { class: 'btn sm', type: 'button', onclick: action }, ...(ic ? [icon(ic)] : []), label);
const hint = (text) => el('p', { class: 'hint full' }, text);


function listEditor(title, initial, columns, editItem, { reorder = true, sideActions = false } = {}) {
  let data = initial.map((r) => ({ ...r }));
  let selected = -1;
  const tbody = el('tbody');
  const controls = el('div', { class: sideActions ? 'login-rule-actions' : 'list-toolbar' });
  const table = el('div', { class: 'table-wrap' },
    el('table', { class: 'grid', 'aria-label': title }, el('thead', {}, el('tr', {}, ...columns.map(([label]) => el('th', {}, label)))), tbody));
  const wrap = el('section', { class: sideActions ? 'property-list login-rule-list' : 'property-list' },
    ...(sideActions ? [table, controls] : [el('h4', {}, title), controls, table]));
  const disabled = () => wrap.closest('fieldset')?.disabled;
  const syncSelection = () => {
    [...tbody.rows].forEach((tr, i) => tr.classList.toggle('selected', i === selected));
    controls.querySelectorAll('[data-selection]').forEach((b) => {
      const offset = Number(b.dataset.selection);
      b.disabled = selected < 0 || selected + offset < 0 || selected + offset >= data.length;
    });
  };
  const draw = (changed = false) => {
    tbody.replaceChildren(...data.map((r, i) => {
      const tr = el('tr', { tabindex: 0 }, ...columns.map(([, value]) => el('td', {}, value(r))));
      tr.addEventListener('click', () => { if (!disabled()) { selected = i; syncSelection(); } });
      tr.addEventListener('dblclick', () => modify().catch((e) => toast(e.message, 'err')));
      tr.addEventListener('keydown', (event) => {
        if (disabled() || event.target !== tr || !['Enter',' '].includes(event.key)) return;
        event.preventDefault();
        selected = i;
        syncSelection();
        if (event.key === 'Enter') void modify().catch((e) => toast(e.message, 'err'));
      });
      return tr;
    }));
    if (!data.length && !sideActions) tbody.append(el('tr', {}, el('td', { colspan: columns.length }, tx('Kural eklenmemiş.'))));
    syncSelection();
    if (changed) wrap.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const add = async () => { const item = await editItem(null); if (item) { data.push(item); selected = data.length - 1; draw(true); } };
  const modify = async () => {
    if (selected < 0 || disabled()) return;
    const item = await editItem(data[selected]);
    if (item) { data[selected] = item; draw(true); }
  };
  const move = (offset) => {
    const to = selected + offset;
    if (to < 0 || to >= data.length) return;
    [data[selected], data[to]] = [data[to], data[selected]];
    selected = to;
    draw(true);
  };
  controls.append(button(sideActions ? tx('Ekle…') : tx('Ekle'), () => add().catch((e) => toast(e.message, 'err')), 'plus'));
  const remove = () => { data.splice(selected, 1); selected = Math.min(selected, data.length - 1); draw(true); };
  for (const [label, fn, offset] of [[sideActions ? tx('Düzenle…') : tx('Düzenle'), modify, 0], [tx('Sil'), remove, 0],
    ...(reorder ? [[sideActions ? tx('Yukarı taşı') : tx('Yukarı'), () => move(-1), -1], [sideActions ? tx('Aşağı taşı') : tx('Aşağı'), () => move(1), 1]] : [])]) {
    const b = button(label, async () => { try { if (selected >= 0) await fn(); } catch (e) { toast(e.message, 'err'); } });
    b.dataset.selection = String(offset); controls.append(b);
  }
  draw(); return { node: wrap, value: () => data };
}

const LOGIN_RULE_MASK = '******';

function editLoginRule(rule) {
  const savedHidden = rule?.hidden === true && Boolean(rule.has_send || rule.send);
  const expect = el('input', { value: rule?.expect || '', maxlength: 4096, 'aria-label': tx('Beklenecek metin'), autofocus: true });
  const send = el('textarea', { rows: 5, maxlength: 16384, spellcheck: 'false', 'aria-label': tx('Gönderilecek metin'),
    placeholder: savedHidden ? LOGIN_RULE_MASK : '' });
  send.value = savedHidden ? '' : rule?.send || '';
  const hidden = check(rule?.hidden ?? false);
  const mask = () => send.classList.toggle('masked-login-text', hidden.checked);
  hidden.addEventListener('change', mask);
  mask();
  return new Promise((resolve) => {
    openDialog({
      title: rule ? tx('Giriş kuralını düzenle') : tx('Giriş kuralı ekle'), icon: 'terminal', width: 550,
      body: el('div', { class: 'form-grid' },
        el('label', {}, tx('Beklenecek metin')), expect,
        el('label', {}, tx('Gönderilecek metin')), send,
        el('span'), el('label', { class: 'check-row' }, hidden, tx('Metni gizle')),
        savedHidden ? hint(tx('Kayıtlı metin maskeli kalır. Bu seçim yalnızca yeni girilen metne uygulanır.')) : null),
      buttons: [{ label: tx('İptal') }, { label: tx('Kaydet'), primary: true, onClick: () => {
        const keepProtected = savedHidden && send.value === '';
        resolve({
          id: rule?.id || crypto.randomUUID(), expect: expect.value, send: keepProtected ? rule.send : send.value,
          hidden: keepProtected || hidden.checked, has_send: keepProtected || !!send.value, enter: rule?.enter ?? true, timeout: rule?.timeout ?? 30,
        });
      } }],
      onClose: () => { send.value = ''; resolve(null); },
    });
  });
}

export async function openSessionProperties(app, session, { folderId = null, preset = null, bulkIds = null, bulkScope = null, folderName = '', initialPage = 'connection', profile = null, openSerial } = {}) {
  const config = await get('/api/session-options');
  const bulk = !!bulkIds;
  if (bulk && !profile && !bulkIds.length) { toast(tx('Bu klasörde düzenlenecek oturum yok.'), 'info'); return; }
  const picked = new Set(bulkIds || []);
  const defaults = !session && !bulk && state.tree.folders.find(row => row.id === folderId)?.settings?.ssh;
  const pickedSessions = profile ? [{ port: 22, ...profile.patch, credential_id: profile.patch.options.auth_profile_id }] : (state.tree.sessions || []).filter((row) => picked.has(row.id));
  const common = (value, fallback) => {
    if (!pickedSessions.length) return fallback;
    const first = value(pickedSessions[0]);
    if (first !== null && typeof first === 'object') {
      const serialized = JSON.stringify(first);
      return pickedSessions.every((row) => JSON.stringify(value(row)) === serialized) ? first : fallback;
    }
    return pickedSessions.every((row) => value(row) === first) ? first : fallback;
  };
  const s = session || { name: preset?.name || '', host: preset?.host || '', port: preset?.port || 22, folder_id: folderId,
    username: preset?.username || '', auth_method: 'password', options: { auth_profile_id: preset?.credential_id || '' }, description: '', login_script: '' };
  if (defaults) {
    s.port = preset?.port ?? defaults.port ?? s.port;
    s.jump_session_id = defaults.jump_session_id;
    s.options = { ...defaults.options, auth_profile_id: preset?.credential_id ?? defaults.options.auth_profile_id ?? '' };
  }
  const o = { ...config.defaults, ...(!session ? { log_template: state.prefs.log_template, log_directory: state.prefs.log_directory, log_destination: state.prefs.log_destination } : {}), ...s.options };
  if (bulk) {
    for (const [key, fallback] of Object.entries(o)) {
      o[key] = common((row) => row.options?.[key] ?? fallback, fallback);
    }
  }
  const f = {};
  const bulkApplied = new Set([...Object.keys(profile?.patch ?? {}), ...Object.keys(profile?.patch.options ?? {})]);
  const pages = {};
  const options = {};
  const prefix = `session-props-${++seq}-`;
  const field = (page, key, label, node, option = false) => {
    f[key] = node; node.id = prefix + key;
    if (node.tagName === 'TEXTAREA') node.value = node.getAttribute('value') || '';
    if (bulk) node.addEventListener(node.tagName === 'SELECT' ? 'change' : 'input', () => { bulkApplied.add(key); syncBulk(); });
    if (option) options[key] = node;
    page.append(el('label', { for: node.id }, label), node); return node;
  };
  const page = (key, title, ic, parent = null) => { const node = el('div', { class: 'form-grid' }); pages[key] = { title, ic, parent, node }; return node; };
  const option = (p, k, label, node) => field(p, k, label, node, true);
  const toggleRow = (p, key, label, checked) => {
    const input = option(p, key, label, check(checked));
    const row = input.previousElementSibling;
    row.classList.add('check-row', 'full');
    row.prepend(input);
    return input;
  };
  let p = page('connection', tx('Bağlantı'), 'server');
  if (!bulk) {
    field(p, 'name', tx('Oturum adı'), el('input', { value: s.name }));
    field(p, 'host', tx('Ana makine'), el('input', { value: s.host, class: 'mono' }));
  } else if (profile) p.append(hint(tx('Yalnızca işaretlediğiniz alanlar kaydedilir.')));
  else p.append(hint(`${tx("Kapsam: ")}${folderName || tx('Seçili Oturumlar')}. ${bulkIds.length}${tx(" mevcut oturum; en alt seviyeye kadar tüm alt klasörler dahildir. Yalnız değiştirdiğiniz alanlar uygulanır. Alanı değiştirmek veya yanındaki uygulama kutusunu işaretlemek o alanı toplu güncellemeye dahil eder. Ana makine ve oturum adları korunur.")}`));
  field(p, 'port', tx('SSH2 portu'), number(bulk ? common((row) => row.port, 22) : s.port, 1, 65535));
  const folder = bulk ? common((row) => row.folder_id || '', '') : s.folder_id;
  if (!profile) field(p, 'folder_id', bulk ? tx('Klasöre taşı') : tx('Klasör'),
    choose(folderOptions().map(({ value, label }) => [value, label]), folder));
  if (!bulk) {
    field(p, 'description', tx('Açıklama'), el('textarea', { rows: 3, value: s.description || '' }));
    field(p, 'favorite', tx('Sık kullanılan'), check(s.favorite));
    field(p, 'color', tx('Sekme renk etiketi'), choose([['', tx('Varsayılan')], ['#ad3042', tx('Bordo')], ['#e0a15c', tx('Altın')], ['#5fbf8e', tx('Yeşil')], ['#62c7d7', tx('Turkuaz')], ['#7aa7ff', tx('Mavi')], ['#b27bea', tx('Mor')]], s.color || ''));
  }
  option(p, 'icon', tx('Oturum simgesi'), choose(['terminal','server','key','shield','bolt','link','star','home','sftp','grid','folder'].map((k, i) => [k, ['Terminal',tx('Sunucu'),tx('Anahtar'),tx('Güvenlik'),tx('Şimşek'),tx('Bağlantı'),tx('Yıldız'),tx('Ev'),tx('Dosya aktarımı'),tx('Izgara'),tx('Klasör')][i]]), o.icon));
  option(p, 'auto_reconnect', tx('Otomatik yeniden bağlan'), check(o.auto_reconnect));
  option(p, 'reconnect_interval', tx('Yeniden deneme aralığı (sn)'), number(o.reconnect_interval, 1, 3600));
  option(p, 'reconnect_limit', tx('Yeniden deneme süresi (dk)'), number(o.reconnect_limit, 0, 1440));
  p.append(hint(tx('0 dakika = sınırsız yeniden deneme. Kullanıcının kestiği bağlantı otomatik açılmaz.')));

  p = page('auth', tx('Kimlik Doğrulama'), 'key', 'connection');
  const profileChoices = () => [['', tx('Profil seçin')], ...credentialsFor('ssh').map((x) => [x.id, x.name])];
  const profileId = bulk ? common((row) => row.credential_id || '', '') : s.credential_id || o.auth_profile_id;
  const useProfile = check(profileId);
  const ownIdentity = el('fieldset', { class: 'form-grid full session-local-identity', id: prefix + 'local-identity' });
  useProfile.setAttribute('aria-controls', ownIdentity.id);
  p.append(el('label', { class: 'check-row full' }, useProfile, tx('Ortak kimlik profili kullan')));
  const profileSelect = choose(profileChoices(), profileId);
  profileSelect.read = () => useProfile.checked ? profileSelect.value : '';
  option(p, 'auth_profile_id', tx('Ortak kimlik profili'), profileSelect);
  const manageProfiles = button(tx('Yönet…'), () => credentialManager(app, {
    initial: 'ssh', onChange: () => {
      const profile = profileSelect.value;
      profileSelect.replaceChildren(...choose(profileChoices(), profile).children);
    },
  }), 'key');
  manageProfiles.setAttribute('aria-label', tx('Kimlik bilgilerini yönet'));
  const profileRow = el('div', { class: 'session-profile-picker' });
  profileSelect.replaceWith(profileRow);
  profileRow.append(profileSelect, manageProfiles);

  option(ownIdentity, 'ask_auth_profile', tx('Başlangıçta profil iste'), check(bulk ? common((row) => !!row.options?.ask_auth_profile, false) : o.ask_auth_profile));
  if (!profile) {
    field(ownIdentity, 'auth_method', tx('Yöntem'), choose(Object.entries(AUTH), bulk ? common((row) => row.auth_method, 'password') : s.auth_method));
    field(ownIdentity, 'username', tx('Kullanıcı adı'), el('input', { value: (bulk ? common((row) => row.username, '') : s.username) || '', autocomplete: 'off' }));
    field(ownIdentity, 'password', tx('Yeni parola'), el('input', { type: 'password', autocomplete: 'new-password', placeholder: s.has_password ? tx('Boş = kasadaki parolayı koru') : tx('İsteğe bağlı') }));
    field(ownIdentity, 'clear_password', tx('Kayıtlı parolayı sil'), check(false));
    field(ownIdentity, 'key_id', tx('SSH kullanıcı anahtarı'), sshKeySelect(app, bulk ? common((row) => row.key_id, null) : s.key_id));
  } else {
    p.append(hint(tx('Kimlik bilgileri için ortak profil seçin. Parolalar şablona kopyalanmaz.')));
  }
  p.append(ownIdentity);

  const syncAuth = () => {
    ownIdentity.hidden = ownIdentity.disabled = useProfile.checked;
    profileSelect.disabled = manageProfiles.disabled = !useProfile.checked;
    if (!profile) f.key_id.disabled = f.auth_method.value !== 'publickey';
  };
  useProfile.addEventListener('change', () => {
    syncAuth();
    if (bulk) { bulkApplied.add('auth_profile_id'); syncBulk(); }
  });
  f.auth_method?.addEventListener('change', syncAuth);
  syncAuth();

  p = page('login', tx('Giriş Komut Dosyası'), 'terminal', 'connection');
  const automationToggle = (key, label, active) => {
    const enabled = (row) => row.options?.[key] ?? active(row);
    const value = bulk ? common(enabled, null) : session && enabled(s);
    const input = toggleRow(p, key, label, value);
    input.indeterminate = bulk && value === null;
    return input;
  };
  const rulesEnabled = automationToggle('login_rules_enabled', tx('Bekle ve gönder kurallarını çalıştır'), (row) => !!row.login_rules?.length);
  const savedRules = bulk ? common((row) => row.login_rules || [], null) : s.login_rules;
  const rules = listEditor(tx('Bekle ve gönder'), (savedRules || []).map((r) => ({ ...r, send: r.hidden && r.has_send ? null : r.send })),
    [[tx('Bekle'), (r) => r.expect || ''], [tx('Gönder'), (r) => r.hidden && (r.has_send || r.send) ? LOGIN_RULE_MASK : r.send]],
    editLoginRule, { sideActions: true });
  const ruleFields = el('fieldset', { class: 'full login-script-section', 'aria-label': tx('Bekle ve gönder kuralları') }, rules.node);
  if (bulk && savedRules === null) p.append(hint(tx('Seçili oturumların kural listeleri farklı. Bir liste uygularsanız mevcut listelerin yerini alır.')));
  p.append(ruleFields);
  const scriptEnabled = automationToggle('login_script_enabled', tx('Oturum başladığında komut dosyasını çalıştır'), (row) => !!row.login_script);
  const savedScript = bulk ? common((row) => row.login_script || '', null) : s.login_script;
  const savedFilename = bulk ? common((row) => row.login_script_name || '', '') : s.login_script_name;
  const scriptForm = el('div', { class: 'form-grid' });
  const filename = field(scriptForm, 'login_script_name', tx('Komut dosyası'),
    el('input', { readonly: true, value: savedScript ? savedFilename || '' : '',
      placeholder: savedScript === null ? tx('Oturumlara göre farklı') : savedScript ? tx('Kayıtlı komut dosyası') : tx('Dosya seçilmedi') }));
  let chosenScript;
  const loadFile = button(tx('Dosya seç…'), async () => {
    try {
      const file = await pickFile('.sh,.bash,.zsh,.ksh,.txt');
      if (!file) return;
      if (file.size > 1024000 || file.name.length > 255) throw new Error(tx('Komut dosyası boyut sınırını aşıyor.'));
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (content.includes('\0') || content.length > 256000) throw new Error(tx('Komut dosyası en fazla 256.000 karakterlik UTF-8 metin olmalı.'));
      filename.value = file.name;
      chosenScript = { login_script: content, login_script_name: file.name };
      filename.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (error) {
      toast(error instanceof TypeError ? tx('Komut dosyası UTF-8 metin olmalı.') : error.message, 'warn');
    }
  }, 'folder-open');
  const fileRow = el('div', { class: 'login-script-file' });
  filename.replaceWith(fileRow);
  fileRow.append(filename, loadFile);
  field(scriptForm, 'login_script_parameters', tx('Parametre'),
    el('input', { value: (bulk ? common((row) => row.login_script_parameters || '', '') : s.login_script_parameters) || '', maxlength: 4096,
      title: tx('Bu değer komut dosyasındaki {{parametre}} yer tutucusuna yazılır.') }));
  const scriptFields = el('fieldset', { class: 'full login-script-section', 'aria-label': tx('Başlangıç komut dosyası') }, scriptForm);
  p.append(scriptFields);
  const syncLogin = () => {
    ruleFields.disabled = !rulesEnabled.checked;
    scriptFields.disabled = !scriptEnabled.checked;
  };
  rulesEnabled.addEventListener('change', syncLogin);
  scriptEnabled.addEventListener('change', syncLogin);
  syncLogin();
  rules.node.addEventListener('change', (e) => { if (bulk && e.target === rules.node) { bulkApplied.add('login_rules'); syncBulk(); } });

  if (profile) delete pages.login;
  p = page('ssh', tx('SSH Güvenliği'), 'shield');
  for (const [key, label] of [['encryption_algs',tx('Şifreleme')], ['mac_algs','MAC'], ['kex_algs',tx('Anahtar değişimi')]]) {
    const entry = el('div', { class: 'algorithm-entry' });
    const selected = [...o[key]];
    const summary = el('span', { class: 'hint' });
    const update = () => { summary.textContent = selected.length ? selected.join(' → ') : tx('Güvenli varsayılan algoritmalar'); };
    const edit = () => {
      const available = [...selected, ...config.algorithms[key].filter((v) => !selected.includes(v))];
      const list = listEditor(label, available.map((name) => ({ name, enabled: selected.includes(name) })),
        [[tx('Algoritma'), (r) => r.name], [tx('Kullan'), (r) => {
          const box = check(r.enabled); box.setAttribute('aria-label', `${r.name}${tx(" kullan")}`);
          box.addEventListener('click', (e) => e.stopPropagation());
          box.addEventListener('change', () => { r.enabled = box.checked; }); return box;
        }]], async () => null);
      // Yalnız sunucunun izin verdiği sabit algoritmalar işaretlenir ve sıralanır.
      const toolbar = list.node.querySelector('.list-toolbar');
      toolbar.children[1].remove(); toolbar.children[0].remove();
      openDialog({ title: `${label}${tx(" — Tercih Sırası")}`, width: 680, body: el('div', {}, hint(tx('Üstteki algoritmalar önce denenir. Hiç seçim yapılmazsa güvenli varsayılan liste kullanılır.')), list.node), buttons: [{ label: tx('İptal') }, { label: tx('Uygula'), primary: true, onClick: () => { selected.splice(0, selected.length, ...list.value().filter((r) => r.enabled).map((r) => r.name)); update(); if (bulk) { bulkApplied.add(key); syncBulk(); } } }] });
    };
    entry.append(summary, button(tx('Düzenle…'), edit)); update(); p.append(el('label', {}, label), entry);
    options[key] = { read: () => [...selected], bulkLabel: label };
  }
  const policy = bulk ? common((row) => row.options?.host_key_policy ?? config.defaults.host_key_policy, '') : o.host_key_policy;
  const policySelect = choose(HOST_KEY_POLICIES, policy);
  if (!policy) {
    policySelect.prepend(el('option', { value: '', disabled: true, selected: true }, tx('Oturumlara göre farklı')));
  }
  option(p, 'host_key_policy', tx('Bilinmeyen veya değişen SSH sunucu anahtarı'), policySelect);
  p.append(hint(tx('Onaylanmış parmak izleri otomatik kabul edilir. Uyarısız bağlanma seçeneğinde yeni parmak izi kaydedilmez.')));
  option(p, 'compression', tx('SSH sıkıştırması'), check(o.compression));

  p = page('jump', tx('Atlama Sunucusu / Proxy'), 'link', 'ssh');
  field(p, 'jump_session_id', tx('SSH atlama sunucusu'), choose([['', tx('— Doğrudan bağlan —')], ...state.tree.sessions.filter((x) => x.id !== s.id).map((x) => [x.id, `${x.name} (${x.host})`])], (bulk ? common((row) => row.jump_session_id, '') : s.jump_session_id) || ''));
  p.append(hint(tx('SSH üzerinden proxy (ssh -J). Hedef ve atlama sunucusunun host anahtarı ayrı ayrı doğrulanır.')));
  p = page('tunnels', tx('TCP/IP Tünelleri'), 'link', 'ssh');
  const forwards = listEditor(tx('Port yönlendirmeleri'), o.forwards, [[tx('Tür'), (r) => r.direction === 'local' ? tx('Yerel (konteyner)') : tx('Uzak')], [tx('Dinleme portu'), (r) => r.listen_port || tx('Otomatik')], [tx('Hedef'), (r) => `${r.host}:${r.port}`]], async (r) => {
    const v = await formDialog({ title: tx('TCP/IP Tüneli'), intro: tx('Yerel uç Web Shell konteynerindedir; tarayıcı bilgisayarında değildir. Dinleme adresi daima 127.0.0.1. 0 = otomatik boş port.'), fields: [
      { name: 'direction', label: tx('Tür'), type: 'select', value: r?.direction || 'local', options: [{ value: 'local', label: tx('Yerel → uzak hedef') }, { value: 'remote', label: tx('Uzak → Web Shell ağından hedef') }] },
      { name: 'listen_port', label: tx('Dinleme portu'), type: 'number', value: r?.listen_port || 0 }, { name: 'host', label: tx('Hedef ana makine'), value: r?.host || '127.0.0.1' },
      { name: 'port', label: tx('Hedef port'), type: 'number', value: r?.port || 8080 }, { name: 'description', label: tx('Açıklama'), value: r?.description || '' },
    ] }); return v ? { ...v, listen_port: Number(v.listen_port), port: Number(v.port) } : null;
  }, { reorder: false });
  p.append(el('div', { class: 'full' }, forwards.node), hint(tx('Tüneller bağlantıyla açılır ve bağlantı kapanınca kapatılır. Atanan port terminalde gösterilir. Konteyner portları internete veya host ağına açılmaz.')));
  options.forwards = { read: forwards.value, bulkLabel: tx('Tünel kurallarını değiştir') };
  forwards.node.addEventListener('change', () => { if (bulk) { bulkApplied.add('forwards'); syncBulk(); } });
  p = page('sftp', 'SFTP', 'sftp', 'ssh');
  option(p, 'sftp_directory', tx('Uzak başlangıç klasörü'), el('input', { value: o.sftp_directory, placeholder: '/home/kullanici' }));
  p.append(hint(tx('SFTP açık SSH bağlantısını kullanır. Dosya ve klasörler bu konuma yüklenir.')));
  p = page('keepalive', tx('Bağlantıyı Canlı Tut'), 'connect', 'ssh');
  option(p, 'keepalive', tx('Keepalive aralığı (sn)'), number(o.keepalive, 0, 3600));
  option(p, 'keepalive_count', tx('Yanıtsız istek sınırı'), number(o.keepalive_count, 1, 20));
  option(p, 'connect_timeout', tx('Bağlantı zaman aşımı (sn)'), number(o.connect_timeout, 3, 120));
  p.append(hint(tx('0 saniye = keepalive kapalı.')));

  p = page('terminal', 'Terminal', 'terminal');
  option(p, 'term_type', tx('Terminal türü'), choose(['xterm-256color','xterm','vt100','vt220','linux','screen-256color'].map((x) => [x,x]), o.term_type));
  option(p, 'encoding', tx('Karakter kodlaması'), choose(['utf-8','iso-8859-9','windows-1254','iso-8859-1','windows-1252','koi8-r'].map((x) => [x,x.toUpperCase()]), o.encoding));
  option(p, 'scrollback', tx('Geçmiş satır sayısı'), number(o.scrollback, 0, 100000));
  p.append(hint(tx('0 = genel geçmiş satır ayarı. ANSI/VT kipleri xterm tarafından uzak uygulamanın kaçış dizileriyle yönetilir.')));
  p = page('keyboard', tx('Klavye'), 'terminal', 'terminal');
  const keyChoices = [['vt220', 'VT220 (ESC [ 3 ~)'], ['del', 'DEL (ASCII 127)'], ['bs', 'Backspace (Ctrl+H)']];
  option(p, 'backspace', tx('Backspace dizisi'), choose(keyChoices, o.backspace));
  option(p, 'delete_key', tx('Delete dizisi'), choose(keyChoices, o.delete_key));
  option(p, 'enter_key', tx('Enter dizisi'), choose([['cr','CR'], ['lf','LF'], ['crlf','CR+LF']], o.enter_key));
  option(p, 'alt_as_meta', tx('Alt tuşunu Meta olarak gönder'), check(o.alt_as_meta));
  p = page('terminal-advanced', tx('Kaydırma'), 'settings', 'terminal');
  option(p, 'scroll_on_output', tx('Yeni çıktıda alta kaydır'), inheritance(o.scroll_on_output));
  option(p, 'scroll_on_input', tx('Tuş girişinde alta kaydır'), inheritance(o.scroll_on_input));

  p = page('appearance', tx('Görünüm'), 'palette');
  const palettes = state.terminalPalettes ?? DEFAULT_SCHEMES;
  option(p, 'color_scheme', tx('Terminal renk paleti'), choose([['', tx('Genel terminal paleti')],
    ...palettes.map(({ id, name }) => [id, name])], o.color_scheme));
  option(p, 'font_family', tx('Yazı tipi'), choose([['',tx('Genel ayarı kullan')], ...FONTS.map((v) => [v,v])], o.font_family));
  option(p, 'font_size', tx('Yazı boyutu (0 = genel)'), number(o.font_size, 0, 40));
  option(p, 'font_style', tx('Yazı stili'), choose([['normal',tx('Düz')], ['bold',tx('Kalın')], ['underline',tx('Altı çizili')], ['bold-underline',tx('Kalın ve altı çizili')]], o.font_style || 'normal'));
  p.append(hint(tx('Yazı stili açık terminallere de uygulanır. Toplu düzenlemede yalnız seçtiğiniz alanlar değiştirilir.')));
  option(p, 'cursor_style', tx('İmleç görünümü'), choose([['',tx('Genel ayarı kullan')], ['block',tx('Blok')], ['bar',tx('Dikey çizgi')], ['underline',tx('Alt çizgi')]], o.cursor_style));
  option(p, 'cursor_blink', tx('İmleç yanıp sönmesi'), inheritance(o.cursor_blink));
  for (const [key,label] of [['foreground',tx('Metin rengi')], ['background',tx('Arka plan rengi')], ['cursor_color',tx('İmleç rengi')]]) {
    const row = el('div', { class: 'inline' });
    const use = check(!!o[key]); const color = el('input', { type: 'color', value: o[key] || (key === 'background' ? '#10070c' : '#eeeeee'), 'aria-label': label });
    color.disabled = !use.checked; use.addEventListener('change', () => { color.disabled = !use.checked; preview(); });
    row.append(el('label', { class: 'check-row' }, use, tx('Özel')), color); p.append(el('label', {}, label), row);
    options[key] = { read: () => use.checked ? color.value : '', bulkLabel: label };
    for (const node of [use, color]) node.addEventListener('input', () => { if (bulk) { bulkApplied.add(key); syncBulk(); } });
    color.addEventListener('input', () => preview());
  }
  const sample = el('div', { class: 'terminal-preview full' }, tx('user@server:~$ Türkçe karakterler: ğüşiöç 0123456789'));
  function preview() {
    const theme = schemeTheme(f.color_scheme.value || state.prefs.color_scheme, palettes);
    sample.style.background = options.background.read() || theme.background;
    sample.style.color = options.foreground.read() || theme.foreground;
    sample.style.fontFamily = `"${f.font_family.value || state.prefs.font_family || 'Ubuntu Mono'}", monospace`;
    sample.style.fontSize = `${Number(f.font_size.value) || state.prefs.font_size}px`;
    sample.style.fontWeight = f.font_style.value.includes('bold') ? '700' : '400';
    sample.style.textDecorationLine = f.font_style.value.includes('underline') ? 'underline' : 'none';
  }
  p.append(sample);
  ['color_scheme', 'font_family', 'font_size', 'font_style'].forEach((key) => f[key].addEventListener('input', preview));
  preview();
  p = page('window', tx('Pencere ve Aralıklar'), 'grid', 'appearance');
  option(p, 'padding', tx('Terminal kenar boşluğu (px)'), number(o.padding, 0, 40));
  option(p, 'line_height', tx('Satır yüksekliği'), number(o.line_height, 1, 2, 0.05));
  option(p, 'letter_spacing', tx('Karakter aralığı (px)'), number(o.letter_spacing, -2, 10, 0.1));
  p = page('highlight', tx('Vurgulama'), 'highlight', 'appearance');
  option(p, 'highlight_set', tx('Vurgulama kümesi'), choose([['',tx('Genel ayarı kullan')], ['none',tx('Vurgulama kapalı')], ...state.highlights.map((x) => [x.id,x.name])], o.highlight_set));

  p = page('advanced', tx('Gelişmiş Ağ Ayarları'), 'settings');
  option(p, 'ip_version', tx('IP sürümü'), choose([['auto',tx('Otomatik')], ['ipv4','IPv4'], ['ipv6','IPv6']], o.ip_version));
  option(p, 'tcp_nodelay', tx('Düşük gecikmeli TCP (TCP_NODELAY)'), check(o.tcp_nodelay));
  option(p, 'trace', tx('Bağlantı bilgilerini terminalde göster'), check(o.trace));
  p.append(hint(tx('İzleme yalnız SSH sürümü ve anlaşılmış şifreleme bilgisini gösterir. Parola, anahtar, paket içeriği veya kullanıcı girdisi günlüğe alınmaz.')));
  p = page('bell', tx('Zil'), 'settings', 'advanced');
  option(p, 'bell', tx('Terminal zili'), choose([['',tx('Genel ayarı kullan')], ['none',tx('Kapalı')], ['visual',tx('Görsel')], ['sound',tx('Sesli')]], o.bell));
  p = page('logging', tx('Oturum Günlüğü'), 'record', 'advanced');
  option(p, 'log_enabled', tx('Bağlantıda günlüğü başlat'), check(o.log_enabled));
  const encryptedLog = (row) => row.options?.log_encrypted ?? (row.options?.log_enabled === true);
  option(p, 'log_encrypted', tx('Şifreli kaydet'), check(bulk ? common(encryptedLog, false) : encryptedLog(s)));
  option(p, 'log_destination', tx('Kayıt yeri'), choose([['logs',tx('Belgeler / Logs')], ['directory',tx('Yerel kayıt hedefi')]], o.log_destination === 'directory' ? 'directory' : 'logs'));
  p.append(el('label', {}, tx('Yerel klasör')), button(tx('Klasör seç…'), async () => {
    try {
      if (!await app.chooseLogDirectory()) return;
      f.log_destination.value = 'directory';
      f.log_destination.dispatchEvent(new Event('change'));
    } catch (error) { toast(error.message, 'err'); }
  }, 'folder-open'));
  option(p, 'log_directory', tx('Alt klasör'), el('input', { value: o.log_directory || '', maxlength: 240 }));
  option(p, 'log_template', tx('Dosya adı'), el('input', { value: o.log_template, maxlength: 240 }));
  option(p, 'log_extension', tx('Dosya uzantısı'), el('input', { value: o.log_extension || '', placeholder: '.log', maxlength: 13, pattern: '(?:\\.?[a-zA-Z0-9]{1,12})?' }));
  p.append(hint(tx('Makrolar: %device_name%, %date%, %time%, %year%, %month%, %day%. Uzantı boşsa .log kullanılır. Şifreli günlükler .rsmlog olarak kaydedilir. Yerel klasör seçilmemişse kayıt Belgeler / Logs klasörüne gider.')));
  p = page('transfer', tx('Dosya Aktarımı'), 'sftp');
  p.append(hint(tx('Dosya aktarımı SFTP ile; metin dosyaları Dosya → Metin Dosyası Gönder ile satır satır gönderilir. RDP ve serial bağlantıları aynı bağlantı yöneticisindeki Yeni Bağlantı penceresinden eklenir. X11 ve X/Y/ZMODEM kullanılmaz.')));

  const read = (node) => node.read ? node.read() : node.type === 'checkbox' ? node.checked : node.type === 'number' ? Number(node.value) : node.value;
  const bulkChecks = new Map();
  function syncBulk() { bulkChecks.forEach((box, key) => { box.checked = bulkApplied.has(key); }); }
  if (bulk) {
    const rulesCheck = check(false); rulesCheck.setAttribute('aria-label', tx('Bekle/Gönder kuralları alanını uygula'));
    rulesCheck.addEventListener('change', () => { if (rulesCheck.checked) bulkApplied.add('login_rules'); else bulkApplied.delete('login_rules'); });
    bulkChecks.set('login_rules', rulesCheck);
    ruleFields.before(el('label', { class: 'check-row full' }, rulesCheck, tx('Kural listesini seçili oturumlara uygula')));
    for (const [key, node] of Object.entries(f)) {
      const label = Object.values(pages).flatMap((p) => [...p.node.querySelectorAll('label[for]')]).find((l) => l.htmlFor === node.id);
      if (!label) continue;
      const box = check(false); box.setAttribute('aria-label', `${label.textContent}${tx(" alanını uygula")}`);
      box.addEventListener('change', () => { if (box.checked) bulkApplied.add(key); else bulkApplied.delete(key); }); bulkChecks.set(key, box);
      const group = el('div', { class: label.classList.contains('full') ? 'property-label full' : 'property-label' });
      label.replaceWith(group); group.append(box, label);
    }
    for (const [key, node] of Object.entries(options)) if (node.bulkLabel) {
      const box = check(false); box.setAttribute('aria-label', `${node.bulkLabel}${tx(" alanını uygula")}`);
      box.addEventListener('change', () => { if (box.checked) bulkApplied.add(key); else bulkApplied.delete(key); }); bulkChecks.set(key, box);
      const owner = key === 'forwards' ? pages.tunnels.node : key.endsWith('_algs') ? pages.ssh.node : pages.appearance.node;
      owner.prepend(el('label', { class: 'check-row full' }, box, `${node.bulkLabel}${tx(" ayarını uygula")}`));
    }
  }
  syncBulk();
  const nav = el('nav', { class: 'props-nav', 'aria-label': tx('Oturum ayarları') });
  const panel = el('div', { class: 'props-panel' });
  const groups = new Map();
  function show(key) {
    const { title, ic, parent, node } = pages[key];
    if (parent) groups.get(parent).open = true;
    nav.querySelectorAll('[data-k]').forEach((b) => {
      b.classList.toggle('active', b.dataset.k === key);
      b.setAttribute('aria-current', b.dataset.k === key ? 'page' : 'false');
    });
    panel.replaceChildren(el('h3', {}, icon(ic), title), node);
    panel.scrollTop = 0;
  }
  const parentKeys = new Set(Object.values(pages).map((entry) => entry.parent));
  for (const [key, { title, ic, parent }] of Object.entries(pages)) {
    const attrs = { dataset: { k: key }, onclick: () => show(key) };
    if (parentKeys.has(key)) {
      const summary = el('summary', attrs, icon(ic), el('span', {}, title), icon('chev-r', 'group-chevron'));
      const group = el('details', { class: 'session-property-group' }, summary);
      groups.set(key, group);
      nav.append(group);
    } else {
      (groups.get(parent) || nav).append(el('button', { ...attrs, class: parent ? 'sub' : '', type: 'button' }, icon(ic), title));
    }
  }
  const initial = pages[initialPage] ? initialPage : 'connection';
  if (groups.has(initial)) groups.get(initial).open = true;
  show(initial);
  async function save(connectAfter = false) {
    const opts = Object.fromEntries(Object.entries(options).map(([k,v]) => [k, read(v)]));
    if (Object.values(f).some((node) => node instanceof HTMLInputElement && !node.disabled && !node.checkValidity())) { toast(tx('Lütfen sayı ve alan sınırlarını kontrol edin.'), 'warn'); return false; }
    if (useProfile.checked && !opts.auth_profile_id && (!bulk || bulkApplied.has('auth_profile_id'))) {
      show('auth'); profileSelect.focus(); toast(tx('Bir ortak kimlik profili seçin.'), 'warn'); return false;
    }
    if (bulk) {
      if (bulkApplied.has('host_key_policy') && !policySelect.value) {
        show('ssh'); policySelect.focus(); toast(tx('Bir SSH sunucu anahtarı davranışı seçin.'), 'warn'); return false;
      }
      for (const input of [rulesEnabled, scriptEnabled]) {
        if (input.indeterminate && bulkApplied.has(input.id.slice(prefix.length))) {
          show('login'); input.focus(); toast(tx('Uygulanacak seçeneği açın veya kapatın.'), 'warn'); return false;
        }
      }
      const patch = profile ? { options: {} } : { ...(bulkScope || { ids: bulkIds }), action: 'update', options: {} };
      for (const [k,v] of Object.entries(opts)) if (bulkApplied.has(k)) patch.options[k] = v;
      for (const k of ['port','username','auth_method','key_id','jump_session_id','clear_password']) {
        if (bulkApplied.has(k) && !f[k].matches(':disabled')) patch[k] = read(f[k]);
      }
      if (bulkApplied.has('folder_id')) patch.folder_id = f.folder_id.value || null;
      if (chosenScript && bulkApplied.has('login_script_name')) Object.assign(patch, chosenScript);
      if (bulkApplied.has('login_script_parameters')) patch.login_script_parameters = f.login_script_parameters.value;
      if (bulkApplied.has('login_rules')) patch.login_rules = rules.value();
      if (f.password?.value && !f.password.matches(':disabled')) patch.password = f.password.value;
      if (!Object.keys(patch.options).length && Object.keys(patch).every((k) => ['ids','folder_ids','all_sessions','action','options'].includes(k))) { toast(tx('Henüz bir alan değiştirilmedi.'), 'info'); return false; }
      if (profile) {
        if (patch.jump_session_id === '') patch.jump_session_id = null;
        return profile.save(patch);
      }
      const count = bulkIds.length;
      if (!(await confirmDialog(`${count}${tx(" oturuma yalnız değiştirdiğiniz ayarlar uygulansın mı?")}`, { okLabel: tx('Uygula') }))) return false;
      const r = await post('/api/sessions/bulk', patch); toast(`${r.count}${tx(" oturum güncellendi.")}`, 'ok');
    } else {
      if (!f.host.value.trim()) { show('connection'); f.host.focus(); toast(tx('Ana makine zorunludur.'), 'warn'); return false; }
      if (!opts.auth_profile_id && !opts.ask_auth_profile && f.auth_method.value === 'publickey' && !f.key_id.value) { show('auth'); toast(tx('Bir kullanıcı anahtarı seçin.'), 'warn'); return false; }
      const body = { name: f.name.value.trim() || f.host.value.trim(), host: f.host.value.trim(), port: read(f.port), folder_id: f.folder_id.value || null,
        description: f.description.value, jump_session_id: f.jump_session_id.value || null,
        ...chosenScript,
        login_script_parameters: f.login_script_parameters.value, login_rules: rules.value(),
        color: f.color.value, favorite: f.favorite.checked, sort: s.sort || 0, options: opts };
      if (!opts.auth_profile_id || !session) Object.assign(body, {
        auth_method: f.auth_method.value, username: f.username.value.trim(), password: f.password.value || null,
        clear_password: f.clear_password.checked, key_id: f.key_id.value || null,
      });
      const saved = session ? await put(`/api/sessions/${s.id}`, body) : await post('/api/sessions', body);
      toast(tx('Oturum özellikleri kaydedildi.'), 'ok');
      if (connectAfter) app.openSession(saved);
    }
    await app.reloadTree();
    app.syncSessionTextStyles(bulk ? bulkIds : session ? [s.id] : []);
    return true;
  }
  const dialog = openDialog({ title: profile ? profile.title : bulk ? `${folderName || tx('Seçili Oturumlar')}${tx(" — Özellikler (")}${bulkIds.length})` : session ? `${s.name}${tx(" — Özellikler")}` : tx('Yeni SSH Bağlantısı'),
    icon: 'props', width: 1000, body: el('div', { class: 'props session-properties' }, nav, panel),
    footLeft: session ? el('span', {}, `${tx("Son bağlantı: ")}${fmtDate(s.last_connected_at)}`) : !bulk && openSerial
      ? el('button', { class: 'btn', type: 'button', onclick: async () => {
        await dialog.close();
        await openSerial();
      } }, icon('link'), tx('Seri port (COM)…')) : null,
    buttons: [...(!session && !bulk ? [{ label: tx('Bağlan'), icon: 'connect', onClick: () => save(true) }] : []), { label: tx('İptal') }, { label: profile ? tx('Kaydet') : bulk ? tx('Uygula') : tx('Tamam'), primary: true, onClick: () => save() }],
  });
  dialog.body.style.padding = '0';
}
