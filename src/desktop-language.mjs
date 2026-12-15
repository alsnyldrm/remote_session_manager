import { app } from 'electron';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { setLanguage, language } from '../renderer/static/js/language.js';

app.setName('Remote Session Manager');
export const languageFile = path.join(app.getPath('userData'), 'language.txt');
function readLanguage(file) {
  try {
    const code = readFileSync(file, 'utf8').trim();
    if (code === 'tr' || code === 'en') return code;
  } catch { /* A fresh installation has no user override. */ }
}
setLanguage(readLanguage(languageFile) ?? (app.isPackaged && readLanguage(path.join(process.resourcesPath, 'language.txt'))));
app.commandLine.appendSwitch('lang', language === 'tr' ? 'tr' : 'en-US');
