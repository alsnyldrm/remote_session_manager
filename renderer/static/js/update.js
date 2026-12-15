import { tx } from './language.js';
import { unwrap } from './api.js';
import { toast } from './ui.js';

export async function updateDialog() {
  toast(tx('Güncellemeler denetleniyor…'), 'info');
  try {
    const result = await unwrap(window.desktop.checkUpdates());
    const messages = {
      current: tx('Uygulama güncel.'),
      missing: tx('Kararlı yayında imzalı güncelleme bildirimi bulunamadı.'),
      'private-missing': tx('Kararlı yayın bulunamadı veya cihazın yayın erişimi eksik.'),
      'managed-access': tx('Bu cihaz için güncelleme erişimi hazırlanmalı. Kurulum yöneticisine başvurun.'),
      'access-unreadable': tx('Kayıtlı GitHub güncelleme yetkisi bu Windows hesabında açılamadı. Cihaz erişimini yeniden hazırlayın.'),
      locked: tx('Güncelleme denetimi için kasayı açın.'),
      available: tx('Windows x64 güncellemesi hazır.'),
    };
    if (messages[result?.state]) {
      const style = result.state === 'access-unreadable' ? 'err' : result.state === 'current' ? 'ok' : 'info';
      toast(messages[result.state], style);
    }
  } catch (error) {
    toast(error.message, 'err');
  }
}
