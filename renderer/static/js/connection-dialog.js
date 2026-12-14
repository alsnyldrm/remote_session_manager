// Bağlantı özellikleri (Remote Desktop Manager benzeri sayfalı diyalog) — tekli ve toplu düzenleme.
import { state, post, put } from './api.js';
import { el, icon, openDialog, toast, confirmDialog, fmtDate } from './ui.js';
import { styleDialog } from './icons.js';
import { credentialsFor } from './credentials.js';

export const KEYBOARDS = [
  ['tr-tr-qwerty', 'Türkçe Q'], ['en-us-qwerty', 'İngilizce (ABD)'], ['en-gb-qwerty', 'İngilizce (BK)'], ['de-de-qwertz', 'Almanca'],
  ['de-ch-qwertz', 'Almanca (İsviçre)'], ['fr-fr-azerty', 'Fransızca'], ['es-es-qwerty', 'İspanyolca'], ['it-it-qwerty', 'İtalyanca'],
  ['pt-br-qwerty', 'Portekizce (BR)'], ['sv-se-qwerty', 'İsveççe'], ['ja-jp-qwerty', 'Japonca'], ['failsafe', 'İngilizce (varsayılan)'],
];
const SECURITY = [['any', 'Otomatik (sunucu seçer)'], ['nla', 'NLA (CredSSP)'], ['nla-ext', 'NLA genişletilmiş'], ['tls', 'TLS'], ['rdp', 'Standart RDP güvenliği (desteklenmiyor)'], ['vmconnect', 'Hyper-V konsolu (desteklenmiyor)']];
const CERTIFICATE_POLICIES = [
  ['reject', 'Sertifika uyarısı ver, bağlantıyı reddet'],
  ['ask', 'Sertifika uyarısı ver, kullanıcıya sor'],
  ['accept', 'Sertifika uyarısı verme, bağlan'],
];
const RESIZE = [['display-update', 'Uzak çözünürlüğü pencereye uyarla'], ['none', 'Sabit çözünürlük (bire bir piksel)']];
const DEPTH = [[32, '32 bit (gerçek renk)'], [24, '24 bit (gerçek renk)']];

export function folderOptions(excludeIds = new Set(), rootLabel = 'Tüm Bağlantılar (kök)') {
  const out = [{ value: '', label: rootLabel }];
  const walk = (pid, depth) => {
    state.tree.folders.filter((f) => (f.parent_id || null) === pid && !excludeIds.has(f.id))
      .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, 'tr', { numeric: true }))
      .forEach((f) => { out.push({ value: f.id, label: `${'   '.repeat(depth)}${depth ? '└ ' : ''}${f.name}` }); walk(f.id, depth + 1); });
  };
  walk(null, 0);
  return out;
}

const select = (items, value) => el('select', {}, ...items.map(([v, l]) => el('option', { value: v, selected: String(v) === String(value ?? '') }, l)));
const input = (value = '', attrs = {}) => { const i = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', ...attrs }); i.value = value ?? ''; return i; };
const check = (value, disabled = false) => el('input', { type: 'checkbox', checked: !!value, disabled });

export function connectionDialog(app, conn = null, { folderId = null, preset = null, bulk = null } = {}) {
  const c = conn ? structuredClone(conn) : { port: 3389, options: {}, folder_id: folderId, ...(preset || {}) };
  const o = { ...(state.tree.defaults || {}), ...(c.options || {}) };
  const isBulk = !!bulk;
  const f = {};
  const applied = new Set();
  const pages = {};
  let styleIcon = c.icon || '';
  let styleColor = c.color || '';

  const grid = () => el('div', { class: 'form-grid' });
  function row(page, key, label, node, hint = null) {
    const id = `cf-${key}`;
    node.id = id;
    f[key] = node;
    const lab = el('label', { for: id }, label);
    if (isBulk && key !== '_none') {
      const box = check(false);
      box.title = 'Bu alanı uygula';
      box.addEventListener('change', () => (box.checked ? applied.add(key) : applied.delete(key)));
      node.addEventListener('input', () => { box.checked = true; applied.add(key); });
      node.addEventListener('change', () => { box.checked = true; applied.add(key); });
      page.append(el('div', { class: 'property-label' }, box, lab), node);
    } else if (node.type === 'checkbox') {
      page.append(el('span'), el('label', { class: 'check-row', for: id }, node, label));
    } else page.append(lab, node);
    if (hint) page.append(el('span'), el('div', { class: 'hint' }, hint));
  }

  // ---- Genel
  const general = grid();
  if (!isBulk) {
    const stylePreview = el('button', { type: 'button', class: 'btn style-btn' });
    const paintStyle = () => {
      const ic = icon(styleIcon || 'monitor');
      if (styleColor) ic.style.color = styleColor;
      stylePreview.replaceChildren(ic, el('span', {}, 'Simge ve renk…'));
    };
    paintStyle();
    stylePreview.addEventListener('click', async () => {
      const r = await styleDialog({ title: c.name || 'Yeni bağlantı', kind: 'connection', icon: styleIcon, color: styleColor });
      if (r) { styleIcon = r.icon; styleColor = r.color; paintStyle(); }
    });
    row(general, 'name', 'Ad', input(c.name, { maxlength: 200, placeholder: 'Boş bırakılırsa sunucu adı kullanılır' }));
    row(general, 'host', 'Sunucu', input(c.host, { maxlength: 255, placeholder: 'rdp.example.com veya 192.0.2.10', required: true }));
    row(general, 'port', 'Port', input(c.port || 3389, { type: 'number', min: 1, max: 65535 }));
    row(general, 'folder_id', 'Klasör', select(folderOptions().map((x) => [x.value, x.label]), c.folder_id || ''));
    row(general, 'description', 'Açıklama', input(o.description, { maxlength: 500 }));
    general.append(el('label', {}, 'Görünüm'), stylePreview);
    row(general, 'favorite', 'Sık kullanılanlarda göster', check(c.favorite));
  } else {
    general.append(el('div', { class: 'full hint' }, `${bulk.ids.length} bağlantı düzenleniyor. Yalnız işaretlediğiniz alanlar uygulanır; diğer ayarlar değişmez.`));
    row(general, 'folder_id', 'Klasöre taşı', select(folderOptions().map((x) => [x.value, x.label]), ''));
    row(general, 'description', 'Açıklama', input('', { maxlength: 500 }));
    row(general, 'favorite', 'Sık kullanılanlarda göster', check(false));
    const styleBtn = el('button', { type: 'button', class: 'btn style-btn' });
    const paintBulk = () => {
      const ic = icon(styleIcon || 'monitor');
      if (styleColor) ic.style.color = styleColor;
      styleBtn.replaceChildren(ic, el('span', {}, applied.has('style') ? 'Simge ve renk (uygulanacak)' : 'Simge ve renk…'));
    };
    paintBulk();
    row(general, 'style', 'Simge ve renk', styleBtn);
    styleBtn.addEventListener('click', async () => {
      const r = await styleDialog({ title: bulk.label, kind: 'connection', icon: styleIcon, color: styleColor, count: bulk.ids.length });
      if (r) {
        styleIcon = r.icon; styleColor = r.color; applied.add('style');
        const box = styleBtn.previousElementSibling?.querySelector('input[type=checkbox]');
        if (box) box.checked = true;
        paintBulk();
      }
    });
  }
  pages.general = { title: 'Genel', ic: 'props', node: general };

  // ---- Kimlik bilgileri
  const auth = grid();
  row(auth, 'authentication', 'Oturum açma yöntemi', select([['saved', 'Kayıtlı kimlik bilgisi'], ['smartcard', 'Akıllı kart']], o.authentication || 'saved'),
    'Akıllı kartla doğrudan giriş NLA gerektirir. Sertifika ve PIN için yerel Windows penceresi açılır.');
  const credItems = [['', '— Kimlik bilgisi kullanma —'], ...credentialsFor('rdp').map((row) => [row.id, row.name])];
  row(auth, 'credential_id', 'Kimlik bilgisi', select(credItems, c.credential_id || ''), 'Kimlik Bilgisi Yöneticisi\'ndeki kayıtlı bir hesabı kullanır. Aşağıdaki alanlar doluysa önceliklidir.');
  if (!isBulk) {
    row(auth, 'username', 'Kullanıcı adı', input(c.username, { maxlength: 300 }));
    row(auth, 'domain', 'Domain', input(c.domain, { maxlength: 200, placeholder: 'EXAMPLE' }));
    row(auth, 'password', 'Parola', input('', { type: 'password', autocomplete: 'new-password', maxlength: 1000, placeholder: c.has_password ? '•••••••• kayıtlı — değiştirmek için yazın' : '' }),
      'Parola kasa anahtarınızla AES-256-GCM ile şifrelenir ve hiçbir zaman tarayıcıya geri gönderilmez.');
    if (c.has_password) row(auth, 'clear_password', 'Kayıtlı parolayı sil', check(false));
  }
  pages.auth = { title: 'Kimlik Bilgileri', ic: 'key', node: auth };

  // ---- Görüntü
  const display = grid();
  row(display, 'resize', 'Yeniden boyutlandırma', select(RESIZE, o.resize));
  row(display, 'color_depth', 'Renk derinliği', select(DEPTH, o.color_depth === 24 ? 24 : 32));
  row(display, 'multimon', 'Çoklu monitör', check(o.multimon), 'JavaScript motoru tek ekran destekler. Bağlanmak için bu seçeneği kapatın.');
  row(display, 'wallpaper', 'Masaüstü arka planı', check(o.wallpaper));
  row(display, 'font_smoothing', 'Yazı tipi yumuşatma (ClearType)', check(o.font_smoothing));
  row(display, 'gfx', 'Donanım hızlandırmalı çizim', check(o.gfx !== false), 'Bu ayar eski bağlantılar için saklanır. Bu sürüm RDP bitmap güncellemelerini kullanır.');
  pages.display = { title: 'Görüntü', ic: 'monitor', node: display };

  // ---- Yerel kaynaklar
  const local = grid();
  row(local, 'keyboard', 'Klavye düzeni', select(KEYBOARDS, o.keyboard));
  row(local, 'clipboard', 'Pano yönlendirme', check(o.clipboard), 'Metni, dosya ve klasörleri yerel ve uzak Windows arasında kopyalayıp yapıştırın.');
  row(local, 'drive', 'Dosya aktarım klasörü', check(o.drive), 'Bağlanırken paylaşılacak klasörü seçin. Uzak Dosya Gezgini’nde \\\\tsclient\\Aktarim yolunu açın.');
  row(local, 'printing', 'Yerel yazıcıları yönlendir', check(o.printing), 'Uzak oturum yerel Windows yazıcılarına yazdırabilir.');
  row(local, 'smartcard', 'Akıllı kart yönlendirme', check(o.smartcard), 'Bu bağlantıda uzak bilgisayarın Windows akıllı kart okuyucularınızı kullanmasına izin verir. Akıllı kartla giriş bu yönlendirmeyi otomatik açar.');
  row(local, 'audio', 'Ses çıkışı', check(o.audio), 'Etkin oturumda PCM ses çıkışı.');
  row(local, 'microphone', 'Mikrofon', check(o.microphone), 'Uzak uygulama ses isterse odaktaki oturum yerel mikrofonu kullanabilir.');
  pages.local = { title: 'Yerel Kaynaklar', ic: 'usb', node: local };

  // ---- RD Gateway
  const gw = grid();
  row(gw, 'gateway_host', 'Gateway sunucusu', input(o.gateway_host, { maxlength: 255, placeholder: 'gateway.example.com' }), 'Bu sürüm doğrudan bağlanır. RD Gateway alanını boş bırakın.');
  row(gw, 'gateway_port', 'Gateway portu', input(o.gateway_port || 443, { type: 'number', min: 1, max: 65535 }));
  if (!isBulk) {
    row(gw, 'gateway_username', 'Kullanıcı adı', input(c.gateway_username, { maxlength: 300 }));
    row(gw, 'gateway_domain', 'Domain', input(c.gateway_domain, { maxlength: 200 }));
    row(gw, 'gateway_password', 'Parola', input('', { type: 'password', autocomplete: 'new-password', placeholder: c.has_gateway_password ? '•••••••• kayıtlı' : '' }));
    if (c.has_gateway_password) row(gw, 'clear_gateway_password', 'Kayıtlı Gateway parolasını sil', check(false));
  }
  pages.gateway = { title: 'RD Gateway', ic: 'vpn', node: gw };

  // ---- RemoteApp
  const ra = grid();
  row(ra, 'remote_app', 'Program', input(o.remote_app, { placeholder: '||notepad' }), 'Bu sürüm tam masaüstü açar. Program alanını boş bırakın.');
  row(ra, 'remote_app_dir', 'Çalışma dizini', input(o.remote_app_dir));
  row(ra, 'remote_app_args', 'Parametreler', input(o.remote_app_args));
  pages.remoteapp = { title: 'RemoteApp', ic: 'layers', node: ra };

  // ---- Gelişmiş
  const adv = grid();
  row(adv, 'security', 'Güvenlik modu', select(SECURITY, o.security), 'Doğrudan bağlantıda Otomatik, NLA, NLA genişletilmiş veya TLS seçin.');
  row(adv, 'cert_policy', 'Bilinmeyen veya değişen RDP sunucu sertifikası', select(CERTIFICATE_POLICIES, o.cert_policy ?? 'ask'),
    'Parmak izi yalnızca “Onayla ve bağlan” seçildiğinde kaydedilir.');
  row(adv, 'console', 'Konsol / yönetici oturumu (/admin)', check(o.console));
  row(adv, 'initial_program', 'Başlangıç programı', input(o.initial_program));
  row(adv, 'wol_mac', 'Wake-on-LAN MAC', input(o.wol_mac, { placeholder: 'AA:BB:CC:DD:EE:FF' }), 'Doluysa bağlanmadan önce sihirli paket gönderilir ve sunucunun açılması beklenir.');
  row(adv, 'wol_broadcast', 'WoL yayın adresi', input(o.wol_broadcast, { placeholder: '255.255.255.255' }));
  row(adv, 'vm_id', 'Hyper-V sanal makine kimliği', input(o.vm_id, { maxlength: 36, placeholder: 'Sanal makine GUID’i' }));
  if (!isBulk) {
    adv.append(el('label', {}, 'Onaylı sertifika parmak izi'), el('div', { class: 'fp' }, c.cert_fingerprint || 'Henüz onaylanmadı.'));
  }
  pages.advanced = { title: 'Gelişmiş', ic: 'shield', node: adv };

  if (!isBulk) {
    const syncAuthentication = () => {
      const card = f.authentication.value === 'smartcard';
      for (const name of ['credential_id', 'username', 'domain', 'password', 'clear_password']) {
        if (f[name]) f[name].disabled = card;
      }
    };
    f.authentication.addEventListener('change', syncAuthentication);
    syncAuthentication();
  }

  const nav = el('nav', { class: 'props-nav', 'aria-label': 'Bağlantı ayarları' });
  const panel = el('div', { class: 'props-panel' });
  const show = (key) => {
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.k === key));
    const p = pages[key];
    panel.replaceChildren(el('h3', {}, icon(p.ic), p.title), p.node);
  };
  for (const [key, p] of Object.entries(pages)) nav.append(el('button', { type: 'button', dataset: { k: key }, onclick: () => show(key) }, icon(p.ic), p.title));
  show('general');

  const read = (node) => (node.type === 'checkbox' ? node.checked : node.type === 'number' ? Number(node.value) : node.value);
  const OPTION_KEYS = ['description', 'resize', 'color_depth', 'wallpaper', 'font_smoothing', 'gfx', 'keyboard', 'clipboard', 'drive', 'printing', 'audio', 'microphone',
    'gateway_host', 'gateway_port', 'remote_app', 'remote_app_dir', 'remote_app_args', 'security', 'cert_policy', 'console', 'initial_program', 'wol_mac', 'wol_broadcast', 'vm_id', 'multimon', 'smartcard', 'authentication'];

  async function save(connectAfter = false) {
    const options = { ...(c.options || {}) };
    for (const k of OPTION_KEYS) if (f[k] && (!isBulk || applied.has(k))) options[k] = read(f[k]);
    if (options.drive && !c.options?.drive && (!isBulk || applied.has('drive'))
      && !await confirmDialog('Uzak bilgisayar, bağlantıda seçtiğiniz klasördeki dosyaları okuyabilir, değiştirebilir ve silebilir. Dosya aktarımı açılsın mı?',
        { title: 'Dosya aktarımı', okLabel: 'Etkinleştir' })) return false;
    if (options.printing && !c.options?.printing && (!isBulk || applied.has('printing'))
      && !await confirmDialog('Uzak oturum yerel Windows yazıcılarına iş gönderebilecek. Yazıcı yönlendirme açılsın mı?',
        { title: 'Yazıcı yönlendirme', okLabel: 'Etkinleştir' })) return false;
    if (options.microphone && !c.options?.microphone && (!isBulk || applied.has('microphone'))
      && !await confirmDialog('Bu bağlantı odaktayken uzak uygulama yerel mikrofondan ses alabilecek. Mikrofon açılsın mı?',
        { title: 'Mikrofon yönlendirme', okLabel: 'Etkinleştir' })) return false;
    if (isBulk) {
      const patch = { ...bulk.scope, action: 'update', options: {} };
      for (const k of OPTION_KEYS) if (applied.has(k)) patch.options[k] = options[k];
      if (applied.has('credential_id')) { patch.set_credential = true; patch.credential_id = f.credential_id.value || null; }
      if (applied.has('favorite')) patch.favorite = f.favorite.checked;
      if (applied.has('style')) { patch.icon = styleIcon; patch.color = styleColor; }
      const move = applied.has('folder_id');
      const changes = Object.keys(patch.options).length || patch.set_credential || patch.favorite !== undefined
        || applied.has('style');
      if (!changes && !move) { toast('Henüz uygulanacak alan işaretlenmedi.', 'info'); return false; }
      if (!(await confirmDialog(`${bulk.ids.length} bağlantıya yalnız işaretlediğiniz ayarlar uygulansın mı?`, { okLabel: 'Uygula' }))) return false;
      let count = bulk.ids.length;
      if (changes) count = (await post('/api/connections/bulk', patch)).count;
      if (move) count = (await post('/api/connections/bulk', { ...bulk.scope, action: 'move', folder_id: f.folder_id.value || null })).count;
      toast(`${count} bağlantı güncellendi.`, 'ok');
      await app.reloadTree();
      return true;
    }
    const host = f.host.value.trim();
    if (!host) { show('general'); f.host.focus(); toast('Sunucu adı zorunludur.', 'warn'); return false; }
    const body = {
      name: f.name.value.trim() || host, host, port: Number(f.port.value) || 3389, folder_id: f.folder_id.value || null,
      credential_id: f.credential_id.value || null, options, color: styleColor, icon: styleIcon, favorite: f.favorite.checked,
      username: f.username.value, domain: f.domain.value, password: f.password.disabled ? null : f.password.value || null, clear_password: !!f.clear_password?.checked && !f.clear_password.disabled,
      gateway_username: f.gateway_username.value, gateway_domain: f.gateway_domain.value, gateway_password: f.gateway_password.value || null, clear_gateway_password: !!f.clear_gateway_password?.checked,
    };
    const saved = c.id ? await put(`/api/connections/${c.id}`, body) : await post('/api/connections', body);
    toast('Bağlantı kaydedildi.', 'ok');
    await app.reloadTree();
    app.selectOnly(`c:${saved.id}`);
    if (connectAfter) app.connect(saved.id);
    return true;
  }

  const title = isBulk ? `${bulk.label} — Toplu Özellikler (${bulk.ids.length})` : c.id ? `${c.name} — Özellikler` : 'Yeni RDP Bağlantısı';
  const dlg = openDialog({
    title, icon: isBulk ? 'layers' : 'remote', width: 960, body: el('div', { class: 'props session-properties' }, nav, panel),
    footLeft: c.last_connected_at ? el('span', { class: 'hint' }, `Son bağlantı: ${fmtDate(c.last_connected_at)}`) : null,
    buttons: [
      ...(!isBulk ? [{ label: 'Kaydet ve bağlan', icon: 'connect', onClick: () => save(true) }] : []),
      { label: 'İptal' },
      { label: isBulk ? 'Uygula' : 'Tamam', primary: true, onClick: () => save() },
    ],
  });
  dlg.body.style.padding = '0';
}
