import { tx } from './language.js';
const HUES = [
  ['burgundy', tx('Bordo'), '#8f263e', '#f06f8d', '#160710', '#27101a', '#17101a'],
  ['ocean', tx('Okyanus'), '#2458a0', '#8db9ff', '#081324', '#102d4a', '#101e38'],
  ['forest', tx('Orman'), '#286641', '#88d0a1', '#081b11', '#183b25', '#112b20'],
  ['violet', tx('Menekşe'), '#7340a0', '#c7a0ff', '#190e29', '#342047', '#251334'],
  ['copper', tx('Bakır'), '#955229', '#efb084', '#231208', '#4b2c17', '#301b11'],
  ['rose', tx('Gül'), '#a13267', '#ff9fc5', '#240c1a', '#4b1e35', '#331325'],
  ['slate', tx('Arduvaz'), '#4d6177', '#aac5e1', '#101923', '#27384b', '#172737'],
  ['teal', tx('Turkuaz'), '#216b70', '#83d7d6', '#071d20', '#163c40', '#102b31'],
  ['indigo', tx('Çivit'), '#4d4c9e', '#b1b0ff', '#11112b', '#2b2853', '#1d1e3d'],
  ['olive', tx('Zeytin'), '#5c642b', '#c5ce89', '#181c0a', '#343a1a', '#242c14'],
];

export const PALETTE_STYLES = { gradient: tx('Geçişli'), metallic: tx('Metalik'), solid: tx('Düz'), glass: tx('Cam') };
export const DEFAULT_PALETTES = Object.keys(PALETTE_STYLES).flatMap((style) =>
  HUES.map(([id, name, light, dark, a, b, c]) => ({ id: style + '-' + id, name, style, light, dark, a, b, c })));

export function paletteChrome({ style, a, b, c }) {
  if (style === 'solid') return a;
  if (style === 'metallic') return `linear-gradient(115deg, ${a}, ${b} 34%, #47505d 49%, ${b} 57%, ${a})`;
  if (style === 'glass') return `linear-gradient(180deg, #ffffff25, #ffffff08 46%, transparent 50%, #00000016), radial-gradient(ellipse at 25% 0%, color-mix(in srgb, ${b}, white 15%), transparent 72%), linear-gradient(110deg, ${a}, ${b}, ${c})`;
  return `linear-gradient(105deg, ${a}, ${b} 60%, ${c})`;
}
