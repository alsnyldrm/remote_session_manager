# Remote Session Manager

Bağımsız bir Windows x64 masaüstü uygulaması. Electron ve Node.js kullan. RDP protokolünü bu depodaki JavaScript motoruyla işle. Çalışma zamanı Python, SQL, WebRDP, bir uygulama sunucusu veya CDN gerektirmez.

- Referans: `/home/alisan/codex/web_rdp`. Oradan davranış ve arayüzü karşılaştırmak için oku. Bu projeyi o depoya yazma, gönderme veya dağıtma.
- Her kullanıcı isteğini `PROMPT.md` sonuna, İstanbul saatiyle ve sırları maskeleyerek ekle. Tamamlanma durumunu doğrulamayla birlikte işle.
- Uygulamayı tek bir yerel çalışma alanı ve profil ile doğrudan kasa ekranında aç. Kasa şifresini, kasa animasyonlarını, profil resmini ve RDP için isteğe bağlı akıllı kartı destekle. Hesap yönetimi, ayrı hesap girişi ve SAML/Entra kullanma.
- Türkçe çalışma alanını, RDP bağlantı akışlarını, klasörleri, uzak makine kimlik bilgilerini ve tema seçeneklerini koru. Denetim olaylarını sırsız yerel günlüğe yaz. Destek farklarını README'de somut olarak belirt.
- Çalışma alanını bağlantı parolalarıyla birlikte şifreli `.rsmcfg` dosyasında taşı. Dosya anahtarını kasa şifresinden Argon2id ile türet. AES-256-GCM, ChaCha20-Poly1305 ve XSalsa20-Poly1305 için ayrı anahtarlar ve taze nonce kullan. Dosyayı başka makinede aynı kasa şifresiyle açılabilir tut. İçe aktarmadan önce dosyayı doğrula ve mevcut kasayı şifreli yedekle.
- Açık şifreleri, PIN'leri, oturum içeriğini ve özel anahtarı diske, günlük çıktısına, komut satırına ya da tarayıcı deposuna yazma. Kasa kilitliyken RDP girdisi ve yeni bağlantı durur. Parmak izi onayı ve oturum kaydı açık kullanıcı kararı gerektirir.
- Electron ana sürecinde IPC gönderenini ve işlem için kasa yetkisini doğrula. Renderer süreçleri sandbox ve context isolation kullanır.
- Teslimden önce `npm run check`, `npm test` ve Windows x64 paketini doğrula. Windows'a özgü bağlantı veya donanım desteğini gerçek bir Windows testi olmadıkça doğrulanmış sayma.

## GitHub eşitlemesi

- Bu projeyi `remote_session_manager` adlı herkese açık GitHub deposuna eşitle.
- Commit mesajlarının başlığını, gövdesini ve GitHub eşitlemesine ilişkin açıklamaları yalnızca Türkçe yaz.
- Her kod değişikliğinden sonra proje doğrulamalarını çalıştır, değişikliği commit et, `origin` uzak deposuna push et ve uzak dalın commit SHA’sının gönderilen commit ile eşleştiğini doğrula.
- Kasaları, erişim anahtarlarını, özel anahtarları ve yerel oturum verilerini Git dışında tut.
