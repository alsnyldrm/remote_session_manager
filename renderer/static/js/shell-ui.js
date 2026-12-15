import { tx, paletteLabels } from './language.js';
import { state, get, post, put, savePrefs, terminal, external, emit } from './api.js';
import { el, icon, openDialog, formDialog, confirmDialog, showMenu, showDropdown, toast, pickFile, hasOpenDialog } from './ui.js';
import { installCompose } from './compose.js';
import { connectionDialog } from './connection-dialog.js';
import { TermTab } from './terminal-tab.js';
import { sessionDialog, quickCommandManager, quickCommandForm, editQuickCommand, highlightManager, bulkCommandDialog } from './shell-dialogs.js';
import { PaneLayout } from './panes.js';
import { sessionBrowser } from './session-browser.js';
import { sftpWindow } from './sftp.js';
import { DEFAULT_SCHEMES, FONTS } from './schemes.js';
import { settingsDialog } from './options.js';
import { quickSetMenu, quickSetPath, chooseQuickSet } from './quick-folders.js';
import { DEFAULT_LOG_TEMPLATE } from './log-path.js';

const $=id=>document.getElementById(id);
const terminalTab=t=>Boolean(t?.term);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const enterSequence=tab=>({lf:'\n',crlf:'\r\n'})[tab.conn.options.enter_key]||'\r';
const defaults={sidebar_side:'left',font_family:'Ubuntu Mono',font_size:15,scrollback:10000,color_scheme:'xshell-black',cursor_style:'block',cursor_blink:true,bell:'none',scroll_on_output:true,scroll_on_input:true,log_template:DEFAULT_LOG_TEMPLATE,log_directory:'',log_destination:'logs'};
const typeOf=c=>c?.protocol||'rdp';
const symbols=c=>c.icon||(typeOf(c)==='rdp'?'monitor':typeOf(c)==='ssh'?'terminal':'link');
const terminalPaletteOptions = (label) => [{ value: '', label },
  ...(state.terminalPalettes ?? DEFAULT_SCHEMES).map(({ id, name }) => ({ value: id, label: name }))];
export const connectionProtocol=c=>({rdp:'RDP',ssh:'SSH',serial:tx('SSH · Seri port')})[typeOf(c)];
export { symbols, terminalTab };

function terminalEditingItems(tab) {
  return [
    { label: tx('Kopyala'), icon: 'copy', shortcut: 'Ctrl+Shift+C', action: () => tab.copy() },
    { label: tx('Yapıştır'), icon: 'paste', shortcut: 'Ctrl+V', action: () => tab.paste() },
    { label: tx('Terminalde ara…'), icon: 'search', shortcut: 'Ctrl+Shift+F', action: () => tab.toggleFind() },
    { label: tx('Tümünü seç'), action: () => tab.selectAll() },
    { label: tx('Görünür ekranı seç'), action: () => tab.selectScreen() },
    { label: tx('Seçili metni düzenle…'), action: () => tab.textEditor() },
  ];
}

function newSsh(app,folderId,preset) {
  return sessionDialog(app,null,{folderId,preset,openSerial:()=>serialDialog(app,null,folderId)});
}

export function newConnection(app,folderId=null,preset=null) {
  openDialog({title:tx('Yeni Bağlantı'),icon:'plus',width:500,body:el('p',{},tx('Bağlantı protokolünü seçin.')),
    buttons:[{label:'RDP',icon:'monitor',onClick:()=>connectionDialog(app,null,{folderId,preset})},{label:'SSH',icon:'terminal',primary:true,onClick:()=>newSsh(app,folderId,preset)},{label:tx('İptal')}]});
}
export function editConnection(app,conn) {if(typeOf(conn)==='ssh')return sessionDialog(app,conn);if(typeOf(conn)==='serial')return serialDialog(app,conn,conn.folder_id);return connectionDialog(app,conn);}
async function serialDialog(app,conn,folderId) {
  const ports=await terminal('serial-list');const o=conn?.options||{};
  const values=await formDialog({title:conn?conn.name+tx(' — Seri Port Özellikleri'):tx('SSH · Yeni Seri Port Bağlantısı'),width:660,icon:'link',okLabel:tx('Kaydet'),intro:tx('Port, bu bilgisayara bağlı aygıttır. Aynı fiziksel port bir oturumda açılabilir.'),fields:[
    {name:'name',label:tx('Bağlantı adı'),value:conn?.name||''},{name:'host',label:tx('COM / aygıt yolu'),value:conn?.host||ports[0]?.path||'COM1'},
    {name:'folder_id',label:tx('Klasör'),type:'select',value:folderId||'',options:[{value:'',label:tx('Kök')},...state.tree.folders.map(f=>({value:f.id,label:app.folderPath(f.id)}))]},
    {name:'baud_rate',label:tx('Baud hızı'),type:'number',value:o.baud_rate||9600},
    {name:'data_bits',label:tx('Veri biti'),type:'select',value:o.data_bits||8,options:[5,6,7,8].map(v=>({value:v,label:String(v)}))},
    {name:'stop_bits',label:tx('Dur biti'),type:'select',value:o.stop_bits||1,options:[1,1.5,2].map(v=>({value:v,label:String(v)}))},
    {name:'parity',label:tx('Eşlik'),type:'select',value:o.parity||'none',options:['none','even','odd','mark','space'].map(v=>({value:v,label:v}))},
    {name:'rtscts',label:tx('RTS/CTS donanım akış denetimi'),type:'checkbox',value:o.rtscts},{name:'xon',label:'XON',type:'checkbox',value:o.xon},{name:'xoff',label:'XOFF',type:'checkbox',value:o.xoff},
    {name:'dtr',label:tx('DTR açık'),type:'checkbox',value:o.dtr!==false},{name:'rts',label:tx('RTS açık'),type:'checkbox',value:o.rts!==false},
    {name:'encoding',label:tx('Kodlama'),type:'select',value:o.encoding||'utf-8',options:['utf-8','iso-8859-9','windows-1254','iso-8859-1','windows-1252','koi8-r'].map(v=>({value:v,label:v}))},
    {name:'enter_key',label:tx('Enter dizisi'),type:'select',value:o.enter_key||'cr',options:[{value:'cr',label:'CR'},{value:'lf',label:'LF'},{value:'crlf',label:'CR+LF'}]},
    {name:'backspace',label:'Backspace',type:'select',value:o.backspace||'del',options:[{value:'del',label:'DEL (127)'},{value:'bs',label:'BS (8)'}]},
    {name:'color_scheme',label:tx('Terminal renk paleti'),type:'select',value:o.color_scheme||'',options:terminalPaletteOptions(tx('Genel terminal paleti'))},
    {name:'font_size',label:tx('Yazı boyutu'),type:'number',value:o.font_size||15},
    {name:'description',label:tx('Algılanan portlar'),type:'textarea',value:ports.map(p=>p.path+(p.manufacturer?' — '+p.manufacturer:'')).join('\n')||tx('Otomatik listede görünmeyen aygıtın COM adını girebilirsiniz.')},
  ]});
  if(!values)return;const options={...o};for(const k of ['baud_rate','data_bits','stop_bits','font_size'])options[k]=Number(values[k]);for(const k of ['parity','rtscts','xon','xoff','dtr','rts','encoding','enter_key','backspace','color_scheme'])options[k]=values[k];
  const payload={name:values.name.trim()||values.host,host:values.host.trim(),protocol:'serial',port:1,folder_id:values.folder_id||null,options};
  await (conn?put('/api/connections/'+conn.id,payload):post('/api/connections',payload));await app.reloadTree();toast(tx('Seri port bağlantısı kaydedildi.'),'ok');
}

export function installShell(app) {
  app.layout='tabs';app.panes=new PaneLayout(app);app.composeMode='current';app.composeChosen=new Set();app.broadcast=false;app.asciiGeneration=0;
  app.shellTabs=()=>app.tabs.filter(terminalTab);
  app.manageConnections=()=>{if(!app.lockMode)return sessionBrowser(app);};
  app.openSession=conn=>app.openTab(conn);
  app.sendToSessions=(connections,payload,reuse=true)=>{for(const c of connections){if(typeOf(c)==='rdp')continue;const t=(reuse&&app.shellTabs().find(t=>t.conn.id===c.id&&t.status==='connected'))||app.openTab(c);t.sendWhenReady(payload);}};
  app.duplicateTab=tab=>app.openTab(tab.conn);
  app.sessionBody=(conn,patch={})=>({...app.connBody(conn),...patch});
  app.persistTreeState=()=>app.persistTree();
  Object.defineProperty(app,'treeSel',{get:()=>app.sel,set:v=>{app.sel=v;}});
  app.chooseLogDirectory=async()=>{const result=await terminal('choose-log-directory');if(result)toast(tx('Günlük klasörü seçildi: ')+result.name,'ok');return Boolean(result);};
  app.reloadShell=async()=>{
    Object.assign(state.prefs,{...defaults,...state.prefs});
    [state.keys, state.quick, state.highlights, state.terminalPalettes] = await Promise.all([
      get('/api/keys'), get('/api/quick-commands'), get('/api/highlight-sets'), get('/api/terminal-palettes'),
    ]);
    state.terminalPalettes = paletteLabels(state.terminalPalettes, DEFAULT_SCHEMES);
    app.renderQuickbar();
  };
  window.desktop.onTerminal(event=>app.tabs.find(t=>t.id===event.id)?.event?.(event));
  app.syncSessionTextStyles = () => {
    for (const tab of app.shellTabs()) {
      const connection = state.tree.connections.find((row) => row.id === tab.conn.id);
      if (connection) tab.conn = tab.session = connection;
      tab.applyPrefs(state.prefs);
    }
  };
  app.flashTab=t=>{document.querySelector(`[data-id="${t.id}"]`)?.animate([{opacity:.3},{opacity:1}],{duration:500});};
  app.setLayout=layout=>{app.panes.split(layout);app.layout=layout;$('sessions').dataset.layout=layout;app.renderTabs();app.refitAll();};
  app.renderQuickbarInto=(box,groupId)=>{
    const set=chooseQuickSet(app.panes.quickSets.get(groupId)||state.prefs.quick_command_set);
    const folder=state.quick.folders.find(item=>item.id===set?.folder_id);
    const choose=el('button',{class:'btn sm quick-set-trigger',title:set?quickSetPath(set):tx('Komut kümesini seç'),'aria-haspopup':'menu'},
      icon('bolt'),el('span',{},folder?.name||set?.name||tx('Hızlı komutlar')),icon('chev-d','sm'));
    choose.addEventListener('click',()=>showDropdown(choose,[...quickSetMenu(set?.id,s=>{if(groupId)app.panes.quickSets.set(groupId,s.id);else savePrefs({quick_command_set:s.id});app.renderQuickbar();}),'-',
      {label:tx('Hızlı komutları yönet…'),icon:'settings',action:()=>quickCommandManager(app,{setId:set?.id})},
    ]));
    const add=el('button',{class:'tb-btn sm',title:tx('Hızlı komut ekle'),onclick:async()=>{if(!set){quickCommandManager(app);return;}const v=await quickCommandForm(null,set.id);if(v){await post('/api/quick-commands',v);state.quick=await get('/api/quick-commands');app.renderQuickbar();}}},icon('plus'));
    const commands=state.quick.commands.filter(c=>c.set_id===set?.id).sort((a,b)=>a.sort-b.sort).map(c=>{
      const b=el('button',{class:'btn sm quick-command',title:c.description||c.label,onclick:()=>app.runQuick(c,groupId).catch(e=>toast(e.message,'err'))},icon(c.options?.icon||'terminal','sm'),c.label);if(c.options?.color)b.style.color=c.options.color;
      b.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        showMenu(event.clientX, event.clientY, [
          { label: tx('Düzenle…'), icon: 'edit', action: async () => {
            if (!await editQuickCommand(c)) return;
            state.quick = await get('/api/quick-commands');
            app.renderQuickbar();
          } },
          { label: tx('Hızlı komutları yönet…'), icon: 'settings', action: () => quickCommandManager(app, { setId: c.set_id }) },
        ]);
      });
      return b;
    });
    const scroll=box.querySelector('.quick-commands-strip')?.scrollLeft||0;
    const strip=el('div',{class:'quick-commands-strip'},commands);
    box.replaceChildren(choose,strip,add);
    strip.scrollLeft=scroll;
  };
  app.syncTerminalBars=()=>{
    const available=!app.active||terminalTab(app.active);
    $('composebar').hidden=!available||state.prefs.show_compose===false;
    $('quickbar').hidden=!available||state.prefs.show_quickbar===false||(app.layout!=='tabs'&&app.tabs.length>0);
  };
  app.renderQuickbar=()=>{
    app.renderQuickbarInto($('quickbar'),null);app.syncTerminalBars();
    if(app.layout!=='tabs')app.panes.render();
  };
  app.getTargets=(mode,selected=app.active)=>app.shellTabs().filter(t=>t.status==='connected'&&(
    mode==='all'||mode==='visible'&&!t.wrap.hidden&&(app.layout!=='tabs'||t===selected)
    ||mode==='selected'&&app.composeChosen.has(t.id)
    ||mode==='group'&&t.groupId===selected?.groupId||mode==='current'&&t===selected));
  app.sendLines=async(tabs,content,{delay=0,append=true}={})=>{
    const generation=app.asciiGeneration;
    const sessions=tabs.map(tab=>({ tab, generation:tab.generation }));
    const lines=content.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
    if(lines.some(line=>line.length>65534))throw new Error(tx('Bir komut satırı en fazla 65.534 karakter olabilir.'));
    for(let i=0;i<lines.length;i++){
      if(app.lockMode||generation!==app.asciiGeneration)return;
      for(const session of sessions){
        const {tab}=session;
        if(tab.status!=='connected'||tab.generation!==session.generation)continue;
        tab.input(lines[i]+(append||i<lines.length-1?enterSequence(tab):''));
      }
      if(delay&&i<lines.length-1)await wait(delay);
    }
  };
  app.runQuick=async(command,groupId)=>{
    if(app.lockMode)return;
    const tab=groupId?app.panes.active(groupId):app.active;
    if(tab&&!terminalTab(tab))return;
    const o=command.options||{};
    if(o.type==='url'){await external(command.command.trim());return;}
    if(o.type==='menu'){
      const actions={copy:()=>tab?.copy(),paste:()=>tab?.paste(),'select-all':()=>tab?.selectAll(),clear:()=>tab?.clearScreen(),reset:()=>tab?.reset(),find:()=>tab?.toggleFind(),'save-buffer':()=>tab?.saveBuffer(),
        'focus-address':()=>app.focusAddress(),'focus-compose':()=>app.focusCompose(),'focus-sessions':()=>app.toggleSidebar(true),fullscreen:()=>app.fullscreen(),
        'layout-tabs':()=>app.setLayout('tabs'),'layout-vertical':()=>app.setLayout('vertical'),'layout-horizontal':()=>app.setLayout('horizontal'),
        disconnect:()=>tab?.disconnect(),reconnect:()=>tab?.reconnect(),'toggle-log':()=>tab?.isLogging?tab.stopLog():tab?.startLog(),
        sftp:()=>{if(tab?.conn.protocol==='ssh'&&tab.status==='connected')return sftpWindow(tab);},lock:()=>app.lock(),'new-session':()=>app.newConnection(app.selectedFolderId())};
      return actions[o.menu_action]?.();
    }
    const target=o.target&&o.target!=='current'?o.target:groupId?'current':app.composeMode;
    const targets=app.getTargets(target,tab);
    if(!targets.length)return toast(tx('Gönderilecek bağlı terminal yok.'),'warn');
    if(targets.length>1&&!(await confirmDialog(`${targets.length}${tx(" terminale “")}${command.label}${tx("” gönderilsin mi?")}`,{okLabel:tx('Gönder')})))return;
    if(app.lockMode)return;
    const append=command.append_enter===true;
    if(o.type==='script'||o.delay_ms)await app.sendLines(targets,command.command,{delay:o.delay_ms||0,append});
    else {
      if(command.command.length>65534)throw new Error(tx('Bir hızlı komut en fazla 65.534 karakter olabilir.'));
      for(const t of targets)t.input(command.command+(append?enterSequence(t):''));
    }
    if(tab===app.active)tab?.focus();
  };
  app.handleTerminalKey=(event,tab)=>{
    if(event.type!=='keydown')return true;if(app.lockMode||hasOpenDialog())return false;
    if(event.isComposing)return true;
    const key=event.key.toLowerCase();
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&key==='o'){event.preventDefault();event.stopPropagation();app.manageConnections();return false;}
    if (event.ctrlKey && !event.altKey && key === 'v') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void tab.paste();
      return false;
    }
    if(event.ctrlKey&&event.shiftKey&&['c','f','s'].includes(key)){event.preventDefault();event.stopPropagation();({c:()=>tab.copy(),f:()=>tab.toggleFind(),s:()=>tab.saveBuffer()})[key]();return false;}
    if(event.ctrlKey&&event.altKey){if(key==='l'){void app.lock();return false;}if(key==='enter'){void app.fullscreen();return false;}if(['arrowleft','arrowright'].includes(key)){app.cycleTab(key==='arrowright'?1:-1);return false;}}
    if(event.key==='F9'){app.toggleSidebar();return false;}
    const o=tab.conn.options;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      app.onTerminalInput(tab, enterSequence(tab));
      return false;
    }
    if(event.key==='Backspace'){app.onTerminalInput(tab,o.backspace==='bs'?'\x08':o.backspace==='vt220'?'\x1b[3~':'\x7f');return false;}
    if(event.key==='Delete'){app.onTerminalInput(tab,o.delete_key==='del'?'\x7f':o.delete_key==='bs'?'\x08':'\x1b[3~');return false;}
    if(event.altKey&&!o.alt_as_meta&&event.key.length===1){tab.input(event.key);return false;}return true;
  };
  app.onTerminalInput=(tab,data)=>{for(const t of app.broadcast?app.getTargets('all'):[tab])t.input(data);};
  async function openTerminalLog() {
    const log = await terminal('read-log');
    if (!log) return;
    const text = el('textarea', { class: 'sftp-editor-text', rows: 20, readonly: true, 'aria-label': tx('Şifreli terminal kaydı') });
    text.value = log.content;
    openDialog({ title: tx('Terminal Kaydı'), width: 1000, body: text, buttons: [{ label: tx('Kapat') }],
      onClose: () => { text.value = ''; } });
  }
  app.terminalMenu = (t) => {
    const group = (label, icon, entries) => ({ label, icon, submenu: () => entries });
    const groups = [
      group(tx('Pano ve düzenleme'), 'paste', terminalEditingItems(t)),
      group(tx('Terminal ekranı'), 'terminal', [
        { label: tx('Ekranı temizle'), action: () => t.clearScreen() },
        { label: tx('Geçmişi temizle'), action: () => t.clearScrollback() },
        { label: tx('Terminali sıfırla'), action: () => t.reset() },
        { label: tx('İmleci sıfırla'), action: () => t.resetCursor() },
        { label: tx('Yazıyı büyüt'), action: () => t.zoom(1) },
        { label: tx('Yazıyı küçült'), action: () => t.zoom(-1) },
      ]),
      group(tx('Komut gönderimi'), 'keyboard', [
        { label: tx('Tuş girişini tüm terminallere gönder'), checked: app.broadcast, action: app.toggleBroadcast },
        { label: tx('Seçili bağlantılara toplu komut…'), action: () => bulkCommandDialog(app, app.selectedConnections().filter((conn) => typeOf(conn) !== 'rdp')) },
        { label: tx('Dosyayı satır satır gönder…'), action: () => app.sendFileDialog() },
      ]),
      group(tx('Dosyalar ve kayıtlar'), 'folder-open', [
        ...(typeOf(t.conn) === 'ssh' ? [{ label: tx('SFTP dosya aktarımı…'), icon: 'sftp', disabled: t.status !== 'connected', action: () => sftpWindow(t) }] : []),
        { label: t.isLogging ? tx('Günlüğü durdur ve kaydet') : tx('Terminal günlüğünü başlat…'), action: () => t.isLogging ? t.stopLog() : t.startLog() },
        { label: tx('Tamponu şifreli kaydet…'), action: () => t.saveBuffer() },
        { label: tx('Şifreli terminal kaydı aç…'), action: openTerminalLog },
      ]),
      group(tx('Terminal çubukları'), 'sidebar', [
        { label: tx('Toplu komut alanını göster'), checked: state.prefs.show_compose !== false, action: () => app.toggleBar('show_compose') },
        { label: tx('Hızlı komut çubuğu'), checked: state.prefs.show_quickbar !== false, action: () => app.toggleBar('show_quickbar') },
      ]),
      group(tx('Bölmeler'), 'grid', app.panes.menu(t)),
    ];
    if (typeOf(t.conn) === 'serial') groups.push(group(tx('Seri port'), 'link', [
      { label: tx('Break gönder'), action: async () => { await t.serialSignal('brk', true); await wait(250); await t.serialSignal('brk', false); } },
      { label: tx('DTR değiştir'), action: () => { t.dtr = !(t.dtr ?? t.conn.options.dtr); return t.serialSignal('dtr', t.dtr); } },
      { label: tx('RTS değiştir'), action: () => { t.rts = !(t.rts ?? t.conn.options.rts); return t.serialSignal('rts', t.rts); } },
      { label: tx('Seri port sinyallerini göster'), action: async () => {
        const values = await terminal('serial-status', { id: t.id, generation: t.generation });
        toast(Object.entries(values).map(([key, value]) => key.toUpperCase() + ': ' + (value ? tx('açık') : tx('kapalı'))).join(' · '));
      } },
    ]));
    return groups;
  };
  app.terminalContextMenu = (event, tab) => {
    event.preventDefault();
    app.activate(tab);
    showMenu(event.clientX, event.clientY, terminalEditingItems(tab));
  };
  const oldMenus = app.menuDefs.bind(app);
  app.menuDefs = () => {
    const { Yardım, ...m } = oldMenus(), t = app.active;
    m.Dosya.splice(3, 0, { label: tx('Bağlantıları aç ve yönet…'), shortcut: 'Ctrl+O', icon: 'server', action: app.manageConnections });
    m.Araçlar.push('-',
      { label: tx('Hızlı komutlar ve klasörler…'), icon: 'bolt', action: () => quickCommandManager(app) },
      { label: tx('Vurgulama kümeleri…'), icon: 'highlight', action: () => highlightManager(app) },
      { label: tx('Terminal seçenekleri…'), icon: 'terminal', action: () => terminalOptions(app) });
    m.Pencere = [...m.Görünüm.filter((item) => item?.label === tx('Tam ekran')), '-', ...app.panes.menu(t)];
    m.Yönetim = [
      { label: tx('Ayarlar…'), icon: 'settings', action: () => settingsDialog(app) },
      { label: tx('Açık bağlantılar…'), icon: 'list', action: () => connectionMonitor(app) },
      { label: tx('Yerel denetim günlüğü…'), icon: 'shield', action: auditDialog },
    ];
    if (terminalTab(t)) {
      for (const item of m.Oturum) {
        if (item && typeof item === 'object' && /Ctrl\+Alt\+Del|Tuş gönder|Uzak pano|Oturumu kaydet|İzleme daveti|Görüntü tanısı|Send key|remote clipboard|Record session|viewing invitation|display diagnostics/i.test(item.label)) item.disabled = true;
      }
    }
    m.Görünüm.push('-',
      { label: tx('Araç çubuğunu kilitle'), checked: state.prefs.toolbar_locked !== false, action: () => app.setChromePrefs({ toolbar_locked: state.prefs.toolbar_locked === false }) },
      { label: tx('Araç çubuğunu menüye yerleştir'), checked: !!state.prefs.toolbar_in_menu, action: () => app.setChromePrefs({ toolbar_in_menu: !state.prefs.toolbar_in_menu }) });
    return { ...m, Yardım };
  };
  const oldTabs = app.tabMenu.bind(app);
  app.tabMenu = (tab, { header = false } = {}) => {
    const terminal = terminalTab(tab);
    const standard = oldTabs(tab).filter((item) => !terminal || ![tx('Ctrl+Alt+Del gönder'), ...(header ? [tx('Sekme rengi')] : [])].includes(item?.label));
    return [...standard, '-', ...(terminal && header ? app.terminalMenu(tab) : app.panes.menu(tab))];
  };
  app.toggleBar=async key=>{await savePrefs({[key]:state.prefs[key]===false});app.applyPrefs();app.renderQuickbar();};
  const originalToolbar=app.buildToolbar.bind(app);app.buildToolbar=()=>{originalToolbar();const grip=el('button',{type:'button',class:'tb-btn toolbar-grip',draggable:'true',title:tx('Araç çubuğunu menü satırına sürükle')},'⋮');grip.addEventListener('dragstart',event=>{event.dataTransfer.setData('application/x-rsm-toolbar','1');});$('toolbar').prepend(grip);};
  for(const target of [$('menubar'),$('app')]){target.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('application/x-rsm-toolbar'))event.preventDefault();});target.addEventListener('drop',event=>{if(!event.dataTransfer.types.includes('application/x-rsm-toolbar'))return;event.preventDefault();event.stopPropagation();void app.setChromePrefs({toolbar_in_menu:target===$('menubar')});});}
  const oldPrefs=app.applyPrefs.bind(app);app.applyPrefs=()=>{oldPrefs();app.syncTerminalBars();for(const t of app.shellTabs())t.applyPrefs(state.prefs);
    const toolbar=$('toolbar');toolbar.classList.toggle('docked',!!state.prefs.toolbar_in_menu);const grip=toolbar.querySelector('.toolbar-grip');if(grip)grip.draggable=state.prefs.toolbar_locked!==false;if(state.prefs.toolbar_in_menu){if(toolbar.parentElement!==$('menubar'))$('menubar').append(toolbar);}else if(toolbar.parentElement!==$('app'))$('app').insertBefore(toolbar,$('addressbar'));};
  installCompose(app);
  app.sendFileDialog=async()=>{
    const file=await pickFile('.txt,.sh,.conf,.csv,*');if(!file)return;if(file.size>2*1024*1024){toast(tx('Metin dosyası en fazla 2 MiB olabilir.'),'warn');return;}
    const bytes=await file.arrayBuffer(),encoding=el('select',{},...['utf-8','windows-1254','iso-8859-9'].map(v=>el('option',{value:v},v))),text=el('textarea',{rows:14,class:'field-input mono'}),delay=el('input',{type:'number',value:100,min:0,max:10000});
    const decode=()=>{text.value=new TextDecoder(encoding.value).decode(bytes);};decode();encoding.addEventListener('change',decode);let stopped=false;
    const status=el('p',{role:'status',class:'hint'},tx('Hedefler toplu komut alanındaki seçimden alınır.'));
    openDialog({title:tx('Dosyayı Satır Satır Gönder'),width:850,body:el('div',{class:'form-grid'},el('label',{},tx('Kodlama')),encoding,el('label',{},tx('Önizleme')),text,el('label',{},tx('Gecikme (ms)')),delay,status),buttons:[{label:tx('İptal'),onClick:()=>{stopped=true;app.asciiGeneration++;}},{label:tx('Gönder'),primary:true,onClick:async dlg=>{const targets=app.getTargets(app.composeMode);if(!targets.length){toast(tx('Bağlı terminal seçin.'),'warn');return false;}if(!(await confirmDialog(`${targets.length}${tx(" terminale ")}${text.value.split('\n').length}${tx(" satır gönderilsin mi?")}`,{okLabel:tx('Gönder')})))return false;const lines=text.value.replace(/\r\n/g,'\n').split('\n');const generation=app.asciiGeneration;for(let i=0;i<lines.length;i++){if(stopped||app.lockMode||generation!==app.asciiGeneration||targets.some(t=>t.status!=='connected'))break;await app.sendLines(targets,lines[i],{append:true});status.textContent=`${i+1}/${lines.length}${tx(" satır")}`;await wait(Math.max(0,Math.min(10000,Number(delay.value)||0)));}return false;}}],onClose:()=>{stopped=true;app.asciiGeneration++;text.value='';}});
  };
  document.addEventListener('keydown',event=>{
    if(app.lockMode||hasOpenDialog()||event.defaultPrevented||event.target.closest?.('.rdp-display'))return;
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='o'){event.preventDefault();app.manageConnections();}
  });
}
export async function terminalOptions(app){
  const p=state.prefs;const v=await formDialog({title:tx('Terminal ve Saat Seçenekleri'),icon:'terminal',width:600,fields:[
    {name:'font_family',label:tx('Terminal yazı tipi'),type:'select',value:p.font_family||'Ubuntu Mono',options:FONTS.map(value=>({value,label:value}))},
    {name:'font_size',label:tx('Yazı boyutu'),type:'number',value:p.font_size||15},{name:'scrollback',label:tx('Geçmiş satırları'),type:'number',value:p.scrollback||10000},
    {name:'color_scheme',label:tx('Terminal renk paleti'),type:'select',value:p.color_scheme||'',options:terminalPaletteOptions(tx('Varsayılan terminal paleti'))},
    {name:'cursor_style',label:tx('İmleç'),type:'select',value:p.cursor_style||'block',options:['block','bar','underline'].map(value=>({value,label:value}))},
    {name:'cursor_blink',label:tx('Yanıp sönen imleç'),type:'checkbox',value:p.cursor_blink!==false},{name:'copy_on_select',label:tx('Seçince kopyala'),type:'checkbox',value:p.copy_on_select},
    {name:'scroll_on_output',label:tx('Çıktıda alta kaydır'),type:'checkbox',value:p.scroll_on_output!==false},{name:'scroll_on_input',label:tx('Girdide alta kaydır'),type:'checkbox',value:p.scroll_on_input!==false},
    {name:'bell',label:tx('Zil'),type:'select',value:p.bell||'none',options:[{value:'none',label:tx('Kapalı')},{value:'visual',label:tx('Görsel')},{value:'sound',label:tx('Sesli')}]},
    {name:'log_template',label:tx('Varsayılan kayıt adı'),value:p.log_template||DEFAULT_LOG_TEMPLATE},{name:'log_directory',label:tx('Kayıt alt klasörü'),value:p.log_directory||''},{name:'log_destination',label:tx('Kayıt hedefi'),type:'select',value:p.log_destination==='directory'?'directory':'logs',options:[{value:'logs',label:tx('Belgeler / Logs')},{value:'directory',label:tx('Seçilen yerel klasör')}]},
    {name:'timezone',label:tx('Saat dilimi'),value:p.timezone||'Europe/Istanbul'},{name:'clock_format',label:tx('Saat biçimi'),type:'select',value:p.clock_format||'24',options:[{value:'24',label:tx('24 saat')},{value:'12',label:tx('12 saat')}]},
  ]});if(v){await savePrefs({...v,font_size:Number(v.font_size),scrollback:Number(v.scrollback)});app.applyPrefs();}
}
async function connectionMonitor(app){const box=el('div'),render=()=>box.replaceChildren(el('table',{class:'grid'},el('tbody',{},...app.tabs.map(t=>el('tr',{},el('td',{},t.title),el('td',{},typeOf(t.conn).toUpperCase()),el('td',{},t.status),el('td',{},el('button',{class:'btn sm',onclick:()=>{t.disconnect();render();}},tx('Bağlantıyı kes'))))))));render();const timer=setInterval(render,5000);openDialog({title:tx('Açık Bağlantılar'),width:800,body:box,buttons:[{label:tx('Kapat')}],onClose:()=>clearInterval(timer)});}
async function auditDialog(){const rows=await get('/api/audit');openDialog({title:tx('Yerel Denetim Günlüğü'),width:900,body:el('div',{class:'table-wrap'},el('table',{class:'grid'},el('tbody',{},...rows.map(r=>el('tr',{},el('td',{},new Date(r.at).toLocaleString(document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-US')),el('td',{},r.action)))))),buttons:[{label:tx('Kapat')}]});}
