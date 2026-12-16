# Web Shell → Remote Session Manager 1.4.0

Kaynak karşılaştırması: `/home/alisan/codex/web_shell` sürüm 1.0.20 ve Remote Session Manager 1.3.19. Kaynak uygulamalar yalnız okundu; web_shell veya web_rdp deposuna dağıtım yapılmadı.

## Ortak çalışma alanı

**Yeni bağlantı** RDP ve SSH seçeneklerini gösterir. Yerel seri port, yeni SSH özelliklerinde açılır. Bağlantı ağacı, klasörler, simgeler, renkler, favoriler, geçmiş, arama, kimlik bilgileri, taşıma, çoğaltma ve silme ortaktır. **Dosya → Bağlantıları aç ve yönet** / Ctrl+O bütün protokolleri büyük ve küçük simge, liste, ayrıntı ve ağaç görünümlerinde gösterir. Klasör kopyalama alt yapıyı korur ve sırları yeni kayıt kimliğiyle yeniden şifreler.

Eski bağlantıda protokol alanı yoksa RDP kabul edilir. RDP protokol motoru, sanal kanallar, NSCodec görüntüsü, akıllı kart, pano, yazıcı, ses ve mikrofon uygulamaları korunur. Protokol sonradan değiştirilmez; başka tür için yeni bağlantı oluşturulur. Kasa aktarımından önce mevcut şifreli dosyanın yedeği alınır.

## Özellik eşlemesi

| Web Shell özelliği | Masaüstündeki karşılığı |
| --- | --- |
| Eşzamanlı SSH terminalleri, sıralanabilen ve renklendirilen sekmeler | Mevcut RDP sekmelerinin yanında xterm.js SSH/serial sekmeleri; yerel paketlenmiş terminal kütüphaneleri |
| Yatay/dikey/ızgara, grup sekmeleri, bölmeler arası sürükleme ve boyutlandırma | **Sekme** menüsü ve sekmenin sağ tık menüsü; her bölmenin bağımsız komut kümesi |
| Parola, publickey, klavye etkileşimli, bağlanırken parola sor | **SSH özellikleri → Kimlik Doğrulama** altında seçilir. Kayıtlı parola, klavye etkileşimli doğrulamadaki tek gizli parola isteminde kullanılabilir. MFA istemleri kullanıcıya gösterilir. |
| Ortak kimlik doğrulama profilleri | **Başlangıçta profil iste** seçeneği SSH profillerini açar ve son seçimi saklar. Aynı profil tek bağlantıya veya klasördeki SSH bağlantılarına atanabilir. |
| ED25519/ECDSA/RSA anahtar üretme, atama, yeniden adlandırma, silme | **Kimlik Bilgisi Yöneticisi → SSH anahtarları**; tek/toplu atama, ortak anahtarı kopyalama/indirme |
| OpenSSH, PEM, PKCS#8, PuTTY anahtar içe aktarma | Şifreli/şifresiz anahtarlar; PPK v2/v3, RSA/ECDSA/ED25519. PPK anahtar türetme ayrı worker'da; özel anahtar diske çıkarılmaz |
| Özel anahtar dışa aktarma | Kasa şifresi tekrar doğrulanır; en az 12 karakterli yeni passphrase ile şifreli PKCS#8 PEM üretilir |
| Known hosts, değişen anahtar uyarısı | **SSH Güvenliği** altında bilinmeyen veya değişen anahtar için reddetme, kullanıcıya sorma veya uyarısız bağlanma seçilir. Parmak izi, sorulduğunda kullanıcı kabul edip kaydetmeyi seçerse saklanır. |
| Atlama sunucusu | Kayıtlı SSH bağlantısından seçim; en fazla sekiz atlama; her sunucunun anahtarı ayrıca doğrulanır; döngüler reddedilir |
| Yerel/uzak TCP yönlendirme | **SSH özellikleri → TCP/IP tünelleri**; dinleme 127.0.0.1; port 0 otomatik. Yerel uç artık uygulamanın çalıştığı bilgisayardır; bağlantı/kasa kapanınca tüneller kapanır |
| Algoritma sırası, sıkıştırma, keepalive, IPv4/IPv6, TCP_NODELAY, zaman aşımı | Ayrıntılı SSH özelliklerinde; Electron'un desteklediği güvenli algoritmalar gösterilir. Varsayılan AES-GCM; eski DES/RC4/MD5/SHA-1 SSH algoritmaları eklenmez |
| Otomatik yeniden bağlantı | Oturum özelliklerindeki aralık/süre; elle kesilen bağlantı açılmaz; kilitliyken yeniden bağlantı yapılmaz |
| Bekle/Gönder ve açılış komutları | **Giriş Komut Dosyası** altında sıralı kurallar ve başlangıç komutları ayrı etkinleştirilir. Kurallar gizli gönderim metni, zaman aşımı ve Enter destekler. UTF-8 komut dosyaları SSH terminaline satır satır gönderilir. |
| Terminal türü/kodlama/tuş dizileri | xterm, VT100/VT220, Linux/screen; UTF-8, Türkçe Windows-1254 ve ISO-8859-9 dahil altı kodlama; Enter/Backspace/Delete, Alt/Meta |
| Yazı/renk/imleç/aralıklar/geçmiş/kaydırma/zil | Oturuma özel ayarlar ve genel terminal seçenekleri; düz/kalın/altı çizili stiller; terminal altında en az 12 px boşluk |
| Terminal arama, seçim, kopyala/yapıştır, ekran/geçmiş temizleme, metin düzenleme | **Terminal** menüsü, sağ tık ve Ctrl+Shift+C/V/F/S; tampon ve seçili metin şifreli kaydedilir |
| Toplu gönderim | Tek/çok satırlı alan; geçerli/tüm/görünen/seçili terminal hedefleri, Enter, satır gecikmesi. Kapalı seçili bağlantılar açılıp komut bekletilebilir |
| Tüm terminallere tuş yayını | Açık onayla etkinleştirilir; RDP'ye terminal metni gönderilmez; kasa kilitlenince kapatılır |
| Hızlı komut kümeleri/klasörleri | Aynı hiyerarşik yönetici; metin, menü, HTTP/HTTPS bağlantısı, SSH betiği; simge/renk/hedef/gecikme, çoğaltma ve sıralama |
| Vurgulama kümeleri | Aynı anahtar sözcük/düzenli ifade, renk, kalın ve alt çizgi seçenekleri; açık terminallere uygulanır |
| SFTP | Aynı SSH bağlantısı üzerinden listeleme, çoklu seçim, dosya ve klasör yükleme, sürükle-bırak, indirme, klasör/dosya oluşturma, kapsam seçimiyle chmod, yeniden adlandırma ve silme |
| SFTP metin editörü | En fazla 2 MiB UTF-8; Ctrl+S / Ctrl+Shift+S; BOM ve CR/LF/CRLF korunur; sürüm özetiyle çakışma reddi; farklı hedef üzerine yazma onayı; değişikliklerle kapatma kararı |
| SFTP dosya/klasör yer imleri | Aynı kasa içinde sunucu/port/SSH kullanıcısına bağlı; dosyanın üst klasörünü açıp dosyayı seçme, yıldız ve açık pencereler arasında eşitleme |
| SSH/OpenSSH/Xshell/CSV içe aktarma | **Dosya → Kasa aktarım aracı… → İçe aktarım** ile OpenSSH config, .xsh, .xts ve CSV aynı dosya seçicisinden tanınır. OpenSSH ve Xshell dosyalarından bağlantı ayarları aktarılır. |
| RDP/SSH/serial ortak CSV | Kasa aktarım aracının CSV seçeneği üç protokolü de korur; parolalar/özel anahtarlar dışa verilmez |
| .rsmcfg aktarımı | Kayıtlı SSH parolaları, özel anahtarlar, gizli otomasyon, ortak kimlikler ve uygulama ayarları mevcut üç katmanlı şifreli dosyada taşınır |
| Yerel günlük, tampon kaydetme, günlük adı makroları | Açık kayıt onayı; bellek tamponu; hedef seçerek **şifreli .rsmlog**. İsteğe bağlı yerel klasör ve ad/tarih/saat makroları. **SSH sekmesi → sağ tık → Dosyalar ve kayıtlar → Şifreli terminal kaydı aç** ile açılır |
| Tema/profil/30 palet/saat/font/portreler | Aynı yerel profil; 10 hazır portre yerel paket içinde; dış görsel servisi/CDN kullanılmaz |
| Aktif bağlantılar/denetim olayları | **Araçlar → Açık bağlantılar** her beş saniyede yenilenir; protokoller beraber görünür. **Yerel denetim günlüğü** yalnız olay türü ve zamanı gösterir |

## Serial

Yerel `COM1`, `COM8` gibi portlar otomatik listelenir veya elle girilir. Baud (50–4.000.000), 5/6/7/8 veri biti, 1/1,5/2 dur biti, none/even/odd/mark/space eşlik, RTS/CTS, XON/XOFF, DTR/RTS ve kodlama kaydedilir. **Terminal** menüsünden Break, DTR, RTS ve modem sinyalleri kullanılabilir. Aynı fiziksel portun başka program/oturum tarafından kullanılması veya aygıtın çıkarılması anlaşılır hata üretir. Donanımın/sürücünün desteklemediği ayar uygulanmış sayılmaz. SSH'ye özgü SFTP ve tünel komutları serial oturumunda çalıştırılmaz.

## Somut destek farkları

- Web sunucusu, PostgreSQL, Python, tenant, SAML/Entra ve hesap/yönetici girişi yoktur. Bunlar proje talimatındaki tek yerel profil ve kasa karşılığıyla değiştirilmiştir. Eski web hesabı veritabanı ve sunucu pepper'ı masaüstü uygulamasına kopyalanmaz. Web Shell'in dışa verdiği SSH CSV'si ve anahtar aktarımı kullanılabilir.
- Yerel serial cihazı bu bilgisayarda açılır. SSH tünelinin yerel tarafı web konteyneri yerine bu bilgisayardır. Dış web bağlantıları varsayılan tarayıcıda açılır.
- Düz metin terminal günlüğü/tamponu indirilmez; proje güvenlik kuralına göre `.rsmlog` şifrelidir. Kilitleme terminal tamponlarını ve bekleyen komutları siler, SSH/serial bağlantılarını ve tünelleri kapatır. Kayıt durdurulup kaydedilmediyse bellekteki içerik kilitlemede silinir. Kayıtlar başka bilgisayarda **aynı tam kasa yedeği** ile açılır; seçmeli aktarım yeni veri anahtarı üretir, bu nedenle eski `.rsmlog` dosyalarını çözmez.
- SFTP **Yükle** menüsü dosya ve klasör seçimini destekler. Yerel dosya ve klasörler sürükle-bırak ile de akış halinde yüklenir. **İndir** seçilen dosyaları yerel diske kaydeder. Özel anahtar export dosyası şifreli PKCS#8 biçimindedir.
- TELNET/RLOGIN/X11 ve X/Y/ZMODEM Web Shell'de de uygulanmamıştı; eklenmiş sayılmaz. Yerel `.exe` veya JS/VBScript çalıştırma, kaynak uygulamadaki gibi hızlı komut türü değildir.
- Windows x64 kurucusunu üretip içeriğini doğrulamak gerçek Windows kabul testinin yerine geçmez. Fiziksel COM aygıtı, Windows sürücüleri ve kullanıcının Windows RDP hedefi gerçek Windows makinesinde ayrıca sınanmalıdır.

## Kaynaklar ve uygulama yerleri

- `src/shell/`: SSH/serial yaşam döngüsü, IPC yetkisi, SFTP, anahtarlar, PPK, aktarım ve doğrulama.
- `renderer/static/js/terminal-tab.js`, `shell-ui.js`: ortak masaüstü ve terminal sekmeleri. Kaynak Web Shell'in özellik pencereleri, komut yöneticileri, SFTP editörü ve bölme davranışları yerel IPC'ye uyarlanmıştır.
- `test/shell.test.mjs`, `test/shell-fixture.mjs`: gerçek yerel SSH/SFTP sunucusu ve TCP tünelleri; serial bağlayıcı benzetimi; sırlar, kasa kilidi, anahtarlar ve aktarım.
- [SSH2](https://github.com/mscdex/ssh2), [SerialPort ortam desteği](https://serialport.io/docs/guide-platform-support/), [xterm eklentileri](https://xtermjs.org/docs/guides/using-addons/), [PuTTY PPK biçimi](https://www.puttyssh.org/0.81/htmldoc/AppendixC.html).
- Hazır portrelerin kaynak atıfları `renderer/static/data/avatars.json` içindedir. xterm lisansları yerel pakete dahildir.
