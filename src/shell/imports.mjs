import { tx } from '../../renderer/static/js/language.js';
import { crc32, inflateRawSync } from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { requireValue, UserError } from '../errors.mjs';
import { text } from './options.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const turkish = new TextDecoder('windows-1254');

function unmarkedText(bytes) {
  try { return utf8.decode(bytes); }
  catch { return turkish.decode(bytes); }
}

export function decode(bytes) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : null;
  if (!encoding) return unmarkedText(bytes);
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new UserError(400, tx('Dosyanın UTF-16 kodlaması geçersiz.')); }
}

function extractZipEntry(bytes, entry, centralOffset) {
  const { rawName, header, method, flags, size, compressed, checksum } = entry;
  requireValue(header + 30 <= centralOffset && bytes.readUInt32LE(header) === 0x04034b50
    && bytes.readUInt16LE(header + 6) === flags && bytes.readUInt16LE(header + 8) === method, tx('ZIP dosya başlığı geçersiz.'));
  const nameEnd = header + 30 + bytes.readUInt16LE(header + 26);
  const start = nameEnd + bytes.readUInt16LE(header + 28);
  requireValue(start + compressed <= centralOffset && bytes.subarray(header + 30, nameEnd).equals(rawName), tx('ZIP dosya konumu geçersiz.'));
  const packed = bytes.subarray(start, start + compressed);
  let data;
  try { data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, size) }); }
  catch { throw new UserError(400, tx('ZIP dosyası açılamadı.')); }
  requireValue(data.length === size && crc32(data) === checksum, tx('ZIP dosyası doğrulanamadı.'));
  return data;
}

export function archive(content, include = () => true) {
  text(content, 14000000, true);
  requireValue(/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(content), tx('Arşiv kodlaması geçersiz.'));
  const bytes = Buffer.from(content, 'base64');
  requireValue(bytes.length <= 10000000, tx('ZIP en fazla 10 MB olabilir.'));
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) {
      end = i; break;
    }
  }
  requireValue(end >= 0 && bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0,
    tx('ZIP dizini geçersiz.'));
  const entries = bytes.readUInt16LE(end + 10), centralSize = bytes.readUInt32LE(end + 12);
  const centralOffset = bytes.readUInt32LE(end + 16), centralEnd = centralOffset + centralSize;
  requireValue(entries <= 2000 && entries === bytes.readUInt16LE(end + 8) && centralEnd <= end, tx('ZIP dizini sınır dışında.'));
  let offset = centralOffset, expanded = 0;
  const names = new Set(), previousNames = new Map(), files = Object.create(null);
  for (let i = 0; i < entries; i++) {
    requireValue(offset + 46 <= centralEnd && bytes.readUInt32LE(offset) === 0x02014b50, tx('ZIP girdisi geçersiz.'));
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10);
    const checksum = bytes.readUInt32LE(offset + 16), compressed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24);
    const nameSize = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32);
    const attrs = bytes.readUInt32LE(offset + 38), header = bytes.readUInt32LE(offset + 42);
    const next = offset + 46 + nameSize + extra + comment;
    expanded += size;
    requireValue(!(flags & 0x2041) && (method === 0 || method === 8) && (attrs >>> 16 & 0xf000) !== 0xa000
      && expanded <= 32000000 && next <= centralEnd && bytes.readUInt16LE(offset + 34) === 0, tx('ZIP girdisi açılım sınırının dışında.'));
    const rawName = bytes.subarray(offset + 46, offset + 46 + nameSize);
    let decoded;
    try { decoded = flags & 0x800 ? utf8.decode(rawName) : unmarkedText(rawName); }
    catch { throw new UserError(400, tx('ZIP dosya adının UTF-8 kodlaması geçersiz.')); }
    const name = decoded.normalize('NFC'), parts = name.replace(/\/$/, '').split('/');
    requireValue(parts.length <= 64 && !name.includes('\\') &&
      parts.every(part => part && part !== '.' && part !== '..' && !part.includes(':') && !/[\x00-\x1f]/.test(part) && part.length <= 200),
    tx('Arşiv yolu geçersiz.'));
    requireValue(!names.has(name), tx('ZIP içinde yinelenen dosya yolu var.'));
    names.add(name);
    if (include(name)) {
      files[name] = extractZipEntry(bytes, { rawName, header, method, flags, size, compressed, checksum }, centralOffset);
      // Earlier releases decoded unmarked names as Latin-1.
      const previous = flags & 0x800 ? decoded : rawName.toString('latin1');
      if (previous !== name) previousNames.set(name, previous);
    }
    offset = next;
  }
  requireValue(offset === centralEnd, tx('ZIP dizini boyutu geçersiz.'));
  return { files, previousNames };
}
export function ini(source) {
  const values={};for(const line of source.split(/\r?\n/)){const m=line.match(/^\s*([^#;[=]+?)\s*=\s*(.*)$/);if(m)values[m[1].trim().toLowerCase()]=m[2].trim();}return values;
}
function xsh(source,name) {
  const v=ini(source);if(v.protocol && !['SSH','SSH2'].includes(v.protocol.toUpperCase()))return null;
  const host=v.host||v.hostname;if(!host)return null;
  return {name:name||v.description||host,host,port:Number(v.portnumber||v.port||22),username:v.username||v.user||'',description:v.description||'',protocol:'ssh',options:{term_type:['xterm','xterm-256color','vt100','vt220','linux','screen-256color'].includes(v.termtype)?v.termtype:'xterm-256color'}};
}
export function sessionEntries(body) {
  text(body.content,14000000,true);const result=[];
  if(body.format==='ssh_config') {
    let group=[],row=null,defaults={};
    const finish=()=>{if(row&&!/[?*!]/.test(row.name))result.push({path:[...group],connection:{...defaults,...row,host:row.host||row.name,protocol:'ssh',port:Number(row.port||defaults.port||22)}});};
    for(const line of body.content.split(/\r?\n/)){
      const g=line.match(/^\s*##\s*(\[.*\])\s*$/);if(g){finish();row=null;try{group=JSON.parse(g[1]);requireValue(Array.isArray(group)&&group.every(s=>typeof s==='string'),tx('Klasör satırı geçersiz.'));}catch{throw new UserError(400,tx('OpenSSH klasör satırı geçersiz.'));}continue;}
      const m=line.match(/^\s*(Host|HostName|Port|User|ProxyJump)\s+(?:=\s*)?(.+?)\s*$/i);if(!m)continue;
      const field=m[1].toLowerCase(),value=m[2].replace(/^['"]|['"]$/g,'').trim();
      if(field==='host'){finish();row={name:value.split(/\s+/).find(x=>!/[?*!]/.test(x))||value};if(value==='*')row={name:'*'};}
      else {const target=row?.name==='*'?defaults:row;if(target){if(field==='hostname')target.host=value;else if(field==='user')target.username=value;else if(field==='port')target.port=Number(value);else target.jump_alias=value;}}
    }finish();
  }else if(body.format==='xsh'){const row=xsh(body.content,body.filename?.replace(/\.xsh$/i,''));if(row)result.push({path:[],connection:row});}
  else if(body.format==='xts'){
    const {files,previousNames}=archive(body.content,name=>name.endsWith('/')||/\.xsh$/i.test(name));
    const directories = [], sessionRoots = new Set();
    for (const [name, bytes] of Object.entries(files)) {
      const parts = name.replace(/\/$/, '').split('/');
      const previous = previousNames.get(name)?.replace(/\/$/, '').split('/');
      if (name.endsWith('/')) {
        directories.push({ path: parts, legacyPath: previous, connection: null });
        continue;
      }
      const row = xsh(decode(bytes), parts.pop().replace(/\.xsh$/i, ''));
      const legacyName = previous?.pop().replace(/\.xsh$/i, '');
      if (row) {
        if (parts.length) sessionRoots.add(parts[0]);
        result.push({ path: parts, legacyPath: previous, legacyName, connection: row });
      }
    }
    result.unshift(...directories.filter(entry => sessionRoots.has(entry.path[0])));
  }else if(body.format==='csv'){
    let rows;try{rows=parse(body.content,{columns:true,bom:true,skip_empty_lines:true,relax_column_count:true,max_record_size:100000});}catch{throw new UserError(400,tx('CSV biçimi geçersiz.'));}
    for(const r of rows){const v=Object.fromEntries(Object.entries(r).map(([k,v])=>[k.trim().toLowerCase(),v]));if(!v.host)continue;result.push({path:(v.folder||'').split(/[\\/]/).filter(Boolean),connection:{name:v.name||v.host,host:v.host,port:Number(v.port||22),username:v.username||'',description:v.description||'',protocol:'ssh',options:{}}});}
  }else throw new UserError(400,tx('İçe aktarım biçimi desteklenmiyor.'));
  requireValue(result.length<=10000,tx('Aktarım en fazla 10.000 kayıt içerebilir.'));return result.map((r,i)=>({...r,line:i+1}));
}
