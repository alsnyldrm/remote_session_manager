import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import ssh2 from 'ssh2';
import { SerialPortMock } from 'serialport';
import { LocalService } from '../src/service.mjs';
import { FileStore } from '../src/store.mjs';
import { emptySpace, workspace, validateTransferWorkspace, rdpConnection, importCsvEntries } from '../src/workspace.mjs';
import { shellOptions, serialPath } from '../src/shell/options.mjs';
import { shellData, shellSpace, privateKey, parsedPrivate, trustHost } from '../src/shell/data.mjs';
import { TerminalSessions } from '../src/shell/sessions.mjs';
import { sessionEntries, archive } from '../src/shell/imports.mjs';
import { treeTransfer } from '../src/shell/transfer.mjs';
import { selectWorkspace, portableWorkspace, mergeWorkspace } from '../src/transfer.mjs';
import { readCsv, writeCsv } from '../src/csv.mjs';
import { fixtureKey, sshFixture, until } from './shell-fixture.mjs';
import { parseAddress } from '../renderer/static/js/address.js';
const password='Yalnız test kasası için şifre';
const full={connections:'all',credentials:'all',folders:'all',settings:true,passwords:true,avatar:false};
async function vault(t){const dir=await mkdtemp(path.join(os.tmpdir(),'rsm-shell-test-')),store=await FileStore.initialize(path.join(dir,'secure'));let sessions;const service=new LocalService(store,'test',{lock:()=>sessions?.lock()});await service.request('POST','/api/vault/setup',{password});t.after(async()=>{sessions?.lock();service.lock('manual');await service.queue;await store.auditQueue;await rm(dir,{force:true,recursive:true});});return {service,dir,store,attach:r=>{sessions=r;}};}
function bridge(t,area,{accept=true,serial,dialogs,logDirectoryFile}={}){
 const events=[];const runtime=new TerminalSessions(area.service,{serial,dialogs,logDirectoryFile,send:event=>{events.push(event);if(event.t==='data')void runtime.command('ack',{id:event.id,generation:event.generation,sequence:event.sequence}).catch(()=>{});
   if(event.t==='hostkey')void runtime.command('reply',{id:event.id,generation:event.generation,request_id:event.request_id,accept,save:accept}).catch(()=>{});
   if(event.t==='prompt')void runtime.command('reply',{id:event.id,generation:event.generation,request_id:event.request_id,answers:event.title==='SSH kullanıcı adı'?['tester']:event.title==='SSH klavye doğrulaması'?['111111']:['fixture-only-password'],save:false}).catch(()=>{});
 }});area.attach(runtime);t.after(()=>runtime.finish());return {runtime,events};
}
async function openShell(area,runtime,port,extra={}){const c=await area.service.request('POST','/api/connections',{name:'SSH denemesi',protocol:'ssh',host:'127.0.0.1',port,username:'tester',password:'fixture-only-password',...extra});await runtime.command('open',{id:'shell-1',generation:1,connection_id:c.id,cols:90,rows:31});return c;}

test('RDP kayıtları korunur; SSH ve serial aynı ağaçta doğrulanır',()=>{
 const space=emptySpace(),key=randomBytes(32),uid=randomUUID();const rdp=workspace(space,key,uid,'POST',['connections'],{name:'Eski RDP',host:'localhost'});
 assert.equal(rdp.protocol,'rdp');assert.equal(rdp.port,3389);assert.equal(rdp.options.color_depth,32);
 const ssh=workspace(space,key,uid,'POST',['connections'],{protocol:'ssh',name:'SSH',host:'localhost',password:'fixture-only-password',login_rules:[{expect:'READY>',send:'hidden-fixture',hidden:true,timeout:5}]});
 assert.equal(ssh.port,22);assert.equal(ssh.password,'');assert.equal(ssh.login_rules[0].send,'');assert.equal(ssh.login_rules[0].has_send,true);
 const serial=workspace(space,key,uid,'POST',['connections'],{protocol:'serial',name:'Serial',host:'com3',options:{baud_rate:115200}});assert.equal(serial.host,'COM3');assert.equal(serial.options.baud_rate,115200);
 const tree=workspace(space,key,uid,'GET',['tree'],{});assert.equal(tree.connections.length,3);assert.equal(tree.sessions.length,1);
 assert.throws(()=>workspace(space,key,uid,'PUT',['connections',rdp.id],{protocol:'ssh'}));
 assert.throws(()=>serialPath('C:\\sensitive-file'));assert.throws(()=>serialPath('/dev/tty/../../etc/passwd'));
 assert.throws(()=>shellOptions({encryption_algs:['3des-cbc']}));assert.throws(()=>shellOptions({forwards:[{direction:'local',listen_port:80,host:'localhost',port:22}]}));
 const before=rdpConnection(space,key,uid,rdp.id);workspace(space,key,uid,'POST',['sessions','bulk'],{all_sessions:true,action:'update',options:{font_style:'bold'}});assert.deepEqual(rdpConnection(space,key,uid,rdp.id),before);
});

test('SSH anahtarları, otomasyon ve hızlı komutlar yeni kasa anahtarıyla taşınır',async()=>{
 const key=randomBytes(32),uid=randomUUID(),space=emptySpace(),source={key,doc:{format:3,profile:{id:uid,prefs:{},avatar:null},space}};
 for(const type of ['ed25519','ecdsa-256','ecdsa-384','ecdsa-521','rsa-2048']){const k=await shellData(space,key,uid,'POST',['keys','generate'],{name:type,type});assert.equal(k.secrets,undefined);assert.ok(parsedPrivate(privateKey(space,key,uid,k.id)).isPrivateKey());}
 const k=space.shell.keys[0];const c=workspace(space,key,uid,'POST',['connections'],{protocol:'ssh',name:'SSH',host:'localhost',key_id:k.id,password:'fixture-only-password',login_script:'echo fixture',login_rules:[{send:'hidden-fixture',expect:'READY>',hidden:true,timeout:5}]});
 const set=await shellData(space,key,uid,'POST',['quick-command-sets'],{name:'Komutlar'});await shellData(space,key,uid,'POST',['quick-commands'],{set_id:set.id,label:'Deneme',command:'echo command-fixture',append_enter:true,options:{type:'text',target:'current'}});
 const selected=selectWorkspace(source,full),copy=portableWorkspace(source,selected,randomBytes(32),randomUUID());validateTransferWorkspace(copy);
 const clear=rdpConnection(copy.doc.space,copy.key,copy.doc.profile.id,c.id,true);assert.equal(clear.credentials.password,'fixture-only-password');assert.equal(clear.automation.login_rules[0].send,'hidden-fixture');
 const commands=await shellData(copy.doc.space,copy.key,copy.doc.profile.id,'GET',['quick-commands'],{});assert.equal(commands.commands[0].command,'echo command-fixture');assert.equal(commands.commands[0].append_enter,true);
 assert.notDeepEqual(copy.doc.space.shell.keys[0].secrets,k.secrets);
 const noSecrets=portableWorkspace(source,selectWorkspace(source,{...full,passwords:false}),randomBytes(32),randomUUID());validateTransferWorkspace(noSecrets);assert.equal(noSecrets.doc.space.shell.keys[0].secrets.private_key,undefined);assert.equal(noSecrets.doc.space.connections[0].secrets.password,undefined);assert.equal(noSecrets.doc.space.connections[0].secrets.automation,undefined);
 const target={key:randomBytes(32),doc:{format:3,profile:{id:randomUUID(),prefs:{},avatar:null},space:emptySpace()}};const merged=mergeWorkspace(target,copy,selectWorkspace(copy,full));validateTransferWorkspace({doc:merged.doc,key:target.key});assert.ok(merged.result.shell_created>=7);
 const pem=await shellData(space,key,uid,'POST',['keys',k.id,'export'],{passphrase:'Yalnız test için passphrase'});assert.match(pem,/BEGIN ENCRYPTED PRIVATE KEY/);const imported=await shellData(space,key,uid,'POST',['keys','import'],{name:'PKCS8',private_key:pem,passphrase:'Yalnız test için passphrase'});assert.equal(imported.fingerprint,k.fingerprint);await assert.rejects(shellData(space,key,uid,'POST',['keys','import'],{name:'Wrong',private_key:pem,passphrase:'wrong'}));
});

function zipFixture(entries) {
 const files=[], directory=[];
 let offset=0, centralSize=0;
 for(const [name,value] of entries){
  const filename=Buffer.isBuffer(name)?name:Buffer.from(name);
  const data=Buffer.from(value), packed=data.length?deflateRawSync(data):data;
  const method=data.length?8:0, checksum=crc32(data);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(method,8);
  local.writeUInt32LE(checksum,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);
  local.writeUInt16LE(filename.length,26);
  const central=Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(method,10);
  central.writeUInt32LE(checksum,16);central.writeUInt32LE(packed.length,20);central.writeUInt32LE(data.length,24);
  central.writeUInt16LE(filename.length,28);central.writeUInt32LE(offset,42);
  files.push(local,filename,packed);directory.push(central,filename);
  offset+=local.length+filename.length+packed.length;centralSize+=central.length+filename.length;
 }
 const end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...files,...directory,end]);
}

test('OpenSSH, Xshell ve ortak CSV aktarımı protokolü korur',()=>{
 const entries=sessionEntries({format:'ssh_config',content:'Host *\n User tester\n##["Üst","Alt"]\nHost target\n HostName localhost\n Port 2222\n ProxyJump jump\nHost jump\n HostName localhost\n'});assert.equal(entries.length,2);assert.equal(entries[0].connection.username,'tester');assert.equal(entries[0].connection.jump_alias,'jump');
 const xsh=zipFixture([['Sunucular/',''],['Sunucular/test.xsh','[CONNECTION]\nProtocol=SSH\nHost=localhost\nPort=2222\n[USERAUTH]\nUserName=tester']]);
 assert.equal(sessionEntries({format:'xts',content:xsh.toString('base64')}).filter(e=>e.connection).length,1);
 const unsafe=zipFixture([['../danger.txt','data']]);assert.throws(()=>archive(unsafe.toString('base64')));
 const checksum=xsh.indexOf(Buffer.from('504b0102','hex'),xsh.indexOf(Buffer.from('504b0102','hex'))+4)+16;
 xsh[checksum]^=1;assert.throws(()=>archive(xsh.toString('base64')),/doğrulanamadı/);
 const key=randomBytes(32),uid=randomUUID(),space=emptySpace();
 for(const protocol of ['rdp','ssh','serial'])workspace(space,key,uid,'POST',['connections'],{protocol,name:protocol,host:protocol==='serial'?'COM1':'localhost'});
 const csv=writeCsv(space,()=>''),parsed=readCsv(csv);assert.deepEqual(parsed.entries.map(e=>e.connection.protocol),['rdp','ssh','serial']);assert.ok(!csv.includes('PRIVATE KEY'));
});

test('Xshell arşivi köke aktarılırken mevcut RDP ve SSH klasörleri korunur', async (t) => {
  const { service, dir } = await vault(t);
  const create = (route, body) => service.request('POST', `/api/${route}`, body);
  const rdp = await create('folders', { name: 'RDP', icon: 'windows' });
  const site = await create('folders', { name: 'Laboratuvar', parent_id: rdp.id });
  const desktop = await create('connections', { name: 'Masaüstü', host: 'desktop.example.test', folder_id: site.id });
  const ssh = await create('folders', { name: 'SSH', icon: 'terminal' });
  const before = structuredClone(service.doc.space.folders);
  const file = path.join(dir, 'oturumlar.xts');
  await writeFile(file, zipFixture([
    ['Xshell/', ''],
    ['Xshell/test.xsh', '[CONNECTION]\nProtocol=SSH\nHost=terminal.example.test\n'],
  ]));
  const token = service.acquire();
  const selected = service.selectTransferFile(token, file);
  await service.previewTransfer(token, selected.id);
  const result = await service.applyTransfer(token, selected.id, { folder_id: null });
  const { folders, connections } = service.doc.space;
  assert.deepEqual(folders.filter((folder) => before.some(({ id }) => id === folder.id)), before);
  assert.equal(connections.find(({ id }) => id === desktop.id).folder_id, site.id);
  const terminal = connections.find(({ protocol }) => protocol === 'ssh');
  assert.equal(folders.find(({ id }) => id === terminal.folder_id).name, 'Xshell');
  assert.equal(folders.find(({ id }) => id === ssh.id).parent_id, null);
  assert.equal(result.backup, true);
});

test('Xshell yedeği Türkçe klasörleri yerinde düzeltir ve yalnız oturum verilerini aktarır',()=>{
 const key=randomBytes(32), uid=randomUUID(), space=emptySpace();
 const folder=workspace(space,key,uid,'POST',['folders'],{name:'00-LOBÝ',icon:'star'});
 const conn=workspace(space,key,uid,'POST',['connections'],{name:'SW-Ý',host:'localhost',protocol:'ssh',folder_id:folder.id});
 const backup=zipFixture([
   [Buffer.from('00-LOBÝ/SW-Ý.xsh','latin1'),'[CONNECTION]\nProtocol=SSH\nHost=localhost'],
   ['other/',''], ['other/ignored.txt',new Uint8Array([255,254,1])],
 ]);
 const body={format:'xts',content:backup.toString('base64')};
 const entries=sessionEntries(body);
 assert.equal(entries.length,1);
 assert.equal(entries[0].connection.name,'SW-İ');
 assert.deepEqual(entries[0].path,['00-LOBİ']);
 const result=importCsvEntries(space,key,uid,{entries,skipped:0});
 assert.equal(result.folders_corrected,1);assert.equal(result.connections_corrected,1);
 assert.equal(space.folders[0].id,folder.id);assert.equal(space.folders[0].name,'00-LOBİ');
 assert.equal(space.connections.length,1);assert.equal(space.connections[0].id,conn.id);
 assert.equal(space.connections[0].name,'SW-İ');
});

test('gerçek SSH parola bağlantısı, anahtar onayı, Türkçe girdi, boyut ve kasa kilidi',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);await openShell(area,runtime,server.port);
 await until(()=>events.find(e=>e.t==='connected'));assert.equal(events.filter(e=>e.t==='hostkey').length,1);assert.ok(area.service.doc.space.shell.known_hosts.length);
 const idleDeadline = area.service.status().idle_deadline;
 await runtime.command('input',{id:'shell-1',generation:1,data:'Türkçe ğüşiöç\r'});await until(()=>Buffer.concat(server.inputs).toString().includes('Türkçe'));
 await runtime.command('input',{id:'shell-1',generation:1,data:'\x1b[1;1R'});
 assert.equal(area.service.status().idle_deadline, idleDeadline);
 area.service.touch();
 assert.ok(area.service.status().idle_deadline > idleDeadline);
 await runtime.command('resize',{id:'shell-1',generation:1,cols:132,rows:44});await until(()=>server.sizes.some(s=>s[0]===132&&s[1]===44));
 area.service.lock('manual');assert.equal(runtime.sessions.size,0);await assert.rejects(runtime.command('input',{id:'shell-1',generation:1,data:'forbidden'}),{status:423});
 await area.service.store.auditQueue;const audit=await readFile(area.store.auditPath,'utf8');for(const value of ['fixture-only-password','Türkçe','127.0.0.1','PRIVATE KEY'])assert.ok(!audit.includes(value));
});

test('adres çubuğundaki ssh hedefi kayıt oluşturmadan terminal bağlantısı açar', async (t) => {
  assert.deepEqual(parseAddress('ssh 10.1.0.32'), { protocol: 'ssh', host: '10.1.0.32', port: null, username: '' });
  assert.deepEqual(parseAddress('127.0.0.1:22'), { protocol: 'ssh', host: '127.0.0.1', port: 22, username: '' });
  assert.deepEqual(parseAddress('SSH tester@[::1]:2222'), { protocol: 'ssh', host: '::1', port: 2222, username: 'tester' });
  assert.deepEqual(parseAddress('sunucu:3389'), { protocol: null, host: 'sunucu', port: 3389, username: '' });
  for (const address of ['ssh sunucu:65536', 'ssh sunucu;ek', 'ssh sunucu ek']) assert.equal(parseAddress(address), null);

  const server = await sshFixture(t);
  const area = await vault(t);
  const { runtime, events } = bridge(t, area);
  const { host, port, username } = parseAddress(`ssh 127.0.0.1:${server.port}`);
  const quick = { host, port, username };
  await runtime.command('open', { id: 'shell-1', generation: 1, quick });
  await until(() => events.find((event) => event.t === 'connected'));
  assert.ok(events.some((event) => event.t === 'hostkey'));
  assert.ok(events.some((event) => event.title === 'SSH kullanıcı adı'));
  assert.equal(events.find((event) => event.title === 'SSH parolası')?.can_save, false);
  assert.deepEqual(await area.service.request('GET', '/api/connections'), []);

  const profile = await area.service.request('POST', '/api/credentials', {
    name: 'Hızlı SSH test kimliği', protocol: 'ssh', username: 'tester', password: 'fixture-only-password',
  });
  const withProfile = { ...quick, username: 'tester', credential_id: profile.id };
  await assert.rejects(runtime.command('open', { id: 'shell-2', generation: 1, quick: { ...withProfile, username: 'other' } }), /kullanıcı adı farklı/);
  await runtime.command('open', { id: 'shell-2', generation: 1, quick: withProfile });
  await until(() => events.find((event) => event.id === 'shell-2' && event.t === 'connected'));
  assert.equal(events.filter((event) => event.id === 'shell-2' && event.t === 'prompt').length, 0);
  assert.deepEqual(await area.service.request('GET', '/api/connections'), []);
  area.service.lock('manual');
  await assert.rejects(runtime.command('open', { id: 'shell-3', generation: 1, quick }), { status: 423 });
});

test('SSH anahtar reddinde kimlik bilgisi gönderilmez; publickey ve klavye doğrulama çalışır',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area,{accept:false});await openShell(area,runtime,server.port);await until(()=>events.find(e=>e.t==='error'));assert.deepEqual(server.auth,[]);
 const k=await area.service.request('POST','/api/keys/generate',{name:'Ed',type:'ed25519'}),pub=ssh2.utils.parseKey(k.public_key),keyServer=await sshFixture(t,{publicKey:pub});runtime.lock();const b=bridge(t,area);await openShell(area,b.runtime,keyServer.port,{auth_method:'publickey',key_id:k.id,username:'tester',password:null});await until(()=>b.events.find(e=>e.t==='connected'));assert.ok(keyServer.auth.includes('publickey'));
 b.runtime.lock();const keyboardServer=await sshFixture(t,{keyboard:true}),c=bridge(t,area);await openShell(area,c.runtime,keyboardServer.port,{auth_method:'keyboard'});await until(()=>c.events.find(e=>e.t==='connected'));assert.ok(c.events.some(e=>e.t==='prompt'));
});

test('eski RSA sunucu imzası tekli ve toplu SSH anahtar politikasına uyar', async (t) => {
  const { privateKey: hostKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = parsedPrivate(hostKey.export({ type: 'pkcs8', format: 'pem' }));
  const legacy = await sshFixture(t, { key, hostKeyAlgorithms: ['ssh-rsa'] });
  const jump = await sshFixture(t, { key, hostKeyAlgorithms: ['ssh-rsa', 'rsa-sha2-256'] });
  const area = await vault(t);
  const declined = bridge(t, area, { accept: false });
  const permitted = await openShell(area, declined.runtime, legacy.port, { options: { host_key_policy: 'accept' } });
  await until(() => declined.events.find((event) => event.t === 'connected'));
  assert.ok(!declined.events.some((event) => event.t === 'hostkey'));
  assert.equal(shellSpace(area.service.doc.space).known_hosts.length, 0);
  await area.service.request('POST', '/api/sessions/bulk', { ids: [permitted.id], action: 'update', options: { host_key_policy: 'ask' } });
  await declined.runtime.command('open', { id: 'shell-1', generation: 2, connection_id: permitted.id });
  const error = await until(() => declined.events.find((event) => event.t === 'error'));
  assert.equal(declined.events.find((event) => event.t === 'hostkey')?.legacy, true);
  assert.match(error.msg, /anahtarı kabul edilmedi/i);
  const attempts = legacy.auth.length;

  const { runtime, events } = bridge(t, area);
  const strict = await openShell(area, runtime, legacy.port, { options: { host_key_policy: 'reject' } });
  const untrusted = await until(() => events.find((event) => event.t === 'error'));
  assert.match(untrusted.msg, /anahtarı kayıtlı değil/i);
  assert.equal(legacy.auth.length, attempts);

  const hop = await area.service.request('POST', '/api/connections', {
    name: 'Atlama sunucusu', protocol: 'ssh', host: '127.0.0.1', port: jump.port,
    username: 'tester', password: 'fixture-only-password',
  });
  await openShell(area, runtime, legacy.port, { jump_session_id: hop.id });
  await until(() => events.find((event) => event.t === 'connected'));
  const approvals = events.filter((event) => event.t === 'hostkey');
  assert.deepEqual(approvals.map((event) => [event.port, Boolean(event.legacy)]), [[jump.port, false], [legacy.port, true]]);
  assert.ok(legacy.auth.includes('password'));
  await runtime.command('open', { id: 'shell-2', generation: 1, connection_id: strict.id });
  await until(() => events.find((event) => event.id === 'shell-2' && event.t === 'connected'));
  assert.ok(!events.some((event) => event.id === 'shell-2' && event.t === 'hostkey'));
});

test('SSH sunucusunun kimlik doğrulama duyurusu kabuk çıktısından önce terminale gider', async (t) => {
  const server = await sshFixture(t, { banner: 'Yetkili erişim\nTürkçe karşılama\x07' });
  const area = await vault(t);
  const { runtime, events } = bridge(t, area);
  await openShell(area, runtime, server.port);
  await until(() => events.find((event) => event.t === 'data'));
  const banners = events.filter((event) => event.t === 'banner');
  assert.equal(banners.length, 1);
  assert.equal(banners[0].text, 'Yetkili erişim\nTürkçe karşılama\r\n');
  assert.ok(events.indexOf(banners[0]) < events.findIndex((event) => event.t === 'connected'));
  assert.equal(Buffer.concat(events.filter((event) => event.t === 'data').map(({ bytes }) => Buffer.from(bytes))).toString(), 'READY>');
});

test('tekli ve klasör profili kayıtlı parolayı klavye etkileşimli SSH sunucusuna gönderir',async t=>{
 const server=await sshFixture(t,{keyboard:'password'});
 const area=await vault(t),{runtime,events}=bridge(t,area);
 const request=(method,route,body)=>area.service.request(method,route,body);
 const profile=await request('POST','/api/credentials',{
   name:'ESXi test profili',protocol:'ssh',username:'tester',password:'fixture-only-password',auth_method:'keyboard',
 });
 const fallback=await request('POST','/api/credentials',{
   name:'Kayıtlı parola profili',protocol:'ssh',username:'tester',password:'fixture-only-password',auth_method:'password',
 });
 const parent=await request('POST','/api/folders',{name:'Test grubu'});
 const child=await request('POST','/api/folders',{name:'Alt grup',parent_id:parent.id});
 const options={auth_profile_id:profile.id};
 const connection={host:'127.0.0.1',port:server.port,username:'own-user',password:'own-test-password'};
 const single=await request('POST','/api/sessions',{...connection,name:'Tekli test',options});
 const nested=await request('POST','/api/sessions',{...connection,name:'Klasör testi',folder_id:child.id});
 const updated=await request('POST','/api/sessions/bulk',{
   folder_ids:[parent.id],action:'update',options:{auth_profile_id:fallback.id},
 });
 assert.equal(updated.count,1);
 for(const [index,entry] of [single,nested].entries()){
   const generation=index+1;
   await runtime.command('open',{id:'shell-1',generation,connection_id:entry.id});
   const outcome=await until(()=>events.find(e=>e.generation===generation&&['connected','prompt','error'].includes(e.t)));
   assert.equal(outcome.t,'connected');
   assert.equal(outcome.username,'tester');
   const record=(await request('GET','/api/sessions')).find(row=>row.id===entry.id);
   assert.equal(record.credential_id,index===0?profile.id:fallback.id);
   assert.equal(record.username,'own-user');
   assert.equal(record.has_password,true);
 }
});

test('başlangıçta SSH profili seçilir, kasa alanları korunur ve otomatik bağlantıda son seçim kullanılır',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);
 const request=(method,route,body)=>area.service.request(method,route,body);
 const profile=await request('POST','/api/credentials',{
   name:'SSH test profili',protocol:'ssh',username:'tester',password:'fixture-only-password',
 });
 const rdp=await request('POST','/api/credentials',{name:'RDP test profili',protocol:'rdp',username:'test'});
 const session=await request('POST','/api/sessions',{
   name:'Seçim testi',host:'127.0.0.1',port:server.port,username:'own-user',password:'own-test-password',
   options:{ask_auth_profile:true},
 });
 const open=(generation,automatic=false)=>runtime.command('open',{id:'shell-1',generation,connection_id:session.id,automatic});
 const on=(generation,type)=>until(()=>events.find(e=>e.generation===generation&&e.t===type));
 const reply=(event,fields)=>runtime.command('reply',{id:event.id,generation:event.generation,request_id:event.request_id,...fields});
 await open(1);
 let selection=await on(1,'profile');
 assert.deepEqual(selection.profiles,[{id:profile.id,name:profile.name}]);
 assert.deepEqual(server.auth,[]);
 await reply(selection,{credential_id:rdp.id});
 await on(1,'error');
 assert.deepEqual(server.auth,[]);
 await open(2);
 selection=await on(2,'profile');
 await reply(selection,{credential_id:profile.id});
 await on(2,'connected');
 const saved=(await request('GET','/api/sessions')).find(row=>row.id===session.id);
 assert.equal(saved.credential_id,profile.id);
 assert.equal(saved.options.auth_profile_id,profile.id);
 assert.equal(saved.username,'own-user');
 assert.equal(saved.has_password,true);
 await open(3);
 selection=await on(3,'profile');
 assert.equal(selection.credential_id,profile.id);
 await reply(selection,{cancel:true});
 await on(3,'error');
 await open(4,true);
 await on(4,'connected');
 assert.ok(!events.some(e=>e.generation===4&&(e.t==='profile'||e.t==='prompt')));
 await request('PUT','/api/sessions/'+session.id,{credential_id:null});
 const own=area.service.connection(area.service.acquire(),session.id,true);
 assert.equal(own.credentials.password,'own-test-password');
});

test('SSH sunucu anahtarı politikası bilinmeyen, bilinen ve değişen anahtarları uygular',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);
 const request=(method,route,body)=>area.service.request(method,route,body);
 const session=await request('POST','/api/sessions',{
   name:'Anahtar politikası testi',host:'127.0.0.1',port:server.port,username:'tester',password:'fixture-only-password',
 });
 const hosts=()=>area.service.doc.space.shell.known_hosts;
 async function connect(generation,policy,type){
   await request('POST','/api/sessions/bulk',{ids:[session.id],action:'update',options:{host_key_policy:policy}});
   await runtime.command('open',{id:'shell-1',generation,connection_id:session.id});
   return until(()=>events.find(e=>e.generation===generation&&e.t===type));
 }
 assert.match((await connect(1,'reject','error')).msg,/kayıtlı değil/);
 assert.deepEqual(server.auth,[]);
 await connect(2,'accept','connected');
 assert.equal(hosts().length,0);
 await connect(3,'ask','connected');
 assert.ok(events.some(e=>e.generation===3&&e.t==='hostkey'&&!e.changed));
 assert.equal(hosts().length,1);
 await connect(4,'reject','connected');
 const replacement=fixtureKey();
 await area.service.terminalSave(area.service.acquire(),draft=>{
   trustHost(draft.space,session.host,session.port,replacement.type+' '+replacement.getPublicSSH().toString('base64'),true);
 });
 const before=structuredClone(hosts());
 const attempts=server.auth.length;
 assert.match((await connect(5,'reject','error')).msg,/anahtarı değişti/);
 assert.equal(server.auth.length,attempts);
 await connect(6,'accept','connected');
 assert.deepEqual(hosts(),before);
 await connect(7,'ask','connected');
 assert.ok(events.some(e=>e.generation===7&&e.t==='hostkey'&&e.changed));
 assert.ok(events.filter(e=>e.t==='hostkey').every(e=>[3,7].includes(e.generation)));
});

test('giriş kuralları ve başlangıç komutları ayrı açılır, hızlı istemler ve gizli metin korunur',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);
 const request=(method,route,body)=>area.service.request(method,route,body);
 const entry=await request('POST','/api/sessions',{
   name:'Giriş komutu testi',host:'127.0.0.1',port:server.port,username:'tester',password:'fixture-only-password',
   login_script:'#!/bin/sh\necho {{parametre}}',login_script_name:'login.sh',login_script_parameters:'fixture-parameter',
   login_rules:[
     {expect:'READY>',send:'first\nsecond',hidden:false,timeout:2},
     {expect:'echo:first',send:'hidden-test-line',hidden:true,timeout:2},
   ],
   options:{login_script_delay_ms:150},
 });
 assert.equal(entry.login_rules[1].send,'');
 assert.equal(entry.login_rules[1].has_send,true);
 assert.equal(entry.login_script_name,'login.sh');
 await request('PUT','/api/sessions/'+entry.id,{
   login_rules:[entry.login_rules[0],{...entry.login_rules[1],send:null,hidden:false}],
 });
 async function inputsFor(generation,options){
   await request('PUT','/api/sessions/'+entry.id,{options});
   const offset=server.inputs.length;
   await runtime.command('open',{id:'shell-1',generation,connection_id:entry.id});
   await until(()=>events.some(e=>e.generation===generation&&e.t==='connected'));
  const last=options.login_script_enabled===false?'hidden-test-line\r':'echo fixture-parameter\r';
  await until(()=>runtime.sessions.get('shell-1')?.conn.automation===null&&Buffer.concat(server.inputs.slice(offset)).toString().endsWith(last));
   assert.ok(!events.some(e=>e.generation===generation&&e.t==='status'&&/zaman aşımı/.test(e.msg)));
   return Buffer.concat(server.inputs.slice(offset)).toString();
 }
 const ordered=await inputsFor(1,{login_rules_enabled:true,login_script_enabled:true});
 assert.equal(ordered,'first\rsecond\rhidden-test-line\recho fixture-parameter\r');
 const script=await inputsFor(2,{login_rules_enabled:false});
 assert.equal(script,'echo fixture-parameter\r');
 const rules=await inputsFor(3,{login_rules_enabled:true,login_script_enabled:false});
 assert.equal(rules,'first\rsecond\rhidden-test-line\r');
 const saved=(await request('GET','/api/sessions')).find(row=>row.id===entry.id);
 assert.equal(saved.login_rules[1].send,'');
 assert.equal(saved.login_rules[1].has_send,true);
 const unchanged = await request('PUT', '/api/sessions/' + entry.id, {
   login_rules: [saved.login_rules[0], { ...saved.login_rules[1], send: 'hidden-test-line', hidden: false }],
 });
 assert.equal(unchanged.login_rules[1].hidden, true);
 assert.equal(unchanged.login_rules[1].send, '');
 const replacement = await request('PUT', '/api/sessions/' + entry.id, {
   login_rules: [unchanged.login_rules[0], { ...unchanged.login_rules[1], send: 'visible-replacement', hidden: false }],
 });
 assert.equal(replacement.login_rules[1].hidden, false);
 assert.equal(replacement.login_rules[1].send, 'visible-replacement');
});

test('Bekle alanı boş giriş kuralı geç açılan kabuğa ilk karakteriyle ve bir kez ulaşır', async (t) => {
  const server = await sshFixture(t, { shellReadyDelay: 250 });
  const area = await vault(t);
  const { runtime } = bridge(t, area);
  await openShell(area, runtime, server.port, {
    login_rules: [{ expect: '', send: 'conf t', hidden: false }],
    options: { host_key_policy: 'accept', login_script_delay_ms: 50 },
  });
  await until(() => runtime.sessions.get('shell-1')?.conn.automation === null && server.inputs.length);
  assert.equal(Buffer.concat(server.inputs).toString(), 'conf t\r');
});

for (const [scenario, setup] of [
  ['devam tuşu bekleyen ekran', { waitForKey: true }],
  ['erken karşılama ve gecikmiş istem', { shellReadyDelay: 1350 }],
]) {
  test('SSH girişinde ilk karakter korunur — ' + scenario, async t => {
    const server = await sshFixture(t, { shellGreeting: 'Welcome\r\n################\r\n', ...setup });
    const area = await vault(t);
    const { runtime } = bridge(t, area);
    await openShell(area, runtime, server.port, {
      login_rules: [{ expect: '', send: 'conf t' }],
      options: { host_key_policy: 'accept', login_script_delay_ms: 50 },
    });
    await until(() => runtime.sessions.get('shell-1')?.conn.automation === null && server.inputs.length);
    assert.equal(Buffer.concat(server.inputs).toString(), 'conf t\r');
  });
}

test('SSH jump host ve yerel/uzak TCP tünelleri oturumla birlikte kapanır',async t=>{
 const jump=await sshFixture(t),target=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);
 const echo=net.createServer(s=>s.pipe(s));echo.listen(0,'127.0.0.1');await once(echo,'listening');t.after(()=>new Promise(resolve=>echo.close(resolve)));
 const hop=await area.service.request('POST','/api/connections',{protocol:'ssh',name:'Jump',host:'127.0.0.1',port:jump.port,username:'tester',password:'fixture-only-password'});
 await openShell(area,runtime,target.port,{jump_session_id:hop.id,options:{forwards:[{direction:'local',listen_port:0,host:'127.0.0.1',port:echo.address().port},{direction:'remote',listen_port:0,host:'127.0.0.1',port:echo.address().port}]}});
 await until(()=>events.find(e=>e.t==='connected'));assert.equal(events.filter(e=>e.t==='hostkey').length,2);
 for(const message of events.filter(e=>e.t==='status'&&/tünel:/.test(e.msg))){const port=Number(message.msg.match(/127\.0\.0\.1:(\d+)/)[1]),socket=net.connect({host:'127.0.0.1',port});await once(socket,'connect');socket.write('tunnel-fixture');const [bytes]=await once(socket,'data');assert.equal(bytes.toString(),'tunnel-fixture');socket.destroy();}
 await runtime.command('close',{id:'shell-1',generation:1});assert.equal(runtime.sessions.size,0);
});

test('SFTP listeleme, metin editörü, çakışma, BOM/satır sonu, izinler ve yer imleri',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);await openShell(area,runtime,server.port);await until(()=>events.find(e=>e.t==='connected'));
 const request=(operation,method='GET',file='.',body={})=>runtime.command('sftp',{id:'shell-1',generation:1,operation,method,path:file,body});
 const list=await request('list');assert.equal(list.entries[0].name,'note.txt');assert.equal(list.entries[0].perm,'640');
 const original=await request('text','GET','/note.txt');assert.equal(original.bom,true);assert.equal(original.content,'bir\r\niki\r\n');
 await request('text','PUT','/note.txt',{content:'Türkçe\nüç',revision:original.revision,bom:true,newline:'crlf'});assert.equal(server.files.get('/note.txt').data.toString(),'\uFEFFTürkçe\r\nüç');assert.equal(server.files.get('/note.txt').mode,0o100640);
 await assert.rejects(request('text','PUT','/note.txt',{content:'wrong',revision:original.revision,bom:false,newline:'lf'}),{status:409});
 await assert.rejects(request('text','PUT','/note.txt',{content:'overwrite',revision:null,bom:false,newline:'lf'}));
 await request('text','PUT','/new.txt',{content:'new',revision:null,bom:false,newline:'lf'});assert.equal(server.files.get('/new.txt').data.toString(),'new');
 const saved=await request('bookmarks','PUT','.',{path:'/note.txt',kind:'file',starred:true});assert.equal(saved.bookmarks[0].kind,'file');assert.equal((await request('bookmarks')).bookmarks.length,1);
 await request('op','POST','.',{op:'chmod',path:'/note.txt',mode:'600'});assert.equal(server.files.get('/note.txt').mode,0o100600);
 await request('op','POST','.',{op:'rename',path:'/new.txt',target:'/renamed.txt'});assert.ok(server.files.has('/renamed.txt'));
 await runtime.command('sftp',{id:'shell-1',generation:1,operation:'upload-bytes',path:'/binary.dat',bytes:new Uint8Array([0,1,2,255])});assert.deepEqual(server.files.get('/binary.dat').data,Buffer.from([0,1,2,255]));
 await assert.rejects(request('text','GET','/binary.dat'));
});

test('serial ayarları, Türkçe kodlama, sinyaller ve kilit sonrası girdi engeli',async t=>{
 SerialPortMock.binding.reset();SerialPortMock.binding.createPort('COM8',{echo:true,record:true});
 const area=await vault(t),{runtime,events}=bridge(t,area,{serial:SerialPortMock});const conn=await area.service.request('POST','/api/connections',{name:'Seri',protocol:'serial',host:'COM8',options:{baud_rate:115200,encoding:'windows-1254',data_bits:7,stop_bits:2,parity:'even',rtscts:true}});
 assert.ok((await runtime.command('serial-list')).some(p=>p.path==='COM8'));await runtime.command('open',{id:'shell-1',generation:1,connection_id:conn.id});await until(()=>events.find(e=>e.t==='connected'));
 const r=runtime.sessions.get('shell-1');assert.equal(r.stream.port.openOptions.baudRate,115200);assert.equal(r.stream.port.openOptions.dataBits,7);
 await runtime.command('input',{id:'shell-1',generation:1,data:'ğüşiöç\r'});await until(()=>r.stream.port.recording.length>0);assert.deepEqual([...r.stream.port.recording],[240,252,254,105,246,231,13]);
 await runtime.command('signals',{id:'shell-1',generation:1,dtr:false,rts:true});assert.equal(typeof(await runtime.command('serial-status',{id:'shell-1',generation:1})).cts,'boolean');
 area.service.lock('manual');assert.equal(runtime.sessions.size,0);await assert.rejects(runtime.command('signals',{id:'shell-1',generation:1,brk:true}),{status:423});
});

test('terminal kaydı yalnız açık onayla ve şifreli yazılır; özel anahtar dışa aktarımı kasa şifresini doğrular',async t=>{
 const server=await sshFixture(t),area=await vault(t),file=path.join(area.dir,'record.rsmlog'),{runtime,events}=bridge(t,area,{dialogs:{save:async()=>file,open:async()=>file}});await openShell(area,runtime,server.port);await until(()=>events.find(e=>e.t==='connected'));
 const body={id:'shell-1',generation:1,confirm:true,name:'record',content:'session-content-fixture'};
 await assert.rejects(runtime.command('save-log-buffer',body));await runtime.command('authorize-log-buffer',{id:'shell-1',generation:1,confirm:true});await runtime.command('save-log-buffer',body);const bytes=await readFile(file);assert.ok(!bytes.includes('session-content-fixture'));assert.equal((await runtime.command('read-log')).content,'session-content-fixture');
 const key=await area.service.request('POST','/api/keys/generate',{name:'key',type:'ed25519'});await assert.rejects(area.service.request('POST','/api/keys/'+key.id+'/export',{pin:'incorrect password',passphrase:password}),{status:403});const exported=await area.service.request('POST','/api/keys/'+key.id+'/export',{pin:password,passphrase:password});assert.match(exported,/BEGIN ENCRYPTED PRIVATE KEY/);
 const selected=path.join(area.dir,'full.rsmcfg');await area.service.exportTransfer(area.service.acquire(),selected,'rsmcfg',{selection:full,password});const imported=await area.store.unlock(password,await readFile(selected));validateTransferWorkspace(imported);imported.key.fill(0);imported.fileKey.fill(0);
});

test('terminal günlüğü kayıtlı hedefi, makro sırasını ve şifreleme tercihini iletişim kutusu açmadan uygular', async (t) => {
  const area = await vault(t);
  const server = await sshFixture(t);
  const chosen = await mkdtemp(path.join(area.dir, 'hedef-'));
  const logDirectoryFile = path.join(area.dir, 'device-directory.json');
  const first = bridge(t, area, { logDirectoryFile, dialogs: { directory: async () => chosen } });
  await first.runtime.command('choose-log-directory');
  first.runtime.lock();

  let displayed = 0;
  let encryptedFile;
  const { runtime, events } = bridge(t, area, { logDirectoryFile, dialogs: {
    save: async () => { displayed++; },
    open: async () => encryptedFile,
  } });
  const entry = await openShell(area, runtime, server.port, { name: 'Cihaz.01', options: {
    host_key_policy: 'accept', log_enabled: true, log_destination: 'directory',
    log_directory: '%device_name%', log_template: '%device_name%-%date%-%time%', log_extension: '',
  } });
  const id = 'shell-1';
  await until(() => events.find((event) => event.t === 'data'));
  await area.service.request('PUT', '/api/sessions/' + entry.id, {
    options: { log_template: '%device_name%-%time%-%date%' },
  });
  const plain = await runtime.command('save-log', { id, generation: 1 });
  assert.match(plain.name, /^Cihaz\.01-\d\d-\d\d-\d\d-\d{4}-\d\d-\d\d\.log$/);
  assert.equal(await readFile(path.join(chosen, 'Cihaz.01', plain.name), 'utf8'), 'READY>');
  await area.service.request('PUT', '/api/sessions/' + entry.id, {
    options: { log_encrypted: true, log_template: 'Sabit', log_extension: 'txt', log_destination: 'logs' },
  });
  for (const generation of [2, 3]) {
    await runtime.command('open', { id, generation, connection_id: entry.id });
    await until(() => events.find((event) => event.generation === generation && event.t === 'data'));
    const encrypted = await runtime.command('save-log', { id, generation });
    assert.equal(encrypted.name, generation === 2 ? 'Sabit.rsmlog' : 'Sabit-2.rsmlog');
    encryptedFile = path.join(area.store.logsDirectory, 'Cihaz.01', encrypted.name);
    const bytes = await readFile(encryptedFile);
    assert.equal(bytes.subarray(0, 8).toString(), 'RSMLOG01');
    assert.ok(!bytes.includes('READY>'));
    assert.equal((await runtime.command('read-log')).content, 'READY>');
  }
  assert.equal(displayed, 0);
});

test('PuTTY PPK v2/v3 anahtarları bellekte doğrulanır; değiştirilmiş MAC ve yanlış parola reddedilir',async()=>{
 const {createHmac,createCipheriv}=await import('node:crypto');const {argon2id}=await import('hash-wasm');const {decodePpk}=await import('../src/shell/ppk.mjs');
 const parsed=fixtureKey(),jwk=createPrivateKey(parsed.getPrivatePEM()).export({format:'jwk'}),pub=parsed.getPublicSSH();
 const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;},str=b=>{b=Buffer.isBuffer(b)?b:Buffer.from(b);return Buffer.concat([u32(b.length),b]);};
 const seed=Buffer.from(jwk.d,'base64url'),exponent=seed[0]&128?Buffer.concat([Buffer.from([0]),seed]):seed;
 for(const encrypted of [false,true]){
   const salt=randomBytes(16),passphrase=encrypted?'PPK fixture password':'',material=encrypted?Buffer.from(await argon2id({password:passphrase,salt,parallelism:1,iterations:2,memorySize:1024,hashLength:80,outputType:'binary'})):Buffer.alloc(0);
   let clear=str(exponent);if(encrypted&&clear.length%16)clear=Buffer.concat([clear,randomBytes(16-clear.length%16)]);
   const mac=createHmac('sha256',encrypted?material.subarray(48):Buffer.alloc(0)).update(Buffer.concat([str('ssh-ed25519'),str(encrypted?'aes256-cbc':'none'),str('fixture'),str(pub),str(clear)])).digest('hex');
   let payload=clear;if(encrypted){const c=createCipheriv('aes-256-cbc',material.subarray(0,32),material.subarray(32,48));c.setAutoPadding(false);payload=Buffer.concat([c.update(clear),c.final()]);}
   const source=['PuTTY-User-Key-File-3: ssh-ed25519','Encryption: '+(encrypted?'aes256-cbc':'none'),'Comment: fixture','Public-Lines: 1',pub.toString('base64'),...(encrypted?['Key-Derivation: Argon2id','Argon2-Memory: 1024','Argon2-Passes: 2','Argon2-Parallelism: 1','Argon2-Salt: '+salt.toString('hex')]:[]),'Private-Lines: 1',payload.toString('base64'),'Private-MAC: '+mac].join('\n');
   const imported=parsedPrivate(await decodePpk(source,passphrase));assert.deepEqual(imported.getPublicSSH(),pub);assert.ok(imported.verify(Buffer.from('challenge'),imported.sign(Buffer.from('challenge'))));
   await assert.rejects(decodePpk(source.replace(mac,'00'.repeat(32)),passphrase));if(encrypted)await assert.rejects(decodePpk(source,'incorrect'));
   const key=randomBytes(32),uid=randomUUID(),space=emptySpace();const row=await shellData(space,key,uid,'POST',['keys','import'],{name:'PPK fixture',private_key:source,passphrase});assert.equal(row.key_type,'ssh-ed25519');
   material.fill(0);clear.fill(0);
 }
 seed.fill(0);
});

test('tek ağaçta kopyala/taşı sırları yeni kimliğe bağlar ve RDP/SSH kapsamını korur',()=>{
 const space=emptySpace(),key=randomBytes(32),uid=randomUUID(),call=(method,route,body)=>workspace(space,key,uid,method,route,body);
 const parent=call('POST',['folders'],{name:'Üst'}),middle=call('POST',['folders'],{name:'Orta',parent_id:parent.id}),child=call('POST',['folders'],{name:'Alt',parent_id:middle.id});
 const ssh=call('POST',['connections'],{protocol:'ssh',name:'SSH',host:'localhost',folder_id:child.id,password:'fixture-only-password',login_rules:[{send:'hidden-fixture',expect:'',hidden:true,timeout:3}]}),rdp=call('POST',['connections'],{name:'RDP',host:'localhost',folder_id:parent.id,password:'rdp-fixture'});
 treeTransfer(space,key,uid,{action:'copy',folder_ids:[parent.id,child.id],session_ids:[],target_folder_id:null},workspace);
 assert.equal(space.connections.length,4);const copy=space.connections.find(c=>c.id!==ssh.id&&c.protocol==='ssh');assert.equal(rdpConnection(space,key,uid,copy.id,true).automation.login_rules[0].send,'hidden-fixture');assert.notDeepEqual(copy.secrets,space.connections.find(c=>c.id===ssh.id).secrets);
 const destination=call('POST',['folders'],{name:'Hedef'});treeTransfer(space,key,uid,{action:'move',folder_ids:[parent.id,child.id],session_ids:[],target_folder_id:destination.id},workspace);assert.equal(space.folders.find(f=>f.id===child.id).parent_id,middle.id);
 call('POST',['sessions','bulk'],{all_sessions:true,action:'update',options:{font_style:'underline'},login_script:'echo fixture'});assert.equal(space.connections.find(c=>c.id===rdp.id).options.authentication,'saved');
});

test('SSH anahtar önizlemesi parola göndermez ve yalnız gösterilen anahtar açık onayla kaydedilir',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);const preview=await runtime.command('host-preview',{host:'127.0.0.1',port:server.port});assert.equal(preview.keys.length,1);assert.deepEqual(server.auth,[]);
 await assert.rejects(runtime.command('host-approve',{confirmed:false,keys:preview.keys}));await runtime.command('host-approve',{confirmed:true,keys:preview.keys});
 await openShell(area,runtime,server.port);await until(()=>events.some(e=>e.t==='connected'));assert.equal(events.filter(e=>e.t==='hostkey').length,0);
 await runtime.command('close',{id:'shell-1',generation:1});
 const p=fixtureKey();await area.service.terminalSave(area.service.acquire(),draft=>{const known=draft.space.shell.known_hosts[0];known.public_key=p.type+' '+p.getPublicSSH().toString('base64');known.fingerprint='SHA256:changed-test-value';});
 await runtime.command('open',{id:'shell-1',generation:2,connection_id:area.service.doc.space.connections[0].id});await until(()=>events.some(e=>e.t==='hostkey'&&e.changed));
 area.service.lock('manual');await assert.rejects(runtime.command('host-approve',{confirmed:true,keys:preview.keys}),{status:423});
});

test('SFTP yerel dosya seçicisi akışla yükler/indirir, ilerleme ve iptal oturumu kapatmaz',async t=>{
 const server=await sshFixture(t),area=await vault(t),local=path.join(area.dir,'upload.bin'),download=path.join(area.dir,'download.bin');const data=randomBytes(256*1024);await writeFile(local,data);
 const {runtime,events}=bridge(t,area,{dialogs:{openMany:async()=>[local],save:async()=>download}});await openShell(area,runtime,server.port);await until(()=>events.some(e=>e.t==='connected'));
 await runtime.command('upload-local',{id:'shell-1',generation:1,path:'/'});assert.deepEqual(server.files.get('/upload.bin').data,data);assert.ok(events.some(e=>e.t==='transfer'&&e.done&&e.loaded===data.length));
 await runtime.command('download-local',{id:'shell-1',generation:1,path:'/upload.bin'});assert.deepEqual(await readFile(download),data);assert.ok(!(await readdir(area.dir)).some(name=>name.endsWith('.part')));
 const send=runtime.send;let cancelled=false;runtime.send=event=>{send(event);if(event.t==='transfer'&&!event.done&&!cancelled){cancelled=true;void runtime.command('cancel-transfer',{id:event.id,generation:event.generation,transfer_id:event.transfer_id});}};
 await assert.rejects(runtime.command('upload-local',{id:'shell-1',generation:1,path:'/cancelled-dir'}),{status:409});assert.equal(runtime.sessions.get('shell-1').status,'connected');assert.ok(events.some(e=>e.t==='transfer'&&e.cancelled));
});

test('bağlanırken sorulan kullanıcı adı SFTP yer imlerinin kullanıcı kapsamına alınır',async t=>{
 const server=await sshFixture(t),area=await vault(t),{runtime,events}=bridge(t,area);const conn=await openShell(area,runtime,server.port,{username:''});await until(()=>events.some(e=>e.t==='connected'));
 assert.equal(runtime.sessions.get('shell-1').conn.credentials.username,'tester');const saved=await runtime.command('sftp',{id:'shell-1',generation:1,operation:'bookmarks',method:'PUT',body:{path:'/note.txt',kind:'file',starred:true}});assert.equal(saved.server[2],'tester');
 assert.equal(area.service.connection(area.service.acquire(),conn.id,true).credentials.username,'');
});

test('üst klasörün SSH bağlantılarında toplu giriş kuralları alt klasöre de kaydedilir', async t => {
  const { service } = await vault(t);
  const parent = await service.request('POST', '/api/folders', { name: 'Üst klasör' });
  const child = await service.request('POST', '/api/folders', { name: 'Alt klasör', parent_id: parent.id });
  const addSession = (name, folder_id) => service.request('POST', '/api/sessions', {
    name, folder_id, host: '127.0.0.1', username: 'tester',
  });
  const direct = await addSession('Doğrudan', parent.id);
  const nested = await addSession('Alt klasörde', child.id);
  const outside = await addSession('Kapsam dışında', null);
  const rules = [{ id: randomUUID(), expect: 'ready', send: 'echo ready', hidden: false }];
  const result = await service.request('POST', '/api/sessions/bulk', {
    ids: [direct.id, nested.id], action: 'update', login_rules: rules, options: { login_rules_enabled: true },
  });
  assert.equal(result.count, 2);
  const sessions = await service.request('GET', '/api/sessions');
  for (const { id } of [direct, nested]) {
    const row = sessions.find(session => session.id === id);
    assert.equal(row.options.login_rules_enabled, true);
    assert.equal(row.login_rules[0].send, 'echo ready');
  }
  assert.deepEqual(sessions.find(row => row.id === outside.id).login_rules, []);
});
