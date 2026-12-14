export function logPath(options, device, date = new Date(), timezone = 'Europe/Istanbul') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((p) => [p.type, p.value]));
  const macros = { device_name: device, date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}-${parts.minute}-${parts.second}`, year: parts.year, month: parts.month, day: parts.day };
  const expand = (text) => text.replace(/%(device_name|date|time|year|month|day)%/g, (_, k) => String(macros[k]).replace(/[\\/<>:"|?*\x00-\x1f]/g, '_'));
  const safe = (text) => expand(text).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').map((p) => p.replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(0, 180));
  const dirs = safe(options.log_directory || '');
  const name = safe(options.log_template || '%device_name%-%date%-%time%.log').at(-1) || 'oturum.log';
  return [...dirs, name];
}
