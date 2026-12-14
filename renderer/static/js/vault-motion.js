// A local demonstration. These sample lines never open an SSH or RDP connection.
const alphabet = '0123456789ABCDEF';
const commands = [
  ['# SSH SESSION / ENCRYPTED TUNNEL', 'hint'],
  ['$ ssh admin@srv-edge-01', 'command'],
  ['  Establishing secure connection…', 'muted'],
  ['  SSH-2.0 protocol negotiated', 'success'],
  ['  Host key verified              OK', 'success'],
  ['  Cipher: chacha20-poly1305', 'success'],
  [''],
  ['admin@srv-edge-01:~$ uptime', 'command'],
  ['  08:42:16  up 14 days,  02:31', 'muted'],
  ['admin@srv-edge-01:~$ df -h', 'command'],
  ['  Filesystem       Size  Used  Avail', 'muted'],
  ['  /dev/sda1         96G   29G    67G', 'muted'],
  ['admin@srv-edge-01:~$ systemctl status ssh', 'command'],
  ['  ● ssh.service — OpenSSH server', 'success'],
  ['    Active: active (running)', 'success'],
  [''],
  ['admin@srv-edge-01:~$', 'caret'],
];

function track(parent, duration, delay) {
  const stream = document.createElement('div');
  stream.className = 'vault-stream';
  stream.style.setProperty('--duration', duration + 's');
  stream.style.setProperty('--delay', delay + 's');
  parent.append(stream);
  return stream;
}

const rain = document.querySelector('#vaultMatrix');
for (let column = 0; column < 18; column++) {
  const stream = track(rain, 5.2 + column % 6 * .42, -column * .43);
  const glyphs = Array.from({ length: 39 }, (_, row) =>
    alphabet[(row * (column % 5 + 3) + column * 7 + Math.floor(row / 11)) % alphabet.length]).join('\n');
  const block = document.createElement('pre');
  block.textContent = glyphs;
  stream.append(block, block.cloneNode(true));
}

const feed = track(document.querySelector('.vault-command-feed'), 13.6, 0);
const block = document.createElement('div');
for (const [text, style] of commands) {
  const line = document.createElement('div');
  line.textContent = text;
  if (style) line.className = 'vault-line-' + style;
  block.append(line);
}
feed.append(block, block.cloneNode(true));

const bars = document.querySelector('.vault-monitor-bars');
const samples = [27, 34, 22, 47, 30, 56, 44, 63, 42, 32, 54, 39, 67, 49, 38, 57, 34, 47, 26, 37];
for (const [index, sample] of samples.entries()) {
  const bar = document.createElement('i');
  bar.style.setProperty('--height', (sample / 88) * 100 + '%');
  bar.style.setProperty('--delay', -(index % 7 * .18) + 's');
  bars.append(bar);
}
