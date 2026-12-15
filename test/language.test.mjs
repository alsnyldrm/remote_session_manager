import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { localizedPage, setLanguage, tx } from '../renderer/static/js/language.js';
import english from '../renderer/static/js/english.js';
import { readCsv } from '../src/csv.mjs';

test('İngilizce açılış, Türkçe seçim ve çevrimdışı arayüz metinleri', async () => {
  const page = await readFile('renderer/app.html', 'utf8');
  setLanguage();
  const en = localizedPage(page);
  assert.match(en, /lang="en"/);
  assert.match(en, /Unlock vault/);
  assert.match(en, /Open and Manage Connections/);
  assert.doesNotMatch(en.replace(/<!--[\s\S]*?-->/g, ''), /[çğışüöİ]/i);
  assert.equal(tx('Dil'), 'Language');
  assert.equal(tx('Kasa açık · '), 'Vault unlocked · ');
  assert.equal(tx('SSH Güvenliği'), 'SSH Security');
  assert.equal(tx('SIFIRLA'), 'RESET');
  assert.equal(tx('Açık', 'On'), 'On');
  assert.ok(Object.values(english).every(value => value.trim() && !/[⁇�]/.test(value)));
  setLanguage('tr');
  assert.equal(localizedPage(page), page);
  assert.equal(tx('Açık', 'On'), 'Açık');
  assert.equal(tx('SIFIRLA'), 'SIFIRLA');
});

test('Dil değişimi Türkçe CSV alanlarını ve kullanıcı verilerini değiştirmez', () => {
  const csv = Buffer.from('Ad,Klasör,Sunucu,Açıklama\nKasa,İş,host.test,Bağlantı');
  for (const locale of ['en', 'tr']) {
    setLanguage(locale);
    const [row] = readCsv(csv).entries;
    assert.deepEqual(row.path, ['İş']);
    assert.equal(row.connection.name, 'Kasa');
    assert.equal(row.connection.options.description, 'Bağlantı');
  }
});
