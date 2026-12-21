import sax from 'sax';
import { tx } from '../renderer/static/js/language.js';
import { UserError, requireValue } from './errors.mjs';

const enabled = (value) => /^(true|1)$/i.test(value ?? '');
const invalid = () => new UserError(400, tx('mRemoteNG dosyası veya klasör yapısı geçersiz.'));
const fields = ['Protocol', 'Port', 'Username', 'Domain', 'Description', 'ConnectToConsole'];

// Keep only connection metadata. Never pass password, command or tunnel fields to the vault.
function node(row, line) {
  const type = (row.NodeType || row.Type || 'Connection').trim().toLowerCase();
  const values = {};
  const inherited = [];
  for (const field of fields) {
    values[field] = row[field] ?? '';
    const flag = field === 'ConnectToConsole' ? 'UseConsoleSession' : field;
    if (enabled(row['Inherit' + flag])) inherited.push(field);
  }
  values.Description ||= row.Descr ?? '';
  return { line, type, name: row.Name?.trim(), host: row.Hostname?.trim(), values, inherited };
}

function convert(nodes) {
  const entries = [];
  let skipped = 0;
  function resolve(item, depth = 0) {
    if (item.path) return;
    if (depth > 30 || item.visiting) throw invalid();
    item.visiting = true;
    const parent = item.parent;
    if (parent) {
      if (parent.type !== 'container' && parent.type !== 'root') throw invalid();
      resolve(parent, depth + 1);
      for (const field of item.inherited) item.values[field] = parent.values[field];
    }
    const path = parent?.path ?? [];
    if (item.type === 'container') {
      if (!item.name || item.name.length > 200 || path.length >= 30) throw invalid();
      item.path = [...path, item.name];
      entries.push({ path: item.path, line: item.line });
    } else item.path = path;
    item.visiting = false;
  }
  for (const item of nodes) {
    resolve(item);
    if (item.type === 'container' || item.type === 'root') continue;
    const { Protocol, Port, Username, Domain, Description, ConnectToConsole } = item.values;
    const protocol = Protocol.trim().toLowerCase().replace(/^ssh2$/, 'ssh');
    if (item.type !== 'connection' || !item.host || !['rdp', 'ssh'].includes(protocol)) {
      skipped++;
      continue;
    }
    const rdp = protocol === 'rdp';
    entries.push({ path: item.path, line: item.line, connection: {
      protocol, host: item.host, name: item.name || item.host, username: Username,
      domain: rdp ? Domain : '', port: Port.trim() || (rdp ? 3389 : 22), description: Description,
      options: rdp ? { description: Description, console: enabled(ConnectToConsole) } : {},
    } });
  }
  requireValue(entries.length, tx('Dosyada aktarılabilir bağlantı veya klasör yok.'));
  return { entries, skipped, mRemoteNG: true };
}

export function readMRemoteCsv(records) {
  // mRemoteNG writes children first and omits the exported tree's root.
  const byId = new Map();
  const nodes = records.map(({ record, info }) => {
    const item = node(record, info.lines);
    const id = record.Id?.trim().toLowerCase();
    if (id) {
      if (byId.has(id)) throw invalid();
      byId.set(id, item);
    }
    return item;
  });
  nodes.forEach((item, index) => {
    item.parent = byId.get(records[index].record.Parent?.trim().toLowerCase());
  });
  return convert(nodes);
}

export function readMRemoteXml(bytes) {
  const nodes = [];
  const stack = [];
  const parser = sax.parser(true, { strictEntities: true });
  let rootSeen = false;
  let pluginData = false;
  parser.ondoctype = parser.onsgmldeclaration = parser.oncdata = () => { throw invalid(); };
  parser.ontext = (text) => { if (!pluginData && text.trim()) throw invalid(); };
  parser.onopentag = ({ name, attributes }) => {
    const tag = name.split(':').at(-1);
    if (pluginData) throw invalid();
    if (tag === 'PluginData' && stack.length > 1) {
      pluginData = true;
      return;
    }
    if (!stack.length) {
      if (rootSeen || tag !== 'Connections') throw invalid();
      rootSeen = true;
      requireValue(!enabled(attributes.FullFileEncryption),
        tx('Tamamen şifreli XML açılamıyor. mRemoteNG’den parolalar hariç CSV olarak dışa aktarın.'));
      stack.push(null);
      return;
    }
    if (tag !== 'Node' || stack.length > 31 || nodes.length >= 5000) throw invalid();
    const item = node(attributes, parser.line + 1);
    item.parent = stack.at(-1);
    nodes.push(item);
    stack.push(item);
  };
  parser.onclosetag = () => {
    if (pluginData) pluginData = false;
    else stack.pop();
  };
  try {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw invalid();
  }
  return convert(nodes);
}
