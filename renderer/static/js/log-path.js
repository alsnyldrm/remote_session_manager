export const DEFAULT_LOG_TEMPLATE = '%device_name%-%date%-%time%';

export function logPath(options, device, date = new Date(), timezone = 'Europe/Istanbul') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((p) => [p.type, p.value]));
  const macros = { device_name: device, date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}-${parts.minute}-${parts.second}`, year: parts.year, month: parts.month, day: parts.day };
  const expand = (text) => text.replace(/%(device_name|date|time|year|month|day)%/g, (_, k) => String(macros[k]).replace(/[\\/<>:"|?*\x00-\x1f]/g, '_'));
  const safe = (text) => expand(text).replace(/\\/g, '/').split('/').map((part) => {
    const name = part.replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(0, 180).replace(/[. ]+$/, '');
    return /^(?:con|nul|prn|aux|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ? '_' + name : name;
  }).filter(Boolean);
  const dirs = safe(options.log_directory || '');
  const template = (options.log_template || DEFAULT_LOG_TEMPLATE).replace(/\.(?:rsmlog|log)$/i, '');
  const name = safe(template).at(-1) || 'oturum';
  const extension = options.log_encrypted ? 'rsmlog' : options.log_extension?.replace(/^\./, '') || 'log';
  return [...dirs, name + '.' + extension];
}
