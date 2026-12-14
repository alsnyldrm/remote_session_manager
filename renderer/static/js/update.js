import { unwrap } from './api.js';
import { toast } from './ui.js';

export async function updateDialog() {
  toast('Güncellemeler denetleniyor…', 'info');
  try {
    const result = await unwrap(window.desktop.checkUpdates());
    const messages = {
      current: 'Uygulama güncel.',
      missing: 'Kararlı yayında imzalı güncelleme bildirimi bulunamadı.',
      'private-missing': 'Kararlı yayın bulunamadı veya cihazın yayın erişimi eksik.',
      'managed-access': 'Bu cihaz için güncelleme erişimi hazırlanmalı. Kurulum yöneticisine başvurun.',
      'access-unreadable': 'Kayıtlı GitHub güncelleme yetkisi bu Windows hesabında açılamadı. Cihaz erişimini yeniden hazırlayın.',
      locked: 'Güncelleme denetimi için kasayı açın.',
      available: 'Windows x64 güncellemesi hazır.',
    };
    if (messages[result?.state]) {
      const style = result.state === 'access-unreadable' ? 'err' : result.state === 'current' ? 'ok' : 'info';
      toast(messages[result.state], style);
    }
  } catch (error) {
    toast(error.message, 'err');
  }
}
