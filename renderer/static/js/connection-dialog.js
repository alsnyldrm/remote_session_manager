import { tx, language } from './language.js';
// Bağlantı özellikleri (Remote Desktop Manager benzeri sayfalı diyalog) — tekli ve toplu düzenleme.
import { state, post, put } from './api.js';
import { el, icon, openDialog, toast, confirmDialog, fmtDate } from './ui.js';
import { styleDialog } from './icons.js';
import { credentialsFor } from './credentials.js';

export const KEYBOARDS = [
  ['tr-tr-qwerty', tx('Türkçe Q')], ['en-us-qwerty', tx('İngilizce (ABD)')], ['en-gb-qwerty', tx('İngilizce (BK)')], ['de-de-qwertz', tx('Almanca')],
  ['de-ch-qwertz', tx('Almanca (İsviçre)')], ['fr-fr-azerty', tx('Fransızca')], ['es-es-qwerty', tx('İspanyolca')], ['it-it-qwerty', tx('İtalyanca')],
  ['pt-br-qwerty', tx('Portekizce (BR)')], ['sv-se-qwerty', tx('İsveççe')], ['ja-jp-qwerty', tx('Japonca')], ['failsafe', tx('İngilizce (varsayılan)')],
];
const SECURITY = [['any', tx('Otomatik (sunucu seçer)')], ['nla', 'NLA (CredSSP)'], ['nla-ext', tx('NLA genişletilmiş')], ['tls', 'TLS'], ['rdp', tx('Standart RDP güvenliği (desteklenmiyor)')], ['vmconnect', tx('Hyper-V konsolu (desteklenmiyor)')]];
const CERTIFICATE_POLICIES = [
  ['reject', tx('Sertifika uyarısı ver, bağlantıyı reddet')],
  ['ask', tx('Sertifika uyarısı ver, kullanıcıya sor')],
  ['accept', tx('Sertifika uyarısı verme, bağlan')],
];
const RESIZE = [['display-update', tx('Uzak çözünürlüğü pencereye uyarla')], ['none', tx('Sabit çözünürlük (bire bir piksel)')]];
const DEPTH = [[32, tx('32 bit (gerçek renk)')], [24, tx('24 bit (gerçek renk)')]];

export function folderOptions(excludeIds = new Set(), rootLabel = tx('Tüm Bağlantılar (kök)')) {
  const out = [{ value: '', label: rootLabel }];
  const walk = (pid, depth) => {
    state.tree.folders.filter((f) => (f.parent_id || null) === pid && !excludeIds.has(f.id))
      .sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, language, { numeric: true }))
      .forEach((f) => { out.push({ value: f.id, label: `${'   '.repeat(depth)}${depth ? '└ ' : ''}${f.name}` }); walk(f.id, depth + 1); });
  };
  walk(null, 0);
  return out;
}

const select = (items, value) => el('select', {}, ...items.map(([v, l]) => el('option', { value: v, selected: String(v) === String(value ?? '') }, l)));
const input = (value = '', attrs = {}) => { const i = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', ...attrs }); i.value = value ?? ''; return i; };
const check = (value, disabled = false) => el('input', { type: 'checkbox', checked: !!value, disabled });

export function connectionDialog(app, conn = null, { folderId = null, preset = null, bulk = null } = {}) {
  const profile = bulk?.profile;
  const defaults = !conn && !bulk && state.tree.folders.find(row => row.id === folderId)?.settings?.rdp;
  const c = conn ? structuredClone(conn) : { port: 3389, options: {}, folder_id: folderId, ...defaults, ...profile?.patch, ...(preset || {}) };
  const o = { ...(state.tree.defaults || {}), ...(c.options || {}) };
  const isBulk = !!bulk;
  const f = {};
  const applied = new Set([...Object.keys(profile?.patch ?? {}), ...Object.keys(profile?.patch.options ?? {})]);
  if (applied.has('color') || applied.has('icon')) applied.add('style');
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
      const box = check(applied.has(key));
      box.title = tx('Bu alanı uygula');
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
      stylePreview.replaceChildren(ic, el('span', {}, tx('Simge ve renk…')));
    };
    paintStyle();
    stylePreview.addEventListener('click', async () => {
      const r = await styleDialog({ title: c.name || tx('Yeni bağlantı'), kind: 'connection', icon: styleIcon, color: styleColor });
      if (r) { styleIcon = r.icon; styleColor = r.color; paintStyle(); }
    });
    row(general, 'name', tx('Ad'), input(c.name, { maxlength: 200, placeholder: tx('Boş bırakılırsa sunucu adı kullanılır') }));
    row(general, 'host', tx('Sunucu'), input(c.host, { maxlength: 255, placeholder: tx('rdp.example.com veya 192.0.2.10'), required: true }));
    row(general, 'port', 'Port', input(c.port || 3389, { type: 'number', min: 1, max: 65535 }));
    row(general, 'folder_id', tx('Klasör'), select(folderOptions().map((x) => [x.value, x.label]), c.folder_id || ''));
    row(general, 'description', tx('Açıklama'), input(o.description, { maxlength: 500 }));
    general.append(el('label', {}, tx('Görünüm')), stylePreview);
    row(general, 'favorite', tx('Sık kullanılanlarda göster'), check(c.favorite));
  } else {
    if (profile) {
      general.append(el('div', { class: 'full hint' }, tx('Yalnızca işaretlediğiniz alanlar kaydedilir.')));
      row(general, 'port', 'Port', input(c.port, { type: 'number', min: 1, max: 65535 }));
    } else general.append(el('div', { class: 'full hint' }, `${bulk.ids.length}${tx(" bağlantı düzenleniyor. Yalnız işaretlediğiniz alanlar uygulanır; diğer ayarlar değişmez.")}`));
    if (!profile) row(general, 'folder_id', tx('Klasöre taşı'), select(folderOptions().map((x) => [x.value, x.label]), ''));
    row(general, 'description', tx('Açıklama'), input(c.options?.description, { maxlength: 500 }));
    row(general, 'favorite', tx('Sık kullanılanlarda göster'), check(c.favorite));
    const styleBtn = el('button', { type: 'button', class: 'btn style-btn' });
    const paintBulk = () => {
      const ic = icon(styleIcon || 'monitor');
      if (styleColor) ic.style.color = styleColor;
      styleBtn.replaceChildren(ic, el('span', {}, applied.has('style') ? tx('Simge ve renk (uygulanacak)') : tx('Simge ve renk…')));
    };
    paintBulk();
    row(general, 'style', tx('Simge ve renk'), styleBtn);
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
  pages.general = { title: tx('Genel'), ic: 'props', node: general };

  // ---- Kimlik bilgileri
  const auth = grid();
  row(auth, 'authentication', tx('Oturum açma yöntemi'), select([['saved', tx('Kayıtlı kimlik bilgisi')], ['smartcard', tx('Akıllı kart')]], o.authentication || 'saved'),
    tx('Akıllı kartla doğrudan giriş NLA gerektirir. Sertifika ve PIN için yerel Windows penceresi açılır.'));
  const credItems = [['', tx('— Kimlik bilgisi kullanma —')], ...credentialsFor('rdp').map((row) => [row.id, row.name])];
  row(auth, 'credential_id', tx('Kimlik bilgisi'), select(credItems, c.credential_id || ''), tx('Kimlik Bilgisi Yöneticisi\'ndeki kayıtlı bir hesabı kullanır. Aşağıdaki alanlar doluysa önceliklidir.'));
  if (!isBulk) {
    row(auth, 'username', tx('Kullanıcı adı'), input(c.username, { maxlength: 300 }));
    row(auth, 'domain', 'Domain', input(c.domain, { maxlength: 200, placeholder: 'EXAMPLE' }));
    row(auth, 'password', tx('Parola'), input('', { type: 'password', autocomplete: 'new-password', maxlength: 1000, placeholder: c.has_password ? tx('•••••••• kayıtlı — değiştirmek için yazın') : '' }),
      tx('Parola kasa anahtarınızla AES-256-GCM ile şifrelenir ve hiçbir zaman tarayıcıya geri gönderilmez.'));
    if (c.has_password) row(auth, 'clear_password', tx('Kayıtlı parolayı sil'), check(false));
  }
  pages.auth = { title: tx('Kimlik Bilgileri'), ic: 'key', node: auth };

  // ---- Görüntü
  const display = grid();
  row(display, 'resize', tx('Yeniden boyutlandırma'), select(RESIZE, o.resize));
  row(display, 'color_depth', tx('Renk derinliği'), select(DEPTH, o.color_depth === 24 ? 24 : 32));
  row(display, 'multimon', tx('Çoklu monitör'), check(o.multimon), tx('JavaScript motoru tek ekran destekler. Bağlanmak için bu seçeneği kapatın.'));
  row(display, 'wallpaper', tx('Masaüstü arka planı'), check(o.wallpaper));
  row(display, 'font_smoothing', tx('Yazı tipi yumuşatma (ClearType)'), check(o.font_smoothing));
  row(display, 'gfx', tx('Donanım hızlandırmalı çizim'), check(o.gfx !== false), tx('Bu ayar eski bağlantılar için saklanır. Bu sürüm RDP bitmap güncellemelerini kullanır.'));
  pages.display = { title: tx('Görüntü'), ic: 'monitor', node: display };

  // ---- Yerel kaynaklar
  const local = grid();
  row(local, 'keyboard', tx('Klavye düzeni'), select(KEYBOARDS, o.keyboard));
  row(local, 'clipboard', tx('Pano yönlendirme'), check(o.clipboard), tx('Metni, dosya ve klasörleri yerel ve uzak Windows arasında kopyalayıp yapıştırın.'));
  row(local, 'drive', tx('Dosya aktarım klasörü'), check(o.drive), tx('Bağlanırken paylaşılacak klasörü seçin. Uzak Dosya Gezgini’nde \\\\tsclient\\Aktarim yolunu açın.'));
  row(local, 'printing', tx('Yerel yazıcıları yönlendir'), check(o.printing), tx('Uzak oturum yerel Windows yazıcılarına yazdırabilir.'));
  row(local, 'smartcard', tx('Akıllı kart yönlendirme'), check(o.smartcard), tx('Bu bağlantıda uzak bilgisayarın Windows akıllı kart okuyucularınızı kullanmasına izin verir. Akıllı kartla giriş bu yönlendirmeyi otomatik açar.'));
  row(local, 'audio', tx('Ses çıkışı'), check(o.audio), tx('Etkin oturumda PCM ses çıkışı.'));
  row(local, 'microphone', tx('Mikrofon'), check(o.microphone), tx('Uzak uygulama ses isterse odaktaki oturum yerel mikrofonu kullanabilir.'));
  pages.local = { title: tx('Yerel Kaynaklar'), ic: 'usb', node: local };

  // ---- RD Gateway
  const gw = grid();
  row(gw, 'gateway_host', tx('Gateway sunucusu'), input(o.gateway_host, { maxlength: 255, placeholder: 'gateway.example.com' }), tx('Bu sürüm doğrudan bağlanır. RD Gateway alanını boş bırakın.'));
  row(gw, 'gateway_port', tx('Gateway portu'), input(o.gateway_port || 443, { type: 'number', min: 1, max: 65535 }));
  if (!isBulk) {
    row(gw, 'gateway_username', tx('Kullanıcı adı'), input(c.gateway_username, { maxlength: 300 }));
    row(gw, 'gateway_domain', 'Domain', input(c.gateway_domain, { maxlength: 200 }));
    row(gw, 'gateway_password', tx('Parola'), input('', { type: 'password', autocomplete: 'new-password', placeholder: c.has_gateway_password ? tx('•••••••• kayıtlı') : '' }));
    if (c.has_gateway_password) row(gw, 'clear_gateway_password', tx('Kayıtlı Gateway parolasını sil'), check(false));
  }
  pages.gateway = { title: 'RD Gateway', ic: 'vpn', node: gw };

  // ---- RemoteApp
  const ra = grid();
  row(ra, 'remote_app', 'Program', input(o.remote_app, { placeholder: '||notepad' }), tx('Bu sürüm tam masaüstü açar. Program alanını boş bırakın.'));
  row(ra, 'remote_app_dir', tx('Çalışma dizini'), input(o.remote_app_dir));
  row(ra, 'remote_app_args', tx('Parametreler'), input(o.remote_app_args));
  pages.remoteapp = { title: 'RemoteApp', ic: 'layers', node: ra };

  // ---- Gelişmiş
  const adv = grid();
  row(adv, 'security', tx('Güvenlik modu'), select(SECURITY, o.security), tx('Doğrudan bağlantıda Otomatik, NLA, NLA genişletilmiş veya TLS seçin.'));
  row(adv, 'cert_policy', tx('Bilinmeyen veya değişen RDP sunucu sertifikası'), select(CERTIFICATE_POLICIES, o.cert_policy ?? 'ask'),
    tx('Parmak izi yalnızca “Onayla ve bağlan” seçildiğinde kaydedilir.'));
  row(adv, 'console', tx('Konsol / yönetici oturumu (/admin)'), check(o.console));
  row(adv, 'initial_program', tx('Başlangıç programı'), input(o.initial_program));
  row(adv, 'wol_mac', 'Wake-on-LAN MAC', input(o.wol_mac, { placeholder: 'AA:BB:CC:DD:EE:FF' }), tx('Doluysa bağlanmadan önce sihirli paket gönderilir ve sunucunun açılması beklenir.'));
  row(adv, 'wol_broadcast', tx('WoL yayın adresi'), input(o.wol_broadcast, { placeholder: '255.255.255.255' }));
  row(adv, 'vm_id', tx('Hyper-V sanal makine kimliği'), input(o.vm_id, { maxlength: 36, placeholder: tx('Sanal makine GUID’i') }));
  if (!isBulk) {
    adv.append(el('label', {}, tx('Onaylı sertifika parmak izi')), el('div', { class: 'fp' }, c.cert_fingerprint || tx('Henüz onaylanmadı.')));
  }
  pages.advanced = { title: tx('Gelişmiş'), ic: 'shield', node: adv };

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

  const nav = el('nav', { class: 'props-nav', 'aria-label': tx('Bağlantı ayarları') });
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
      && !await confirmDialog(tx('Uzak bilgisayar, bağlantıda seçtiğiniz klasördeki dosyaları okuyabilir, değiştirebilir ve silebilir. Dosya aktarımı açılsın mı?'),
        { title: tx('Dosya aktarımı'), okLabel: tx('Etkinleştir') })) return false;
    if (options.printing && !c.options?.printing && (!isBulk || applied.has('printing'))
      && !await confirmDialog(tx('Uzak oturum yerel Windows yazıcılarına iş gönderebilecek. Yazıcı yönlendirme açılsın mı?'),
        { title: tx('Yazıcı yönlendirme'), okLabel: tx('Etkinleştir') })) return false;
    if (options.microphone && !c.options?.microphone && (!isBulk || applied.has('microphone'))
      && !await confirmDialog(tx('Bu bağlantı odaktayken uzak uygulama yerel mikrofondan ses alabilecek. Mikrofon açılsın mı?'),
        { title: tx('Mikrofon yönlendirme'), okLabel: tx('Etkinleştir') })) return false;
    if (isBulk) {
      const patch = profile ? { options: {} } : { ...bulk.scope, action: 'update', options: {} };
      for (const k of OPTION_KEYS) if (applied.has(k)) patch.options[k] = options[k];
      if (applied.has('credential_id')) { if (!profile) patch.set_credential = true; patch.credential_id = f.credential_id.value || null; }
      if (applied.has('favorite')) patch.favorite = f.favorite.checked;
      if (applied.has('style')) { patch.icon = styleIcon; patch.color = styleColor; }
      if (applied.has('folder_id')) patch.folder_id = f.folder_id.value || null;
      if (profile && applied.has('port')) patch.port = read(f.port);
      const changes = applied.has('port') || Object.keys(patch.options).length || applied.has('credential_id') || patch.favorite !== undefined
        || applied.has('style') || applied.has('folder_id');
      if (!changes) { toast(tx('Henüz uygulanacak alan işaretlenmedi.'), 'info'); return false; }
      if (profile) return profile.save(patch);
      if (!(await confirmDialog(`${bulk.ids.length}${tx(" bağlantıya yalnız işaretlediğiniz ayarlar uygulansın mı?")}`, { okLabel: tx('Uygula') }))) return false;
      const { count } = await post('/api/connections/bulk', patch);
      toast(`${count}${tx(" bağlantı güncellendi.")}`, 'ok');
      await app.reloadTree();
      return true;
    }
    const host = f.host.value.trim();
    if (!host) { show('general'); f.host.focus(); toast(tx('Sunucu adı zorunludur.'), 'warn'); return false; }
    const body = {
      name: f.name.value.trim() || host, host, port: Number(f.port.value) || 3389, folder_id: f.folder_id.value || null,
      credential_id: f.credential_id.value || null, options, color: styleColor, icon: styleIcon, favorite: f.favorite.checked,
      username: f.username.value, domain: f.domain.value, password: f.password.disabled ? null : f.password.value || null, clear_password: !!f.clear_password?.checked && !f.clear_password.disabled,
      gateway_username: f.gateway_username.value, gateway_domain: f.gateway_domain.value, gateway_password: f.gateway_password.value || null, clear_gateway_password: !!f.clear_gateway_password?.checked,
    };
    const saved = c.id ? await put(`/api/connections/${c.id}`, body) : await post('/api/connections', body);
    toast(tx('Bağlantı kaydedildi.'), 'ok');
    await app.reloadTree();
    app.selectOnly(`c:${saved.id}`);
    if (connectAfter) app.connect(saved.id);
    return true;
  }

  const title = profile ? profile.title : isBulk ? `${bulk.label}${tx(" — Toplu Özellikler (")}${bulk.ids.length})` : c.id ? `${c.name}${tx(" — Özellikler")}` : tx('Yeni RDP Bağlantısı');
  const dlg = openDialog({
    title, icon: isBulk ? 'layers' : 'remote', width: 960, body: el('div', { class: 'props session-properties' }, nav, panel),
    footLeft: c.last_connected_at ? el('span', { class: 'hint' }, `${tx("Son bağlantı: ")}${fmtDate(c.last_connected_at)}`) : null,
    buttons: [
      ...(!isBulk ? [{ label: tx('Kaydet ve bağlan'), icon: 'connect', onClick: () => save(true) }] : []),
      { label: tx('İptal') },
      { label: profile ? tx('Kaydet') : isBulk ? tx('Uygula') : tx('Tamam'), primary: true, onClick: () => save() },
    ],
  });
  dlg.body.style.padding = '0';
}
