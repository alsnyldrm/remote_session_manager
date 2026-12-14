# GitHub üzerinden otomatik güncelleme

**Yardım → Güncelleme**, açılış denetimi ve saatlik denetim aynı herkese açık GitHub Releases kanalını kullanır. Güncelleme için GitHub hesabı veya erişim anahtarı gerekmez.

Yeni sürümün imzalı değişiklikleri onay penceresinde gösterilir. **Güncelle** seçilince kurucu indirilir, boyutu ve SHA-256 özeti doğrulanır, açık oturumlar kapatılır ve Windows kurulumu başlar.

Eski kanalın kurucusuyla kurulmuş bir uygulamada yeni doğrulama anahtarına geçmek için bu deponun en yeni Windows x64 kurucusunu bir kez çalıştırın. Sonraki sürümleri uygulamanın güncelleme ekranından alın.

## Otomatik yayın

`.github/workflows/windows-release.yml`, ana dala gelen uygulama ve test değişiklikleri için Windows x64 kurucusunu üretir. İş akışı son kararlı sürümün üstünde bir sürüm numarası seçer, testleri çalıştırır ve kurucudan çıkarılan dosyaları kaynaklarla karşılaştırır. Kaynak commit mesajları imzalı sürüm notları olarak hazırlanır.

Yayıncının Ed25519 özel anahtarı, deponun `RSM_UPDATE_SIGNING_KEY` adlı GitHub Actions sırrında PKCS#8 DER Base64 biçiminde tutulur. Uygulamanın ortak doğrulama anahtarı `src/update-channel.mjs` içindedir. İmzalama adımı bu çiftin eşleşmesini denetler. İş akışı kurucu ve `manifest.json` dosyalarının GitHub’daki özetlerini doğrular, ardından kararlı yayını açar ve uygulamanın kullandığı indirme yolunu sınar. [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
