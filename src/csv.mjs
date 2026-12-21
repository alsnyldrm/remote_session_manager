import { tx } from '../renderer/static/js/language.js';
import { readMRemoteCsv } from './mremoteng.mjs';
import { parse } from 'csv-parse/sync';
import { UserError, requireValue } from './errors.mjs';

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const GUARDED = /^(?:[\s\uFEFF]*[=+@\-＝＋－＠]|['\t\r\n])/u;
const FOLDER = new Set(['klasör', 'folder', 'group']);
const RDP = new Set(['rdp (microsoft uzak masaüstü)', 'rdp', 'rdpconfigured', 'microsoft remote desktop (rdp)']);

function folderPath(source) {
  const names = source.split(/[\\/]/).map((name) => name.trim()).filter(Boolean);
  requireValue(names.length <= 30 && names.every((name) => name.length <= 200),
    tx('Klasör yolu en fazla 30 seviye, klasör adı en fazla 200 karakter olabilir.'));
  return names;
}

export function readCsv(raw) {
  requireValue(raw instanceof Uint8Array && raw.byteLength <= MAX_CSV_BYTES, tx('CSV dosyası en fazla 5 MB olabilir.'));
  const encoding = raw[0] === 0xff && raw[1] === 0xfe ? 'utf-16le'
    : raw[0] === 0xfe && raw[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text;
  let legacyEncoding = false;
  const encodingError = tx('CSV dosyası UTF-8 veya UTF-16 kodlamasında olmalıdır.');
  try { text = new TextDecoder(encoding, { fatal: true }).decode(raw); }
  catch {
    requireValue(encoding === 'utf-8', encodingError);
    text = new TextDecoder('windows-1254').decode(raw);
    legacyEncoding = true;
  }
  requireValue(!text.includes('\0'), tx('Geçersiz CSV dosyası.'));
  const firstLine = text.split(/\r?\n/, 1)[0];
  let headers;
  let delimiter;
  let format;
  for (const candidate of [',', ';', '\t']) {
    let fields;
    try { [fields] = parse(firstLine, { delimiter: candidate, bom: true }); }
    catch { continue; }
    if (!fields) continue;
    const rdm = ['ConnectionType', 'Name', 'Group', 'Host'].every((value) => fields.includes(value));
    const native = ['Ad', 'Klasör', 'Sunucu'].every((value) => fields.includes(value));
    if (['Name', 'Hostname', 'Protocol'].every((name) => fields.includes(name))) {
      format = 'mremoteng';
      headers = fields;
      delimiter = candidate;
      break;
    }
    const generic = fields.some((field) => field.trim().toLowerCase() === 'host');
    if (rdm || native || generic) {
      format = rdm ? 'rdm' : native ? 'native' : 'generic';
      headers = format === 'generic' ? fields.map((field) => field.trim().toLowerCase()) : fields;
      delimiter = candidate;
      break;
    }
  }
  requireValue(headers && new Set(headers).size === headers.length,
    tx('CSV başlıkları tanınmadı. Bağlantı listesi biçiminde bir CSV seçin.'));
  requireValue(!legacyEncoding || format === 'generic' || format === 'mremoteng', encodingError);
  let records;
  try { records = parse(text, { delimiter, columns: () => headers, bom: true, info: true,
    skip_empty_lines: true, relax_column_count: format === 'generic' || format === 'mremoteng' }); }
  catch (error) {
    const at = Number.isSafeInteger(error.lines) ? tx('Satır ') + error.lines + ': ' : '';
    throw new UserError(400, at + tx('CSV biçimi geçersiz; ayırıcıları ve tırnakları kontrol edin.'));
  }
  requireValue(records.length <= MAX_ROWS, tx('CSV dosyası en fazla 5000 kayıt içerebilir.'));
  if (format === 'mremoteng') return readMRemoteCsv(records);
  const entries = [];
  let skipped = 0;
  for (const { record: row, info } of records) {
    const isRdm = format === 'rdm';
    const cell = (name) => {
      const value = row[name] ?? '';
      return row.RSMText === 'guarded-v1' && value.startsWith("'") && GUARDED.test(value.slice(1)) ? value.slice(1) : value;
    };
    if (format === 'generic') {
      const host = row.host?.trim();
      const protocol = ({ ssh: 'ssh', ssh2: 'ssh', rdp: 'rdp', serial: 'serial' })[row.protocol?.trim().toLowerCase() || 'ssh'];
      if (!host || !['ssh', 'rdp', 'serial'].includes(protocol)) { skipped++; continue; }
      const description = row.description || '';
      entries.push({ path: folderPath(row.folder || ''), line: info.lines, connection: {
        protocol, host, name: row.name?.trim() || host, username: row.username || '', description,
        port: row.port?.trim() || (protocol === 'rdp' ? 3389 : protocol === 'serial' ? 1 : 22),
        options: protocol === 'rdp' ? { description } : {},
      } });
      continue;
    }
    const kind = isRdm ? row.ConnectionType.trim().toLowerCase() : 'rdp';
    if (!FOLDER.has(kind) && !RDP.has(kind) && !['ssh','ssh2','serial'].includes(kind)) { skipped++; continue; }
    const path = folderPath(cell(isRdm ? 'Group' : 'Klasör'));
    if (FOLDER.has(kind)) {
      entries.push({ path: path.length ? path : folderPath(cell('Name')), line: info.lines });
      continue;
    }
    const protocol=kind==='ssh'||kind==='ssh2'?'ssh':kind==='serial'?'serial':'rdp';
    const consoleMode = (row.OpenInConsole ?? '').trim().toLowerCase();
    requireValue(['', 'hayır', 'no', 'false', '0', 'evet', 'yes', 'true', '1'].includes(consoleMode),
      tx('Satır ') + info.lines + tx(': konsol seçeneği geçersiz.'));
    entries.push({
      path, line: info.lines,
      connection: {
        protocol,
        name: cell(isRdm ? 'Name' : 'Ad'),
        host: isRdm ? row.Host : row.Sunucu,
        port: (row.Port ?? '').trim() || (protocol==='rdp'?3389:protocol==='ssh'?22:1),
        description: cell(isRdm ? 'Description' : 'Açıklama'),
        options: protocol!=='rdp'?{}:{
          description: cell(isRdm ? 'Description' : 'Açıklama'),
          console: ['evet', 'yes', 'true', '1'].includes(consoleMode),
          security: (row.Güvenlik ?? '').trim() || 'any',
        },
        username: row.CredentialUserName ?? '', domain: row.CredentialDomain ?? '', password: row.CredentialPassword ?? '',
      },
    });
  }
  requireValue(entries.length, tx('Dosyada aktarılabilir bağlantı veya klasör yok.'));
  return { entries, skipped };
}

export function writeCsv(space, location) {
  requireValue(space.folders.length + space.connections.length <= MAX_ROWS, tx('CSV dosyası en fazla 5000 kayıt içerebilir.'));
  const rows = [['ConnectionType', 'Name', 'Group', 'Host', 'Port', 'Description', 'OpenInConsole', 'Güvenlik', 'RSMText']];
  for (const folder of space.folders) {
    const group = location(folder.id);
    requireValue(!/[\\/]/.test(folder.name) && group.split('\\').length <= 30,
      tx('CSV, en fazla 30 klasör seviyesi ve ayırıcı içermeyen klasör adları taşıyabilir. Bu klasörler için .rsmcfg seçin.'));
    rows.push(['Folder', folder.name, group, '', '', '', '', '', 'guarded-v1']);
  }
  for (const row of space.connections) {
    rows.push([(row.protocol??'rdp').toUpperCase(), row.name, location(row.folder_id), row.host, row.port, row.description||row.options.description,
      row.options.console ? 'true' : 'false', row.options.security, 'guarded-v1']);
  }
  const csv = rows.map((row) => row.map((value) => {
    const text = String(value ?? '');
    const cell = GUARDED.test(text) ? "'" + text : text;
    return '"' + cell.replaceAll('"', '""') + '"';
  }).join(';')).join('\r\n');
  const bytes = Buffer.from('\uFEFF' + csv, 'utf8');
  requireValue(bytes.length <= MAX_CSV_BYTES, tx('CSV dosyası en fazla 5 MB olabilir.'));
  return bytes;
}
