import { tx, language } from './language.js';
// Hızlı komutların gerçek klasör ağacı; kullanıcı verileri yalnız API/bellekte tutulur.
import { state } from './api.js';

export function quickFolderPath(id) {
  const map = new Map((state.quick.folders || []).map((f) => [f.id, f]));
  const parts = [], seen = new Set();
  while (id && map.has(id) && !seen.has(id)) {
    seen.add(id); const folder = map.get(id); parts.unshift(folder.name); id = folder.parent_id;
  }
  return parts.join(' / ');
}

export function quickSetPath(set) {
  return [quickFolderPath(set?.folder_id), set?.name].filter(Boolean).join(' / ');
}

export function chooseQuickSet(preferredId) {
  const commands = new Set(state.quick.commands.map((command) => command.set_id));
  return state.quick.sets.find((set) => set.id === preferredId)
    || state.quick.sets.find((set) => commands.has(set.id)) || state.quick.sets[0];
}

export function quickFolderOptions(exclude = null) {
  const folders = state.quick.folders || [], hidden = new Set(exclude ? [exclude] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) if (hidden.has(f.parent_id) && !hidden.has(f.id)) { hidden.add(f.id); changed = true; }
  }
  return [{ value: '', label: tx('Hızlı Komutlar (kök)') }, ...folders.filter((f) => !hidden.has(f.id))
    .map((f) => ({ value: f.id, label: quickFolderPath(f.id) })).sort((a, b) => a.label.localeCompare(b.label, language))];
}

export function quickSetMenu(currentId, choose) {
  const walk = (parent, seen = new Set()) => {
    const folders = (state.quick.folders || []).filter((f) => (f.parent_id || null) === parent && !seen.has(f.id));
    return [
      ...folders.map((f) => ({ label: f.name, icon: 'folder', submenu: () => {
        const children = walk(f.id, new Set([...seen, f.id]));
        return children.length ? children : [{ label: tx('Boş klasör'), disabled: true }];
      } })),
      ...state.quick.sets.filter((s) => (s.folder_id || null) === parent)
        .map((s) => ({ label: s.name, icon: 'bolt', checked: s.id === currentId, action: () => choose(s) })),
    ];
  };
  return walk(null);
}
