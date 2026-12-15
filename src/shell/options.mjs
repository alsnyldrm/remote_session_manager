import { tx } from '../../renderer/static/js/language.js';
import sshAlgorithms from 'ssh2/lib/protocol/constants.js';
import { requireValue } from '../errors.mjs';
import { DEFAULT_LOG_TEMPLATE } from '../../renderer/static/js/log-path.js';

export const ALGORITHMS = Object.freeze({
  encryption_algs: ['aes256-gcm@openssh.com', 'aes128-gcm@openssh.com', 'chacha20-poly1305@openssh.com', 'aes256-ctr', 'aes192-ctr', 'aes128-ctr'].filter(name=>sshAlgorithms.SUPPORTED_CIPHER.includes(name)),
  mac_algs: ['hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512-etm@openssh.com', 'hmac-sha2-256', 'hmac-sha2-512'].filter(name=>sshAlgorithms.SUPPORTED_MAC.includes(name)),
  kex_algs: ['curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521', 'diffie-hellman-group14-sha256', 'diffie-hellman-group16-sha512', 'diffie-hellman-group18-sha512'].filter(name=>sshAlgorithms.SUPPORTED_KEX.includes(name)),
});
export const SHELL_OPTIONS = Object.freeze({
  term_type: 'xterm-256color', encoding: 'utf-8', keepalive: 30, keepalive_count: 3, connect_timeout: 20,
  login_rules_enabled: true, login_script_enabled: true, login_script_delay_ms: 300,
  color_scheme: '', font_size: 0, font_family: '', font_style: 'normal',
  backspace: 'del', delete_key: 'vt220', enter_key: 'cr', alt_as_meta: true, auto_reconnect: false,
  reconnect_interval: 3, reconnect_limit: 0, log_enabled: false, log_template: DEFAULT_LOG_TEMPLATE,
  log_directory: '', log_destination: 'logs', log_extension: '', log_encrypted: false,
  icon: 'terminal', auth_profile_id: '', ask_auth_profile: false,
  host_key_policy: 'ask', encryption_algs: [], mac_algs: [], kex_algs: [], compression: false, ip_version: 'auto', tcp_nodelay: true,
  forwards: [], sftp_directory: '.', scrollback: 0, cursor_style: '', cursor_blink: 'inherit', line_height: 1,
  letter_spacing: 0, padding: 5, foreground: '', background: '', cursor_color: '', highlight_set: '', bell: '',
  scroll_on_output: 'inherit', scroll_on_input: 'inherit', trace: false,
  baud_rate: 9600, data_bits: 8, stop_bits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, dtr: true, rts: true,
});
const choices = {
  host_key_policy: ['reject','ask','accept'],
  term_type: ['xterm-256color','xterm','vt100','vt220','linux','screen-256color'],
  encoding: ['utf-8','iso-8859-9','windows-1254','iso-8859-1','windows-1252','koi8-r'],
  font_style: ['normal','bold','underline','bold-underline'], backspace: ['del','bs','vt220'], delete_key: ['vt220','del','bs'],
  enter_key: ['cr','lf','crlf'], log_destination: ['download','logs','directory'], ip_version: ['auto','ipv4','ipv6'],
  cursor_style: ['','block','bar','underline'], cursor_blink: ['inherit','on','off'], bell: ['','none','visual','sound'],
  scroll_on_input: ['inherit','on','off'], scroll_on_output: ['inherit','on','off'],
  data_bits: [5,6,7,8], stop_bits: [1,1.5,2], parity: ['none','even','odd','mark','space'],
};
const bounds = { keepalive:[0,3600], keepalive_count:[1,20], connect_timeout:[3,120], login_script_delay_ms:[50,10000],
  font_size:[0,40], reconnect_interval:[1,3600], reconnect_limit:[0,1440], scrollback:[0,100000], line_height:[1,2],
  letter_spacing:[-2,10], padding:[0,40], baud_rate:[50,4000000] };
export function text(value, max = 1000, required = false) {
  requireValue(typeof value === 'string' && value.length <= max && !value.includes('\0') && (!required || value.trim()), tx('Alan değeri geçersiz veya çok uzun.'));
  return value;
}
export function integer(value, min, max) {
  requireValue(Number.isInteger(value) && value >= min && value <= max, tx('Sayısal ayar geçersiz.')); return value;
}
export function shellOptions(incoming = {}, current = {}) {
  requireValue(incoming && typeof incoming === 'object' && !Array.isArray(incoming), tx('Terminal ayarları geçersiz.'));
  const out = structuredClone(SHELL_OPTIONS);
  if (current.log_enabled === true && current.log_encrypted === undefined) out.log_encrypted = true;
  for (const source of [current, incoming]) for (const [key, value] of Object.entries(source)) {
    if (!Object.hasOwn(SHELL_OPTIONS,key)) continue;
    if (Object.hasOwn(ALGORITHMS,key)) {
      requireValue(Array.isArray(value) && value.length <= 16 && new Set(value).size === value.length && value.every(v => ALGORITHMS[key].includes(v)), tx('SSH algoritması desteklenmiyor.'));
      out[key] = [...value];
    } else if (key === 'forwards') {
      requireValue(Array.isArray(value) && value.length <= 16, tx('En fazla 16 tünel ekleyebilirsiniz.'));
      out.forwards = value.map(r => {
        requireValue(['local','remote'].includes(r.direction), tx('Tünel yönü geçersiz.'));
        integer(r.listen_port, 0, 65535); requireValue(r.listen_port === 0 || r.listen_port >= 1024, tx('Dinleme portu 0 veya en az 1024 olmalı.'));
        integer(r.port, 1, 65535); text(r.host,255,true);
        requireValue(/^[A-Za-z0-9._:\-[\]%]+$/.test(r.host), tx('Tünel hedefi geçersiz.'));
        return { direction:r.direction, listen_port:r.listen_port, host:r.host, port:r.port, description:text(r.description || '',160) };
      });
    } else {
      if (typeof SHELL_OPTIONS[key] === 'boolean') requireValue(typeof value === 'boolean', tx('Terminal ayarı geçersiz.'));
      else if (typeof SHELL_OPTIONS[key] === 'number') {
        requireValue(typeof value === 'number' && Number.isFinite(value), tx('Terminal sayısal ayarı geçersiz.'));
        const range=bounds[key]; if (range) requireValue(value>=range[0] && value<=range[1], tx('Terminal sayısal ayarı sınır dışında.'));
        if (!['stop_bits','line_height','letter_spacing'].includes(key)) requireValue(Number.isInteger(value), tx('Tam sayı girin.'));
      } else text(value, key==='sftp_directory'?1024:500);
      if (choices[key]) requireValue(choices[key].includes(value), tx('Terminal seçeneği desteklenmiyor.'));
      if (['foreground','background','cursor_color'].includes(key)) requireValue(!value || /^#[a-f0-9]{6}$/i.test(value), tx('Renk #RRGGBB biçiminde olmalı.'));
      if (['log_template','log_directory'].includes(key)) requireValue(!/[\0\r\n]/.test(value) && !value.replaceAll('\\','/').split('/').includes('..'), tx('Günlük yolu geçersiz.'));
      if (key === 'log_extension') requireValue(/^(?:\.?[a-z0-9]{1,12})?$/i.test(value), tx('Günlük uzantısı geçersiz.'));
      out[key]=value;
    }
  }
  return out;
}
export function serialPath(value) {
  text(value,255,true);
  requireValue(/^COM[1-9]\d{0,4}$/i.test(value) || /^\/dev\/(?:tty[A-Za-z0-9._/-]+|cu\.[A-Za-z0-9._-]+|pts\/\d+|serial\/by-id\/[A-Za-z0-9._:-]+)$/.test(value), tx('COM portunu veya geçerli bir seri aygıt yolunu seçin.'));
  requireValue(!value.split('/').includes('..'), tx('Seri aygıt yolu geçersiz.'));
  return /^com/i.test(value) ? value.toUpperCase() : value;
}
