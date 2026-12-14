import { state } from './api.js';
import { DEFAULT_PALETTES, paletteChrome } from './palette-data.js';

export const availablePalettes = () => state.palettes ?? DEFAULT_PALETTES;
export const paletteById = (id) => availablePalettes().find((row) => row.id === id);

export const UI_FONTS = ['Urbanist', 'Fira Code', 'Ubuntu Mono', 'Segoe UI', 'Arial', 'Georgia'];

export function applyPersonalization(p = state.prefs) {
  const root = document.documentElement;
  const dark = p.theme !== 'light';
  root.dataset.theme = dark ? 'dark' : 'light';
  const fallback = DEFAULT_PALETTES[0];
  const palette = paletteById(p.ui_palette) || paletteById(fallback.id) || fallback;
  root.dataset.paletteStyle = palette.style;
  const main = dark ? palette.dark : palette.light;
  root.style.setProperty('--primary', main);
  root.style.setProperty('--primary-soft', `color-mix(in srgb, ${main} 14%, transparent)`);
  root.style.setProperty('--active', `color-mix(in srgb, ${main} 18%, transparent)`);
  [['--chrome-1', palette.a], ['--chrome-2', palette.b], ['--chrome-3', palette.c]].forEach(([t, c]) => root.style.setProperty(t, c));
  root.style.setProperty('--chrome-bg', paletteChrome(palette));
  const surfaces = ['--bg', '--surface', '--surface-2', '--surface-3', '--border', '--border-strong'];
  surfaces.forEach((n) => root.style.removeProperty(n));
  const defaultPalette = DEFAULT_PALETTES.find((item) => item.id === palette.id);
  if (!palette.id.endsWith('-burgundy') || JSON.stringify(palette) !== JSON.stringify(defaultPalette)) {
    const colors = dark
      ? [palette.a, `color-mix(in srgb, ${palette.a} 78%, ${palette.b})`, `color-mix(in srgb, ${palette.a} 55%, ${palette.b})`, palette.b,
        `color-mix(in srgb, ${palette.dark} 25%, ${palette.a})`, `color-mix(in srgb, ${palette.dark} 38%, ${palette.a})`]
      : [`color-mix(in srgb, ${palette.light} 7%, #f7f9fc)`, '#ffffff', `color-mix(in srgb, ${palette.light} 3%, #ffffff)`,
        `color-mix(in srgb, ${palette.light} 8%, #ffffff)`, `color-mix(in srgb, ${palette.light} 18%, #ffffff)`, `color-mix(in srgb, ${palette.light} 28%, #ffffff)`];
    surfaces.forEach((n, i) => root.style.setProperty(n, colors[i]));
  }
  root.style.setProperty('--ui-font', `"${UI_FONTS.includes(p.ui_font) ? p.ui_font : 'Urbanist'}", Ubuntu, "Segoe UI", Arial, sans-serif`);
}
