import { tx } from './language.js';
import { emit, state } from './api.js';
// DOM, menü, diyalog ve bildirim yardımcıları.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'html') node.innerHTML = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `ico ${cls}`.trim());
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- bildirim
export function toast(msg, type = 'info', ms = 4200) {
  const box = document.getElementById('toasts');
  const t = el('div', { class: `toast ${type}` }, msg);
  box.append(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 320); }, ms);
}

// ---------------------------------------------------------------- menü
let openMenuEl = null;
const menuChain = [];
let menuSequence = 0;
function closeMenuBranch(depth) {
  for (const record of menuChain.splice(depth).reverse()) {
    clearTimeout(record.hoverTimer);
    record.menu.remove();
    record.anchor?.classList.remove('open');
    if (record.anchor?.hasAttribute('aria-expanded')) record.anchor.setAttribute('aria-expanded', 'false');
  }
  openMenuEl = menuChain[0]?.menu || null;
}
export function closeMenu() {
  const wasOpen = Boolean(openMenuEl);
  const callback = menuChain[0]?.onClose;
  closeMenuBranch(0);
  document.querySelectorAll('.menu-top.open').forEach((b) => b.classList.remove('open'));
  callback?.();
  if (wasOpen) emit('menu-closed');
}

function placeMenu(record, x, y, placement) {
  const gap = 4, bounds = record.anchor?.getBoundingClientRect(), r = record.menu.getBoundingClientRect();
  let left = bounds ? bounds.left : x, top = bounds ? bounds.bottom + gap : y;
  if (bounds && ['right', 'left'].includes(placement)) {
    const parent = record.anchor.closest('.menu')?.getBoundingClientRect() || bounds;
    left = placement === 'left' ? parent.left - r.width - gap : parent.right + gap; top = bounds.top;
    if (placement === 'right' && left + r.width > innerWidth - gap) left = parent.left - r.width - gap;
    else if (placement === 'left' && left < gap) left = parent.right + gap;
    record.side = left < parent.left ? 'left' : 'right';
  } else if (bounds && top + r.height > innerHeight - gap) top = bounds.top - r.height - gap;
  record.menu.style.left = `${Math.max(gap, Math.min(left, innerWidth - r.width - gap))}px`;
  record.menu.style.top = `${Math.max(gap, Math.min(top, innerHeight - r.height - gap))}px`;
}

function createMenu(x, y, items, { anchor, onClose, placement, depth = 0 }) {
  const menu = el('div', { class: 'menu', role: 'menu', id: `menu-${++menuSequence}`, dataset: { depth } });
  const record = { menu, anchor, onClose, depth, hoverTimer: null };
  const enabled = () => [...menu.querySelectorAll('.menu-item:not(:disabled)')];
  const openChild = (btn, item, focus = false) => {
    clearTimeout(record.hoverTimer);
    if (menuChain[depth + 1]?.anchor !== btn) {
      closeMenuBranch(depth + 1);
      const childItems = typeof item.submenu === 'function' ? item.submenu() : item.submenu;
      createMenu(0, 0, childItems, { anchor: btn, placement: record.side || 'right', depth: depth + 1 });
    }
    if (focus) menuChain[depth + 1]?.menu.querySelector('.menu-item:not(:disabled)')?.focus();
  };
  for (const item of items) {
    if (!item) continue;
    if (item === '-' || item.separator) { menu.append(el('div', { class: 'menu-sep' })); continue; }
    if (item.title) { menu.append(el('div', { class: 'menu-title' }, item.title)); continue; }
    const btn = el('button', { type: 'button', class: `menu-item ${item.danger ? 'danger' : ''}`, disabled: item.disabled, role: 'menuitem' });
    if (item.checked !== undefined) btn.append(el('span', { class: 'check' }, item.checked ? '✓' : ''));
    else btn.append(item.icon ? icon(item.icon) : el('span', { class: 'check' }));
    btn.append(el('span', {}, item.label));
    if (item.shortcut) btn.append(el('span', { class: 'sc' }, item.shortcut));
    if (item.submenu) {
      btn.append(el('span', { class: 'sc' }, '›'));
      btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'false');
    }
    btn.addEventListener('pointerenter', () => {
      clearTimeout(record.hoverTimer);
      if (item.disabled) return;
      if (item.submenu) record.hoverTimer = setTimeout(() => openChild(btn, item), 140);
      else closeMenuBranch(depth + 1);
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (item.submenu) { openChild(btn, item); return; }
      closeMenu();
      try { item.action?.()?.catch?.((error) => toast(error.message || tx('İşlem tamamlanamadı.'), 'err')); }
      catch (error) { toast(error.message || tx('İşlem tamamlanamadı.'), 'err'); }
    });
    btn.addEventListener('keydown', (e) => {
      if (item.submenu && e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); openChild(btn, item, true); }
    });
    menu.append(btn);
  }
  menu.addEventListener('pointerleave', () => clearTimeout(record.hoverTimer));
  menu.addEventListener('scroll', () => closeMenuBranch(depth + 1));
  menu.addEventListener('keydown', (e) => {
    const choices = enabled(), index = choices.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? choices.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
      choices[next]?.focus();
      const child = menuChain[depth + 1];
      if (child && child.anchor !== choices[next]) closeMenuBranch(depth + 1);
    } else if ((e.key === 'ArrowLeft' || e.key === 'Escape') && depth > 0) {
      e.preventDefault(); e.stopPropagation(); closeMenuBranch(depth); anchor?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); closeMenu(); anchor?.focus();
    } else if (e.key === 'Tab') closeMenu();
  });
  document.body.append(menu); menuChain.push(record); openMenuEl = menuChain[0].menu;
  if (anchor?.isConnected) { anchor.classList.add('open'); anchor.setAttribute('aria-haspopup', 'menu'); anchor.setAttribute('aria-expanded', 'true'); }
  placeMenu(record, x, y, placement);
  return menu;
}

export function showMenu(x, y, items, { anchor = null, onClose = null, placement = 'auto' } = {}) {
  closeMenu();
  return createMenu(x, y, items, { anchor, onClose, placement });
}
export function showDropdown(anchor, items) { return showMenu(0, 0, items, { anchor }); }
window.addEventListener('resize', closeMenu);
window.addEventListener('blur', closeMenu);
document.addEventListener('mousedown', (e) => {
  if (openMenuEl && !menuChain.some((r) => r.menu.contains(e.target)) && !e.target.closest('.menu-top')) closeMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Tab' && openMenuEl) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenuEl) { e.preventDefault(); e.stopImmediatePropagation(); const anchor = menuChain[0]?.anchor; closeMenu(); anchor?.focus(); } });

// ---------------------------------------------------------------- diyalog
const dialogStack = [];
export function openDialog({ title, icon: ic = null, width = 520, body, buttons = [], footLeft = null, onClose = null, beforeClose = null, closeOnBackdrop = false, parent = null }) {
  closeMenu();
  const previousFocus = document.activeElement;
  const back = el('div', { class: 'modal-back' });
  const dlg = el('div', { class: 'dialog', style: { width: `${width}px` }, role: 'dialog', 'aria-modal': 'true' });
  const xBtn = el('button', { class: 'x', title: tx('Kapat (Esc)') }, icon('close'));
  const head = el('div', { class: 'dlg-title' }, ic ? icon(ic) : null, el('span', {}, title), xBtn);
  const bodyEl = el('div', { class: 'dlg-body' });
  if (body) bodyEl.append(body);
  dlg.append(head, bodyEl);
  const foot = el('div', { class: 'dlg-foot' });
  if (footLeft) foot.append(el('div', { class: 'left' }, footLeft));
  const api = { el: dlg, body: bodyEl, foot, close: (force = false) => close(force), buttons: {} };
  for (const b of buttons) {
    const btn = el('button', { class: `btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`, type: 'button' }, b.icon ? icon(b.icon) : null, b.label);
    btn.addEventListener('click', async () => {
      if (!b.onClick) { close(); return; }
      btn.disabled = true;
      try {
        const r = await b.onClick(api);
        if (r !== false) close();
      } catch (e) {
        toast(e.message || String(e), 'err');
      } finally {
        btn.disabled = false;
      }
    });
    api.buttons[b.id || b.label] = btn;
    foot.append(btn);
  }
  if (buttons.length || footLeft) dlg.append(foot);
  back.append(dlg);
  // Kilit ekranından başlatılan işlemler aynı katmanda açılmalı.
  (parent || document.getElementById('layer')).append(back);
  dialogStack.push(api);

  let checkingClose = false;
  async function close(force = false) {
    if ((!force && checkingClose) || !back.isConnected) return;
    if (beforeClose && !force) {
      checkingClose = true;
      try { if (await beforeClose() === false) return; }
      finally { checkingClose = false; }
    }
    const i = dialogStack.indexOf(api);
    if (i >= 0) dialogStack.splice(i, 1);
    dlg.querySelectorAll('input[type=password]').forEach((input) => { input.value = ''; });
    back.remove();
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    if (previousFocus?.isConnected) previousFocus.focus();
    onClose && onClose();
  }
  xBtn.addEventListener('click', () => close());
  if (closeOnBackdrop) back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  // sürükle
  let drag = null;
  head.addEventListener('mousedown', (e) => {
    if (e.target.closest('.x')) return;
    const r = dlg.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    dlg.style.position = 'fixed';
    dlg.style.margin = '0';
    dlg.style.left = `${r.left}px`;
    dlg.style.top = `${r.top}px`;
    back.style.display = 'block';
    e.preventDefault();
  });
  const move = (e) => { if (drag) { dlg.style.left = `${e.clientX - drag.dx}px`; dlg.style.top = `${Math.max(0, e.clientY - drag.dy)}px`; } };
  const up = () => { drag = null; };
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const nodes = [...dlg.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter((n) => n.getClientRects().length);
    const first = nodes[0], last = nodes.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  });
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
  setTimeout(() => { const f = bodyEl.querySelector('[autofocus], input:not([type=hidden]):not([disabled]), select, textarea') || xBtn; f.focus(); }, 30);
  return api;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && dialogStack.length && !openMenuEl) {
    e.preventDefault();
    dialogStack[dialogStack.length - 1].close();
  }
  if (e.key === 'Enter' && dialogStack.length && !e.shiftKey && e.target.tagName === 'INPUT') {
    const top = dialogStack[dialogStack.length - 1];
    const primary = top.foot.querySelector('.btn.primary');
    if (primary && top.el.contains(e.target)) { e.preventDefault(); primary.click(); }
  }
});

export function hasOpenDialog() { return dialogStack.length > 0; }

export function dismissDialogs() {
  for (const dialog of [...dialogStack].reverse()) void dialog.close(true);
}

export function confirmDialog(message, { title = tx('Onay'), okLabel = tx('Tamam'), danger = false, parent = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    openDialog({
      title, width: 440, icon: danger ? 'warning' : 'info', parent,
      body: el('div', { style: { lineHeight: '1.6', whiteSpace: 'pre-line' } }, message),
      buttons: [
        { label: tx('İptal'), onClick: () => { done = true; resolve(false); } },
        { label: okLabel, primary: !danger, danger, onClick: () => { done = true; resolve(true); } },
      ],
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

// fields: [{name, label, type, value, options, placeholder, hint}]
export function formDialog({ title, fields, okLabel = tx('Tamam'), width = 480, icon: ic = null, intro = null, parent = null }) {
  return new Promise((resolve) => {
    let done = false;
    const form = el('div', { class: 'form-grid' });
    if (intro) form.append(el('div', { class: 'full hint' }, intro));
    const inputs = {};
    for (const f of fields) {
      let input;
      if (f.type === 'select') {
        input = el('select', {}, ...f.options.map((o) => el('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
      } else if (f.type === 'textarea') {
        input = el('textarea', { placeholder: f.placeholder || '', rows: f.rows || 5 });
        input.value = f.value ?? '';
      } else if (f.type === 'checkbox') {
        input = el('input', { type: 'checkbox', checked: !!f.value });
      } else {
        input = el('input', { type: f.type || 'text', placeholder: f.placeholder || '', autocomplete: f.type === 'password' ? 'new-password' : 'off', spellcheck: 'false' });
        input.value = f.value ?? '';
      }
      inputs[f.name] = input;
      input.setAttribute('aria-label', f.label);
      if (f.type === 'checkbox') form.append(el('span'), el('label', { class: 'check-row' }, input, f.label));
      else form.append(el('label', {}, f.label), input);
      if (f.hint) form.append(el('span'), el('div', { class: 'hint' }, f.hint));
    }
    openDialog({
      title, width, icon: ic, body: form, parent,
      buttons: [
        { label: tx('İptal'), onClick: () => { done = true; resolve(null); } },
        {
          label: okLabel, primary: true, onClick: () => {
            const out = {};
            for (const [k, i] of Object.entries(inputs)) out[k] = i.type === 'checkbox' ? i.checked : i.value;
            done = true;
            resolve(out);
          },
        },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

export function downloadBlob(name, data, type = 'text/plain;charset=utf-8') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function pickFile(accept = '') {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
    input.addEventListener('cancel', () => { resolve(null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

export function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-US', { timeZone: state.prefs.timezone || 'Europe/Istanbul', hour12: state.prefs.time_format === '12' });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(tx('Panoya kopyalandı.'), 'ok', 1800);
  } catch {
    toast(tx('Panoya erişilemedi (tarayıcı izni gerekli).'), 'warn');
  }
}

// Yalnız sekme şeridini yatay kaydır; terminalin/sayfanın konumu değişmesin.
export function scrollTabIntoView(strip, tab) {
  if (!tab || !strip.clientWidth) return;
  const bounds = strip.getBoundingClientRect(), item = tab.getBoundingClientRect();
  if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
  else if (item.right > bounds.left + strip.clientWidth) strip.scrollLeft += item.right - bounds.left - strip.clientWidth;
}
