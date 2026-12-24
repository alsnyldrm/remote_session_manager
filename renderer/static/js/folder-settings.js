import { tx } from './language.js';
import { api, state, post, put, del } from './api.js';
import { el, icon, openDialog, formDialog, confirmDialog, toast } from './ui.js';
import { connectionDialog } from './connection-dialog.js';
import { openSessionProperties } from './session-properties.js';

const byId = id => state.tree.folders.find(f => f.id === id);
const templates = () => state.tree.folder_templates ?? [];
const button = (label, glyph, action) => el('button', { type: 'button', class: 'btn sm',
  onclick: () => Promise.resolve().then(action).catch(e => toast(e.message, 'err')) }, icon(glyph, 'sm'), label);

function editor(app, protocol, title, patch, save, ids = []) {
  const profile = { title, patch: patch ?? { options: {} }, save };
  if (protocol === 'ssh') return openSessionProperties(app, null, { bulkIds: ids, profile });
  return connectionDialog(app, null, { bulk: { ids, label: title, profile } });
}

function editFolder(app, folder, protocol, source, refresh) {
  const scope = app.descendants([folder.id]);
  const ids = state.tree.connections.filter(c => scope.has(c.folder_id) && (c.protocol ?? 'rdp') === protocol).map(c => c.id);
  const title = folder.name + ' · ' + protocol.toUpperCase() + (source ? ' ← ' + source.name : '');
  return editor(app, protocol, title, source?.patch ?? folder.settings?.[protocol], async patch => {
    const count = ids.length;
    const warning = [patch.options.log_enabled && tx('Otomatik oturum kaydı açılacak.'),
      patch.options.drive && tx('Dosya aktarımı açılacak.'), patch.options.printing && tx('Yazıcı yönlendirme açılacak.'),
      patch.options.microphone && tx('Mikrofon yönlendirme açılacak.')].filter(Boolean).join(' ');
    if (!await confirmDialog([title, tx('İşaretli ayarlar klasöre kaydedilecek. Alt klasörler dahil güncellenecek bağlantı sayısı') + ' · ' + count,
      warning].filter(Boolean).join('\n'), { okLabel: tx('Uygula') })) return false;
    await put('/api/folders/' + folder.id + '/settings', { protocol, patch, count });
    await app.reloadTree();
    refresh?.();
    toast(tx('Klasör ayarları kaydedildi.') + ' ' + count + tx(' bağlantı güncellendi.'), 'ok');
    return true;
  }, ids);
}

async function pickSource(app, folder, inherit, refresh) {
  const choices = [];
  if (inherit) {
    for (let parent = byId(folder.parent_id); parent; parent = byId(parent.parent_id)) {
      for (const [protocol, patch] of Object.entries(parent.settings ?? {})) {
        choices.push({ name: app.folderPath(parent.id), protocol, patch });
      }
    }
  } else choices.push(...templates());
  if (!choices.length) {
    if (!inherit) return folderTemplates(app, folder, refresh);
    toast(tx('Üst klasörlerde kayıtlı SSH veya RDP ayarı yok.'), 'info');
    return;
  }
  const result = await formDialog({ title: inherit ? tx('Özellikleri yukarıdan al') : tx('Şablon ata'),
    icon: 'layers', width: 580, intro: tx('Hedef klasör') + ' · ' + app.folderPath(folder.id),
    fields: [{ name: 'source', label: inherit ? tx('Kaynak klasör') : tx('Klasör şablonu'), type: 'select',
      options: choices.map((t, i) => ({ value: i, label: t.protocol.toUpperCase() + ' · ' + t.name })) }],
    okLabel: tx('Gözden geçir') });
  if (!result) return;
  const source = choices[result.source];
  return editFolder(app, folder, source.protocol, source, refresh);
}

function editFolderSessions(app, folder, rows) {
  return openSessionProperties(app, null, {
    bulkIds: rows.map(row => row.id),
    folderName: folder.name,
  });
}

export function folderBulk(app, folder) {
  const scope = app.descendants([folder.id]);
  const rows = state.tree.connections.filter(c => scope.has(c.folder_id));
  const protocols = new Set(rows.map(c => c.protocol ?? 'rdp'));
  if (protocols.size === 1 && protocols.has('ssh')) return editFolderSessions(app, folder, rows);
  if (protocols.size === 1 && !protocols.has('serial')) return editFolder(app, folder, [...protocols][0]);
  openDialog({ title: folder.name, icon: 'layers', body: folderControls(app, folder.id),
    buttons: [{ label: tx('Kapat') }] });
}

export function folderActions(app, folder) {
  return [
    { label: tx('Özellikleri yukarıdan al'), icon: 'up', disabled: !folder.parent_id, action: () => pickSource(app, folder, true) },
    { label: tx('Şablon ata'), icon: 'layers', action: () => pickSource(app, folder, false) },
  ];
}

export function folderControls(app, id) {
  const panel = el('div', { class: 'folder-settings full' });
  function render() {
    const folder = byId(id);
    if (!folder) return;
    panel.replaceChildren(el('strong', {}, tx('Bağlantı özellikleri')));
    for (const protocol of ['ssh', 'rdp']) {
      const saved = folder.settings?.[protocol];
      const row = el('div', { class: 'folder-setting-row' }, button(protocol.toUpperCase(), protocol === 'ssh' ? 'terminal' : 'monitor',
        () => editFolder(app, folder, protocol, null, render)), el('span', { class: 'hint' }, saved ? tx('Kayıtlı') : tx('Varsayılan')));
      if (saved) row.append(button(tx('Sıfırla'), 'refresh', async () => {
        if (!await confirmDialog(tx('Klasör ayarları kaldırılsın mı? Mevcut bağlantılar korunur.'))) return;
        await api('DELETE', '/api/folders/' + id + '/settings', { protocol });
        await app.reloadTree();
        render();
      }));
      panel.append(row);
    }
    const inherit = button(tx('Özellikleri yukarıdan al'), 'up', () => pickSource(app, folder, true, render));
    inherit.disabled = !folder.parent_id;
    panel.append(el('div', { class: 'folder-setting-row' }, inherit, button(tx('Şablon ata'), 'layers', () => pickSource(app, folder, false, render))));
    const scope = app.descendants([id]);
    const rows = state.tree.connections.filter(c => scope.has(c.folder_id));
    const sshRows = rows.filter(row => row.protocol === 'ssh');
    if (sshRows.length) panel.append(button(tx('SSH bağlantılarını toplu düzenle'), 'props',
      () => editFolderSessions(app, folder, sshRows)));
    if (rows.length > 1 && sshRows.length !== rows.length) {
      panel.append(button(tx('Tek seferlik toplu düzenle'), 'props', () => app.editMany(rows)));
    }
  }
  render();
  return panel;
}

export function folderTemplates(app, folder = null, refresh = null) {
  const list = el('div', { class: 'folder-template-list' });
  async function edit(protocol, old) {
    const result = await formDialog({ title: protocol.toUpperCase() + ' · ' + tx('Klasör şablonu'),
      fields: [{ name: 'name', label: tx('Şablon adı'), value: old?.name }], okLabel: tx('Özellikler') });
    if (!result) return;
    const name = result.name.trim();
    if (!name || name.length > 100) return toast(tx('Şablon adı geçersiz.'), 'warn');
    return editor(app, protocol, name + ' · ' + protocol.toUpperCase(), old?.patch, async patch => {
      const data = { protocol, name, patch };
      if (old) await put('/api/folder-templates/' + old.id, data);
      else await post('/api/folder-templates', data);
      await app.reloadTree();
      render();
      return true;
    });
  }
  function render() {
    list.replaceChildren();
    if (!templates().length) list.append(el('p', { class: 'hint' }, tx('Yeni bir şablon oluşturmak için SSH veya RDP seçin.')));
    for (const template of templates()) {
      const row = el('div', { class: 'folder-setting-row' }, el('strong', {}, template.protocol.toUpperCase()),
        el('span', { class: 'template-name', title: template.name }, template.name));
      if (folder) row.append(button(tx('Şablon ata'), 'layers', () => editFolder(app, byId(folder.id), template.protocol, template, refresh)));
      row.append(button(tx('Düzenle'), 'edit', () => edit(template.protocol, template)),
        button(tx('Sil'), 'trash', async () => {
          if (!await confirmDialog(template.name + ' · ' + tx('Şablon silinsin mi? Atanmış ayarlar korunur.'), { danger: true, okLabel: tx('Sil') })) return;
          await del('/api/folder-templates/' + template.id);
          await app.reloadTree();
          render();
        }));
      list.append(row);
    }
  }
  render();
  const body = el('div', { class: 'folder-settings' },
    el('div', { class: 'folder-setting-row' }, button(tx('Yeni SSH şablonu'), 'plus', () => edit('ssh')),
      button(tx('Yeni RDP şablonu'), 'plus', () => edit('rdp'))),
    el('div', { class: 'hint' }, folder ? tx('Hedef klasör') + ' · ' + app.folderPath(folder.id) : tx('Atama yapmak için oturum listesinde bir klasör seçin.')),
    list, el('div', { class: 'hint' }, tx('Ayarlar klasöre kopyalanır. Şablonu düzenlemek önceki atamaları değiştirmez.')));
  openDialog({ title: tx('Klasör Şablonları'), icon: 'layers', width: 640, body, buttons: [{ label: tx('Kapat') }] });
}
