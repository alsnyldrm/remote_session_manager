# 1.4.0 teslim doğrulaması

Windows x64 kurucusu: `dist/1.4.0-unified/Remote-Session-Manager-1.4.0-win-x64.exe`.

SHA-256: `2be7ab5747d3b782250ecc433a8bdfc41ba9b5cb1cdb5b4edb48c751d5879973`.

| Kontrol | Sonuç |
| --- | --- |
| `npm run check` | Başarılı |
| `npm test` / Node | 63 test: 60 geçti; Electron ortamı gerektiren 3 test atlandı; hata yok |
| Aynı testlerin Electron içinde çalıştırılması | 63/63 geçti; atlama yok |
| 1.3.19 kasasından yükseltme | Önceki sürümün oluşturduğu şifreli kasa açıldı; RDP seçenekleri, bağlantı parolası, ortak kimlik bilgisi ve klasör korundu. SSH/serial eklenip üç protokolle yeniden açıldı |
| RDP motorunun korunması | `src/rdp/` altındaki 20 dosya 1.3.19 kaynak yedeğiyle aynı |
| SSH | Gerçek yerel SSH sunucusunda parola, publickey, klavye etkileşimli MFA, parmak izi reddi/değişimi/onayı, atlama, yerel/uzak TCP tüneli, yeniden boyutlandırma ve kasa kilidi |
| SFTP | Gerçek yerel SFTP sunucusunda editör, BOM/satır sonları, çakışma kontrolü, dosya işlemleri, yer imleri; akışlı yükleme/indirme, ilerleme ve iptal |
| Anahtarlar | Şifreli/şifresiz aktarım, kasa aktarımında yeniden şifreleme, PPK bozulma kontrolü; bağımsız PuTTYgen ile üretilen ED25519/ECDSA/RSA için şifreli PPK v2 ve v3, toplam altı örnek |
| Serial | SerialPort benzetimiyle 115200/7E2, Türkçe kodlama, giriş/çıkış, sinyaller ve kilitlemede kapatma |
| Kurucudaki ASAR ile gerçek Electron arayüzü | Ortak RDP/SSH/serial ağacı ve bağlantı tarayıcısı; SSH girdi/komut/pano; SFTP editörü/yer imi; iki terminal bölmesi; 10 yerel profil portresi ve resim seçimi; kilitlemede terminal temizliği; renderer hatası yok |
| Kurucudaki ASAR ile RDP görüntüsü | Gerçek yerel FreeRDP Shadow bağlantısı, 1920×1080 NSCodec; Canvas'ın 2.073.600 pikseli bağımsız çözümleyiciyle eşleşti |
| Windows paket içeriği | NSIS arşivi çıkarıldı; 105 kaynak dosyası çalışma alanıyla eşleşti. Ana uygulama ve dört yardımcı AMD64; serial bağlayıcı AMD64/Node-API; yerel xterm eklentileri ve PPK worker pakette |
| Üretim bağımlılıkları | `npm audit --omit=dev`: bildirilen açık sayısı 0 |

Arayüz ve protokol testleri Linux üzerinde çalıştırıldı. Windows kurucusu üretildi ve içeriği doğrulandı; gerçek Windows'ta kurulum/çalıştırma, fiziksel COM aygıtı ve Windows sürücüsü sınanmadı. Yerel RDP görüntü testi, kullanıcının Windows sunucusundaki ayrı 16 bit renk sorununu çözülmüş saymaz.

SSH/serial içe aktarma, hızlı komutlar, anahtar yönetimi, SFTP, şifreli kayıt ve kasa kilidi testleri `test/shell.test.mjs` içindedir. Testler gerçek kullanıcı parolaları veya özel anahtarları kullanmaz. Paket içeriği kontrolü, NSIS'ten çıkarılmış uygulama klasörü verilerek tekrar çalıştırılabilir:

```sh
node scripts/verify-windows-package.mjs dist/1.4.0-unified /uygulamanin/cikarildigi/klasor
```

Özelliklerin karşılıkları ve sınırları [Web Shell entegrasyonu](web-shell-integration.md) belgesinde; makine tarafından okunabilen sonuçlar ve arayüz görüntüsü kurucunun yanındadır.
