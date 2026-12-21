import { tx } from '../renderer/static/js/language.js';
import { selectShell, rekeyShell, mergeShell } from './shell/transfer.mjs';
import { requireValue } from './errors.mjs';
import { cleanFolderReferences, emptySpace, rekeyRecord } from './workspace.mjs';
import { readMRemoteXml } from './mremoteng.mjs';
import { readCsv } from './csv.mjs';
import { decode, sessionEntries } from './shell/imports.mjs';
import path from 'node:path';
import { mergePalettes, palettesOf } from './palettes.mjs';
import { mergeTerminalPalettes } from './shell/palettes.mjs';

export function transferFileFormat(file) {
  const filename = path.basename(file).toLowerCase();
  const extension = path.extname(filename);
  if (['.rsmcfg', '.csv', '.xml', '.xts', '.xsh'].includes(extension)) return extension.slice(1);
  if (['config', 'ssh_config'].includes(filename) || ['.conf', '.txt'].includes(extension)) return 'ssh_config';
  requireValue(false, tx('Bir .rsmcfg, .csv, .xml, .xts, .xsh veya OpenSSH config dosyası seçin.'));
}

export function readConnectionFile(bytes, format, filename) {
  if (format === 'xml') return readMRemoteXml(bytes);
  if (format === 'csv') return readCsv(bytes);
  const content = format === 'xts' ? bytes.toString('base64') : decode(bytes);
  const entries = sessionEntries({ content, format, filename });
  requireValue(entries.some((entry) => entry.connection), tx('Dosyada aktarılabilir bağlantı bulunamadı.'));
  return { entries, skipped: 0 };
}

function contentOf(source) {
  return {
    settings: source.transfer?.settings !== false,
    avatar: source.transfer?.avatar !== false && Boolean(source.doc.profile.avatar),
  };
}

export function folderPaths(folders) {
  const byId = new Map(folders.map((row) => [row.id, row]));
  return (id) => {
    const names = [];
    const seen = new Set();
    while (byId.has(id) && !seen.has(id)) {
      seen.add(id);
      const row = byId.get(id);
      names.push(row.name);
      id = row.parent_id;
    }
    return names.reverse().join('\\');
  };
}

export function describeWorkspace(source) {
  const { folders, connections, credentials } = source.doc.space;
  const location = folderPaths(folders);
  return {
    ...contentOf(source), folders: folders.length,
    connections: connections.map(({ id, name, host, folder_id }) => ({ id, name, detail: [location(folder_id), host].filter(Boolean).join(' · ') })),
    credentials: credentials.map(({ id, name }) => ({ id, name })),
    passwords: [connections, credentials].some((rows) => rows.some((row) => row.secrets.password || row.secrets.gateway_password || row.secrets.automation)) || Boolean(source.doc.space.shell?.keys.some(k=>k.secrets.private_key)),
  };
}

function selectRows(rows, selection) {
  if (selection === 'all') return rows;
  requireValue(Array.isArray(selection) && selection.length <= rows.length
    && selection.every((id) => typeof id === 'string' && id.length <= 64), tx('Aktarım seçimi geçersiz.'));
  const ids = new Set(selection);
  const chosen = rows.filter((row) => ids.has(row.id));
  requireValue(chosen.length === ids.size, tx('Seçili kayıtlar değişti. Aktarım aracını yeniden açın.'), 409);
  return chosen;
}

export function selectWorkspace(source, selection, csv = false) {
  requireValue(selection && ['all', 'related', 'none'].includes(selection.folders), tx('Klasör seçimi geçersiz.'));
  const space = source.doc.space;
  const connections = selectRows(space.connections, selection.connections);
  const credentials = csv ? [] : selectRows(space.credentials, selection.credentials);
  const foldersById = new Map(space.folders.map((row) => [row.id, row]));
  const folderIds = new Set(selection.folders === 'all' ? foldersById.keys() : []);
  if (selection.folders === 'related') {
    for (const conn of connections) {
      let id = conn.folder_id;
      while (foldersById.has(id) && !folderIds.has(id)) {
        folderIds.add(id);
        id = foldersById.get(id).parent_id;
      }
    }
  }
  const folders = space.folders.filter((row) => folderIds.has(row.id));
  const credentialIds = new Set(credentials.map((row) => row.id));
  const available = contentOf(source);
  const settings = !csv && selection.settings === true && available.settings;
  const avatar = !csv && selection.avatar === true && available.avatar;
  requireValue(connections.length || credentials.length || folders.length || settings || avatar, tx('Aktarım için en az bir öğe seçin.'));
  const prefs = settings ? structuredClone(source.doc.profile.prefs) : {};
  if (Array.isArray(prefs.tree_expanded)) {
    prefs.tree_expanded = prefs.tree_expanded.filter((id) => folderIds.has(id) || id === '__fav' || id === '__rootc');
  }
  const picked = {
    transfer: { settings, avatar }, passwords: !csv && selection.passwords === true,
    doc: {
      format: 3,
      profile: { id: source.doc.profile.id, prefs, avatar: avatar ? source.doc.profile.avatar : null },
      space: { ...emptySpace(), folders: structuredClone(folders), credentials, connections: connections.map((row) => ({ ...row,
        folder_id: folderIds.has(row.folder_id) ? row.folder_id : null,
        credential_id: credentialIds.has(row.credential_id) ? row.credential_id : null,
      })) },
    },
  };
  if (!csv && space.palettes !== undefined) {
    const paletteIds = new Set(connections.map((row) => row.palette_id).filter(Boolean));
    if (settings || paletteIds.size) {
      const catalog = palettesOf(space);
      picked.doc.space.palettes = structuredClone(settings ? catalog : catalog.filter((palette) => paletteIds.has(palette.id)));
      picked.doc.space.glass_palettes_added = true;
    }
  }
  if (!csv && space.terminal_palettes !== undefined) {
    const ids = new Set(connections.map((row) => row.options.color_scheme).filter(Boolean));
    if (settings || ids.size) picked.doc.space.terminal_palettes = structuredClone(settings
      ? space.terminal_palettes : space.terminal_palettes.filter((palette) => ids.has(palette.id)));
  }
  if (settings && space.folder_templates) picked.doc.space.folder_templates = structuredClone(space.folder_templates);
  cleanFolderReferences(picked.doc.space);
  selectShell(source,picked,settings,picked.passwords);
  return picked;
}

export function portableWorkspace(source, selected, key, profileId) {
  const doc = selected.doc;
  doc.profile.id = profileId;
  const target = { doc, key };
  for (const group of ['connections', 'credentials']) {
    doc.space[group] = doc.space[group].map((row) => rekeyRecord(row, source, target, selected.passwords));
  }
  rekeyShell(source,target);
  return target;
}

export function mergeWorkspace(target, source, selected) {
  const doc = structuredClone(target.doc);
  const result = { folders_created: 0, connections_created: 0, credentials_created: 0, duplicates: 0,
    settings: false, avatar: false };
  const groups = ['folders', 'credentials', 'connections'];
  const owners = new Map();
  for (const name of [...groups, 'recordings']) {
    for (const row of doc.space[name]) owners.set(row.id, name);
  }
  for (const name of groups) {
    for (const row of selected.doc.space[name]) {
      const owner = owners.get(row.id);
      requireValue(!owner || owner === name, tx('Dosyadaki kayıt kimliği mevcut kasa ile çakışıyor.'), 409);
      if (owner) { result.duplicates++; continue; }
      doc.space[name].push(name === 'folders' ? row : rekeyRecord(row, source, { doc, key: target.key }, selected.passwords));
      result[name + '_created']++;
    }
  }
  for (const template of selected.doc.space.folder_templates ?? []) {
    const templates = doc.space.folder_templates ??= [];
    if (templates.some(t => t.id === template.id || (t.protocol === template.protocol && t.name.toLowerCase() === template.name.toLowerCase()))) {
      result.duplicates++;
      continue;
    }
    templates.push(structuredClone(template));
    result.settings = true;
  }
  const nextProfile = selected.doc.profile;
  if (selected.transfer.settings && JSON.stringify(doc.profile.prefs) !== JSON.stringify(nextProfile.prefs)) {
    doc.profile.prefs = nextProfile.prefs;
    result.settings = true;
  }
  if (selected.transfer.avatar && doc.profile.avatar !== nextProfile.avatar) {
    doc.profile.avatar = nextProfile.avatar;
    result.avatar = true;
  }
  const shellCount=mergeShell(source,{doc,key:target.key},selected);
  if(shellCount)result.shell_created=shellCount;
  const paletteIds = new Set(selected.doc.space.connections.map((row) => row.palette_id).filter(Boolean));
  if (selected.transfer.settings && nextProfile.prefs.ui_palette) paletteIds.add(nextProfile.prefs.ui_palette);
  const incoming = selected.transfer.settings && selected.doc.space.palettes !== undefined
    ? palettesOf(selected.doc.space) : palettesOf(selected.doc.space).filter((row) => paletteIds.has(row.id));
  const changedPalettes = mergePalettes(doc.space, incoming);
  const changedTerminalPalettes = mergeTerminalPalettes(doc.space, selected.doc.space.terminal_palettes, selected.transfer.settings);
  if (changedTerminalPalettes && selected.transfer.settings) result.settings = true;
  const changed = changedPalettes || changedTerminalPalettes || shellCount || result.folders_created || result.connections_created
    || result.credentials_created || result.settings || result.avatar;
  return { doc, result, changed };
}
