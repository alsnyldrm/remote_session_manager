import { tx } from '../../renderer/static/js/language.js';
import { Worker } from 'node:worker_threads';
import { createHash, createPrivateKey, generateKeyPair, randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import ssh2 from 'ssh2';
import { openText, sealText } from '../crypto.mjs';
import { requireValue, UserError } from '../errors.mjs';
import { integer, text } from './options.mjs';

const generate = promisify(ssh2.utils.generateKeyPair);
const generateNative = promisify(generateKeyPair);
export const emptyShell = () => ({ keys:[], known_hosts:[], quick_folders:[], quick_sets:[], commands:[], highlights:[], bookmarks:[] });
export function shellSpace(space) { return space.shell ??= emptyShell(); }
const ctx = (uid,id,field) => JSON.stringify(['record',uid,id,field]);
export const reveal = (key,uid,row,field) => row.secrets?.[field] ? openText(key,ctx(uid,row.id,field),row.secrets[field]) : '';
export const protect = (key,uid,id,field,value) => sealText(key,ctx(uid,id,field),value);
export const fingerprint = (bytes) => 'SHA256:'+createHash('sha256').update(bytes).digest('base64').replace(/=+$/,'');
export function getRow(rows,id) { const row=rows.find(x=>x.id===id); requireValue(row,tx('Kayıt bulunamadı.'),404); return row; }
export function publicAutomation(row,key,uid) {
  if ((row.protocol ?? 'rdp') === 'rdp') return {};
  const value=reveal(key,uid,row,'automation');
  const data=value ? JSON.parse(value) : {};
  return {
    login_script:data.login_script||'',
    login_script_name:data.login_script_name||'',
    login_script_parameters:data.login_script_parameters||'',
    login_rules:(data.login_rules||[]).map(r=>({...r,hidden:r.hidden!==false,send:r.hidden!==false?'':r.send,has_send:Boolean(r.send)})),
  };
}
export function automation(body,current,key,uid,id) {
  if (['login_script','login_script_name','login_script_parameters','login_rules'].every(field=>body[field]===undefined)) {
    return current.secrets?.automation;
  }
  const previous=current.secrets?.automation?JSON.parse(reveal(key,uid,current,'automation')):{};
  const script=text(body.login_script??previous.login_script??'',256000);
  const name=text(body.login_script_name??previous.login_script_name??'',255);
  const parameters=text(body.login_script_parameters??previous.login_script_parameters??'',4096);
  requireValue(!/[\r\n]/.test(parameters),tx('Komut dosyası parametresi tek satır olmalı.'));
  const oldRules=previous.login_rules||[];
  const rules=body.login_rules===undefined?oldRules:body.login_rules;
  requireValue(Array.isArray(rules) && rules.length<=64,tx('En fazla 64 Bekle/Gönder kuralı ekleyebilirsiniz.'));
  const next=rules.map(r=>{
    requireValue(r && typeof r==='object',tx('Oturum kuralı geçersiz.'));
    const old=oldRules.find(x=>x.id===r.id);
    const send=r.send===null && old ? old.send : text(r.send??'',16384);
    const protectedValue=old&&old.hidden!==false&&send===old.send;
    const hidden=Boolean(protectedValue)||r.hidden===true;
    return {id: typeof r.id==='string'?text(r.id,64):randomUUID(),expect:text(r.expect??'',4096),send,hidden,enter:r.enter!==false,timeout:integer(Number(r.timeout??30),1,600)};
  });
  return protect(key,uid,id,'automation',JSON.stringify({
    login_script:script,login_script_name:script?name:'',login_script_parameters:parameters,login_rules:next,
  }));
}
export function privateKey(space,key,uid,id) {
  const row=getRow(shellSpace(space).keys,id);
  return reveal(key,uid,row,'private_key');
}
export function parsedPrivate(value,passphrase) {
  if(typeof value==='string' && /BEGIN (?:ENCRYPTED )?PRIVATE KEY/.test(value)){
    try{
      const key=createPrivateKey({key:value,passphrase:passphrase||undefined});
      if(key.asymmetricKeyType==='ed25519'){
        const jwk=key.export({format:'jwk'}),pub=Buffer.from(jwk.x,'base64url'),seed=Buffer.from(jwk.d,'base64url');
        const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};const str=b=>{b=Buffer.isBuffer(b)?b:Buffer.from(b);return Buffer.concat([u32(b.length),b]);};
        const publicBlob=Buffer.concat([str('ssh-ed25519'),str(pub)]),check=randomBytes(4);
        let section=Buffer.concat([check,check,str('ssh-ed25519'),str(pub),str(Buffer.concat([seed,pub])),str('')]);const padding=8-section.length%8;section=Buffer.concat([section,Buffer.from(Array.from({length:padding},(_,i)=>i+1))]);
        const raw=Buffer.concat([Buffer.from('openssh-key-v1\0'),str('none'),str('none'),str(''),u32(1),str(publicBlob),str(section)]);
        value='-----BEGIN OPENSSH PRIVATE KEY-----\n'+raw.toString('base64').match(/.{1,70}/g).join('\n')+'\n-----END OPENSSH PRIVATE KEY-----';seed.fill(0);section.fill(0);raw.fill(0);passphrase=undefined;
      }else{value=key.export({type:key.asymmetricKeyType==='ec'?'sec1':'pkcs1',format:'pem'});passphrase=undefined;}
    }catch{throw new UserError(400,tx('Özel anahtar veya passphrase geçersiz.'));}
  }
  text(value,256000,true); if (passphrase!=null) text(passphrase,1000);
  let parsed=ssh2.utils.parseKey(value,passphrase||undefined);
  if (Array.isArray(parsed)) { requireValue(parsed.length===1,tx('Tek bir özel anahtar seçin.')); parsed=parsed[0]; }
  requireValue(!(parsed instanceof Error) && parsed?.isPrivateKey(),tx('Özel anahtar veya passphrase geçersiz. OpenSSH, PEM, PKCS#8 veya PuTTY seçin.'));
  return parsed;
}
function publicKey(row,space) {
  const {secrets,...out}=row;
  return {...out,usage:space.connections.filter(c=>c.key_id===row.id).length+space.credentials.filter(c=>c.key_id===row.id).length};
}
function publicCommand(row,key,uid) {
  const {secrets,...out}=row;
  return {...out,append_enter:row.append_enter || row.options?.type==='script'&&row.options.append_enter===true,command:reveal(key,uid,row,'command')};
}
export async function shellData(space,key,uid,method,[group,id,action],body) {
  const s=shellSpace(space), now=new Date().toISOString();
  if (group==='keys') {
    if (method==='GET') return s.keys.map(row=>publicKey(row,space));
    if (method==='POST' && ['generate','import'].includes(id)) {
      const name=text(body.name,200,true).trim(); let parsed;
      if (id==='generate') {
        const [type,size]=String(body.type).split('-');
        requireValue(['ed25519','ecdsa','rsa'].includes(type),tx('Anahtar türü desteklenmiyor.'));
        const bits=type==='ed25519'?undefined:Number(size);
        requireValue(type==='ed25519'||(type==='ecdsa'?[256,384,521]:[2048,3072,4096]).includes(bits),tx('Anahtar boyutu geçersiz.'));
        if (type === 'ed25519') {
          // Keep all 32 bytes of the public key, including any leading zero.
          const { privateKey } = await generateNative('ed25519');
          parsed = parsedPrivate(privateKey.export({ type: 'pkcs8', format: 'pem' }));
        } else {
          const pair = await generate(type, { bits, comment: text(body.comment || '', 200) });
          parsed = parsedPrivate(pair.private);
        }
      } else {
        let value=body.private_key;
        if(typeof value==='string'&&value.startsWith('PuTTY-User-Key-File-')){
          text(value,256000,true);if(body.passphrase!=null)text(body.passphrase,1000);
          value=await new Promise((resolve,reject)=>{const worker=new Worker(new URL('./key-worker.mjs',import.meta.url),{workerData:{source:value,passphrase:body.passphrase}});const timeout=setTimeout(()=>{void worker.terminate();reject(new UserError(400,tx('PPK anahtar türetme süresi aşıldı.')));},30000);worker.once('message',data=>{clearTimeout(timeout);void worker.terminate();if(data.ok)resolve(data.key);else reject(new UserError(400,tx('PPK passphrase hatalı, dosya hasarlı veya biçimi desteklenmiyor.')));});worker.once('error',()=>{clearTimeout(timeout);reject(new UserError(400,tx('PPK anahtarı okunamadı.')));});});
          parsed=parsedPrivate(value);
        }else parsed=parsedPrivate(value,body.passphrase);
      }
      const pub=parsed.getPublicSSH();const row={id:randomUUID(),name,key_type:parsed.type,bits:body.type?.includes('-')?Number(body.type.split('-')[1]):null,comment:text(body.comment||'',200),public_key:parsed.type+' '+pub.toString('base64'),fingerprint:fingerprint(pub),created_at:now,secrets:{}};
      row.secrets.private_key=protect(key,uid,row.id,'private_key',parsed.getPrivatePEM().toString());s.keys.push(row);return publicKey(row,space);
    }
    const row=getRow(s.keys,id);
    if (method==='PUT') {row.name=text(body.name??row.name,200,true);row.comment=text(body.comment??row.comment,200);return publicKey(row,space);}
    if (method==='DELETE') {s.keys=s.keys.filter(x=>x!==row);for (const c of [...space.connections,...space.credentials]) if(c.key_id===id){c.key_id=null;if(c.auth_method==='publickey')c.auth_method='ask';}return {ok:true};}
    if (method==='POST' && action==='assign') {
      requireValue(Array.isArray(body.session_ids)&&body.session_ids.length<=10000,tx('Seçim geçersiz.'));
      let count=0;for(const c of space.connections)if(c.protocol==='ssh'&&body.session_ids.includes(c.id)){c.key_id=id;c.auth_method='publickey';if(body.username)c.secrets.username=protect(key,uid,c.id,'username',text(body.username,300));count++;}return {count};
    }
    if (method==='POST' && action==='export') {
      requireValue(typeof body.passphrase==='string' && body.passphrase.length>=12 && body.passphrase.length<=1000,tx('Dışa aktarım passphrase en az 12 karakter olmalı.'));
      const pem=privateKey(space,key,uid,id);return createPrivateKey(parsedPrivate(pem).getPrivatePEM()).export({type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase:body.passphrase}).toString();
    }
  }
  if (group==='known-hosts') {
    if(method==='GET')return s.known_hosts;
    if(method==='DELETE'){getRow(s.known_hosts,id);s.known_hosts=s.known_hosts.filter(x=>x.id!==id);return {ok:true};}
  }
  if (group==='quick-commands' && method==='GET') return {folders:s.quick_folders,sets:s.quick_sets,commands:s.commands.map(r=>publicCommand(r,key,uid))};
  if (['quick-command-folders','quick-command-sets','quick-commands','highlight-sets'].includes(group)) {
    const name={'quick-command-folders':'quick_folders','quick-command-sets':'quick_sets','quick-commands':'commands','highlight-sets':'highlights'}[group];const rows=s[name];
    if(method==='GET')return rows;
    const old=id?getRow(rows,id):null;
    if(method==='DELETE'){
      if(name==='quick_folders')requireValue(!s.quick_folders.some(x=>x.parent_id===id)&&!s.quick_sets.some(x=>x.folder_id===id),tx('Önce klasörün içeriğini taşıyın veya silin.'),409);
      s[name]=rows.filter(x=>x!==old);if(name==='quick_sets')s.commands=s.commands.filter(x=>x.set_id!==id);return {ok:true};
    }
    if(method==='PUT'||method==='POST'){
      requireValue(rows.length<20000||old,tx('Kayıt sınırı aşıldı.'));
      let row={...(old||{}),id:old?.id||randomUUID(),sort:integer(Number(body.sort??old?.sort??0),-1000000,1000000)};
      if(name==='commands'){
        const opts=body.options??old?.options??{};
        requireValue(['text','menu','url','script'].includes(opts.type||'text'),tx('Komut türü geçersiz.'));
        requireValue(!opts.action||['new_session','quick_connect','disconnect','reconnect','sftp','clear','find','fullscreen','lock','next_tab','prev_tab'].includes(opts.action),tx('Menü eylemi geçersiz.'));
        requireValue(['current','group','all'].includes(opts.target||'current'),tx('Komut hedefi geçersiz.'));
        row={...row,set_id:getRow(s.quick_sets,body.set_id??old?.set_id).id,label:text(body.label??old?.label,120,true),append_enter:body.append_enter??old?.append_enter??false,description:text(body.description??old?.description??'',400),options:{...opts,delay_ms:integer(Number(opts.delay_ms??0),0,10000)},secrets:{...old?.secrets}};
        if(body.command!==undefined)row.secrets.command=protect(key,uid,row.id,'command',text(body.command,256000));
      }else{
        row.name=text(body.name??old?.name,200,true);
        if(name==='quick_folders'){
          row.parent_id=body.parent_id??null;let p=row.parent_id,seen=new Set([row.id]);while(p){requireValue(!seen.has(p),tx('Komut klasörü kendi altına taşınamaz.'));seen.add(p);p=getRow(s.quick_folders,p).parent_id;}
        }
        if(name==='quick_sets')row.folder_id=body.folder_id?getRow(s.quick_folders,body.folder_id).id:null;
        if(name==='highlights'){
          requireValue(Array.isArray(body.rules)&&body.rules.length<=100,tx('Vurgulama kuralları geçersiz.'));
          row.rules=body.rules.map(r=>{
            const pattern=text(r.pattern,300,true);if(r.regex){requireValue(!/\([^)]*[+*][^)]*\)[+*{]|\\[1-9]/.test(pattern),tx('Bu düzenli ifade güvenli biçimde işlenemiyor.'));try{new RegExp(pattern);}catch{throw new UserError(400,tx('Düzenli ifade geçersiz.'));}}
            for(const color of [r.fg,r.bg])requireValue(!color||/^#[a-f0-9]{6}$/i.test(color),tx('Vurgulama rengi geçersiz.'));return {pattern,regex:r.regex===true,case:r.case===true,bold:r.bold===true,underline:r.underline===true,fg:r.fg||'',bg:r.bg||''};
          });
        }
      }
      if(old)Object.assign(old,row);else rows.push(row);return name==='commands'?publicCommand(row,key,uid):row;
    }
  }
  throw new UserError(404,tx('Terminal işlemi bulunamadı.'));
}

export function trustHost(space,host,port,public_key,confirmed) {
  requireValue(confirmed===true,tx('SSH anahtarı için açık onay gerekir.'));text(host,255,true);integer(port,1,65535);text(public_key,16384,true);
  const parsed=ssh2.utils.parseKey(public_key);requireValue(!(parsed instanceof Error)&&parsed?.getPublicSSH,tx('SSH anahtarı geçersiz.'));
  const s=shellSpace(space), fp=fingerprint(parsed.getPublicSSH());const existing=s.known_hosts.find(x=>x.host===host&&x.port===port&&x.key_type===parsed.type);
  const row={id:existing?.id||randomUUID(),host,port,key_type:parsed.type,public_key,fingerprint:fp,created_at:existing?.created_at||new Date().toISOString(),trusted_at:new Date().toISOString()};
  if(existing)Object.assign(existing,row);else s.known_hosts.push(row);return row;
}
export function validateShell(space,key,uid) {
  if(space.shell===undefined)return;const s=space.shell;requireValue(s&&typeof s==='object'&&!Array.isArray(s),tx('Terminal kasası geçersiz.'));
  const seen=new Set([...space.connections,...space.credentials,...space.folders,...space.recordings].map(r=>r.id));
  for(const name of Object.keys(emptyShell())) {
    requireValue(Array.isArray(s[name])&&s[name].length<=20000,tx('Terminal kasası geçersiz.'));
    if(name==='imports'){requireValue(s[name].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)),tx('Aktarım özeti geçersiz.'));continue;}
    for(const row of s[name]){requireValue(typeof row.id==='string'&&/^[0-9a-f-]{36}$/i.test(row.id)&&!seen.has(row.id),tx('Terminal kayıt kimliği geçersiz.'));seen.add(row.id);
      if(row.secrets)for(const [field,blob]of Object.entries(row.secrets)){requireValue(['private_key','command'].includes(field)&&typeof blob==='string'&&blob.length<1100000,tx('Terminal sır alanı geçersiz.'));reveal(key,uid,row,field);}
    }
  }
  for(const row of s.keys) {text(row.name,200,true);const p=ssh2.utils.parseKey(row.public_key);requireValue(!(p instanceof Error)&&p?.getPublicSSH&&fingerprint(p.getPublicSSH())===row.fingerprint,tx('SSH ortak anahtarı geçersiz.'));if(row.secrets?.private_key){const pri=parsedPrivate(reveal(key,uid,row,'private_key'));requireValue(pri.getPublicSSH().equals(p.getPublicSSH()),tx('SSH anahtar çifti eşleşmiyor.'));}}
  for(const row of s.known_hosts){text(row.host,255,true);integer(row.port,1,65535);const p=ssh2.utils.parseKey(row.public_key);requireValue(!(p instanceof Error)&&p?.getPublicSSH&&fingerprint(p.getPublicSSH())===row.fingerprint,tx('SSH parmak izi geçersiz.'));}
  const folders=new Map(s.quick_folders.map(r=>[r.id,r]));for(const f of folders.values()){text(f.name,200,true);let p=f.parent_id,seen=new Set([f.id]);while(p){requireValue(folders.has(p)&&!seen.has(p),tx('Komut klasör ağacı geçersiz.'));seen.add(p);p=folders.get(p).parent_id;}}
  const sets=new Set(s.quick_sets.map(r=>r.id));for(const row of s.quick_sets){text(row.name,200,true);requireValue(!row.folder_id||folders.has(row.folder_id),tx('Komut kümesinin klasörü bulunamadı.'));}
  for(const row of s.commands){text(row.label,120,true);requireValue(sets.has(row.set_id),tx('Komut kümesi bulunamadı.'));}
}
