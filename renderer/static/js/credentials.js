import { tx, language } from './language.js';

import { state, get, post, put, del } from './api.js';
import { el, icon, openDialog, showMenu, toast, confirmDialog } from './ui.js';
import { sshKeySelect } from './ssh-keys.js';

const METHODS = { password: tx('Parola'), publickey: tx('SSH anahtarı'), keyboard: tx('Klavye etkileşimli'), ask: tx('Bağlanırken sor') };

export async function reloadCredentials() {
  state.credentials = await get('/api/credentials');
  return state.credentials;
}

export function credentialsFor(protocol) {
  return state.credentials.filter((row) => !row.protocol || row.protocol === protocol);
}

function credentialGroup(row, protocol) {
  if (row.protocol) return row.protocol === protocol;
  const assigned = state.tree.connections.filter((conn) => conn.credential_id === row.id);
  if (assigned.length) return assigned.some((conn) => (conn.protocol ?? 'rdp') === protocol);
  return protocol === ((row.key_id || (row.auth_method && row.auth_method !== 'password')) ? 'ssh' : 'rdp');
}

export function credentialForm(app, cred = null, protocol = null) {
  const c = cred || {};
  const editableProtocol = !c.id && !protocol;
  const type = el('select', { 'aria-label': tx('Bağlantı türü') },
    el('option', { value: 'ssh' }, 'SSH'), el('option', { value: 'rdp' }, 'RDP'));
  type.value = c.protocol || protocol || (c.key_id ? 'ssh' : 'rdp');
  const name = el('input', { maxlength: 200, 'aria-label': tx('Görünen ad'), value: c.name || '', autofocus: !editableProtocol });
  const user = el('input', { maxlength: 300, 'aria-label': tx('Kullanıcı adı'), value: c.username || '', autocomplete: 'off' });
  const domain = el('input', { maxlength: 200, 'aria-label': tx('Etki alanı'), value: c.domain || '', autocomplete: 'off' });
  const pw = el('input', { type: 'password', maxlength: 1000, autocomplete: 'new-password', 'aria-label': tx('Parola'),
    placeholder: c.has_password ? tx('Değiştirmek için yeni parola girin') : '' });
  const clear = el('input', { type: 'checkbox' });
  const choice = (value, label) => el('option', { value }, label);
  const method = el('select', { 'aria-label': tx('SSH yöntemi') }, ...Object.entries(METHODS).map(([key, label]) => choice(key, label)));
  method.value = c.auth_method || 'password';
  const key = sshKeySelect(app, c.key_id);
  const domainLabel = el('label', {}, tx('Etki alanı'));
  const sshMethod = el('label', {}, tx('SSH yöntemi'));
  const sshKey = el('label', {}, tx('SSH kullanıcı anahtarı'));
  function refresh() {
    const ssh = type.value === 'ssh';
    domainLabel.hidden = domain.hidden = ssh;
    sshMethod.hidden = method.hidden = !ssh;
    sshKey.hidden = key.hidden = !ssh || method.value !== 'publickey';
  }
  type.addEventListener('change', refresh);
  method.addEventListener('change', refresh);
  refresh();
  return new Promise((resolve) => {
    openDialog({ title: c.id ? c.name + tx(' — Kimlik Bilgisi') : tx('Yeni Kimlik Bilgisi'), icon: 'key', width: 520,
      body: el('div', { class: 'form-grid' },
        ...(editableProtocol ? [el('label', {}, tx('Bağlantı türü')), type] : []),
        el('label', {}, tx('Görünen ad')), name, el('label', {}, tx('Kullanıcı adı')), user, domainLabel, domain,
        sshMethod, method, sshKey, key, el('label', {}, tx('Parola')), pw,
        ...(c.has_password ? [el('span'), el('label', { class: 'check-row' }, clear, tx('Kayıtlı parolayı sil'))] : [])),
      buttons: [{ label: tx('İptal') }, { label: tx('Kaydet'), primary: true, onClick: async () => {
        if (!name.value.trim()) { toast(tx('Görünen ad zorunludur.'), 'warn'); return false; }
        const isSsh = type.value === 'ssh';
        if (isSsh && method.value === 'publickey' && !key.value) { toast(tx('Bir SSH anahtarı seçin.'), 'warn'); return false; }
        const payload = { name: name.value.trim(), username: user.value, password: pw.value || null, clear_password: clear.checked };
        if (!c.id) payload.protocol = type.value;
        if (isSsh) Object.assign(payload, { auth_method: method.value, key_id: method.value === 'publickey' ? key.value : null });
        else payload.domain = domain.value;
        const saved = c.id ? await put('/api/credentials/' + c.id, payload) : await post('/api/credentials', payload);
        await reloadCredentials();
        app.renderCredentials();
        toast(tx('Kimlik bilgisi kaydedildi.'), 'ok');
        resolve(saved);
      } }],
      onClose: () => resolve(null),
    });
  });
}

export async function deleteCredential(app, cred) {
  const used = state.tree.connections.filter((x) => x.credential_id === cred.id).length;
  const assignments = used ? ' ' + used + tx(' bağlantının kimlik ataması kaldırılacak.') : '';
  if (!await confirmDialog('“' + cred.name + tx('” kalıcı olarak silinsin mi?') + assignments,
    { danger: true, okLabel: tx('Sil') })) return;
  await del('/api/credentials/' + cred.id);
  await reloadCredentials();
  await app.reloadTree();
  toast(tx('Kimlik bilgisi silindi.'), 'ok');
}

function findRows(protocol, query) {
  return state.credentials.filter((c) => credentialGroup(c, protocol) && c.name.toLocaleLowerCase(language).includes(query));
}

export function credentialManager(app, { initial = 'ssh', onChange = null } = {}) {
  let current = initial;
  const nav = el('div', { class: 'seg', 'aria-label': tx('Kimlik bilgisi türü') });
  const view = el('div', { class: 'credential-manager-view' });
  for (const [type, label] of [['ssh', 'SSH'], ['rdp', 'RDP']]) {
    nav.append(el('button', { type: 'button', class: 'btn', dataset: { type }, onclick: () => { current = type; draw(); } }, label));
  }
  const button = (label, ic, fn, primary = false) => el('button', {
    type: 'button', title: label, 'aria-label': label, class: primary ? 'btn sm primary' : 'tb-btn sm',
    onclick: () => fn().catch((error) => toast(error.message, 'err')),
  }, icon(ic), primary ? label : null);
  async function afterChange() {
    await onChange?.();
    draw();
  }
  function draw() {
    for (const button of nav.children) {
      button.classList.toggle('primary', button.dataset.type === current);
      button.setAttribute('aria-pressed', String(button.dataset.type === current));
    }
    const protocol = current;
    const search = el('input', { type: 'search', class: 'field-input', 'aria-label': tx('Görünen ada göre ara'), placeholder: tx('Görünen ada göre ara…') });
    const rows = el('tbody');
    const edit = async (row) => { if (await credentialForm(app, row, protocol)) await afterChange(); };
    function drawRows() {
      rows.replaceChildren(...findRows(protocol, search.value.trim().toLocaleLowerCase(language)).map((row) => {
        const tr = el('tr', {}, el('td', {}, icon('key'), ' ', row.name), el('td', { class: 'actions' },
          button(tx('Düzenle'), 'edit', () => edit(row)),
          button(tx('Çoğalt'), 'duplicate', async () => {
            await post('/api/auth-profiles/' + row.id + '/duplicate', {});
            await reloadCredentials();
            app.renderCredentials();
            await afterChange();
          }),
          button(tx('Sil'), 'trash', async () => { await deleteCredential(app, row); await afterChange(); })));
        tr.addEventListener('dblclick', () => edit(row).catch((error) => toast(error.message, 'err')));
        return tr;
      }));
      if (!rows.children.length) rows.append(el('tr', {}, el('td', { colspan: 2, class: 'hint' }, tx('Kayıtlı kimlik bilgisi yok.'))));
    }
    search.addEventListener('input', drawRows);
    drawRows();
    view.replaceChildren(el('div', { class: 'list-toolbar' }, button(tx('Yeni kimlik bilgisi'), 'plus', () => edit(null), true), search),
      el('div', { class: 'table-wrap' }, el('table', { class: 'grid' },
        el('thead', {}, el('tr', {}, el('th', {}, tx('Görünen ad')), el('th', {}, tx('İşlemler')))), rows)));
  }
  draw();
  openDialog({ title: tx('Kimlik Bilgisi Yöneticisi'), icon: 'key', width: 940,
    body: el('div', {}, nav, view), buttons: [{ label: tx('Kapat') }] });
}

export function renderCredentialSidebar(app, box, filter) {
  const command = (label, ic, onclick) => el('button', {
    type: 'button', class: 'tb-btn sm', title: label, 'aria-label': label, onclick,
  }, icon(ic));
  const groups = ['ssh', 'rdp'].map((protocol) => {
    const rows = findRows(protocol, filter).map((cred) => {
      const edit = () => credentialForm(app, cred, protocol);
      const row = el('button', { type: 'button', class: 'tree-row session credential-row', title: cred.name },
        icon('user', 'sm'), el('span', { class: 'name' }, cred.name));
      row.addEventListener('dblclick', edit);
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const selected = app.selectedConnections();
        showMenu(event.clientX, event.clientY, [
          { label: tx('Düzenle…'), icon: 'edit', action: edit },
          { label: tx('Seçili bağlantılara ata'), icon: 'link',
            disabled: !selected.length || selected.some((item) => (item.protocol ?? 'rdp') !== protocol),
            action: () => app.bulkConn(selected, { set_credential: true, credential_id: cred.id }) },
          { label: tx('Sil'), icon: 'trash', danger: true, action: () => deleteCredential(app, cred) },
        ]);
      });
      return row;
    });
    return el('section', { class: 'credential-group', 'aria-label': protocol.toUpperCase() },
      el('div', { class: 'credential-group-title' }, el('strong', {}, protocol.toUpperCase()),
        command(tx('Yeni ') + protocol.toUpperCase() + tx(' kimliği'), 'plus', () => credentialForm(app, null, protocol))),
      ...rows);
  });
  box.replaceChildren(...groups);
}

