// Yalnız uygulamanın sunduğu menü eylemleri; komut metni çalıştırma kullanıcının SSH hedefinde yapılır.
export const QUICK_MENU_ACTIONS = [
  ['copy', 'Kopyala'], ['paste', 'Yapıştır'], ['select-all', 'Tümünü seç'], ['clear', 'Terminal ekranını temizle'],
  ['reset', 'Terminali sıfırla'], ['find', 'Terminalde bul'], ['save-buffer', 'Terminal tamponunu kaydet'],
  ['focus-address', 'Adres çubuğuna git'], ['focus-compose', 'Komut alanına git'], ['focus-sessions', 'Oturum yöneticisini aç'],
  ['fullscreen', 'Tam ekran'], ['layout-tabs', 'Sekmeli görünüm'], ['layout-vertical', 'Dikey böl'], ['layout-horizontal', 'Yatay böl'],
  ['disconnect', 'Bağlantıyı kes'], ['reconnect', 'Yeniden bağlan'], ['toggle-log', 'Günlüğü başlat / durdur'],
  ['sftp', 'SFTP aç'], ['lock', 'Kasayı kilitle'], ['new-session', 'Yeni oturum'],
];
export const QUICK_TYPES = { text: 'Metin gönder', menu: 'Menü eylemi', url: 'Web uygulaması / bağlantı aç', script: 'SSH betiği gönder' };
export const QUICK_ICONS = ['terminal', 'bolt', 'server', 'key', 'shield', 'link', 'star', 'props', 'compose', 'record', 'sftp'];
