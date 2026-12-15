import { tx } from '../../renderer/static/js/language.js';
import { randomUUID } from 'node:crypto';
import { ANSI_COLORS, DEFAULT_SCHEMES } from '../../renderer/static/js/schemes.js';
import { requireValue } from '../errors.mjs';

const LIMIT = 200;
const HEX = /^#[0-9a-f]{6}$/i;
const COLORS = ['background', 'foreground', 'cursor', ...ANSI_COLORS];

export const terminalPalettesOf = (space) => space.terminal_palettes ?? DEFAULT_SCHEMES;

export function normalizeBurgundyPalette(doc) {
  const palettes = doc.space.terminal_palettes;
  const formerId = /^[a-z]{3}-burgundy$/;
  let previousId;
  if (Array.isArray(palettes)) {
    if (palettes.some((row) => row?.id === 'burgundy')) return;
    const previous = palettes.find((row) => formerId.test(row?.id));
    if (!previous) return;
    previousId = previous.id;
    previous.id = 'burgundy';
    const previousDefault = previousId.slice(0, 3).toUpperCase() + ' Bordo';
    if (previous.name === previousDefault) previous.name = 'Bordo';
  }
  const update = (settings) => {
    const id = settings?.color_scheme;
    if (typeof id === 'string' && (previousId ? id === previousId : formerId.test(id))) {
      settings.color_scheme = 'burgundy';
    }
  };
  update(doc.profile.prefs);
  for (const connection of doc.space.connections) update(connection?.options);
}

function selectionColor(value) {
  if (typeof value !== 'string') return false;
  if (HEX.test(value) || /^#[0-9a-f]{8}$/i.test(value)) return true;
  const channels = /^rgba\((\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3}),\s*(0|1|0?\.\d{1,4})\)$/.exec(value);
  return Boolean(channels && channels.slice(1, 4).every((channel) => Number(channel) <= 255));
}

function paletteData(id, value) {
  const error = tx('Terminal renk paleti geçersiz.');
  const source = value?.theme;
  requireValue(typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)
    && typeof value?.name === 'string' && value.name.trim() && value.name.length <= 100 && !value.name.includes('\0')
    && source && typeof source === 'object' && !Array.isArray(source) && selectionColor(source.selectionBackground), error);
  const theme = { selectionBackground: source.selectionBackground };
  for (const field of COLORS) {
    requireValue(typeof source[field] === 'string' && HEX.test(source[field]), error);
    theme[field] = source[field];
  }
  if (source.cursorAccent !== undefined) {
    requireValue(typeof source.cursorAccent === 'string' && HEX.test(source.cursorAccent), error);
    theme.cursorAccent = source.cursorAccent;
  }
  return { id, name: value.name.trim(), theme };
}

export function validateTerminalPalettes(space) {
  if (space.terminal_palettes === undefined) return;
  const rows = space.terminal_palettes;
  requireValue(Array.isArray(rows) && rows.length <= LIMIT, tx('Terminal renk paleti listesi geçersiz.'));
  const ids = new Set();
  for (const row of rows) {
    paletteData(row?.id, row);
    requireValue(!ids.has(row.id), tx('Terminal renk paleti kimliği yineleniyor.'));
    ids.add(row.id);
  }
}

export function terminalPaletteOperation(doc, method, id, body) {
  const rows = structuredClone(terminalPalettesOf(doc.space));
  if (method === 'POST' && !id) {
    requireValue(rows.length < LIMIT, tx('En fazla 200 terminal renk paleti saklanabilir.'));
    rows.push(paletteData(randomUUID(), body));
  } else {
    const index = rows.findIndex((row) => row.id === id);
    requireValue(index >= 0, tx('Terminal renk paleti bulunamadı.'), 404);
    if (method === 'PUT') rows[index] = paletteData(id, body);
    else if (method === 'DELETE') {
      rows.splice(index, 1);
      if (doc.profile.prefs.color_scheme === id) delete doc.profile.prefs.color_scheme;
      for (const connection of doc.space.connections) {
        if (connection.options.color_scheme === id) connection.options.color_scheme = '';
      }
    } else requireValue(false, tx('Terminal renk paleti işlemi geçersiz.'));
  }
  doc.space.terminal_palettes = rows;
  return { palettes: rows, active: doc.profile.prefs.color_scheme ?? null };
}

export function mergeTerminalPalettes(space, incoming, settings) {
  if (incoming === undefined) return false;
  if (settings && space.terminal_palettes === undefined) {
    space.terminal_palettes = structuredClone(incoming);
    return true;
  }
  const result = new Map(terminalPalettesOf(space).map((palette) => [palette.id, palette]));
  let changed = false;
  for (const palette of incoming) {
    const existing = result.get(palette.id);
    if (!existing || (space.terminal_palettes === undefined && JSON.stringify(existing) !== JSON.stringify(palette))) {
      result.set(palette.id, palette);
      changed = true;
    }
  }
  requireValue(result.size <= LIMIT, tx('Aktarılan terminal renk paletleri 200 kayıt sınırını aşıyor.'));
  if (changed) space.terminal_palettes = [...result.values()];
  return changed;
}
