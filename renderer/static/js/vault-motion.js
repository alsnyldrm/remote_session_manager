// These are decorative sample lines. The lock screen never reads actual session data.
const alphabet = '0123456789ABCDEF日月火水木金土山川空光';
const commands = [
  'rsm vault status', 'read workspace.rsmcfg', 'session queue --list',
  'transport check --local', 'profile open --local', 'render desktop frame',
  'workspace inspect', 'verify backup header', 'channel ready', 'session idle',
];
const rain = document.querySelector('.vault-matrix-rain');
const feed = document.querySelector('.vault-command-feed');

function track(parent, text, className, duration, phase) {
  const element = document.createElement('div');
  element.className = className;
  element.style.setProperty('--run', duration + 's');
  element.style.setProperty('--phase', -phase + 's');
  for (let copy = 0; copy < 2; copy++) {
    const content = document.createElement('pre');
    content.textContent = text;
    element.append(content);
  }
  parent.append(element);
}

for (let column = 0; column < 24; column++) {
  const text = Array.from({ length: 110 }, (_, line) =>
    alphabet[(line * (column % 5 + 3) + column * 7 + Math.floor(line / 11)) % alphabet.length]).join('\n');
  track(rain, text, 'vault-glyph-track', 4.5 + column % 7 * .58, column * .47);
}

for (let lane = 0; lane < 2; lane++) {
  const text = Array.from({ length: 100 }, (_, row) => {
    const command = commands[(row * 3 + Math.floor(row / 9) + lane) % commands.length];
    return row % 5 === 4 ? '  ·   ·   ·' : (row % 3 === 0 ? '> ' : '  ') + command;
  }).join('\n');
  track(feed, text, 'vault-command-track', 5.4 + lane * 1.4, 1.2 + lane * 2.1);
}
