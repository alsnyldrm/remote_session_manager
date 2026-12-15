import english from './english.js';

// The desktop process sets this before loading the application modules.
// Standalone data tools keep their original Turkish diagnostics.
export let language = globalThis.document?.documentElement.lang === 'en' ? 'en' : 'tr';

export function setLanguage(value) {
  language = value === 'tr' ? 'tr' : 'en';
}

export function tx(source, alternative) {
  if (language === 'tr') return source;
  const key = source.trim();
  if (!Object.hasOwn(english, key)) return source;
  return source.replace(key, () => alternative ?? english[key]);
}

// Only the bundled HTML template goes through this step, before any input is added.
export function localizedPage(html) {
  if (language === 'tr') return html;
  return html.replace('lang="tr"', 'lang="en"')
    .replace(/(?<=>)[^<>]+(?=<)|(?<=(?:placeholder|title|aria-label|alt)=")[^"]+/g,
      text => tx(text, text.trim() === 'Açık' ? 'Open' : undefined)
        .replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
}

// Built-in names may be stored in a vault created in the other language.
export function paletteLabels(rows, defaults) {
  return rows.map(row => {
    const original = defaults.find(item => item.id === row.id);
    if (!original || original.name === row.name) return row;
    const translated = language === 'en' ? english[row.name] : english[original.name];
    if (translated !== (language === 'en' ? original.name : row.name)) return row;
    return { ...row, name: original.name };
  });
}
