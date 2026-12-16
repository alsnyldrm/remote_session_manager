import { SFTP } from 'ssh2/lib/protocol/SFTP.js';
import { tx } from '../../renderer/static/js/language.js';
import { requireValue, UserError } from '../errors.mjs';

const prompt = 'RSM_SUDO_PASSWORD>';
// Only the installed SFTP executable runs under sudo. No user input in the command.
function command(interactive) {
  const flags = interactive ? `-S -p '${prompt}'` : '-n';
  return `export LC_ALL=C
for sudo in /usr/bin/sudo /bin/sudo /usr/local/bin/sudo; do [ -x "$sudo" ] && break; done
[ -x "$sudo" ] || exit 125
for server in /usr/lib/openssh/sftp-server /usr/libexec/openssh/sftp-server /usr/lib/ssh/sftp-server /usr/libexec/sftp-server /usr/local/libexec/sftp-server; do
  if [ -x "$server" ]; then exec "$sudo" -k -u root ${flags} -- "$server"; fi
done
exit 126`;
}

function loginError(code, stderr, sent) {
  if (code === 125) return new UserError(400, tx('Sunucuda sudo bulunamadı.'));
  if (code === 126) return new UserError(400, tx('Sunucuda OpenSSH sftp-server bulunamadı.'));
  if (/require.*tty|must have a tty|terminal is required/i.test(stderr))
    return new UserError(403, tx('Sunucu sudo için etkileşimli terminal istiyor. SFTP sudo modu kullanılamıyor.'));
  if (/not allowed|not in the sudoers|may not run|permission denied/i.test(stderr))
    return new UserError(403, tx('Sunucu bu kullanıcının sftp-server komutunu sudo ile çalıştırmasına izin vermiyor.'));
  if (sent) return new UserError(403, tx('Sudo kimlik doğrulaması başarısız. Parolayı ve sudo iznini kontrol edin.'));
  if (/password is required|password required/i.test(stderr))
    return new UserError(401, tx('Sunucu sudo parolası istiyor.'));
  return new UserError(400, tx('Sudo ile SFTP başlatılamadı. SSH komut iznini ve sudo yapılandırmasını kontrol edin.'));
}

// ssh2's subsystem client uses this same codec. An exec channel already handles
// SSH flow control, so only adapt the SFTP packet input/output here.
function overExec(channel) {
  const protocol = {
    channelData: (_, packet) => channel.write(packet),
    channelClose: () => channel.destroy(),
  };
  const sftp = new SFTP({ _protocol: protocol }, {
    type: 'session', outgoing: { state: 'open', window: Infinity, packetSize: 32768 },
  });
  channel.on('data', data => sftp.push(data));
  return sftp;
}

export function sudoSftp(client, password, signal) {
  const interactive = password !== undefined;
  requireValue(!interactive || (typeof password === 'string' && password.length > 0 &&
    password.length <= 1024 && !/[\0\r\n]/.test(password)), tx('Geçerli bir sudo parolası girin.'));
  let secret = interactive ? Buffer.from(password + '\n') : null;
  password = undefined;
  return new Promise((resolve, reject) => {
    let channel, sftp, sent = false, closed = false, stderr = '', ready = false;
    const timer = setTimeout(() => stop(new UserError(408, tx('Sudo ile SFTP başlatma süresi doldu.'))), 20000);
    const abort = () => stop(new UserError(423, tx('Kasa kilitli veya oturum kapalı.')));
    function stop(error) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      secret?.fill(0);
      channel?.destroy();
      if (sftp) {
        sftp.outgoing.state = 'closed';
        sftp.push(null);
        sftp.emit('close');
      }
      if (!ready) reject(error);
    }
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    const fail = () => stop(loginError(undefined, stderr, sent));
    function connected(error, stream) {
      if (closed) { stream?.destroy(); return; }
      if (error) return fail();
      channel = stream;
      channel.on('error', fail);
      channel.once('close', code => stop(loginError(code, stderr, sent)));
      sftp = overExec(channel);
      sftp.on('error', fail);
      sftp.once('ready', () => {
        if (closed) return;
        clearTimeout(timer);
        ready = true;
        stderr = '';
        resolve(sftp);
      });
      channel.stderr.on('data', data => {
        if (ready || closed) return;
        stderr = (stderr + data.toString('utf8')).slice(-4096);
        if (!interactive || !stderr.includes(prompt)) return;
        if (sent) return fail();
        sent = true;
        stderr = '';
        channel.write(secret, err => {
          secret.fill(0);
          if (err) return fail();
          if (!closed) sftp._init();
        });
      });
      if (!interactive) sftp._init();
    }
    try { client.exec(command(interactive), connected); } catch { fail(); }
  });
}
