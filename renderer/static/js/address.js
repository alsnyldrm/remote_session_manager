export function parseAddress(value) {
  const ssh = /^ssh[ \t]+(\S+)$/i.exec(value);
  const destination = ssh ? ssh[1] : value;
  const login = ssh && /^([\w.-]{1,300})@(.+)$/.exec(destination);
  const address = login ? login[2] : destination;
  const target = /^\[([a-f\d:.]+)\](?::(\d{1,5}))?$/i.exec(address)
    || /^([a-z0-9_][a-z0-9_.-]*)(?::(\d{1,5}))?$/i.exec(address);
  const host = target?.[1] || (/^[a-f\d:.]+$/i.test(address) && address.split(':').length > 2 ? address : '');
  const port = target?.[2] === undefined ? null : Number(target[2]);
  if (!host || (port !== null && (port < 1 || port > 65535))) return null;
  return { protocol: ssh || port === 22 ? 'ssh' : null, host, port, username: login?.[1] || '' };
}
