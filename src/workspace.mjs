import { tx } from '../renderer/static/js/language.js';
import { SHELL_OPTIONS, shellOptions, serialPath } from './shell/options.mjs';
import { automation, publicAutomation, shellSpace, validateShell } from './shell/data.mjs';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { open, openText, seal, sealText } from './crypto.mjs';
import { readCsv } from './csv.mjs';
import { requireValue, UserError } from './errors.mjs';
import { palettesOf, validatePalettes, validPaletteId } from './palettes.mjs';
import { validateTerminalPalettes } from './shell/palettes.mjs';

export const OPTIONS = Object.freeze({
  security: 'any', cert_policy: 'ask', authentication: 'saved', console: false, keyboard: 'tr-tr-qwerty', color_depth: 32, resize: 'display-update',
  drive: false, smartcard: false, printing: false, audio: true, microphone: false, clipboard: true,
  wallpaper: false, font_smoothing: true, gfx: false, multimon: false, gateway_host: '', gateway_port: 443,
  remote_app: '', remote_app_dir: '', remote_app_args: '', initial_program: '', wol_mac: '', wol_broadcast: '', vm_id: '', description: '',
});
const CHOICES = {
  authentication: ['saved', 'smartcard'],
  security: ['any', 'nla', 'nla-ext', 'tls', 'rdp', 'vmconnect'],
  cert_policy: ['reject', 'ask', 'accept'],
  keyboard: ['tr-tr-qwerty', 'en-us-qwerty', 'en-gb-qwerty', 'de-de-qwertz', 'fr-fr-azerty', 'de-ch-qwertz',
    'es-es-qwerty', 'it-it-qwerty', 'ja-jp-qwerty', 'pt-br-qwerty', 'sv-se-qwerty', 'failsafe'],
  color_depth: [8, 16, 24, 32],
  resize: ['display-update', 'none'],
};
const FIELDS = ['username', 'domain', 'password'];
const CONN_FIELDS = [...FIELDS, 'gateway_username', 'gateway_domain', 'gateway_password'];
const COLOR = /^(?:#[a-f0-9]{6})?$/i;
const ICON = /^[a-z0-9_-]{0,48}$/;
const PINNED = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sortByName = (a, b) => a.name.localeCompare(b.name, 'tr');
export const emptySpace = () => ({ credentials: [], folders: [], connections: [], recordings: [] });

function str(value, max, message, { trim = true, required = false } = {}) {
  requireValue(typeof value === 'string' && value.length <= max && !value.includes('\0'), message);
  const result = trim ? value.trim() : value;
  requireValue(!required || result.length > 0, message);
  return result;
}

function int(value, min, max, message) {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  requireValue(Number.isSafeInteger(parsed) && parsed >= min && parsed <= max, message);
  return parsed;
}

export function hostname(value) {
  const host = str(value, 255, tx('Sunucu adı veya IP adresi geçersiz.'), { required: true });
  const unwrapped = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  requireValue(isIP(unwrapped) || /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(unwrapped), tx('Sunucu adı veya IP adresi geçersiz.'));
  return unwrapped;
}

function style(body, current = {}) {
  const color = body.color ?? current.color ?? '';
  const icon = body.icon ?? current.icon ?? '';
  requireValue(typeof color === 'string' && COLOR.test(color), tx('Renk kodu geçersiz.'));
  requireValue(typeof icon === 'string' && ICON.test(icon), tx('Simge adı geçersiz.'));
  return { color, icon };
}

function options(incoming, current = OPTIONS) {
  requireValue(incoming == null || (typeof incoming === 'object' && !Array.isArray(incoming)), tx('Bağlantı seçenekleri geçersiz.'));
  const result = { ...OPTIONS, ...current };
  for (const [key, fallback] of Object.entries(OPTIONS)) {
    const value = incoming?.[key];
    if (value === undefined) continue;
    if (typeof fallback === 'boolean') {
      requireValue(typeof value === 'boolean', tx('Bağlantı seçenekleri geçersiz.'));
      result[key] = value;
    } else if (key === 'gateway_port') {
      result[key] = int(value, 1, 65535, tx('Gateway portu geçersiz.'));
    } else {
      const cleaned = typeof fallback === 'number'
        ? int(value, 1, 64, tx('Renk derinliği geçersiz.'))
        : str(value, 500, tx('Bağlantı seçeneği çok uzun.'));
      requireValue(!CHOICES[key] || CHOICES[key].includes(cleaned), tx('Bağlantı seçeneği desteklenmiyor.'));
      result[key] = cleaned;
    }
  }
  requireValue(result.authentication !== 'smartcard' || ['any', 'nla', 'nla-ext', 'tls'].includes(result.security),
    tx('Akıllı kartla giriş için Otomatik, NLA, NLA genişletilmiş veya TLS güvenliğini seçin.'));
  if (result.gateway_host) result.gateway_host = hostname(result.gateway_host);
  if (result.vm_id) requireValue(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.vm_id), tx('VMConnect makine kimliği geçersiz.'));
  if (result.wol_broadcast) requireValue(isIP(result.wol_broadcast) === 4, tx('Wake-on-LAN yayın adresi IPv4 olmalıdır.'));
  if (result.wol_mac) requireValue(/^(?:[a-f0-9]{2}([:-]))(?:[a-f0-9]{2}\1){4}[a-f0-9]{2}$|^[a-f0-9]{12}$/i.test(result.wol_mac), tx('Wake-on-LAN MAC adresi geçersiz.'));
  requireValue(!(result.multimon && result.remote_app), tx('Çoklu monitör ile RemoteApp ayrı ayrı kullanılabilir.'));
  return result;
}

function fieldContext(profileId, id, field) {
  return JSON.stringify(['record', profileId, id, field]);
}

function fieldLimit(name) { if (name === 'automation') return 800000; return name.endsWith('password') ? 1000 : name.endsWith('domain') ? 200 : 300; }

function newFields(key, profileId, id, body, current = {}, names) {
  const next = { ...current };
  for (const field of names) {
    const secret = field.endsWith('password');
    if (secret && body['clear_' + field] === true) { delete next[field]; continue; }
    if (body[field] == null || (secret && body[field] === '')) continue;
    const value = str(body[field], fieldLimit(field),
      tx('Kimlik bilgisi alanı geçersiz.'), { trim: false });
    if (value) next[field] = sealText(key, fieldContext(profileId, id, field), value);
    else delete next[field];
  }
  return next;
}

export function rekeyRecord(row, source, target, passwords) {
  const secrets = {};
  for (const [field, blob] of Object.entries(row.secrets)) {
    if (!passwords && (field.endsWith('password') || field === 'private_key' || field === 'automation')) continue;
    const clear = open(source.key, fieldContext(source.doc.profile.id, row.id, field), Buffer.from(blob, 'base64'));
    try { secrets[field] = seal(target.key, fieldContext(target.doc.profile.id, row.id, field), clear).toString('base64'); }
    finally { clear.fill(0); }
  }
  return { ...row, secrets };
}

export function validateTransferWorkspace({ doc, key }) {
  const invalid = tx('Dosyanın çalışma alanı verileri geçersiz.');
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const id = (value) => typeof value === 'string' && ID.test(value);
  const stamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const { profile, space } = doc;
  requireValue(id(profile.id) && object(profile.prefs) && (profile.avatar == null
    || (typeof profile.avatar === 'string' && profile.avatar.length <= 1024 * 1024
      && /^[A-Za-z0-9+/]+={0,2}$/.test(profile.avatar))), invalid);
  const { tree_expanded, ui_palette, vault_timeout, vault_lock_on_system, timezone } = profile.prefs;
  validatePalettes(space);
  validateTerminalPalettes(space);
  const palettes = new Set(palettesOf(space).map((row) => row.id));
  requireValue((tree_expanded == null || (Array.isArray(tree_expanded) && tree_expanded.every((value) => typeof value === 'string')))
    && (ui_palette == null || validPaletteId(ui_palette))
    && (vault_lock_on_system == null || typeof vault_lock_on_system === 'boolean')
    && (vault_timeout == null || (Number.isInteger(vault_timeout) && vault_timeout >= 0 && vault_timeout <= 1440)), invalid);
  if (timezone != null) {
    requireValue(typeof timezone === 'string' && timezone.length <= 100, invalid);
    try { new Intl.DateTimeFormat('tr-TR', { timeZone: timezone }); }
    catch { throw new UserError(400, tx('Dosyadaki saat dilimi geçersiz.')); }
  }
  const ids = new Set();
  for (const rows of [space.folders, space.credentials, space.connections, space.recordings]) {
    for (const row of rows) {
      requireValue(id(row?.id) && !ids.has(row.id), invalid);
      ids.add(row.id);
    }
  }
  const folders = new Set(space.folders.map((row) => row.id));
  const credentials = new Set(space.credentials.map((row) => row.id));
  requireValue(Array.isArray(space.folder_templates ?? []), invalid);
  for (const template of space.folder_templates ?? []) {
    requireValue(id(template?.id) && !ids.has(template.id), invalid);
    ids.add(template.id);
    str(template.name, 100, invalid, { required: true });
    template.patch = folderPatch(template.protocol, template.patch);
  }
  const children = new Map();
  for (const row of space.folders) {
    requireValue(row.settings === undefined || object(row.settings), invalid);
    for (const [protocol, patch] of Object.entries(row.settings ?? {})) row.settings[protocol] = folderPatch(protocol, patch);
    str(row.name, 200, invalid, { required: true });
    requireValue(row.parent_id == null || folders.has(row.parent_id), invalid);
    const parent = row.parent_id ?? null;
    const group = children.get(parent) ?? [];
    group.push(row.id);
    children.set(parent, group);
    style(row);
    int(row.sort ?? 0, -1000000, 1000000, invalid);
  }
  const queue = children.get(null) ?? [];
  for (let index = 0; index < queue.length; index++) {
    for (const child of children.get(queue[index]) ?? []) queue.push(child);
  }
  requireValue(queue.length === folders.size, tx('Dosyadaki klasör ağacı geçersiz.'));

  for (const row of space.connections) {
    str(row.name, 200, invalid, { required: true });
    requireValue(['rdp','ssh','serial'].includes(row.protocol ?? 'rdp'), invalid);
    if(row.protocol==='serial') serialPath(row.host); else hostname(row.host);
    int(row.port, 1, 65535, invalid);
    requireValue(object(row.options), invalid);
    if((row.protocol??'rdp')==='rdp') options(row.options); else shellOptions(row.options);
    requireValue((row.folder_id == null || folders.has(row.folder_id))
      && (row.palette_id == null || palettes.has(row.palette_id))
      && (row.credential_id == null || credentials.has(row.credential_id)) && (row.last_connected_at == null || stamp(row.last_connected_at))
      && (row.cert_fingerprint == null || (typeof row.cert_fingerprint === 'string' && PINNED.test(row.cert_fingerprint))), invalid);
    style(row);
    int(row.sort ?? 0, -1000000, 1000000, invalid);
  }
  for (const row of space.credentials) {
    str(row.name, 200, invalid, { required: true });
    requireValue(row.protocol == null || ['rdp', 'ssh'].includes(row.protocol), invalid);
  }
  for (const row of space.recordings) {
    requireValue(typeof row.title === 'string' && stamp(row.at)
      && Number.isSafeInteger(row.frames) && Number.isSafeInteger(row.duration), invalid);
  }
  for (const [rows, names] of [[space.connections, CONN_FIELDS], [space.credentials, FIELDS]]) {
    for (const row of rows) {
      requireValue(object(row.secrets), invalid);
      for (const [name, blob] of Object.entries(row.secrets)) {
        requireValue((names.includes(name) || (name === 'automation' && row.protocol !== 'rdp')) && typeof blob === 'string' && blob.length <= (name==='automation'?1100000:5000), invalid);
        let value;
        try { value = openText(key, fieldContext(profile.id, row.id, name), blob); }
        catch { throw new UserError(400, tx('Dosyadaki kayıtlı kimlik bilgileri doğrulanamadı.')); }
        str(value, fieldLimit(name), invalid, { trim: false });
      }
    }
  }
  validateShell(space,key,profile.id);
  for(const row of space.connections)if(row.protocol && row.protocol!=='rdp'){
    if(row.key_id)requireValue(shellSpace(space).keys.some(k=>k.id===row.key_id),invalid);
    if(row.jump_session_id)requireValue(space.connections.some(c=>c.id===row.jump_session_id&&c.protocol==='ssh'),invalid);
    if(row.secrets.automation){const a=JSON.parse(openText(key,fieldContext(profile.id,row.id,'automation'),row.secrets.automation));requireValue(Array.isArray(a.login_rules)&&typeof a.login_script==='string',invalid);}
  }
}

function fields(key, profileId, record, names, includeSecrets = false) {
  const result = {};
  for (const field of names) {
    const blob = record.secrets[field];
    if (field.endsWith('password') && !includeSecrets) {
      result[field] = '';
      result['has_' + field] = Boolean(blob);
    } else {
      result[field] = blob ? openText(key, fieldContext(profileId, record.id, field), blob) : '';
    }
  }
  return result;
}

function publicRecord(key, uid, row, names) {
  const { secrets, ...record } = row;
  return { ...record, protocol:record.host ? record.protocol ?? 'rdp' : record.protocol, ...fields(key, uid, row, names), ...(record.host ? publicAutomation(row,key,uid) : {}) };
}

function find(rows, id, type = tx('Kayıt')) {
  const row = rows.find((candidate) => candidate.id === id);
  requireValue(row, type + tx(' bulunamadı.'), 404);
  return row;
}

function inFolder(space, id) { return id ? find(space.folders, id, tx('Klasör')).id : null; }
function withCredential(space, id) { return id ? find(space.credentials, id, tx('Kimlik bilgisi')).id : null; }

function nested(folders, root) {
  const ids = new Set(root);
  const children = new Map();
  for (const folder of folders) {
    const list = children.get(folder.parent_id) ?? [];
    list.push(folder.id);
    children.set(folder.parent_id, list);
  }
  const queue = [...ids];
  for (let index = 0; index < queue.length; index++) {
    for (const child of children.get(queue[index]) ?? []) {
      if (!ids.has(child)) { ids.add(child); queue.push(child); }
    }
  }
  return ids;
}

function assignParent(space, folder, parentId) {
  const parent = inFolder(space, parentId);
  requireValue(!parent || !nested(space.folders, [folder]).has(parent), tx('Klasör kendi içine veya alt klasörüne taşınamaz.'));
  return parent;
}

// Only fields explicitly selected in a protocol editor belong in a reusable patch.
function folderPatch(protocol, patch) {
  const invalid = tx('Klasör ayarları geçersiz.');
  requireValue(['ssh', 'rdp'].includes(protocol) && patch && typeof patch === 'object' && !Array.isArray(patch), invalid);
  const input = patch.options ?? {};
  requireValue(typeof input === 'object' && !Array.isArray(input), invalid);
  const checked = protocol === 'ssh' ? shellOptions(input) : options(input);
  const result = { options: {} };
  for (const k of Object.keys(input)) {
    requireValue(Object.hasOwn(checked, k) && !k.startsWith('login_'), invalid);
    result.options[k] = checked[k];
  }
  const allowed = protocol === 'ssh' ? ['port', 'jump_session_id'] : ['credential_id', 'favorite', 'icon', 'color', 'port'];
  for (const k of Object.keys(patch)) {
    if (k === 'options') continue;
    requireValue(allowed.includes(k), invalid);
    const value = patch[k];
    if (k === 'port') requireValue(Number.isInteger(value) && value > 0 && value <= 65535, invalid);
    if (k === 'favorite') requireValue(typeof value === 'boolean', invalid);
    if (k === 'icon' || k === 'color') requireValue(style(patch)[k] === value, invalid);
    if (k.endsWith('_id')) requireValue(value === null || (typeof value === 'string' && ID.test(value)), invalid);
    result[k] = value;
  }
  requireValue(!input.auth_profile_id || ID.test(input.auth_profile_id), invalid);
  requireValue(Object.keys(result.options).length || Object.keys(result).length > 1, invalid);
  return result;
}

export function cleanFolderReferences(space) {
  const credentials = new Set(space.credentials.map(row => row.id));
  const sessions = new Set(space.connections.filter(row => row.protocol === 'ssh').map(row => row.id));
  const patches = [...space.folders.flatMap(row => Object.values(row.settings ?? {})),
    ...(space.folder_templates ?? []).map(row => row.patch)];
  for (const patch of patches) {
    if (patch.credential_id && !credentials.has(patch.credential_id)) patch.credential_id = null;
    if (patch.options.auth_profile_id && !credentials.has(patch.options.auth_profile_id)) patch.options.auth_profile_id = '';
    if (patch.jump_session_id && !sessions.has(patch.jump_session_id)) patch.jump_session_id = null;
  }
}

function checkedFolderPatch(space, protocol, data) {
  const patch = folderPatch(protocol, data);
  const credentialId = patch.credential_id || patch.options.auth_profile_id;
  if (credentialId) {
    const credential = find(space.credentials, credentialId, tx('Kimlik bilgisi'));
    requireValue(!credential.protocol || credential.protocol === protocol, tx('Kimlik bilgisi protokolü geçersiz.'));
  }
  if (patch.jump_session_id) requireValue(space.connections.some(c => c.protocol === 'ssh' && c.id === patch.jump_session_id),
    tx('Atlama sunucusu SSH bağlantısı olmalı.'));
  return patch;
}

function saveFolderSettings(space, key, uid, id, body) {
  const folder = find(space.folders, id, tx('Klasör'));
  const { protocol } = body;
  const patch = checkedFolderPatch(space, protocol, body.patch);
  const scope = nested(space.folders, [id]);
  const rows = space.connections.filter(row => scope.has(row.folder_id) && (row.protocol ?? 'rdp') === protocol);
  requireValue(body.count === rows.length, tx('Bağlantı sayısı değişti. Klasörü yeniden açın.'), 409);
  for (const row of rows) Object.assign(row, connectionData(space, key, uid, row.id, patch, row));
  folder.settings = { ...folder.settings, [protocol]: patch };
  return { count: rows.length };
}

function folderTemplates(space, method, id, body) {
  const templates = space.folder_templates ??= [];
  const old = id ? find(templates, id, tx('Klasör şablonu')) : null;
  if (old && method === 'DELETE') {
    templates.splice(templates.indexOf(old), 1);
    return { ok: true };
  }
  requireValue(old ? method === 'PUT' && body.protocol === old.protocol : method === 'POST', tx('İşlem geçersiz.'));
  const name = str(body.name, 100, tx('Şablon adı geçersiz.'), { required: true });
  const protocol = body.protocol;
  requireValue(!templates.some(t => t !== old && t.protocol === protocol && t.name.toLowerCase() === name.toLowerCase()),
    tx('Bu adla bir şablon zaten var.'));
  const row = { id: id ?? randomUUID(), name, protocol, patch: checkedFolderPatch(space, protocol, body.patch) };
  if (old) Object.assign(old, row);
  else templates.push(row);
  return row;
}

function folderData(space, id, body, current = {}) {
  return {
    id, name: str(body.name ?? current.name, 200, tx('Klasör adı geçersiz.'), { required: true }),
    parent_id: assignParent(space, id, body.parent_id === undefined ? current.parent_id : body.parent_id),
    ...style(body, current), sort: int(body.sort ?? current.sort ?? 0, -1000000, 1000000, tx('Klasör sırası geçersiz.')),
  };
}

function connectionData(space, key, uid, id, body, current = {}) {
  const protocol=body.protocol ?? current.protocol ?? 'rdp';
  requireValue(['rdp','ssh','serial'].includes(protocol),tx('Bağlantı protokolü geçersiz.'));
  requireValue(!current.id || protocol===(current.protocol??'rdp'),tx('Kayıtlı bağlantının protokolünü değiştirmek için yeni bağlantı oluşturun.'));
  const host=protocol==='serial'?serialPath(body.host??current.host):hostname(body.host??current.host);
  const port=int(body.port??current.port??(protocol==='rdp'?3389:protocol==='ssh'?22:1),1,65535,tx('Bağlantı portu geçersiz.'));
  const nextOptions=protocol==='rdp'?options(body.options,current.options):shellOptions(body.options??{},current.options);
  const sameEndpoint=current.host===host&&current.port===port&&current.options?.gateway_host===nextOptions.gateway_host&&current.options?.gateway_port===nextOptions.gateway_port;
  const row={id,protocol,host,port,name:str(body.name??current.name,200,tx('Bağlantı adı geçersiz.'),{required:true}),
    folder_id:inFolder(space,body.folder_id===undefined?current.folder_id:body.folder_id),
    credential_id:withCredential(space,body.credential_id===undefined?current.credential_id:body.credential_id),options:nextOptions,
    ...style(body,current),sort:int(body.sort??current.sort??0,-1000000,1000000,tx('Bağlantı sırası geçersiz.')),
    favorite:typeof body.favorite==='boolean'?body.favorite:Boolean(current.favorite),last_connected_at:current.last_connected_at??null,
    cert_fingerprint:sameEndpoint?current.cert_fingerprint??null:null,secrets:newFields(key,uid,id,body,current.secrets,CONN_FIELDS)};
  if (body.palette_id !== undefined || current.palette_id !== undefined) {
    row.palette_id = body.palette_id === undefined ? current.palette_id : body.palette_id;
    requireValue(row.palette_id === null || palettesOf(space).some((palette) => palette.id === row.palette_id), tx('Bağlantı için geçerli bir renk paleti seçin.'));
  }
  if(protocol!=='rdp'){
    row.auth_method=body.auth_method??current.auth_method??'password';
    requireValue(['password','publickey','keyboard','ask'].includes(row.auth_method),tx('SSH kimlik yöntemi geçersiz.'));
    row.key_id=body.key_id===undefined?current.key_id??null:body.key_id||null;
    if(row.key_id)find(shellSpace(space).keys,row.key_id,tx('SSH anahtarı'));
    row.jump_session_id=body.jump_session_id===undefined?current.jump_session_id??null:body.jump_session_id||null;
    let jump=row.jump_session_id,seen=new Set([id]);
    while(jump){requireValue(!seen.has(jump),tx('Atlama sunucusu döngüsü oluşamaz.'));seen.add(jump);const target=find(space.connections,jump,tx('Atlama sunucusu'));requireValue(target.protocol==='ssh',tx('Atlama sunucusu SSH bağlantısı olmalı.'));jump=target.jump_session_id;}
    if(body.options?.auth_profile_id!==undefined)row.credential_id=withCredential(space,body.options.auth_profile_id||null);
    row.options.auth_profile_id=row.credential_id||'';
    row.description=str(body.description??current.description??'',2000,tx('Açıklama çok uzun.'),{trim:false});
    const a=automation(body,current,key,uid,id);if(a)row.secrets.automation=a;
  }
  return row;
}

function unlinkJumps(space){cleanFolderReferences(space);const ids=new Set(space.connections.map(c=>c.id));for(const c of space.connections)if(c.jump_session_id&&!ids.has(c.jump_session_id))c.jump_session_id=null;}

function removeFolders(space, ids) {
  const count = space.connections.length;
  space.connections = space.connections.filter((row) => !ids.has(row.folder_id));
  space.folders = space.folders.filter((row) => !ids.has(row.id));
  unlinkJumps(space);
  return { ok: true, folders: ids.size, connections: count - space.connections.length };
}

function validList(input, max) {
  if (input == null) return [];
  requireValue(Array.isArray(input) && input.length <= max && input.every((id) => typeof id === 'string' && id.length <= 64),
    tx('Seçim geçersiz.'));
  return input;
}

export function workspace(space, key, uid, method, route, body) {
  const { folders, credentials, connections } = space;
  const connPublic = (row) => publicRecord(key, uid, row, CONN_FIELDS);
  const credPublic = (row) => publicRecord(key, uid, row, FIELDS);
  let [kind, id, command] = route;
  if (kind === 'folder-templates' && !command && method !== 'GET') return folderTemplates(space, method, id, body);
  if (kind === 'folders' && command === 'settings') {
    if (method === 'PUT') return saveFolderSettings(space, key, uid, id, body);
    if (method === 'DELETE' && ['ssh','rdp'].includes(body.protocol)) {
      const folder = find(folders, id, tx('Klasör'));
      delete folder.settings?.[body.protocol];
      return { ok: true };
    }
  }
  if(kind==='sessions') {
    if(method==='POST'&&id==='bulk'){
      const picked=new Set(validList(body.ids,10000));const scope=nested(folders,validList(body.folder_ids,2000));
      const rows=connections.filter(r=>r.protocol==='ssh'&&(body.all_sessions===true||picked.has(r.id)||scope.has(r.folder_id)));
      if(body.action==='delete'){const drop=new Set(rows);space.connections=connections.filter(r=>!drop.has(r));unlinkJumps(space);}
      else for(const row of rows){const patch={...body};for(const k of ['key_id','auth_method','username','password','port'])if(patch[k]===null)delete patch[k];if(patch.key_id)patch.auth_method='publickey';Object.assign(row,connectionData(space,key,uid,row.id,patch,row));}
      return {count:rows.length};
    }
    if(method==='GET'&&!id)return connections.filter(r=>r.protocol==='ssh').map(connPublic);
    if(id&&id!=='import')requireValue(connections.some(r=>r.id===id&&r.protocol==='ssh'),tx('SSH bağlantısı bulunamadı.'),404);
    body={...body,protocol:'ssh'};kind='connections';
  }
  if (method === 'GET' && kind === 'tree' && !id) return { folders, folder_templates: space.folder_templates ?? [], connections: connections.map(connPublic), sessions: connections.filter(r=>r.protocol==='ssh').map(connPublic), defaults: OPTIONS };
  if (method === 'GET' && !id) {
    if (kind === 'credentials') return credentials.map(credPublic).sort(sortByName);
    if (kind === 'connections') return connections.map(connPublic);
  }
  if (kind === 'credentials' && !command) {
    if (method === 'DELETE') {
      const old = find(credentials, id, tx('Kimlik bilgisi'));
      space.credentials = credentials.filter((row) => row !== old);
      cleanFolderReferences(space);
      for (const row of connections) if (row.credential_id === id) {row.credential_id = null;if(row.protocol&&row.protocol!=='rdp')row.options.auth_profile_id='';}
      return { ok: true };
    }
    if ((method === 'PUT' && id) || (method === 'POST' && !id)) {
      const old = id ? find(credentials, id, tx('Kimlik bilgisi')) : null;
      const row = { id: id ?? randomUUID(), name: str(body.name ?? old?.name, 200, tx('Kimlik bilgisi adı geçersiz.'), { required: true }) };
      const protocol = body.protocol ?? old?.protocol;
      requireValue(protocol == null || ['rdp', 'ssh'].includes(protocol), tx('Kimlik bilgisi protokolü geçersiz.'));
      if (protocol) row.protocol = protocol;
      row.secrets = newFields(key, uid, row.id, body, old?.secrets, FIELDS);
      row.auth_method=body.auth_method??old?.auth_method??'password';requireValue(['password','publickey','keyboard','ask'].includes(row.auth_method),tx('Kimlik yöntemi geçersiz.'));
      row.key_id=body.key_id===undefined?old?.key_id??null:body.key_id||null;if(row.key_id)find(shellSpace(space).keys,row.key_id,tx('SSH anahtarı'));
      if (old) Object.assign(old, row);
      else credentials.push(row);
      return credPublic(row);
    }
  }
  if (kind === 'folders' && !command) {
    if (method === 'POST' && id === 'bulk') {
      const requested = new Set(validList(body.ids, 2000));
      const ids = new Set(folders.filter((row) => requested.has(row.id)).map((row) => row.id));
      requireValue(ids.size, tx('Klasör bulunamadı.'), 404);
      const scope = nested(folders, ids);
      if (body.action === 'delete') return { ...removeFolders(space, scope), count: scope.size };
      if (body.action === 'move') {
        const parents = new Map([...ids].map((fid) => [fid, assignParent(space, fid, body.parent_id)]));
        for (const row of folders) if (ids.has(row.id)) row.parent_id = parents.get(row.id);
        return { ok: true, count: ids.size };
      }
      requireValue(body.action === 'style', tx('Klasör işlemi geçersiz.'));
      const choice = body.include_children ? scope : ids;
      for (const row of folders) if (choice.has(row.id)) Object.assign(row, style(body, row));
      if (body.include_connections && body.color !== undefined) {
        for (const row of connections) if (choice.has(row.folder_id)) row.color = style(body, row).color;
      }
      return { ok: true, count: choice.size };
    }
    if (method === 'DELETE') return removeFolders(space, nested(folders, [find(folders, id, tx('Klasör')).id]));
    if ((method === 'PUT' && id) || (method === 'POST' && !id)) {
      const old = id ? find(folders, id, tx('Klasör')) : null;
      const row = folderData(space, id ?? randomUUID(), body, old ?? {});
      if (old) Object.assign(old, row);
      else folders.push(row);
      return row;
    }
  }
  if (kind === 'connections') {
    if (method === 'POST' && id === 'import' && command === 'csv') {
      return importCsvEntries(space, key, uid, readCsv(body.bytes));
    }
    if (method === 'POST' && id === 'bulk' && !command) {
      const picked = new Set(validList(body.ids, 5000));
      const parents = nested(folders, validList(body.folder_ids, 2000));
      const rows = connections.filter((row) => body.all_connections === true || picked.has(row.id) || parents.has(row.folder_id));
      if (body.action === 'delete') {
        const dropped = new Set(rows);
        space.connections = connections.filter((row) => !dropped.has(row));
        unlinkJumps(space);
      } else if (body.action === 'move') {
        const folder = inFolder(space, body.folder_id);
        for (const row of rows) row.folder_id = folder;
      } else {
        requireValue(body.action === 'update', tx('Bağlantı işlemi geçersiz.'));
        for (const row of rows) {
          Object.assign(row, connectionData(space, key, uid, row.id, {
            options: body.options, color: body.color, icon: body.icon, favorite: body.favorite, folder_id: body.folder_id,
            palette_id: body.palette_id,
            credential_id: body.set_credential ? body.credential_id ?? null : undefined,
          }, row));
        }
      }
      return { ok: true, count: rows.length };
    }
    if (method === 'POST' && command === 'duplicate') {
      const old = find(connections, id, tx('Bağlantı'));
      const next = { ...structuredClone(old), id: randomUUID(), name: old.name.slice(0, 190) + ' (Kopya)', last_connected_at: null, favorite: false };
      next.secrets = newFields(key, uid, next.id, fields(key, uid, old, CONN_FIELDS, true), {}, CONN_FIELDS);
      if(old.secrets.automation)next.secrets.automation=sealText(key,fieldContext(uid,next.id,'automation'),openText(key,fieldContext(uid,old.id,'automation'),old.secrets.automation));
      connections.push(next);
      return connPublic(next);
    }
    if (method === 'DELETE' && command === 'certificate') {
      find(connections, id, tx('Bağlantı')).cert_fingerprint = null;
      return { ok: true };
    }
    if (method === 'DELETE' && id && !command) {
      const row = find(connections, id, tx('Bağlantı'));
      space.connections = connections.filter((candidate) => candidate !== row);
      unlinkJumps(space);
      return { ok: true };
    }
    if (!command && ((method === 'PUT' && id) || (method === 'POST' && !id))) {
      const old = id ? find(connections, id, tx('Bağlantı')) : null;
      if (!old && body.folder_id) {
        const defaults = folders.find(f => f.id === body.folder_id)?.settings?.[body.protocol ?? 'rdp'];
        if (defaults) body = { ...defaults, ...body, options: { ...defaults.options, ...body.options } };
      }
      const row = connectionData(space, key, uid, id ?? randomUUID(), body, old ?? {});
      if (old) Object.assign(old, row);
      else connections.push(row);
      return connPublic(row);
    }
  }
  throw new UserError(404, tx('İşlem bulunamadı.'));
}

export function importCsvEntries(space, key, uid, { entries, skipped }, folderId = null) {
  const destination = inFolder(space, folderId);
  const byPath = new Map(space.folders.map((folder) => [JSON.stringify([folder.parent_id, folder.name]), folder.id]));
  const foldersById = new Map(space.folders.map((folder) => [folder.id, folder]));
  const address = (folder, row) => JSON.stringify([folder, row.name, row.host.toLowerCase(), row.port, row.protocol??'rdp']);
  const existing = new Map();
  for (const row of space.connections) {
    const key = address(row.folder_id, row);
    existing.set(key, existing.has(key) ? null : row);
  }
  const result = { folders_created: 0, connections_created: 0, duplicates: 0, skipped };
  const jumps = [];
  for (const entry of entries) {
    let parent = destination;
    for (const [index, name] of entry.path.entries()) {
      const pair = JSON.stringify([parent, name]);
      if (!byPath.has(pair)) {
        const legacyPair = JSON.stringify([parent, entry.legacyPath?.[index]?.trim()]);
        const legacyFolder = foldersById.get(byPath.get(legacyPair));
        if (legacyFolder) {
          legacyFolder.name = name.trim();
          byPath.delete(legacyPair);
          byPath.set(pair, legacyFolder.id);
          result.folders_corrected = (result.folders_corrected ?? 0) + 1;
        } else {
          const folder = folderData(space, randomUUID(), { name, parent_id: parent });
          byPath.set(pair, folder.id);
          foldersById.set(folder.id, folder);
          space.folders.push(folder);
          result.folders_created++;
        }
      }
      parent = byPath.get(pair);
    }
    if (!entry.connection) continue;
    let row;
    try { row = connectionData(space, key, uid, randomUUID(), { ...entry.connection, folder_id: parent }); }
    catch (error) {
      if (!(error instanceof UserError)) throw error;
      throw new UserError(error.status, tx('Satır ') + entry.line + ': ' + error.message);
    }
    const unique = address(parent, row);
    if (existing.has(unique)) result.duplicates++;
    else {
      const legacyAddress = entry.legacyName && address(parent, { ...row, name: entry.legacyName.trim() });
      const legacyRow = existing.get(legacyAddress);
      if (legacyRow) {
        legacyRow.name = row.name;
        existing.delete(legacyAddress);
        existing.set(unique, legacyRow);
        result.connections_corrected = (result.connections_corrected ?? 0) + 1;
      } else {
        space.connections.push(row);
        existing.set(unique, row);
        result.connections_created++;
        if (entry.connection.jump_alias) jumps.push({ row, alias: entry.connection.jump_alias });
      }
    }
  }
  if (jumps.length) {
    const sshNames = new Map();
    for (const row of space.connections) {
      if (row.protocol === 'ssh') sshNames.set(row.name, sshNames.has(row.name) ? null : row);
    }
    for (const { row, alias } of jumps) {
      const jump = sshNames.get(alias);
      if (jump && jump !== row) Object.assign(row, connectionData(space, key, uid, row.id, { jump_session_id: jump.id }, row));
    }
  }
  return result;
}

export function rdpConnection(space, key, uid, id, includeCredentials = false) {
  const row = find(space.connections, id, tx('Bağlantı'));
  const { secrets, ...record } = row;
  if (!includeCredentials) return record;
  const useCard = row.options.authentication === 'smartcard';
  const inherited = !useCard && row.credential_id ? fields(key, uid, find(space.credentials, row.credential_id), FIELDS, true) : {};
  const local = fields(key, uid, row, useCard ? CONN_FIELDS.slice(FIELDS.length) : CONN_FIELDS, true);
  const credentials = Object.fromEntries(Object.entries(local).map(([field, value]) => [field, row.protocol==='ssh'&&row.credential_id?(inherited[field]||''):(value || inherited[field] || '')]));
  return { ...record, protocol:record.protocol??'rdp', credentials,
    ...(row.protocol&&row.protocol!=='rdp'?{automation:row.secrets.automation?JSON.parse(openText(key,fieldContext(uid,row.id,'automation'),row.secrets.automation)):{login_script:'',login_rules:[]},
      auth_method:row.credential_id?(find(space.credentials,row.credential_id).auth_method||'password'):row.auth_method,
      key_id:row.credential_id?(find(space.credentials,row.credential_id).key_id||null):row.key_id}:{}),
  };
}

export function quickSshConnection(space, key, uid, target) {
  requireValue(target && typeof target === 'object' && !Array.isArray(target), tx('SSH hedefi geçersiz.'));
  const host = hostname(target.host);
  const port = int(target.port ?? 22, 1, 65535, tx('SSH bağlantı portu geçersiz.'));
  const username = str(target.username ?? '', 300, tx('SSH kullanıcı adı geçersiz.'));
  const profile = target.credential_id ? find(space.credentials, target.credential_id, tx('Kimlik bilgisi')) : null;
  requireValue(!profile?.protocol || profile.protocol === 'ssh', tx('Hızlı bağlantı için bir SSH kimliği seçin.'));
  const credentials = profile ? fields(key, uid, profile, ['username', 'password'], true) : { username, password: '' };
  requireValue(!username || credentials.username === username, tx('Seçilen SSH kimliğinin kullanıcı adı farklı.'));
  return { protocol: 'ssh', name: host, host, port, credentials, options: shellOptions(),
    auth_method: profile?.auth_method ?? 'password', key_id: profile?.key_id ?? null };
}

export function registerTrust(space, id, endpoint, fingerprint) {
  const row = find(space.connections, id, tx('Bağlantı'));
  requireValue(endpoint === endpointOf(row) && PINNED.test(fingerprint), tx('Bağlantı adresi veya parmak izi değişti.'));
  row.cert_fingerprint = fingerprint;
}

export function endpointOf(row) {
  return JSON.stringify([row.host, row.port, row.options.gateway_host, row.options.gateway_port]);
}
