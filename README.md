# Remote Session Manager

<p align="center">
  <strong><a href="https://alsnyldrm.github.io/remote_session_manager/">Windows x64 için indir</a> · <a href="#kurulum">Hızlı başlangıç</a> · <a href="#güncelleme">Güncelleme</a></strong>
</p>

<p align="center">
  <a href="https://github.com/alsnyldrm/remote_session_manager/actions/workflows/windows-release.yml"><img alt="Windows x64 derleme durumu" src="https://github.com/alsnyldrm/remote_session_manager/actions/workflows/windows-release.yml/badge.svg?branch=main"></a>
  <a href="https://alsnyldrm.github.io/remote_session_manager/"><img alt="Son sürüm" src="https://img.shields.io/github/v/release/alsnyldrm/remote_session_manager"></a>
  <img alt="Windows 10 ve 11 x64" src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-0078D4">
  <img alt="RDP, SSH ve COM" src="https://img.shields.io/badge/RDP%20%C2%B7%20SSH-COM-238636">
</p>

<p align="center">
  <a href="docs/quickstart/en.md">English</a> ·
  <strong><a href="#kurulum">Türkçe</a></strong> ·
  <a href="docs/quickstart/de.md">Deutsch</a> ·
  <a href="docs/quickstart/fr.md">Français</a> ·
  <a href="docs/quickstart/es.md">Español</a> ·
  <a href="docs/quickstart/it.md">Italiano</a> ·
  <a href="docs/quickstart/pt.md">Português</a> ·
  <a href="docs/quickstart/pt-BR.md">Português (Brasil)</a> ·
  <a href="docs/quickstart/ro.md">Română</a> ·
  <a href="docs/quickstart/nl.md">Nederlands</a> ·
  <a href="docs/quickstart/pl.md">Polski</a> ·
  <a href="docs/quickstart/ru.md">Русский</a> ·
  <a href="docs/quickstart/el.md">Ελληνικά</a> ·
  <a href="docs/quickstart/vi.md">Tiếng Việt</a> ·
  <a href="docs/quickstart/zh-CN.md">中文（简体）</a> ·
  <a href="docs/quickstart/ja.md">日本語</a> ·
  <a href="docs/quickstart/ko.md">한국어</a> ·
  <a href="docs/quickstart/id.md">Bahasa Indonesia</a> ·
  <a href="docs/quickstart/th.md">ไทย</a> ·
  <a href="docs/quickstart/uk.md">Українська</a> ·
  <a href="docs/quickstart/hi.md">हिन्दी</a> ·
  <a href="docs/quickstart/cs.md">Čeština</a> ·
  <a href="docs/quickstart/fa.md">فارسی</a> ·
  <a href="docs/quickstart/ar.md">العربية</a> ·
  <a href="docs/quickstart/zh-TW.md">中文（繁體）</a>
</p>

## Ekran görüntüleri

[![Örnek RDP ve SSH bağlantılarının klasörlere ayrıldığı çalışma alanı](docs/screenshots/calisma-alani.png)](docs/screenshots/calisma-alani.png)

| Kasa oluşturma | Terminal renk paletleri |
| --- | --- |
| [![İlk açılışta kasa şifresi belirleme](docs/screenshots/kasa.png)](docs/screenshots/kasa.png) | [![Terminal renk paletleri ve renk önizlemeleri](docs/screenshots/renk-paleti.png)](docs/screenshots/renk-paleti.png) |
| **RDP bağlantısı** | **SSH bağlantısı** |
| [![Yeni RDP bağlantısında sunucu ve port ayarları](docs/screenshots/rdp.png)](docs/screenshots/rdp.png) | [![Yeni SSH bağlantısında oturum ve yeniden bağlanma ayarları](docs/screenshots/ssh.png)](docs/screenshots/ssh.png) |

Remote Session Manager, WebRDP çalışma alanını Windows x64'e taşıyan bağımsız bir Electron uygulamasıdır. RDP ve SSH hedeflerine doğrudan, serial aygıtlarına yerel COM portundan bağlanır. Yerel kullanımda uygulama sunucusu, SQL, Python, CDN veya internet bağlantısı gerekmez. Uzak bilgisayara erişmek için o bilgisayarın ağına erişim gerekir.

## Kurulum

Kurucu İngilizce seçili açılır. **English** veya **Türkçe** seçimi ilk açılışın dilini belirler. Daha sonra profil simgesinden **Profile → Language → Application language → Türkçe → Save** ya da **Profil → Dil → Uygulama dili → English → Kaydet** yolunu izleyin. Tercih bilgisayardaki kullanıcı için saklanır ve güncellemelerde korunur. Açık sekme yoksa arayüz hemen yenilenir. Açık sekmeler varsa oturumlarınızı kesmeden bir sonraki açılışta değişir. Uzak bilgisayar çıktısı, kaydettiğiniz adlar ve komutlar çevrilmez. Windows sistem iletişim kutuları işletim sisteminin dilini kullanabilir.

Windows 10 veya 11 x64 üzerinde [en güncel Windows x64 kurucusunu](https://alsnyldrm.github.io/remote_session_manager/) indirip çalıştırın. İndirilen dosyanın adı `Remote-Session-Manager-<sürüm>-win-x64.exe` biçimindedir. Uygulama başlık çubuğu ve görev çubuğu görünürken büyütülmüş pencere olarak açılır. İlk açılışta en az 12 karakterli bir kasa şifresi belirleyin. Belgeler’de mevcut kasa bulunursa **Yedekten devam et** veya **Yeni kasa oluştur** seçenekleri görünür. Çalışma alanını taşımak için **Dosya → Kasa aktarım aracı…** menüsünü açın.

Kurucu hedef klasörde bir Remote Session Manager kurulumu bulduğunda sağ üstte **Güncellenecek**, dosyalar yenilenirken **Güncelleniyor**, tamamlandıktan sonra **Güncellendi** gösterir. Aynı sürüm yeniden kurulurken de bu durum gösterilir.

Uygulama içinden güncellemeyi onayladığınızda kurucu, uygulama kapandıktan sonra dosya kurulumunun ilerlemesini gösterir. Kurulum mevcut konumda otomatik tamamlanır ve uygulama yeniden açılır. Tüm kullanıcılar için kurulan kopyalarda Windows yönetici onayı isteyebilir.

RDP motoru `src/rdp/` altında JavaScript ile yazılmıştır. Her oturum bir Node.js worker içinde doğrudan hedefe bağlanır. Electron sekmesi motorun çözdüğü ekran karelerini canvas üzerinde gösterir ve klavye ile fare girdisini iletir. Windows paketi Electron ve uygulama kodunu içerir. Kurulum dosyası ve uygulama Authenticode imzası taşımaz.

## RDP, SSH ve seri port

**Yeni bağlantı** menüsünden **RDP** veya **SSH** seçin. Yerel COM aygıtı için yeni SSH bağlantısında **Seri port (COM)…** seçeneğini kullanın. Araç çubuğundaki klasör simgesi ve **Ctrl+O** ortak bağlantı yöneticisini açar. Bir klasör RDP ve SSH bağlantılarını birlikte barındırabilir. **Kimlik Bilgisi Yöneticisi** SSH ve RDP kimliklerini gösterir. SSH kimlik doğrulamasında **SSH anahtarı → Yeni anahtar ekle…** yoluyla anahtar oluşturabilir veya içe aktarabilirsiniz. SSH araçları oturum sekmesinin sağ tık menüsündedir. Kasa açılırken ve bağlantılar içe aktarılırken RDP ve SSH adlı klasörler dahil mevcut klasör ağacı korunur. İçe aktarılan bağlantılar dosyadaki klasör yollarıyla seçilen hedefe eklenir.

Adres çubuğuna `ssh sunucu`, `sunucu:22` veya `ssh kullanıcı@sunucu:2222` yazıp **Enter** ile SSH bağlantısı açabilirsiniz. Kayıtlı SSH hedefi yoksa geçici sekme açılır ve port belirtilmediyse 22 kullanılır. Gerekli kimlik bilgileri bağlantı sırasında sorulur.

Profil menüsünden açık veya koyu temaya geçebilirsiniz. **Araçlar → Renk Paleti** terminal şemalarını ve ANSI renklerini yönetir. **SSH özellikleri → Görünüm** bölümünde tek veya toplu seçim için terminal paletini atayabilirsiniz.

**Dosya → Kasa aktarım aracı… → İçe aktarım → Dosya seç…** ile bağlantı dosyasını açın. Araç `.rsmcfg`, `.csv`, mRemoteNG `.xml`, Xshell `.xts` ve `.xsh`, OpenSSH `config`, `ssh_config`, `.conf` ve `.txt` biçimlerini dosya adına göre tanır. Aynı `.xts` dosyasını yeniden seçmek eski Windows kodlamasıyla kaydedilmiş eşleşen adları yerinde düzeltir. Hızlı komutlar uygulamanın komut yöneticisinden oluşturulur ve şifreli kasa yedeğinde taşınabilir.

**mRemoteNG’den aktarım** için mRemoteNG’de **Export to file** ile XML veya mRemoteNG CSV seçin. Özellikle CSV’de **Password** seçeneğini kapatın. Dosyayı sütunları değiştirmeden **Dosya → Kasa aktarım aracı… → İçe aktarım → Dosya seç…** üzerinden açın, hedef klasörü seçin ve onaylayın. XML’de iç içe düğümler, CSV’de `Id` ve `Parent` ilişkileri kullanılır. Boş klasörler korunur. Dışa aktarıma dahil edilmeyen üst klasörlerin yerine seçilen hedef kullanılır.

RDP ve SSH/SSH2 bağlantılarının adı, sunucusu, portu, kullanıcı adı, açıklaması ve RDP etki alanı ile konsol seçeneği alınır. Klasörden devralınan bu ayarlar bağlantıya kopyalanır. Diğer protokoller atlanır. Parolalar, başlangıç komutları, tüneller ve eklenti ayarları aktarılmaz. Parolaları kasada yeniden girin. Tamamı şifreli XML için mRemoteNG’den parolasız CSV dışa aktarın. CSV sınırı 5 MiB, XML sınırı 10 MB, her iki biçimde sınır 5.000 kayıt ve 30 klasör seviyesidir.

**SSH özellikleri → Bağlantı → Kimlik Doğrulama** ekranında **Ortak kimlik profili kullan** seçildiğinde oturuma özel kimlik alanları gizlenir. Kutuyu kapattığınızda oturumun kendi alanları görünür. **Başlangıçta profil iste** bağlantı sırasında SSH kimlik profillerini gösterir ve son seçimi saklar. Kayıtlı parola, klavye etkileşimli doğrulamadaki tek ve gizli parola isteminde kullanılabilir. **SSH Güvenliği** bölümünde bilinmeyen veya değişen sunucu anahtarına verilecek tepki seçilir.

Sunucu modern imzalardan hiçbirini sunmuyorsa uygulama o bağlantıda `ssh-rsa` (RSA/SHA-1) imzasını dener. Seçilen sunucu anahtarı politikası bu bağlantılarda da geçerlidir. **Anahtar uyarısı verme, bağlan** seçimi parmak izi kaydetmeden bağlantıyı sürdürür. Sunucu kimlik doğrulama sırasında karşılama mesajı gönderirse bu metin kabuk çıktısından önce terminalde görünür. [OpenSSH eski algoritma uyumluluğu](https://www.openssh.org/legacy.html)

**SSH özellikleri → Bağlantı → Giriş Komut Dosyası** ekranında **Bekle** ve **Gönder** sütunlarıyla sıralı kurallar düzenlenir. SSH girişinde ilk **Bekle** alanı boşsa veya yalnız komut dosyası varsa uygulama komut istemini en çok üç saniye bekler. İngilizce “Press any key to continue” benzeri bir devam isteminde ayrı bir Enter gönderir. Beş saniye içinde komut istemini algılayamazsa otomasyonu durdurur. Özel istemler için **Bekle** alanına cihazın gösterdiği metni yazabilirsiniz. **Metni gizle** yeni kurallarda kapalıdır. Gizli kaydedilen metin düzenleme sırasında yıldızlı görünür. Bu seçim yeni bir metin girildiğinde yeni değere uygulanır. Başlangıç komutu için UTF-8 dosyası seçilir. Dosyanın içeriği şifreli kasada saklanır ve uzak terminale satır satır gönderilir. İsteğe bağlı parametre komutlardaki `{{parametre}}` alanına yazılır.

Web Shell'in ayrıntılı özellik karşılaştırması, aktarım adımları ve somut farkları [entegrasyon belgesindedir](docs/web-shell-integration.md). SSH özel anahtarları ve otomasyon sırları mevcut üç katmanlı .rsmcfg kasasına bağlıdır. SSH özelliklerindeki **Oturum Günlüğü** bölümünde kayıt hedefi, alt klasör, dosya adı ve uzantı ayarlanır. **Bağlantıda günlüğü başlat** etkinse bağlantı açılırken günlük başlar ve oturum kapanırken seçilen konuma otomatik yazılır. Düz metin için boş uzantı `.log`, **Şifreli kaydet** için `.rsmlog` kullanılır. Kurucu, eski kasa geçişi ve test sonuçları [1.4.0 doğrulama kaydındadır](docs/verification-1.4.0.md).

### SFTP ile yükleme, izinler ve silme

**Yükle → Klasör yükle…** ile seçtiğiniz klasör açık uzak dizine kendi adıyla kopyalanır. Alt klasörler, boş klasörler ve gizli dosyalar da taşınır. **Dosya yükle…** ile dosya seçebilir veya dosya ve klasörleri birlikte listeye sürükleyebilirsiniz. Her iki yöntem de dosyaları akış halinde aktarır. Aynı adlı klasörler birleştirilir, mevcut dosyaların üzerine yazmadan önce onay istenir. Yerel sembolik bağlantılar atlanır ve uzak sembolik bağlantıların üzerine yazılmaz. İptal, kalan aktarımı durdurur. Tamamlanan dosyalar korunur, aktarımı kesilen dosya eksik kalabilir.

**İzinler (chmod)** seçilen öğenin mevcut iznini gösterir. Klasörlerde varsayılan seçenek **Yalnızca bu klasör** olur. **Bu klasör ve tüm alt klasörler** dosya izinlerini korur. **Bu klasör, alt klasörler ve dosyalar** aynı izni normal dosyalara da uygular. Sembolik bağlantılar atlanır. İşlem durdurulduğunda daha önce değiştirilen izinler korunur.

**Sil** seçilen dosya ve klasörlerin uzak yollarını gösterir. **Kalıcı olarak sil** onayından sonra klasörler gizli dosyalar ve alt klasörlerle birlikte silinir. Sembolik bağlantının yalnızca kendisi kaldırılır. **Silmeyi durdur** kalan işlemleri durdurur. Silinenler geri alınamaz. Hata olursa işlem ilk hatada durur, ilgili yol ve varsa silinen öğe sayısı gösterilir. SFTP sunucusu ayrıntı vermediğinde kesin neden belirlenemez.

SFTP normalde SSH kullanıcısıyla çalışır. Terminaldeki `sudo -i` bu yetkiyi değiştirmez. SFTP penceresinin sol altındaki **Sudo modu** düğmesini onayladığınızda aynı SSH bağlantısında ayrı bir kanal açılır. Sunucu isterse sudo parolanızı girin. Uygulama parolayı saklamaz. **Sudo açık · root** görünürken bu penceredeki düzenleme, aktarım ve silme dahil tüm uzak dosya işlemleri root yetkisiyle yapılır. Aynı düğmeyle normal hesaba dönebilirsiniz. Pencere veya SSH oturumu kapanınca ve kasa kilitlenince yetkili kanal kapanır.

Sudo modu SSH komut çalıştırma izni, Linux/Unix sunucuda harici OpenSSH `sftp-server` ve bu programı root olarak çalıştırma yetkisi gerektirir. Parolasız sudo ve tek parola istemi desteklenir. Yalnızca `internal-sftp` sunan, zorunlu etkileşimli terminal veya çok aşamalı sudo doğrulaması isteyen sunucularda kullanılamaz. Sunucudaki yetki ayarları değiştirilmez.

## Güncelleme

**Yardım → Güncelleme** herkese açık GitHub sürümlerini denetler. GitHub hesabı veya erişim anahtarı gerekmez. Aynı denetim açılışta ve saatte bir çalışır. Kasa açıldığında yeni sürümün imzalı değişiklikleri seçili temayla gösterilir. **İndir ve kur** düğmesiyle onay verdiğinizde aynı pencerede indirme yüzdesi, alınan veri miktarı ve toplam boyut görünür. Kurucu doğrulanır ve uygulama kapandıktan sonra Windows kurulumu başlar.

[Windows x64 kurucusunu indir](https://alsnyldrm.github.io/remote_session_manager/) · [Otomatik GitHub yayını](docs/github-updates.md)

## RDP bağlantısı

- **Otomatik**, **NLA (CredSSP)**, **NLA genişletilmiş** ve **TLS** seçenekleri doğrudan TCP bağlantısı kurar. Parolayla NLA için kullanıcı adı ve parola kaydedin. Etki alanı ayrı alanda veya `ETKİALANI\kullanıcı` biçiminde girilebilir. NLA bağlantıları parola için NTLMv2, akıllı kart için Windows Kerberos ve her iki yöntemde CredSSP 5 veya 6 kullanır. RDP motoru önce TLS 1.2 ve 1.3 ile müzakere eder. TLS uyumluluk hatası alırsa o RDP oturumunda TLS 1.0 ve 1.1’e de izin vererek bir kez daha bağlanır. [RDP TLS sürümleri](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/857dadbe-f01a-4047-9b63-0d5b681ad306) · [CredSSP anahtar doğrulaması](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cssp/385a7489-d46b-464c-b224-f7340e308a5c)
- TLS el sıkışması sertifikanın anahtar kullanımından dolayı reddedilirse RDP motoru, RSA anahtar şifreleme ve RSA imzalama için ayrı AES takımlarını dener. Sertifikanın SHA-256 parmak izi açık anahtarından hesaplanır. **Bağlantı özellikleri → Gelişmiş** bölümünde bilinmeyen veya değişen parmak izi için bağlantıyı reddetme, kullanıcıya sorma veya uyarısız bağlanma seçilir. Varsayılan seçim kullanıcıya sormaktır. **Onayla ve bağlan** parmak izini kaydeder. Uyarısız bağlantı mevcut onay kaydını korur. Kasa, kullanıcı adı ve parolayı sertifika kuralı uygulandıktan sonra bağlı RDP işlemine verir. 1.2.0'dan yükseltirken önceki ActiveX parmak izi biçiminden TLS anahtar biçimine geçildiği için ilk bağlantıda yeniden onay istenebilir.
- Sekmede tek ekranlı masaüstü, klavye, fare, Ctrl+Alt+Del, dinamik çözünürlük, Wake-on-LAN, iki yönlü düz metin panosu ve PCM ses çıkışı bulunur. Dinamik çözünürlük açıkken pencere, yan panel veya tam ekran değişiminde hedefin Display Control kanalı üzerinden mevcut RDP oturumuna yeni boyut gönderilir. [Display Control protokolü](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpedisp/bdc90b21-4b14-43bc-9c03-b7fecbfc6a1f)
- **Bağlantı özellikleri → Görüntü → Uzak çözünürlüğü pencereye uyarla** ayarı, pencerenin kullanılabilir fiziksel piksel boyutunu aynı oturumda hedefe bildirir. Canlı masaüstü her zaman bire bir piksel eşlemesiyle çizilir. Hedef yeni boyutu uygulayana kadar önceki çözünürlük görünür. Ekran kanalı kullanılamıyorsa veya hedef isteği uygulamazsa mevcut çözünürlük korunur ve taşan bölümler kaydırma çubuklarıyla görünür. Durum çubuğu uygulanan uzak çözünürlüğü gösterir. Yerel DPI oranı hedefe iletilir. Uzak Windows’un DPI ve yazı yumuşatma ilkeleri metin boyutunu etkileyebilir. [RDP istemci DPI alanları](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/00f1da4a-ee9c-421a-852f-c19f92343d73)
- Durum çubuğu ekran kanalının hangi adımda beklediğini ve çözünürlük isteğinin sonucunu gösterir. Display Control kanalı DRDYNVC 1–3 ve RDP8-Lite sıkıştırılmış iletileri destekler. **Oturum → Görüntü tanısını kopyala** sürüm, pencere ve uzak çözünürlük, DPI, kanal aşaması ve istek sayısını panoya alır. Tanı sunucu adresi, kullanıcı adı, parola veya ekran görüntüsü içermez. [Display Control protokolü](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpedisp/bdc90b21-4b14-43bc-9c03-b7fecbfc6a1f)
- Canlı görüntüde değişen bölgeler özgün renk değerleriyle aktarılır. Çok sayıda küçük değişiklik ayrı bölgeler halinde birleştirilir. Sonraki kare önceki kare işlendiğinde gönderilir.
- Renk müzakeresinde varsayılan 32 bit RGB isteği gönderilir, 24 bit seçeneği desteklenir ve eski 8 veya 16 bit bağlantı ayarları 32 bit olarak işlenir. Eski sunucularla uyumluluk için çözücünün desteklediği 15, 16, 24 ve 32 bit renk yetenekleri bildirilir. Sunucu düşük renkli bitmap gönderirse durum çubuğu çözünürlüğün yanında bit derinliğini gösterir. Görüntü tanısında istenen, müzakere edilen ve alınan renk derinlikleri görülebilir. [RDP renk müzakeresi](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/00f1da4a-ee9c-421a-852f-c19f92343d73)
- 32 bit istendiğinde sabit ve dinamik çözünürlükte [RDPEGFX 8.0](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/027dd8eb-a066-42e8-ad65-2e0314c4dce5) ince istemci modu sunulur. ZGFX, ham 32 bit yüzeyler, RGB Planar, ClearCodec, RemoteFX, yüzey kopyalama, önbellek ve kare onayları desteklenir. Görüntü tanısında `rdpGfx` kanal onayını, `gfxFrames` tamamlanan kare sayısını, `remoteColorDepth` alınan görüntünün derinliğini gösterir. Klasik `negotiatedColorDepth` değeri 16 kalsa bile RDPEGFX yüzeyi 32 bit olabilir. 24 bit seçimi klasik yolu kullanır. Sunucunun grafik kanalını açması gerekir. Kayıplı kodlayıcılarda 32 bit çıkış, kaynakla birebir renk eşleşmesini garanti etmez.
- Klasik görüntü yolunda uygulama sunucu desteklediğinde Surface Commands ve 32 bit NSCodec görüntü yolunu kullanır. Windows eski bitmap yeteneğinde 16 bit bildirse de NSCodec yüzeyleri tam renk çözülür. Kroma alt örnekleme ve değişken renk kaybı istenmez; NSCodec için en düşük kayıp düzeyi olan 1 seçilir. Bu kodlayıcının renk dönüşümü kaynak RGB değerlerinde küçük yuvarlama farkları oluşturabilir. Ham yüzey bitleri de desteklenir. Görüntü tanısı kullanılan kodlayıcıyı, alınan renk derinliğini, renk kaybı düzeyini ve alt örnekleme durumunu içerir. [Yüzey komutları](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/aa953018-c0a8-4761-bb12-86586c2cd56a) · [NSCodec ayarları](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpnsc/0eac0ba8-7bdd-4300-ab8d-9bc784c0a669)
- Fare hareketi bir sonraki görüntü karesini beklemeden motora iletilir. Sunucu hızlı fare paketlerini destekliyorsa hareket, tıklama ve tekerlek için Fast-Path kullanılır. Aynı oturumda görüntü tanısı etkin fare yolunu gösterir. [RDP fare ve klavye girdisi](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/f0ea088b-1398-43f0-af42-f4e027ab2009)
- Windows’ta uzak görüntü odaktayken Windows tuşu, Win+R ve Alt+Tab dahil fiziksel klavye uzak oturuma gider. Araç çubuğuna veya başka bir pencereye geçince yerel klavye geri gelir. Windows’un ayırdığı Ctrl+Alt+Del için Ctrl+Alt+End veya **Oturum → Ctrl+Alt+Del** kullanılabilir.
- Oturum kaydı açık onayla başlar ve motorun ekran karelerini şifreli olarak saklar. Kayıt yalnızca görüntü içerir. İzleme daveti tek kullanımlıktır ve 10 dakika geçerlidir. İki Remote Session Manager kurulumu arasındaki izleme bağlantısı aynı ağ veya VPN üzerinden TLS 1.3 kullanır. Kasa kilidi bağlantıyı, kayıt almayı ve paylaşımı sonlandırır.

### Akıllı kart

- **Bağlantı özellikleri → Kimlik Bilgileri → Akıllı kart** ile doğrudan giriş NLA kullanır. Sunucu parmak izi onayından sonra yerel Windows penceresinde sertifikanızı seçip PIN’i girin. Uygulama, Windows kartı doğrularken dokunma onayı isteyen kartlar için bağlantı sekmesinde yönlendirme gösterir. Eski TLS kart profilleri ilk bağlantıda NLA müzakere eder. Yalnızca TLS sunan hedeflerde kartla doğrudan giriş kullanılamaz. [Windows akıllı kartla oturum açma](https://learn.microsoft.com/en-us/windows/security/identity-protection/smart-cards/smart-card-and-remote-desktop-services)
- Kullanıcı adı ve parolayla oturum açtıktan sonra kartı kullanmak için **Yerel Kaynaklar → Akıllı kart yönlendirme** seçeneğini açın. Bu seçenek parola ile NLA bağlantısıyla birlikte kullanılabilir. Kartla giriş seçili olduğunda kasadaki kullanıcı adı ve parola çözülmez.
- RDPDR ve akıllı kart paketleri JavaScript motorunda işlenir. Pakete dahil edilen x64 köprü, yerel Windows akıllı kart hizmetine erişir. Köprü, NLA için Windows Kerberos oturumu açar ve şifreli kart kimlik bilgisini hazırlar. JavaScript motoru, CredSSP TLS anahtarı eşlemesini doğruladıktan sonra bu şifreli veriyi gönderir. Kart çağrıları ve önbellek oturuma özeldir. Kasa kilitlendiğinde bağlantı ve köprü kapanır. [Akıllı kart sanal kanal protokolü](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpesc/)

### Dosya aktarımı

**Yerel Kaynaklar → Pano yönlendirme** açıkken Windows panosundaki düz metin ile etkin RDP oturumunun metin panosu eşitlenir. İki yönde de kopyalayıp yapıştırabilirsiniz. **Oturum** menüsünden yerel metni düzenleyerek gönderebilir veya uzak metni doğrudan yerel panoya alabilirsiniz.

**Yerel Kaynaklar → Pano yönlendirme** açıkken yerel veya uzak Windows Gezgini’nde dosya ve klasörleri **Kopyala** ya da **Kes** ile seçin. Diğer masaüstünde veya Dosya Gezgini’nde **Yapıştır** seçeneğini kullanın. Her iki seçim de kopya oluşturur ve kaynak öğeyi korur. Dosya içerikleri yapıştırma sırasında RDP üzerinden istenir. Bağlantı, aktarım tamamlanana kadar açık kalmalıdır. Hedef sunucu istenen yönde dosya panosuna izin vermelidir. Bir dosya okuma isteği reddedilirse oturum açık kalır. [RDP pano protokolü](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpeclip/9a784d09-bf53-4362-995d-a20d0eb5f074)

**Bağlantı özellikleri → Yerel Kaynaklar → Dosya aktarım klasörü** ayarını açın. Bağlanırken bir klasör seçin. Uzak Windows’ta Dosya Gezgini’ne `\\\\tsclient\\Aktarim` yazıp dosyaları iki yönde kopyalayın. Paylaşım bağlantı ömrüyle sınırlıdır. Sembolik bağlantılar ve bağlı dosyalar paylaşılmaz. Hedefin sürücü yönlendirmesini kabul etmesi gerekir. [RDP sürücü kanalı](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpefs/c77289bb-c748-47fd-90e7-7a64fd5a3581)

### Yazıcı ve mikrofon

- **Yerel Kaynaklar → Yerel yazıcıları yönlendir** etkinleştirildiğinde Windows yazıcı kuyrukları RDPDR üzerinden bildirilir. Uzak sunucu eşleşen bir yazıcı sürücüsüyle iş oluşturduğunda istemci işi Windows yazdırma kuyruğuna iletir. [RDP yazıcı duyurusu](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpepc/993fd26f-b31b-4524-90ec-3efb59445f2a)
- **Yerel Kaynaklar → Mikrofon** etkinleştirildiğinde uzak uygulama ses isterse varsayılan yerel mikrofon açılır. Bağlantının odağı kaybolduğunda aktarım durur. Aktarım açıkken durum çubuğunda **Mikrofon açık** yazar. [RDP ses girişi protokolü](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpeai/f7ddb98c-85c4-4a57-8fee-baa4e8d56cf2)

### 1.3.19 destek sınırları

| Özellik | Davranış |
| --- | --- |
| Akıllı kartla NLA ön kimlik doğrulaması | Windows istemcisi etki alanı denetleyicisine ve hedefin Kerberos hizmetine erişebilmeli. Kart sertifikası etki alanında geçerli olmalı. IP adresinde onaylanmış sertifikadan DNS adı elde edilemiyorsa veya adın Kerberos kaydı yoksa hedefin tam DNS adını kullanın. |
| Akıllı kart sürücü uzantıları | Standart kart erişimi ve okuyucunun bildirdiği doğrudan PIN doğrulaması desteklenir. Üreticiye özel denetim komutları ve okuyucu yönetimi yönlendirilmez. |
| RD Gateway, RemoteApp, çoklu monitör, VMConnect | Bu sürümde desteklenmiyor. Bağlantı tek ekranlı masaüstü için doğrudan hedef adresine yapılır. |
| Dosya aktarımı ve pano | Yerel Windows ile uzak oturum arasında iki yönlü dosya panosu ve seçilen klasör üzerinden aktarım bulunur. Dosya panosu seçim başına 1.600 dosya veya klasör girişi işler. Sembolik bağlantılar ve bağlantı noktaları kopyalanmaz. |
| Yazıcı | WinSpool RAW yazdırma yerel kuyruk ve sunucuda uyumlu sürücü gerektirir. Remote Desktop Easy Print (XPS) desteklenmez. |
| Mikrofon | RDP ses girişinde 16 bit PCM ve bir veya iki kanal desteklenir. Sunucu ses kaydı yönlendirmesine, yerel Windows da masaüstü uygulamasının mikrofon erişimine izin vermelidir. |
| Görüntü kodlayıcıları ve eski Standart RDP güvenliği | Eski bitmap, ham yüzey bitleri ve NSCodec desteklenir. NSCodec sunucunun Surface Commands ve NSCodec yeteneklerini sunmasını gerektirir; destek sunmayan veya ilkeyle renk derinliğini sınırlayan sunucu düşük renk göndermeye devam edebilir. H.264/AVC, RemoteFX Progressive ve ayrı pencere yüzeyleri desteklenmez. Bağlantı TLS veya NLA gerektirir. |
| Lisanslama | Temel sunucu lisans değişimi oturum belleğinde işlenir. RDS istemci lisansları için kalıcı depo desteği yoktur. |

1.2.0 çalışma alanlarındaki bağlantı seçenekleri ve kimlik bilgileri içe aktarılabilir. **Bağlantı özellikleri** ekranı yeni motorda kullanılabilen seçenekleri gösterir.

## Çalışma alanı

- **Klasör özellikleri → SSH / RDP** bölümünde işaretlediğiniz alanlar klasörde saklanır. Onay verdiğinizde alt klasörler dahil bu protokoldeki mevcut bağlantılar güncellenir. Doğrudan bu klasörde başlattığınız yeni bağlantı formu kayıtlı değerlerle açılır. **Sıfırla** mevcut bağlantılara dokunmadan klasör varsayılanlarını kaldırır.
- **Özellikleri yukarıdan al** ile kayıtlı ayarı olan üst klasörler arasından kaynak yolu ve protokolü seçin. Değerleri gözden geçirip kaydedin. Önceki sürümlerde yapılan toplu işlemler klasöre kaydedilmediği için bu listede görünmez.
- **Oturumları Aç ve Yönet → Klasör Şablonları** ile adlandırılmış SSH ve RDP şablonları oluşturabilirsiniz. Klasörü seçip **Şablon ata** komutunu kullanın. Atama ayarları kopyalar. Sonradan şablonda yapılan değişiklikler klasörlere otomatik yayılmaz. Parolalar ve giriş betikleri kopyalanmaz. Ortak kimlik profili seçilebilir. Şablonlar şifreli aktarımda ayarlarla, klasör özellikleri seçilen klasörlerle taşınır.

- **Profil → Görünüm** tema, palet ve arayüz yazı tipini seçer. **Araçlar → Renk Paleti** paletleri yönetir. RDP ve SSH bağlantı özelliklerindeki **Görünüm** sayfası ortak paletlerden seçim yapar. Bağlantı paleti odaktaki çalışma alanının renklerini ve SSH terminalinin arka planını belirler.
- **Yönetim → Ayarlar** pencere ve bağlantı paneli ayarlarını içerir.

- Türkçe sekmeler, hızlı bağlantı, klasör ağacı, çoklu seçim, toplu düzenleme, arama, renk ve simgeler, favoriler, geçmiş, kimlik bilgisi yöneticisi ve sağa ya da sola alınabilen panel bulunur.
- Uygulama tek bir yerel profil kullanır ve doğrudan kasa ekranında açılır. **Yerel profil → Profil resmi** alanından en fazla 10 MB boyutunda bir PNG veya JPEG ekleyebilir, değiştirebilir veya kaldırabilirsiniz. Uygulama görselin küçük bir kopyasını şifreli çalışma alanında saklar.
- Kasa göstergesi hareketsizlik süresini sayar. Süre **Araçlar → Güvenlik ve kasa** bölümünde kayıttan ve son kullanıcı etkinliğinden itibaren başlar. Klavye, tıklama ve fare tekerleği süreyi yeniler. Fareyi gezdirirken veya terminal arka planda veri alıp gönderirken geri sayım devam eder.
- **Windows kilitlendiğinde veya uykuya geçtiğinde kasayı hemen kilitle** seçeneği varsayılan olarak açıktır. Otomatik kilidin ayarladığınız hareketsizlik süresine göre çalışması için bu seçeneği kapatın. Kilit ekranı, kilitlenmenin nedenini gösterir.

## Dosyalar ve kasa

Windows’ta **Belgeler → Remote Session Manager** klasörü kullanılır. Windows’un yönlendirdiği Belgeler konumu geçerlidir. **Dosya → Kasa aktarım aracı… → Konumu aç** gerçek kasa dosyasını gösterir.

| Dosya veya klasör | İçerik |
| --- | --- |
| `Config/workspace.rsmcfg` | Kasa anahtarı, uygulama ayarları, bağlantılar, parolalar ve profil resmi. Kasa şifresiyle şifrelenir. |
| `Config Archive/` | Yeni kasa oluştururken, mevcut kasayı değiştirirken veya sıfırlarken saklanan şifreli arşivler. |
| `Audit/` | Sır içermeyen yerel denetim günlüğü ve döndürülmüş kopyası. |
| `Logs/` | Terminal günlükleri ve `Recordings/` altındaki şifreli uzak masaüstü kayıtları. Terminal günlükleri için farklı bir yerel klasör seçilebilir. |

Önceki sürümün `%APPDATA%\Remote Session Manager\secure` klasöründeki uygulama verileri ilk açılışta Belgeler’e kopyalanır. Belgeler’de eski düzende duran kasa, arşiv ve günlük dosyaları ilgili klasörlere taşınır. Etkin kasa yolunda zaten dosya varsa eski kopya arşivde korunur. Yeni kurulumda **Yedekten devam et** seçeneği aynı kasa şifresiyle mevcut kasayı açar. Etkin kasa dosyası yoksa en son yerel şifreli arşiv sunulur. **Yeni kasa oluştur** mevcut kasayı arşivler. Programı kaldırmak Belgeler’deki kasa dosyalarını silmez.

| Dışa aktarım biçimi | İçerik |
| --- | --- |
| **Şifreli çalışma alanı (.rsmcfg)** | Bağlantıların tamamını ya da seçtiklerinizi, klasörleri, kayıtlı kimlik bilgilerini, RDP ve ağ geçidi parolalarını, uygulama ayarlarını ve profil resmini seçin. Bağlantıya atanmış paylaşılan kimlik bilgilerini kendi listesinden seçin. Dosya, aktarım sırasında kullanılan kasa şifresiyle başka bir bilgisayarda açılabilir. |
| **Bağlantı listesi (.csv)** | Seçilen bağlantı adları, klasörler, sunucu adresleri, port, açıklama, güvenlik ve konsol seçeneği açık metindir. RDM EntryList uyumludur. |
| **Tam kasa yedeği (.rsmcfg)** | Kasayı o anda diskteki içeriğiyle kopyalar. Hedefte kilit ekranındaki **Şifreli dosya aç…** veya aktarım aracındaki **Tam kasayı geri yükle…** üzerinden açın. |

**İçe aktarım** sayfasında bir `.rsmcfg` dosyasını seçip dosyanın kasa şifresini girin. Doğrulamadan sonra aktarılacak içerikleri seçin. Var olan bağlantılar, klasörler ve kimlik bilgileri kayıt kimlikleri aynıysa korunur. Uygulama ayarları ve profil resmi yalnızca seçildiklerinde uygulanır. Değişiklik yapılmadan önce mevcut kasanın şifreli yedeği aynı konuma yazılır. CSV içe aktarımı WebRDP ve RDM EntryList dosyalarını, UTF-8 ve BOM'lu UTF-16 kodlamalarını destekler.

`.rsmcfg`, Remote Session Manager’ın şifreli dosya biçimidir. Argon2id, kasa şifresi ve rastgele tuzdan dosya anahtarı türetir. XSalsa20-Poly1305, ChaCha20-Poly1305 ve AES-256-GCM ayrı anahtar ve taze nonce ile uygulanır. Kayıtlı RDP parolaları, dosyanın içindeki kasa anahtarıyla alan bazında ayrıca şifrelenir. Seçmeli aktarım dosyası için yeni tuz ve ayrı kasa anahtarı üretilir.

Başka bir bilgisayara taşımak için Belgeler’deki **Remote Session Manager** klasörünü kopyalayın. Yalnızca bağlantıları ve ayarları taşımak için `.rsmcfg` dosyası yeterlidir. Eski `workspace.rsm` ve `device.rsm` dosyaları için dosyaları oluşturan sürüm ve ilgili Windows anahtarı gerekir.

## Derleme ve deneme

Node.js 22.12 veya daha yeni bir sürümle:

```sh
npm ci
npm run check
npm test
npm run dist:win
```

Windows x64 NSIS paketi `dist/` altında oluşur. Paketleme akıllı kart ve odaklı klavye köprülerini Windows’ta .NET Framework C# derleyicisiyle, Linux’ta Mono ile derler. Geliştirme sırasında iki köprüyü derlemek için `node scripts/build-helpers.cjs` çalıştırın. RDP motoru `src/rdp/` altındadır. `native/RdpHost.cs` ve `scripts/build-native.cjs` 1.2.0 ActiveX sürümünün kaynak geçmişidir.

Otomatik testler TLS anahtar onayını, değişen anahtar reddini, görüntü, girdi, kasa kilidi ve sanal kanalları kapsar. Linux üzerinde ayrı FreeRDP test sunucusuyla doğrudan NLA ve TLS bağlantıları denenmiştir. Gerçek çözünürlük değişimi Debian 12 üzerinde xrdp 0.9.21.1 ve TigerVNC 1.12 ile doğrulandı. Test, aynı RDP bağlantısında X11 masaüstü boyutunu ve istemciye gelen piksel boyutunu karşılaştırır. Kart yönlendirme, test sunucusuyla TLS oturumunda okuyucu listeleme, kart açma ve APDU alışverişi üzerinden sınanır. NLA kart testi, benzetilmiş Windows Kerberos köprüsüyle anahtar doğrulamasını, yanlış anahtar reddini ve CredSSP sonrası RDP açılışını kapsar. Gerçek Windows kabul testi için sertifikalı bir kartla etki alanına giriş, okuyucu ve kart takıp çıkarma, parola ile NLA oturumunda kart kullanımı ve kurulum ekranı ayrıca doğrulanmalıdır.

## Logo

Uygulama işareti ImageGen ile oluşturuldu. Şeffaf PNG, `renderer/static/img/logo.png` yolunda. Ekran, görev çubuğu ve kurulum için çok boyutlu Windows simgesi `build/icon.ico` yolunda.

<details>
<summary>ImageGen komutu</summary>

> Use case: logo-brand. Produce one final app launcher icon for Remote Session Manager, an independent Windows desktop product for managing remote desktop sessions. Design a memorable, original symbol made from two interlocking offset monitor outlines that also form a single continuous connection path, with one small rounded endpoint dot. Use a deep graphite plum rounded-square tile, a luminous warm coral front outline and a restrained pale lilac rear outline. Crisp deliberately simple geometry, generous interior negative space, thick strokes and superb readability at 16–32 pixels. Centered square composition, fill about 88% of the canvas, with genuinely transparent pixels outside the rounded-square tile. Flat premium product identity, minimal controlled tonal shading on tile only. No text, no initials, no mockup, no shadows outside the tile, no texture, no additional icons, no brand references.

</details>

## Lisans

Remote Session Manager’ın projeye ait kodu [GNU Genel Kamu Lisansı sürüm 3](LICENSE) (GPL-3.0-only) kapsamında dağıtılır. Üçüncü taraf bileşenlerin kendi lisansları geçerlidir. Her Windows sürümünün kaynak koduna [yayınlar](https://github.com/alsnyldrm/remote_session_manager/releases) sayfasında ilgili sürümün **Source code (zip)** bağlantısından ulaşabilirsiniz.

## Beta güncellemeleri

**Yardım → Güncelleme** penceresinde kurulu sürümünüzü görebilirsiniz. **Beta sürümüne katıl** başlangıçta işaretsizdir. Seçiminiz hemen kaydedilir. Elle denetlemek için **Güncelle** düğmesine basın. İşaretlediğinizde uygulama kararlı sürümlere ek olarak GitHub’daki imzalı beta yayınlarını da denetler. Kurulum için onayınız gerekir. İşareti kaldırmak kurulu sürümü düşürmez. Bir sonraki daha yeni kararlı sürüm geldiğinde onu alırsınız.

Beta yayını GitHub’da ön sürüm olarak işaretlenir. Her derlemeye benzersiz ve artan sayısal Windows sürümü verilir. Örneğin `v1.4.50-beta.1` etiketi için imzalı `manifest.json` ve `Remote-Session-Manager-1.4.50-win-x64.exe` aynı yayında bulunmalıdır. Sonraki kararlı sürüm daha yüksek bir numara kullanmalıdır.
