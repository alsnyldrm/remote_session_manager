import { tx } from './language.js';
// Terminal renk şemaları (Xshell "Color Schemes" karşılığı).
const ansi = (a) => ({
  black: a[0], red: a[1], green: a[2], yellow: a[3], blue: a[4], magenta: a[5], cyan: a[6], white: a[7],
  brightBlack: a[8], brightRed: a[9], brightGreen: a[10], brightYellow: a[11], brightBlue: a[12], brightMagenta: a[13], brightCyan: a[14], brightWhite: a[15],
});

export const SCHEMES = {
  'xshell-black': {
    name: tx('Xshell Siyah (varsayılan)'),
    theme: { background: '#000000', foreground: '#d4d4d4', cursor: '#e0e0e0', cursorAccent: '#000000', selectionBackground: 'rgba(160,160,200,.38)',
      ...ansi(['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff']) },
  },
  burgundy: {
    name: tx('Bordo'),
    theme: { background: '#10070c', foreground: '#f3e6eb', cursor: '#f06f8d', cursorAccent: '#10070c', selectionBackground: 'rgba(240,111,141,.32)',
      ...ansi(['#291722', '#ff6b81', '#5fbf8e', '#e0a15c', '#7aa7ff', '#d58bd8', '#62c7d7', '#e9dce2', '#6e4d5d', '#ff8fa5', '#86d9ad', '#f2c38c', '#a3c2ff', '#e6aee8', '#93dde8', '#ffffff']) },
  },
  'xterm': {
    name: 'XTerm',
    theme: { background: '#000000', foreground: '#e5e5e5', cursor: '#e5e5e5', selectionBackground: 'rgba(255,255,255,.3)',
      ...ansi(['#000000', '#cd0000', '#00cd00', '#cdcd00', '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5', '#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff']) },
  },
  'solarized-dark': {
    name: tx('Solarized Koyu'),
    theme: { background: '#002b36', foreground: '#93a1a1', cursor: '#93a1a1', selectionBackground: 'rgba(147,161,161,.3)',
      ...ansi(['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#93a1a1', '#839496', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3']) },
  },
  'solarized-light': {
    name: tx('Solarized Açık'),
    theme: { background: '#fdf6e3', foreground: '#586e75', cursor: '#586e75', cursorAccent: '#fdf6e3', selectionBackground: 'rgba(88,110,117,.25)',
      ...ansi(['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#93a1a1', '#839496', '#657b83', '#6c71c4', '#586e75', '#002b36']) },
  },
  'monokai': {
    name: 'Monokai',
    theme: { background: '#272822', foreground: '#f8f8f2', cursor: '#f8f8f0', selectionBackground: 'rgba(73,72,62,.9)',
      ...ansi(['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2', '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5']) },
  },
  'tomorrow-night': {
    name: 'Tomorrow Night',
    theme: { background: '#1d1f21', foreground: '#c5c8c6', cursor: '#c5c8c6', selectionBackground: 'rgba(55,59,65,.95)',
      ...ansi(['#1d1f21', '#cc6666', '#b5bd68', '#f0c674', '#81a2be', '#b294bb', '#8abeb7', '#c5c8c6', '#969896', '#cc6666', '#b5bd68', '#f0c674', '#81a2be', '#b294bb', '#8abeb7', '#ffffff']) },
  },
  'paper': {
    name: tx('Kağıt (açık)'),
    theme: { background: '#ffffff', foreground: '#1f2328', cursor: '#8f263e', cursorAccent: '#ffffff', selectionBackground: 'rgba(143,38,62,.18)',
      ...ansi(['#24292f', '#cf222e', '#116329', '#9a6700', '#0969da', '#8250df', '#1b7c83', '#6e7781', '#57606a', '#a40e26', '#1a7f37', '#7d4e00', '#218bff', '#a475f9', '#3192aa', '#8c959f']) },
  },
};

export const FONTS = ['Ubuntu Mono', 'Fira Code', 'Consolas', 'Cascadia Mono', 'DejaVu Sans Mono', 'Courier New', 'monospace'];

export const DEFAULT_SCHEMES = Object.entries(SCHEMES).map(([id, scheme]) => ({ id, ...scheme }));
export const ANSI_COLORS = Object.keys(ansi([]));

export function schemeTheme(id, palettes = DEFAULT_SCHEMES) {
  return (palettes.find((row) => row.id === id) ?? palettes.find((row) => row.id === 'xshell-black')
    ?? palettes[0] ?? SCHEMES['xshell-black']).theme;
}
