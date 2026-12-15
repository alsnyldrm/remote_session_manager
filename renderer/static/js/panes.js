import { tx } from './language.js';
// Bölme grupları: her bölme kendi sekmelerini ve hızlı komut kümesini taşır.
import { el, icon, showMenu, scrollTabIntoView } from './ui.js';
import { state } from './api.js';

export class PaneLayout {
  constructor(app) {
    this.app = app;
    this.activeTabs = new Map();
    this.quickSets = new Map();
    this.weights = new Map();
    this.order = [];
  }

  assign(tab) { tab.groupId = this.app.active?.groupId || 'g1'; }
  members(id = this.app.active?.groupId) { return this.app.layout === 'tabs' ? this.app.tabs : this.app.tabs.filter((t) => t.groupId === id); }
  active(id) { const tabs = this.app.tabs.filter((t) => t.groupId === id); return tabs.find((t) => t.id === this.activeTabs.get(id)) || tabs[0]; }

  split(layout) {
    if (layout !== 'tabs' && new Set(this.app.tabs.map((t) => t.groupId)).size <= 1) {
      this.app.tabs.forEach((t, i) => { t.groupId = `g${i + 1}`; });
      this.order = this.app.tabs.map((t) => t.groupId);
    }
  }

  move(tabId, groupId) {
    const tab = this.app.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.groupId = groupId;
    this.activeTabs.set(groupId, tab.id);
    this.app.activate(tab);
  }

  newGroupId() {
    let n = 1;
    const ids = new Set(this.app.tabs.map((t) => t.groupId));
    while (ids.has(`g${n}`)) n++;
    return `g${n}`;
  }

  separate(tab, layout) {
    if (!tab || this.members(tab.groupId).length < 2) return;
    const original = tab.groupId;
    const groupId = this.newGroupId();
    const ids = [...new Set(this.app.tabs.map((t) => t.groupId))];
    this.order = [...this.order.filter((id) => ids.includes(id)), ...ids.filter((id) => !this.order.includes(id))];
    this.order.splice(this.order.indexOf(original) + 1, 0, groupId);
    tab.groupId = groupId;
    this.app.layout = layout;
    document.getElementById('sessions').dataset.layout = layout;
    this.app.activate(tab); this.app.refitAll();
    tab.wrap.closest('.terminal-group')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  tileAll(layout) {
    this.app.tabs.forEach((tab, n) => { tab.groupId = `g${n + 1}`; });
    this.weights.clear();
    this.order = this.app.tabs.map((tab) => tab.groupId);
    this.app.setLayout(layout);
  }

  menu(tab) {
    const current = [...new Set(this.app.tabs.map((t) => t.groupId))];
    const ids = [...this.order.filter((id) => current.includes(id)), ...current.filter((id) => !this.order.includes(id))];
    return [
      { label: tx('Sağda ayrı bölmeye taşı'), icon: 'tile-v', disabled: !tab || this.members(tab.groupId).length < 2, action: () => this.separate(tab, 'vertical') },
      { label: tx('Altta ayrı bölmeye taşı'), icon: 'tile-h', disabled: !tab || this.members(tab.groupId).length < 2, action: () => this.separate(tab, 'horizontal') },
      { label: tx('Tüm sekmeleri yan yana'), icon: 'tile-v', disabled: this.app.tabs.length < 2, action: () => this.tileAll('vertical') },
      { label: tx('Tüm sekmeleri alt alta'), icon: 'tile-h', disabled: this.app.tabs.length < 2, action: () => this.tileAll('horizontal') },
      { label: tx('Tüm sekmeleri ızgarada aç'), icon: 'grid', disabled: this.app.tabs.length < 2, action: () => this.tileAll('grid') },
      ...(this.app.layout === 'tabs' ? [] : ids.filter((id) => id !== tab?.groupId).map((id) => ({
        label: `${tx("Bölme ")}${ids.indexOf(id) + 1}${tx(" içine taşı")}`, icon: 'tabs', action: () => this.move(tab.id, id),
      }))),
      { label: tx('Tek sekme çubuğuna dön'), icon: 'tabs', disabled: this.app.layout === 'tabs', action: () => this.app.setLayout('tabs') },
    ];
  }

  render() {
    const app = this.app, container = document.getElementById('sessions');
    const grouped = app.layout !== 'tabs' && app.tabs.length > 0;
    container.classList.toggle('grouped', grouped);
    document.getElementById('tabbar').hidden = grouped;
    app.syncTerminalBars();
    if (!grouped) {
      app.tabs.forEach((tab) => { tab.wrap.hidden = false; if (tab.wrap.parentElement !== container) container.append(tab.wrap); });
      container.querySelectorAll(':scope > .terminal-group, :scope > .pane-splitter').forEach((n) => n.remove());
      return;
    }
    if (app.active) this.activeTabs.set(app.active.groupId, app.active.id);
    const currentIds = [...new Set(app.tabs.map((t) => t.groupId))];
    this.order = [...this.order.filter((id) => currentIds.includes(id)), ...currentIds.filter((id) => !this.order.includes(id))];
    const ids = this.order;
    const existing = new Map([...container.querySelectorAll(':scope > .terminal-group')].map((node) => [node.dataset.group, node]));
    container.querySelectorAll(':scope > .pane-splitter').forEach((node) => node.remove());
    const order = [];
    ids.forEach((id, index) => {
      let group = existing.get(id);
      if (!group) {
        group = el('section', { class: 'terminal-group', dataset: { group: id }, 'aria-label': `${tx("Terminal bölmesi ")}${index + 1}` },
          el('div', { class: 'pane-tabs', role: 'tablist' }), el('div', { class: 'pane-content' }), el('div', { class: 'quickbar pane-quickbar' }));
        group.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-rsm-tab')) e.preventDefault(); });
        group.addEventListener('drop', (e) => { const tid = e.dataTransfer.getData('text/x-rsm-tab'); if (tid) { e.preventDefault(); e.stopPropagation(); this.move(tid, id); } });
      }
      group.style.setProperty('--pane-weight', this.weights.get(id) || 1);
      group.classList.toggle('active-group', app.active?.groupId === id);
      const active = this.active(id);
      const tabs = app.tabs.filter((t) => t.groupId === id);
      const header = group.querySelector('.pane-tabs');
      const scrollLeft = header.scrollLeft, activeChanged = header.dataset.active !== active?.id;
      const key = JSON.stringify(tabs.map((tab) => [tab.id, tab.title, tab.status, tab.color]));
      if (header.dataset.tabs !== key) header.replaceChildren(...tabs.map((tab) => {
        const button = el('button', { class: `pane-tab ${tab === active ? 'active' : ''}`, role: 'tab', dataset: { tab: tab.id }, 'aria-selected': tab === active, draggable: 'true' },
          el('span', { class: `dot ${tab.status}` }), el('span', { class: 'title' }, tab.title));
        button.addEventListener('click', () => app.activate(tab));
        button.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-rsm-tab', tab.id); e.dataTransfer.effectAllowed = 'move'; });
        button.addEventListener('dblclick', () => app.renameTab(tab));
        button.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          app.activate(tab);
          showMenu(e.clientX, e.clientY, app.tabMenu(tab, { header: true }));
        });
        const close = el('button', { class: 'tb-btn sm pane-tab-close', title: `${tab.title}${tx(" sekmesini kapat")}`, 'aria-label': `${tab.title}${tx(" sekmesini kapat")}` }, icon('close', 'sm'));
        close.addEventListener('click', () => app.closeTab(tab));
        return el('div', { class: 'pane-tab-pair', style: tab.color ? { '--tab-color': tab.color } : null }, button, close);
      }), el('button', { class: 'tb-btn sm', title: tx('Bu bölmede yeni bağlantı'), onclick: () => { app.activate(this.active(id)); app.focusAddress(); } }, icon('plus', 'sm')));
      header.dataset.tabs = key;
      header.querySelectorAll('.pane-tab').forEach((button) => { const selected = button.dataset.tab === active?.id; button.classList.toggle('active', selected); button.setAttribute('aria-selected', String(selected)); });
      header.scrollLeft = scrollLeft;
      if (activeChanged) scrollTabIntoView(header, header.querySelector('.pane-tab.active'));
      header.dataset.active = active?.id || '';
      const body = group.querySelector('.pane-content');
      tabs.forEach((tab) => { tab.wrap.hidden = tab !== active; if (tab.wrap.parentElement !== body) body.append(tab.wrap); });
      app.renderQuickbarInto(group.querySelector('.pane-quickbar'), id);
      group.querySelector('.pane-quickbar').hidden = state.prefs.show_quickbar === false || Boolean(active && !active.term);
      order.push(group);
      if (index < ids.length - 1 && app.layout !== 'grid') order.push(this.splitter(id, ids[index + 1], app.layout));
    });
    for (const [id, node] of existing) if (!ids.includes(id)) node.remove();
    const offset = document.getElementById('welcome')?.parentElement === container ? 1 : 0;
    order.forEach((node, index) => { const before = container.children[index + offset]; if (before !== node) container.insertBefore(node, before || null); });
  }

  splitter(first, second, layout) {
    const vertical = layout === 'vertical';
    const handle = el('div', { class: 'pane-splitter', role: 'separator', tabindex: 0, 'aria-label': tx('Bölme boyutunu değiştir'), 'aria-orientation': vertical ? 'vertical' : 'horizontal' });
    const apply = (ratio) => {
      ratio = Math.max(.12, Math.min(.88, ratio));
      const sum = (this.weights.get(first) || 1) + (this.weights.get(second) || 1);
      this.weights.set(first, sum * ratio); this.weights.set(second, sum * (1 - ratio));
      document.querySelectorAll('.terminal-group').forEach((g) => g.style.setProperty('--pane-weight', this.weights.get(g.dataset.group) || 1));
      this.app.refitAll();
    };
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault(); handle.setPointerCapture(e.pointerId);
      const a = document.querySelector(`.terminal-group[data-group="${first}"]`).getBoundingClientRect();
      const b = document.querySelector(`.terminal-group[data-group="${second}"]`).getBoundingClientRect();
      const origin = vertical ? a.left : a.top, length = vertical ? a.width + b.width : a.height + b.height;
      const move = (ev) => apply(((vertical ? ev.clientX : ev.clientY) - origin) / length);
      const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault(); const a = this.weights.get(first) || 1, b = this.weights.get(second) || 1;
      apply(a / (a + b) + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -.05 : .05));
    });
    return handle;
  }
}
