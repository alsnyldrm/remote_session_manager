import { tx } from './language.js';
// Yalnız uygulamanın sunduğu menü eylemleri; komut metni çalıştırma kullanıcının SSH hedefinde yapılır.
export const QUICK_MENU_ACTIONS = [
  ['copy', tx('Kopyala')], ['paste', tx('Yapıştır')], ['select-all', tx('Tümünü seç')], ['clear', tx('Terminal ekranını temizle')],
  ['reset', tx('Terminali sıfırla')], ['find', tx('Terminalde bul')], ['save-buffer', tx('Terminal tamponunu kaydet')],
  ['focus-address', tx('Adres çubuğuna git')], ['focus-compose', tx('Komut alanına git')], ['focus-sessions', tx('Oturum yöneticisini aç')],
  ['fullscreen', tx('Tam ekran')], ['layout-tabs', tx('Sekmeli görünüm')], ['layout-vertical', tx('Dikey böl')], ['layout-horizontal', tx('Yatay böl')],
  ['disconnect', tx('Bağlantıyı kes')], ['reconnect', tx('Yeniden bağlan')], ['toggle-log', tx('Günlüğü başlat / durdur')],
  ['sftp', tx('SFTP aç')], ['lock', tx('Kasayı kilitle')], ['new-session', tx('Yeni oturum')],
];
export const QUICK_TYPES = { text: tx('Metin gönder'), menu: tx('Menü eylemi'), url: tx('Web uygulaması / bağlantı aç'), script: tx('SSH betiği gönder') };
export const QUICK_ICONS = ['terminal', 'bolt', 'server', 'key', 'shield', 'link', 'star', 'props', 'compose', 'record', 'sftp'];
