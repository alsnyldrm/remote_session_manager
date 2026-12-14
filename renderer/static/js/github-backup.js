import { external, unwrap } from './api.js';
import { el, openDialog, toast } from './ui.js';

const invoke = (action) => unwrap(window.desktop.githubBackup(action));
const button = (label, action, primary = false) => el('button',
  { class: primary ? 'btn primary' : 'btn', type: 'button', onclick: action }, label);

export function githubBackupPanel(setAvatar) {
  const controls = el('div', { class: 'list-toolbar' });
  const account = el('p', { class: 'hint' });
  const status = el('p', { class: 'hint', role: 'status', hidden: true });
  const panel = el('section', { class: 'profile-github', 'aria-label': 'GitHub yedeği' },
    el('h4', {}, 'GitHub yedeği'), account, controls, status);
  let link = null;

  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function paint() {
    if (!link) {
      account.textContent = 'Ayarları ve kayıtlı şifreleri GitHub hesabınızda kasa şifresiyle koruyarak yedekleyin.';
      controls.replaceChildren(button('GitHub’a bağlan', connect, true));
      return;
    }
    const last = link.lastBackup ? new Intl.DateTimeFormat('tr-TR', {
      dateStyle: 'short', timeStyle: 'short',
    }).format(new Date(link.lastBackup)) : 'Bu cihazdan henüz yedek alınmadı';
    account.textContent = link.login + ' · ' + last;
    controls.replaceChildren(...[button('Şimdi yedekle', confirmBackup, true),
      button('Son yedeği indir…', () => run('download', 'Şifreli yedek indiriliyor…')),
      link.gistId ? button('GitHub yedeğini aç', () => external('https://gist.github.com/' + encodeURIComponent(link.gistId))
        .catch((error) => toast(error.message, 'err'))) : null,
      button('GitHub resmini kullan', () => run('avatar', 'GitHub profil resmi alınıyor…')),
      button('Bağlantıyı yenile', connect),
      button('Bağlantıyı kes', () => run('disconnect', 'GitHub bağlantısı kaldırılıyor…'))].filter(Boolean));
  }

  function confirmBackup() {
    openDialog({
      title: 'GitHub’a şifreli yedek gönder',
      body: el('p', {}, 'Kasa şifrenizle korunan yedek, GitHub hesabınızda liste dışı bir Gist olarak saklanır. Bağlantıyı bilenler şifreli dosyayı indirebilir.'),
      buttons: [{ label: 'İptal' }, { label: 'Yedeği gönder', primary: true, onClick: () => {
        void run('backup', 'Şifreli yedek gönderiliyor…');
      } }],
    });
  }

  function connect() {
    for (const control of controls.children) control.disabled = true;
    message('');
    const note = el('p', { role: 'status' }, 'GitHub bağlantısı başlatılıyor…');
    const code = el('strong', { 'aria-label': 'Tek kullanımlık GitHub kodu' });
    const actions = el('div', { class: 'list-toolbar', hidden: true }, code,
      button('Kodu kopyala', async () => {
        try { await invoke('copy-code'); toast('GitHub kodu kopyalandı.', 'ok'); }
        catch (error) { toast(error.message, 'err'); }
      }),
      button('GitHub’ı aç', () => invoke('open-device').catch((error) => toast(error.message, 'err'))));
    let pending = true;
    const removeListener = window.desktop.onGitHubDevice(({ code: value }) => {
      note.textContent = 'GitHub’da giriş yapın ve bu tek kullanımlık kodu onaylayın. Uygulama bağlantıyı kendisi tamamlayacak.';
      code.textContent = value;
      actions.hidden = false;
    });
    const dialog = openDialog({
      title: 'GitHub’a bağlan', body: el('div', {}, note, actions),
      buttons: [{ label: 'İptal' }],
      onClose: () => {
        removeListener();
        code.textContent = '';
        if (pending) void invoke('cancel').catch(() => {});
      },
    });
    invoke('connect').then((result) => {
      if (!result) return;
      link = result.link;
      setAvatar(result.avatar);
      message(result.avatarUnavailable ? 'GitHub bağlandı. Profil resmi daha sonra yeniden alınabilir.' : 'GitHub bağlandı.');
    }).catch((error) => message(error.message)).finally(() => {
      pending = false;
      dialog.close(true);
      paint();
    });
  }

  async function run(action, pendingMessage) {
    for (const control of controls.children) control.disabled = true;
    message(pendingMessage);
    try {
      const result = await invoke(action);
      if (action === 'avatar') {
        setAvatar(result.avatar);
        message('GitHub profil resmi uygulandı.');
      } else if (action === 'backup') {
        link = result.link;
        message('Şifreli kasa yedeği GitHub’a kaydedildi.');
      } else if (action === 'download') {
        message(result ? result.name + ' kaydedildi. Kilit ekranındaki Şifreli dosya aç seçeneğiyle geri yükleyebilirsiniz.' : '');
      } else {
        link = null;
        message('GitHub bağlantısı kaldırıldı. Yedekler hesabınızda duruyor.');
      }
    } catch (error) { message(error.message); }
    finally { paint(); }
  }

  account.textContent = 'GitHub bağlantısı denetleniyor…';
  invoke('status').then((result) => { link = result; paint(); }).catch((error) => {
    paint();
    message(error.message);
  });
  return panel;
}
