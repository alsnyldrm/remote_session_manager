import { tx } from '../renderer/static/js/language.js';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PALETTES, PALETTE_STYLES } from '../renderer/static/js/palette-data.js';
import { requireValue } from './errors.mjs';

const fields = ['a', 'b', 'c', 'light', 'dark'];
const glassPalettes = DEFAULT_PALETTES.filter(({ style }) => style === 'glass');
const limit = 200 + glassPalettes.length;
export const validPaletteId = (id) => typeof id === 'string'
  && /^(?:(?:gradient|metallic|solid|glass)-[a-z]{3,12}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(id);
export function palettesOf(space) {
  if (space.palettes === undefined) return DEFAULT_PALETTES;
  if (space.glass_palettes_added) return space.palettes;
  const ids = new Set(space.palettes.map(({ id }) => id));
  return [...space.palettes, ...glassPalettes.filter(({ id }) => !ids.has(id))];
}

function paletteData(id, value) {
  const error = tx('Renk paleti geçersiz.');
  requireValue(value && validPaletteId(id) && typeof value.name === 'string'
    && value.name.trim() && value.name.length <= 100 && !value.name.includes('\0')
    && Object.hasOwn(PALETTE_STYLES, value.style), error);
  const palette = { id, name: value.name.trim(), style: value.style };
  for (const field of fields) {
    requireValue(typeof value[field] === 'string' && /^#[0-9a-f]{6}$/i.test(value[field]), error);
    palette[field] = value[field].toLowerCase();
  }
  return palette;
}

export function validatePalettes(space) {
  requireValue(space.glass_palettes_added == null || typeof space.glass_palettes_added === 'boolean', tx('Renk paleti listesi geçersiz.'));
  if (space.palettes === undefined) return;
  requireValue(Array.isArray(space.palettes) && space.palettes.length <= limit, tx('Renk paleti listesi geçersiz.'));
  const ids = new Set();
  for (const row of space.palettes) {
    paletteData(row?.id, row);
    requireValue(!ids.has(row.id), tx('Renk paleti kimliği yineleniyor.'));
    ids.add(row.id);
  }
  requireValue(palettesOf(space).length <= limit, tx('Renk paleti listesi geçersiz.'));
}

export function paletteOperation(doc, method, id, body) {
  const rows = structuredClone(palettesOf(doc.space));
  if (method === 'POST' && !id) {
    requireValue(rows.length < limit, `${tx("En fazla ")}${limit}${tx(" renk paleti saklanabilir.")}`);
    rows.push(paletteData(randomUUID(), body));
  } else {
    const i = rows.findIndex((row) => row.id === id);
    requireValue(i >= 0, tx('Renk paleti bulunamadı.'), 404);
    if (method === 'PUT') rows[i] = paletteData(id, body);
    else if (method === 'DELETE') {
      rows.splice(i, 1);
      if (doc.profile.prefs.ui_palette === id) delete doc.profile.prefs.ui_palette;
      for (const conn of doc.space.connections) if (conn.palette_id === id) delete conn.palette_id;
    } else requireValue(false, tx('Renk paleti işlemi geçersiz.'));
  }
  doc.space.palettes = rows;
  doc.space.glass_palettes_added = true;
  return { palettes: rows, active: doc.profile.prefs.ui_palette ?? null };
}

export function mergePalettes(space, incoming) {
  if (!incoming?.length) return false;
  const result = new Map(palettesOf(space).map((row) => [row.id, row]));
  let changed = false;
  for (const row of incoming) {
    const current = result.get(row.id);
    if (!current || (space.palettes === undefined && JSON.stringify(current) !== JSON.stringify(row))) {
      result.set(row.id, row);
      changed = true;
    }
  }
  requireValue(result.size <= limit, `${tx("Aktarılan renk paletleri ")}${limit}${tx(" kayıt sınırını aşıyor.")}`);
  if (changed) {
    space.palettes = [...result.values()];
    space.glass_palettes_added = true;
  }
  return changed;
}
