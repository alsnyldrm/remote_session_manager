import { external, unwrap } from './api.js';
import { el, openDialog, toast } from './ui.js';

const invoke = (action, body) => unwrap(window.desktop.githubBackup(action, body));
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
      account.textContent = 'Ayarları ve kayıtlı şifreleri özel GitHub deponuza şifreli olarak yedekleyin.';
      controls.replaceChildren(button('GitHub’a bağlan', connect, true));
      return;
    }
    const last = link.lastBackup ? new Intl.DateTimeFormat('tr-TR', {
      dateStyle: 'short', timeStyle: 'short',
    }).format(new Date(link.lastBackup)) : 'Henüz yedek alınmadı';
    account.textContent = link.login + '/' + link.repository + ' · ' + last;
    controls.replaceChildren(button('Şimdi yedekle', () => run('backup', 'Şifreli yedek gönderiliyor…'), true),
      button('Depoyu aç', () => open('https://github.com/' + encodeURIComponent(link.login) + '/' + encodeURIComponent(link.repository))),
      button('GitHub resmini kullan', () => run('avatar', 'GitHub profil resmi alınıyor…')),
      button('Bağlantıyı yenile', connect),
      button('Bağlantıyı kes', () => run('disconnect', 'GitHub bağlantısı kaldırılıyor…')));
  }

  function open(url) { return external(url).catch((error) => toast(error.message, 'err')); }

  function connect() {
    const repository = el('input', {
      class: 'field-input', id: 'github-repository-name', maxlength: 100, value: link?.repository ?? '',
      autocomplete: 'off', spellcheck: 'false', autofocus: true,
    });
    const access = el('input', {
      class: 'field-input', id: 'github-backup-access', maxlength: 512,
      type: 'password', autocomplete: 'off', spellcheck: 'false',
    });
    const note = el('p', { role: 'status', class: 'hint' });
    const body = el('div', {},
      el('p', { class: 'hint' }, 'Kendi hesabınızda README ile başlatılmış özel bir depo seçin. Anahtarı yalnız bu depoya yetkilendirin ve Contents iznini Read and write olarak ayarlayın.'),
      el('div', { class: 'list-toolbar' },
        button('GitHub’da depo oluştur', () => open('https://github.com/new')),
        button('GitHub’da erişim anahtarı oluştur', () => open('https://github.com/settings/personal-access-tokens/new'))),
      el('div', { class: 'form-grid' },
        el('label', { for: repository.id }, 'Özel depo adı'), repository,
        el('label', { for: access.id }, 'İnce ayarlı erişim anahtarı'), access),
      note);
    let busy = false;
    openDialog({
      title: 'GitHub’a bağlan', width: 600, body, beforeClose: () => !busy,
      onClose: () => { access.value = ''; },
      buttons: [{ label: 'İptal' }, {
        label: 'Bağlan', primary: true, onClick: async () => {
          busy = repository.disabled = access.disabled = true;
          note.textContent = 'GitHub hesabı doğrulanıyor…';
          try {
            const pending = invoke('connect', { repository: repository.value, access: access.value });
            access.value = '';
            const result = await pending;
            link = result.link;
            if (panel.isConnected) setAvatar(result.avatar);
            paint();
            message(result.avatarUnavailable ? 'GitHub bağlandı. Profil resmi alınamadı, daha sonra tekrar deneyebilirsiniz.' : 'GitHub bağlandı.');
          } catch (error) {
            note.textContent = error.message;
            return false;
          } finally { busy = repository.disabled = access.disabled = false; }
        },
      }],
    });
  }

  async function run(action, pendingMessage) {
    for (const control of controls.children) control.disabled = true;
    message(pendingMessage);
    try {
      const result = await invoke(action);
      if (action === 'avatar') {
        if (panel.isConnected) setAvatar(result.avatar);
        message('GitHub profil resmi uygulandı.');
      } else if (action === 'backup') {
        link = result.link;
        message(result.name + ' GitHub’a kaydedildi.');
      } else {
        link = null;
        message('GitHub bağlantısı kaldırıldı. Depodaki yedek dosyası duruyor.');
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
