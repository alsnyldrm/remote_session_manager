import { tx } from './language.js';
import { state, get, post, put, del, api } from './api.js';
import { el, icon, openDialog, confirmDialog, formDialog, toast, copyText, downloadBlob, pickFile, fmtDate } from './ui.js';

export function sshKeySelect(app, initial = '') {
  const add = '__new_ssh_key';
  const select = el('select', { 'aria-label': tx('SSH kullanıcı anahtarı') });
  let value = initial;
  function refresh() {
    select.replaceChildren(el('option', { value: '' }, tx('Anahtar seçin')),
      ...state.keys.map((key) => el('option', { value: key.id }, key.name)), el('option', { value: add }, tx('Yeni anahtar ekle…')));
    select.value = state.keys.some((key) => key.id === value) ? value : '';
    value = select.value;
  }
  select.addEventListener('input', (event) => { if (select.value === add) event.stopImmediatePropagation(); });
  select.addEventListener('change', async () => {
    if (select.value !== add) { value = select.value; return; }
    select.value = value;
    const selected = await pickKey(app, value);
    if (selected) value = selected.id;
    refresh();
    if (selected && select.isConnected) select.dispatchEvent(new Event('input', { bubbles: true }));
  });
  refresh();
  return select;
}

function pickKey(app, selectedId) {
  const { body, selected } = keyManagerPanel(app, selectedId);
  return new Promise((resolve) => {
    openDialog({ title: tx('SSH Anahtarı Ekle'), icon: 'key', width: 940, body,
      buttons: [{ label: tx('İptal') }, { label: tx('Anahtarı seç'), primary: true, onClick: () => {
        const key = selected();
        if (!key) { toast(tx('Bir SSH anahtarı seçin.'), 'warn'); return false; }
        resolve(key);
        return true;
      } }],
      onClose: () => resolve(null) });
  });
}

function keyManagerPanel(app, selectedId) {
  let selected = selectedId;
  const tbody = el('tbody');
  const pub = el('textarea', { class: 'pubkey', readonly: true, placeholder: tx('Bir anahtar seçin; ortak anahtar (public key) burada görünür. Sunucuda ~/.ssh/authorized_keys dosyasına ekleyin.') });
  const render = () => {
    tbody.replaceChildren(...state.keys.map((k) => {
      const tr = el('tr', { class: selected === k.id ? 'selected' : '' },
        el('td', {}, icon('key', 'sm'), ' ', k.name),
        el('td', { class: 'mono' }, k.key_type),
        el('td', {}, k.bits || '—'),
        el('td', { class: 'mono' }, k.fingerprint),
        el('td', {}, el('span', { class: `pill ${k.usage ? 'pri' : ''}` }, `${k.usage}${tx(" oturum")}`)),
        el('td', {}, fmtDate(k.created_at)));
      tr.addEventListener('click', () => { selected = k.id; pub.value = k.public_key; render(); });
      tr.addEventListener('dblclick', () => assign());
      return tr;
    }));
    if (!state.keys.length) tbody.append(el('tr', {}, el('td', { colspan: 6, style: { textAlign: 'center', padding: '24px', color: 'var(--muted)' } }, tx('Henüz anahtar yok. "Oluştur" veya "İçe aktar" ile ekleyin.'))));
  };
  const reload = async () => {
    state.keys = await get('/api/keys');
    pub.value = cur()?.public_key || '';
    render();
    app.renderCredentials();
  };
  const cur = () => state.keys.find((k) => k.id === selected);
  const need = () => { const k = cur(); if (!k) toast(tx('Önce bir anahtar seçin.'), 'warn'); return k; };

  async function generate() {
    const v = await formDialog({
      title: tx('Yeni Kullanıcı Anahtarı Oluştur'), icon: 'key', okLabel: tx('Oluştur'),
      fields: [
        { name: 'name', label: tx('Anahtar adı'), value: `id_${new Date().toISOString().slice(0, 10)}` },
        { name: 'type', label: tx('Anahtar türü'), type: 'select', value: 'ed25519', options: [
          { value: 'ed25519', label: tx('ED25519 (önerilen)') }, { value: 'ecdsa-256', label: 'ECDSA 256' }, { value: 'ecdsa-384', label: 'ECDSA 384' },
          { value: 'ecdsa-521', label: 'ECDSA 521' }, { value: 'rsa-2048', label: 'RSA 2048' }, { value: 'rsa-3072', label: 'RSA 3072' }, { value: 'rsa-4096', label: 'RSA 4096' }] },
        { name: 'comment', label: tx('Açıklama (comment)'), value: tx('Yerel profil') },
      ],
      intro: tx('Anahtar bu bilgisayarda üretilir ve özel kısmı kasanızda şifreli saklanır.'),
    });
    if (!v) return;
    const k = await post('/api/keys/generate', v);
    toast(`"${k.name}${tx("\" oluşturuldu.")}`, 'ok');
    selected = k.id;
    await reload();
    pub.value = k.public_key;
  }

  async function importKey() {
    const textarea = el('textarea', { class: 'field-input', rows: 9, 'aria-label': tx('Özel anahtar'), placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----' });
    const name = el('input', { class: 'field-input', 'aria-label': tx('Anahtar adı'), placeholder: tx('Anahtar adı') });
    const pass = el('input', { class: 'field-input', type: 'password', 'aria-label': tx('Anahtar parolası'), placeholder: tx('Passphrase (varsa)'), autocomplete: 'new-password' });
    const fileBtn = el('button', { class: 'btn sm', type: 'button' }, icon('upload'), tx('Dosyadan seç…'));
    fileBtn.addEventListener('click', async () => {
      const file = await pickFile();
      if (!file) return;
      if (file.size > 200000) { toast(tx('Dosya çok büyük.'), 'err'); return; }
      textarea.value = await file.text();
      if (!name.value) name.value = file.name.replace(/\.(pem|key|ppk)$/i, '');
    });
    openDialog({
      title: tx('Anahtar İçe Aktar'), icon: 'import', width: 560,
      body: el('div', { class: 'form-grid' },
        el('label', {}, tx('Ad')), name,
        el('label', {}, tx('Özel anahtar')), el('div', {}, textarea, el('div', { style: { marginTop: '6px' } }, fileBtn)),
        el('label', {}, 'Passphrase'), pass,
        el('div', { class: 'full hint' }, tx('OpenSSH, PEM (RSA/EC), PKCS#8 ve PuTTY (.ppk) desteklenir. Passphrase yalnız içe aktarırken kullanılır; anahtar kasanızda şifreli tutulur.'))),
      onClose: () => { textarea.value = ''; pass.value = ''; },
      buttons: [{ label: tx('İptal') }, {
        label: tx('İçe aktar'), primary: true, onClick: async () => {
          if (!name.value.trim()) { toast(tx('Ad zorunlu.'), 'err'); return false; }
          const k = await post('/api/keys/import', { name: name.value.trim(), private_key: textarea.value, passphrase: pass.value || null });
          toast(`"${k.name}${tx("\" içe aktarıldı.")}`, 'ok');
          selected = k.id;
          await reload();
          pub.value = k.public_key;
          return true;
        },
      }],
    });
  }

  async function rename() {
    const k = need(); if (!k) return;
    const v = await formDialog({ title: tx('Anahtarı Yeniden Adlandır'), fields: [{ name: 'name', label: tx('Ad'), value: k.name }, { name: 'comment', label: tx('Açıklama'), value: k.comment }] });
    if (!v) return;
    await put(`/api/keys/${k.id}`, v);
    await reload();
  }

  async function remove() {
    const k = need(); if (!k) return;
    if (!(await confirmDialog(`"${k.name}${tx("\" anahtarı kalıcı olarak silinsin mi?")}${k.usage ? `\n\n${k.usage}${tx(" oturum bu anahtarı kullanıyor; bu oturumlarda anahtar bağlantısı kaldırılacak.")}` : ''}`, { danger: true, okLabel: tx('Sil') }))) return;
    await del(`/api/keys/${k.id}`);
    selected = null;
    pub.value = '';
    await reload();
    await app.reloadTree();
  }

  async function exportPrivate() {
    const k = need(); if (!k) return;
    const v = await formDialog({
      title: tx('Özel Anahtarı Dışa Aktar'), icon: 'warning', okLabel: tx('Dışa aktar'),
      intro: tx('Güvenlik için Kasa şifreniz yeniden doğrulanır ve dosya sizin belirlediğiniz passphrase ile şifrelenir.'),
      fields: [{ name: 'pin', label: tx('Kasa şifresi'), type: 'password' }, { name: 'passphrase', label: tx('Yeni passphrase (en az 12)'), type: 'password' }],
    });
    if (!v) return;
    const res = await api('POST', `/api/keys/${k.id}/export`, v, { raw: true });
    downloadBlob(k.name, await res.blob());
  }

  async function assign() {
    const k = need(); if (!k) return;
    await assignKeyDialog(app, k);
    await reload();
  }

  const btn = (ic, label, fn, primary = false) => { const b = el('button', { class: `btn sm ${primary ? 'primary' : ''}` }, icon(ic), label); b.addEventListener('click', () => fn().catch((e) => toast(e.message, 'err'))); return b; };
  const body = el('div', {},
    el('div', { class: 'list-toolbar' },
      btn('plus', tx('Oluştur'), generate, true), btn('import', tx('İçe aktar'), importKey),
      btn('link', tx('Oturumlara ata'), assign), btn('edit', tx('Yeniden adlandır'), rename),
      btn('copy', tx('Ortak anahtarı kopyala'), async () => { const k = need(); if (k) copyText(k.public_key); }),
      btn('download', tx('.pub indir'), async () => { const k = need(); if (k) downloadBlob(`${k.name}.pub`, k.public_key + '\n'); }),
      btn('export', tx('Özel anahtarı dışa aktar'), exportPrivate),
      el('span', { class: 'grow' }), btn('trash', tx('Sil'), remove)),
    el('div', { class: 'table-wrap', style: { maxHeight: '36vh' } }, el('table', { class: 'grid' },
      el('thead', {}, el('tr', {}, ...[tx('Ad'), tx('Tür'), 'Bit', tx('Parmak izi (SHA256)'), tx('Kullanım'), tx('Oluşturulma')].map((h) => el('th', {}, h)))), tbody)),
    el('div', { style: { marginTop: '12px' } }, el('label', { class: 'hint' }, tx('Ortak anahtar (authorized_keys satırı)')), pub));
  pub.value = cur()?.public_key || '';
  render();
  return { body, selected: cur };
}

async function assignKeyDialog(app, key, preselect = null) {
  const chosen = new Set(preselect || state.tree.sessions.filter((s) => s.key_id === key.id).map((s) => s.id));
  const filter = el('input', { class: 'field-input', placeholder: tx('Filtrele…') });
  const user = el('input', { class: 'field-input', placeholder: tx('Kullanıcı adı (boş = değiştirme)'), style: { maxWidth: '260px' } });
  const list = el('tbody');
  const draw = () => {
    const q = filter.value.toLowerCase();
    list.replaceChildren(...state.tree.sessions.filter((s) => !q || `${s.name} ${s.host}`.toLowerCase().includes(q)).map((s) => {
      const cb = el('input', { type: 'checkbox', checked: chosen.has(s.id) });
      cb.addEventListener('change', () => (cb.checked ? chosen.add(s.id) : chosen.delete(s.id)));
      return el('tr', {}, el('td', {}, cb), el('td', {}, s.name), el('td', { class: 'mono' }, `${s.host}:${s.port}`), el('td', {}, s.username || '—'),
        el('td', {}, s.key_id === key.id ? el('span', { class: 'pill pri' }, tx('bu anahtar')) : (s.key_id ? el('span', { class: 'pill' }, tx('başka anahtar')) : '')));
    }));
  };
  filter.addEventListener('input', draw);
  const all = el('input', { type: 'checkbox' });
  all.addEventListener('change', () => { state.tree.sessions.forEach((s) => (all.checked ? chosen.add(s.id) : chosen.delete(s.id))); draw(); });
  draw();
  return new Promise((resolve) => {
    openDialog({
      title: `"${key.name}${tx("\" anahtarını oturumlara bağla")}`, icon: 'link', width: 760,
      body: el('div', {}, el('div', { class: 'list-toolbar' }, filter, user),
        el('div', { class: 'table-wrap', style: { maxHeight: '46vh' } }, el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, el('th', {}, all), el('th', {}, tx('Oturum')), el('th', {}, tx('Ana makine')), el('th', {}, tx('Kullanıcı')), el('th', {}, ''))), list))),
      buttons: [{ label: tx('İptal'), onClick: () => resolve(false) }, {
        label: tx('Bağla'), primary: true, onClick: async () => {
          if (!chosen.size) { toast(tx('En az bir oturum seçin.'), 'warn'); return false; }
          const r = await post(`/api/keys/${key.id}/assign`, { session_ids: [...chosen], username: user.value || null });
          toast(`${r.count}${tx(" oturum \"")}${key.name}${tx("\" anahtarına bağlandı.")}`, 'ok');
          await app.reloadTree();
          resolve(true);
          return true;
        },
      }],
    });
  });
}


