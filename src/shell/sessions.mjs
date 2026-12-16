import { sudoSftp } from './sftp-sudo.mjs';
import { uploadSelection } from './sftp-upload.mjs';
import { changePermissions, removeSelection, sftpError } from './sftp-files.mjs';
import { tx } from '../../renderer/static/js/language.js';
import { createHash, randomUUID } from 'node:crypto';
import net from 'node:net';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { open, rm, mkdir, realpath, lstat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform, Readable } from 'node:stream';
import path from 'node:path';
import ssh2 from 'ssh2';
import { SerialPort } from 'serialport';
import iconv from 'iconv-lite';
import { seal, open as unseal } from '../crypto.mjs';
import { atomicWrite, readBounded } from '../store.mjs';
import { quickSshConnection, workspace } from '../workspace.mjs';
import { requireValue, UserError } from '../errors.mjs';
import { logPath } from '../../renderer/static/js/log-path.js';
import { fingerprint, privateKey, shellSpace, trustHost, parsedPrivate } from './data.mjs';
import { ALGORITHMS, integer, shellOptions, text } from './options.mjs';

const MAX_TEXT=2*1024*1024;
const MAX_LOG_BYTES = 20 * 1024 * 1024;
const LOG_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_]|[()*+][0-9A-Za-z])/g;
const HOST_KEY_ALGORITHMS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256'];
const HOST_KEY_FORMAT_ERROR = 'Handshake failed: no matching host key format';
const callback=(target,name,...args)=>new Promise((resolve,reject)=>target[name](...args,(err,...values)=>err?reject(err):resolve(values.length>1?values:values[0])));
const pause=(ms,signal)=>new Promise((resolve,reject)=>{if(signal.aborted){reject(new UserError(423,tx('Oturum kapandı.')));return;}const done=()=>{signal.removeEventListener('abort',abort);resolve();};const timer=setTimeout(done,ms);const abort=()=>{clearTimeout(timer);reject(new UserError(423,tx('Oturum kapandı.')));};signal.addEventListener('abort',abort,{once:true});});
function sshError(error) {
  if(error instanceof UserError)return error;
  if (error?.level === 'handshake' && error.message === HOST_KEY_FORMAT_ERROR) {
    return new UserError(400, tx('SSH sunucusuyla ortak bir sunucu anahtarı algoritması bulunamadı.'));
  }
  const reason=error?.level==='client-authentication'?tx('SSH kimlik doğrulaması reddedildi. Kullanıcı, parola veya anahtarı kontrol edin.'):
    ['ECONNREFUSED','ENOTFOUND','EHOSTUNREACH','ETIMEDOUT','ECONNRESET'].includes(error?.code)?tx('SSH sunucusuna ulaşılamadı veya bağlantı kesildi.'):tx('SSH işlemi tamamlanamadı. Bağlantıyı ve izinleri kontrol edin.');
  return new UserError(400,reason);
}
function remotePath(value) {text(value,4096,true);return path.posix.normalize(value);}
function dims(body) {return {cols:integer(Number(body.cols??80),2,1000),rows:integer(Number(body.rows??24),1,500)};}

export class TerminalSessions {
  constructor(service,{send,dialogs={},serial=SerialPort,client=()=>new ssh2.Client(),logDirectoryFile}={}) {
    this.service=service;this.send=send||(()=>{});this.dialogs=dialogs;this.serial=serial;this.client=client;this.sessions=new Map();this.previews=new Map();this.logging=new Map();
    this.logDirectoryFile=logDirectoryFile;
    this.logQueue=Promise.resolve();
  }
  get connectedCount(){return [...this.sessions.values()].filter(r=>r.status==='connected'||r.status==='connecting').length;}
  guard(r){this.service.tick();requireValue(!r.closed&&this.sessions.get(r.id)===r&&this.service.same(r.token),tx('Kasa kilitli veya oturum kapalı.'),423);}
  event(r,data){if(!r.closed&&this.service.same(r.token))this.send({id:r.id,generation:r.generation,...data});}
  get(body){const r=this.sessions.get(body.id);requireValue(r&&r.generation===body.generation,tx('Oturum bulunamadı.'),404);this.guard(r);return r;}
  async command(action,body={}) {
    requireValue(body&&typeof body==='object'&&!Array.isArray(body),tx('Terminal isteği geçersiz.'));
    const token=this.service.acquire();
    if(action==='serial-list')return this.serial.list();
    if(action==='choose-log-directory'){
      const directory=await this.dialogs.directory?.();
      const guard=()=>requireValue(this.service.same(token),tx('Kasa kilitlendi.'),423);
      guard();
      if(!directory)return null;
      if(this.logDirectoryFile)await atomicWrite(this.logDirectoryFile,JSON.stringify(directory),guard);
      this.logDirectory=directory;
      return {name:path.basename(directory)};
    }
    if(action==='host-preview')return this.preview(token,body);
    if(action==='host-approve')return this.approve(token,body);
    if(action==='read-log') {
      const file=await this.dialogs.open?.(tx('Şifreli terminal kaydını aç'),['rsmlog']);if(!file)return null;
      const bytes=await readBounded(file,40*1024*1024);requireValue(this.service.same(token),tx('Kasa kilitlendi.'),423);
      requireValue(bytes.subarray(0,8).toString()==='RSMLOG01',tx('Terminal kayıt dosyası geçersiz.'));
      let clear;try{clear=unseal(token.key,'terminal-log/v1/'+token.id,bytes.subarray(8));return {content:new TextDecoder().decode(clear)};}catch{throw new UserError(400,tx('Bu kayıt açık kasaya ait değil veya hasarlı.'));}finally{clear?.fill(0);}
    }
    if(action==='open') {
      requireValue(typeof body.id==='string'&&/^shell-\d+$/.test(body.id),tx('Terminal kimliği geçersiz.'));
      integer(body.generation,1,1000000000);requireValue(this.sessions.size<200,tx('Açık oturum sınırına ulaşıldı.'));
      requireValue(body.quick === undefined || body.connection_id === undefined, tx('Terminal hedefi geçersiz.'));
      const conn = body.quick === undefined ? this.service.connection(token, body.connection_id, true)
        : quickSshConnection(this.service.doc.space, token.key, token.id, body.quick);
      requireValue(['ssh','serial'].includes(conn.protocol),tx('Bu bağlantı terminal protokolü değil.'));
      const previous=this.sessions.get(body.id);if(previous){requireValue(body.generation>previous.generation,tx('Eski bağlantı isteği.'),409);this.close(previous);}
      const r={id:body.id,generation:body.generation,token,conn,automatic:body.automatic===true,...dims(body),clients:[],servers:[],sockets:new Set(),status:'connecting',requests:new Map(),controller:new AbortController(),closed:false,outputQueue:[],queuedBytes:0,outputSequence:0,unacked:new Map(),unackedBytes:0};
      this.sessions.set(r.id,r);
      void this.connect(r).catch(err=>{if(!r.closed){this.event(r,{t:'error',msg:sshError(err).message});this.close(r);}});
      return {id:r.id};
    }
    if(action==='save-log'||action==='save-log-buffer')return this.saveLog(body,action==='save-log-buffer');
    if(action==='close'&&body.discardLog===true){
      const key=body.id+':'+body.generation;
      for(const entry of [key,key+':buffer']){
        for(const chunk of this.logging.get(entry)?.chunks??[])chunk.fill(0);
        this.logging.delete(entry);
      }
    }
    const r=this.get(body);
    if(action==='close'){this.close(r);return {ok:true};}
    if(action==='reply') {
      const q=r.requests.get(body.request_id);requireValue(q,tx('Kimlik doğrulama isteği sona erdi.'),409);r.requests.delete(body.request_id);clearTimeout(q.timer);q.resolve(body);return {ok:true};
    }
    if(action==='ack'){
      const count=r.unacked.get(body.sequence);if(count){r.unacked.delete(body.sequence);r.unackedBytes-=count;}if(r.unackedBytes<256*1024)r.stream?.resume();return null;
    }
    if(action==='input') {
      text(body.data,65536);requireValue(r.status==='connected',tx('Terminal bağlı değil.'),409);
      requireValue((r.stream?.writableLength??0)<1024*1024,tx('Terminal girdi kuyruğu dolu.'),429);
      r.stream.write(iconv.encode(body.data,r.conn.options.encoding));return {ok:true};
    }
    if(action==='resize'){Object.assign(r,dims(body));if(r.conn.protocol==='ssh'&&r.stream)r.stream.setWindow(r.rows,r.cols,0,0);return {ok:true};}
    if(action==='signals') {
      requireValue(r.conn.protocol==='serial',tx('Seri port oturumu gerekli.'));const flags={};for(const name of ['dtr','rts','brk'])if(body[name]!==undefined){requireValue(typeof body[name]==='boolean',tx('Sinyal değeri geçersiz.'));flags[name]=body[name];}await callback(r.stream,'set',flags);this.guard(r);return {ok:true};
    }
    if(action==='serial-status'){requireValue(r.conn.protocol==='serial',tx('Seri port oturumu gerekli.'));const flags=await callback(r.stream,'get');this.guard(r);return flags;}
    if(action==='authorize-log'||action==='authorize-log-buffer'){
      requireValue(body.confirm===true,tx('Kayıt için açık onay gerekir.'));
      if(action==='authorize-log')requireValue(r.status==='connected',tx('Terminal bağlı değil.'),409);
      this.authorizeLog(r, action==='authorize-log-buffer');
      return {ok:true};
    }
    if(action==='cancel-transfer'){const task=r.transfers?.get(body.transfer_id);requireValue(task,tx('Aktarım sona erdi.'),404);task.abort();return {ok:true};}
    if (action === 'sftp-sudo') return this.toggleSudo(r, body);
    if (['upload-local', 'download-local', 'sftp'].includes(action)) {
      try {
        if (action === 'upload-local') return await this.uploadLocal(r, body);
        if (action === 'download-local') return await this.downloadLocal(r, body);
        return await this.sftpRequest(r, body);
      } catch (error) { throw sftpError(error, body.operation); }
    }
    throw new UserError(404,tx('Terminal işlemi bulunamadı.'));
  }
  authorizeLog(r, buffer = false) {
    const key = r.id + ':' + r.generation + (buffer ? ':buffer' : '');
    this.logging.set(key, { token: r.token, connectionId: r.conn.id, device: r.conn.name, options: r.conn.options,
      started: new Date(), chunks: [], bytes: 0, buffer });
  }
  async selectedLogDirectory() {
    if (this.logDirectory) return this.logDirectory;
    if (!this.logDirectoryFile) return null;
    try {
      const directory = JSON.parse((await readBounded(this.logDirectoryFile, 64 * 1024)).toString('utf8'));
      requireValue(typeof directory === 'string' && path.isAbsolute(directory), tx('Yerel günlük klasörü geçersiz.'));
      return directory;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }
  saveLog(body, buffer) {
    const key = body.id + ':' + body.generation + (buffer ? ':buffer' : '');
    const authorization = this.logging.get(key);
    requireValue(authorization && this.service.same(authorization.token), tx('Kayıt için açık onay gerekir.'));
    if (buffer) text(body.content, MAX_LOG_BYTES);
    if (authorization.saving) return authorization.saving;
    const save = this.logQueue.then(async () => {
      const { token, connectionId, device, started } = authorization;
      const guard = () => {
        this.service.tick();
        requireValue(this.logging.get(key) === authorization && this.service.same(token), tx('Kayıt izni sona erdi.'), 423);
      };
      guard();
      const saved = this.service.doc.space.connections.find(({ id }) => id === connectionId);
      const options = shellOptions({}, saved?.options ?? authorization.options);
      const zone = this.service.doc.profile.prefs.timezone || 'Europe/Istanbul';
      const exportTemplate = body.selection === true ? '%device_name%-secim' : '%device_name%-tampon';
      const parts = logPath(buffer ? { log_template: exportTemplate, log_encrypted: true } : options, device, started, zone);
      const name = parts.pop();
      let file;
      if (buffer) {
        file = await this.dialogs.save?.(name, ['rsmlog']);
        if (!file) return null;
      } else {
        const selected = options.log_destination === 'directory' ? await this.selectedLogDirectory() : null;
        let folder = await realpath(selected ?? this.service.store.logsDirectory);
        requireValue(parts.length <= 19, tx('Günlük alt klasörü geçersiz.'));
        for (const part of parts) {
          folder = path.join(folder, part);
          await mkdir(folder, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
          const info = await lstat(folder);
          requireValue(info.isDirectory() && !info.isSymbolicLink(), tx('Günlük alt klasörü geçersiz.'));
        }
        const { name: stem, ext } = path.parse(name);
        for (let index = 1; ; index++) {
          file = path.join(folder, index === 1 ? name : stem + '-' + index + ext);
          const exists = await lstat(file).then(() => true, (error) => {
            if (error.code !== 'ENOENT') throw error;
            return false;
          });
          if (!exists) break;
        }
      }
      guard();
      const content = buffer ? body.content : iconv.decode(Buffer.concat(authorization.chunks), authorization.options.encoding)
        .replace(LOG_ESCAPE, '').replace(/\r(?!\n)/g, '');
      const clear = Buffer.from(content);
      try {
        const bytes = buffer || options.log_encrypted
          ? Buffer.concat([Buffer.from('RSMLOG01'), seal(token.key, 'terminal-log/v1/' + token.id, clear)])
          : clear;
        await atomicWrite(file, bytes, guard);
        this.logging.delete(key);
        for (const chunk of authorization.chunks) chunk.fill(0);
      } finally { clear.fill(0); }
      return { ok: true, name: path.basename(file) };
    });
    authorization.saving = save.finally(() => { authorization.saving = null; });
    this.logQueue = save.catch(() => {});
    return authorization.saving;
  }
  async flushLogs() {
    const saves = [];
    for (const [key, authorization] of this.logging) {
      if (authorization.buffer) continue;
      const [id, generation] = key.split(':');
      saves.push(this.saveLog({ id, generation }, false));
    }
    const results = await Promise.allSettled(saves);
    const failure = results.find(({ status }) => status === 'rejected');
    if (failure) throw failure.reason;
  }
  request(r,message) {
    this.guard(r);const request_id=randomUUID();return new Promise((resolve,reject)=>{
      const timer = setTimeout(() => {
        r.requests.delete(request_id);
        if (message.t === 'sftp-confirm-removal') resolve({ confirmed: false });
        else reject(new UserError(408, tx('Kimlik doğrulama onayı zaman aşımına uğradı.')));
      }, 120000);
      timer.unref?.();
      r.requests.set(request_id,{resolve,reject,timer});this.event(r,{...message,request_id});
    });
  }
  async verify(r,conn,key,legacy) {
    this.guard(r);const fp=fingerprint(key),parsed=ssh2.utils.parseKey(key),alg=parsed instanceof Error?'SSH':parsed.type;
    const hosts=shellSpace(this.service.doc.space).known_hosts.filter(h=>h.host===conn.host&&h.port===conn.port);
    if(hosts.some(h=>h.fingerprint===fp))return true;
    const changed=hosts.length>0;
    if(conn.options.host_key_policy==='accept')return true;
    if(conn.options.host_key_policy==='reject'){
      const reason=changed?tx('SSH sunucu anahtarı değişti.'):tx('SSH sunucu anahtarı kayıtlı değil.');
      throw new UserError(403,`${conn.host}:${conn.port} — ${reason}${tx(" Bağlantı reddedildi.")}`);
    }
    const reply=await this.request(r,{t:'hostkey',host:conn.host,port:conn.port,alg,fp,changed,legacy});this.guard(r);
    requireValue(reply.accept===true,tx('SSH sunucu anahtarı kabul edilmedi.'),403);
    if(reply.save===true){const pub=alg+' '+key.toString('base64');await this.service.terminalSave(r.token,draft=>trustHost(draft.space,conn.host,conn.port,pub,true),'ssh.host_key_trusted');}
    this.guard(r);return true;
  }
  async selectProfile(r,conn) {
    if(!conn.options.ask_auth_profile||(r.automatic&&conn.credential_id))return conn;
    const profiles=this.service.doc.space.credentials
      .filter(profile=>!profile.protocol||profile.protocol==='ssh')
      .map(({id,name})=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,'tr'));
    requireValue(profiles.length,tx('Bağlanmak için Kimlik Bilgisi Yöneticisi’nden bir SSH profili oluşturun.'));
    const reply=await this.request(r,{t:'profile',name:conn.name,credential_id:conn.credential_id,profiles});
    this.guard(r);
    requireValue(!reply.cancel,tx('SSH bağlantısı iptal edildi.'));
    requireValue(profiles.some(profile=>profile.id===reply.credential_id),tx('Geçerli bir SSH kimlik profili seçin.'));
    if(reply.credential_id!==conn.credential_id){
      await this.service.terminalSave(r.token,draft=>{
        this.guard(r);
        const profile=draft.space.credentials.find(entry=>entry.id===reply.credential_id);
        requireValue(profile&&(!profile.protocol||profile.protocol==='ssh'),tx('SSH kimlik profili bulunamadı.'),404);
        return workspace(draft.space,r.token.key,r.token.id,'PUT',['sessions',conn.id],{credential_id:profile.id});
      },'ssh.profile_selected');
      this.guard(r);
      this.event(r,{t:'profile-selected'});
    }
    return this.service.connection(r.token,conn.id,true);
  }
  async authentication(r,conn) {
    let {username}=conn.credentials;
    if(!username){
      const reply=await this.request(r,{t:'prompt',title:tx('SSH kullanıcı adı'),prompts:[{text:tx('Kullanıcı adı'),echo:true}]});
      this.guard(r);requireValue(!reply.cancel,tx('Bağlantı iptal edildi.'));
      username=text(reply.answers?.[0]??'',300,true);
      conn.credentials.username=username;
    }
    const method=conn.auth_method||'password';
    let savedPassword=['password','keyboard'].includes(method)?conn.credentials.password:'';
    conn.credentials.password='';
    let passwordToSave;
    const ask=async(title,prompts,instructions,can_save=false)=>{
      can_save &&= Boolean(conn.id);
      const reply=await this.request(r,{t:'prompt',title,instructions,prompts,can_save});
      this.guard(r);requireValue(!reply.cancel,tx('Bağlantı iptal edildi.'));
      requireValue(Array.isArray(reply.answers)&&reply.answers.length===prompts.length,tx('Kimlik doğrulama yanıtı geçersiz.'));
      const answers=reply.answers.map(value=>text(value,1000));
      if(can_save)passwordToSave=reply.save===true&&answers[0]?answers[0]:undefined;
      return answers;
    };
    const takePassword=()=>{
      const value=savedPassword;
      savedPassword='';
      return value;
    };
    const keyboardPrompt=(_name,instructions,_language,prompts,finish)=>{
      this.service.tick();
      if(r.closed||!this.service.same(r.token))return finish([]);
      const passwordPrompt=prompts.length===1&&prompts[0].echo===false&&
        /^(?:password(?: for [^:\r\n]+)?|parola|şifre)\s*:?$/iu.test(prompts[0].prompt.trim());
      if(passwordPrompt&&savedPassword)return finish([takePassword()]);
      void ask(tx('SSH klavye doğrulaması'),prompts.map(p=>({text:p.prompt,echo:p.echo})),instructions,
        passwordPrompt&&['password','keyboard'].includes(method)).then(finish,()=>finish([]));
    };
    const used=new Set();
    const choose=async(methods,partial,done)=>{
      try{
        this.guard(r);
        if(methods==null)return done({type:'none',username});
        if(!partial)passwordToSave=undefined;
        if(method==='publickey'&&conn.key_id&&!used.has('publickey')&&methods.includes('publickey')){
          used.add('publickey');
          const key=privateKey(this.service.doc.space,r.token.key,r.token.id,conn.key_id);
          return done({type:'publickey',username,key:parsedPrivate(key)});
        }
        if(['password','ask'].includes(method)&&!used.has('password')&&methods.includes('password')){
          used.add('password');
          const password=takePassword()||(await ask(tx('SSH parolası'),[{text:username+tx(' — Parola'),echo:false}],null,true))[0];
          this.guard(r);
          return done({type:'password',username,password});
        }
        if(!used.has('keyboard-interactive')&&methods.includes('keyboard-interactive')){
          used.add('keyboard-interactive');
          return done({type:'keyboard-interactive',username,prompt:keyboardPrompt});
        }
        done(false);
      }catch(err){done(false);if(!r.closed)this.event(r,{t:'error',msg:sshError(err).message});}
    };
    return {
      handler:(methods,partial,done)=>{void choose(methods,partial,done);},
      save:async()=>{
        savedPassword='';
        if(!passwordToSave)return;
        const password=passwordToSave;
        passwordToSave=undefined;
        await this.service.terminalSave(r.token,draft=>workspace(draft.space,r.token.key,r.token.id,'PUT',
          [conn.credential_id?'credentials':'connections',conn.credential_id||conn.id],{username,password}),'ssh.password_saved');
      },
    };
  }
  async clientConnect(r, conn, via) {
    this.guard(r);
    const auth = await this.authentication(r, conn);
    try {
      return await this.connectClient(r, conn, via, auth);
    } catch (error) {
      if (error?.level !== 'handshake' || error.message !== HOST_KEY_FORMAT_ERROR) throw error;
      return this.connectClient(r, conn, via, auth, true);
    }
  }
  async connectClient(r, conn, via, auth, legacy = false) {
    this.guard(r);
    const sock = via ? await callback(via, 'forwardOut', '127.0.0.1', 0, conn.host, conn.port) : undefined;
    if (sock) r.sockets.add(sock);
    const client = this.client();
    r.clients.push(client);
    const o = conn.options;
    const algorithms = {
      cipher: o.encryption_algs?.length ? o.encryption_algs : ALGORITHMS.encryption_algs,
      hmac: o.mac_algs?.length ? o.mac_algs : ALGORITHMS.mac_algs,
      kex: o.kex_algs?.length ? o.kex_algs : ALGORITHMS.kex_algs,
      serverHostKey: legacy ? ['ssh-rsa'] : HOST_KEY_ALGORITHMS,
    };
    if (o.compression) algorithms.compress = ['zlib@openssh.com', 'none'];

    try {
      this.guard(r);
      return await new Promise((resolve, reject) => {
        let ready = false;
        let remainingBanner = 16384;
        client.on('banner', (message) => {
          const notice = message.slice(0, remainingBanner);
          remainingBanner -= notice.length;
          const text = notice.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
          if (text.trim()) this.event(r, { t: 'banner', text });
        });
        client.on('error', (error) => {
          if (!ready) reject(error);
          else if (!r.closed) {
            this.event(r, { t: 'error', msg: sshError(error).message });
            this.close(r);
          }
        });
        client.once('close', () => {
          if (!ready) reject(new UserError(400, tx('SSH bağlantısı kurulmadan kapandı.')));
          else if (!r.closed) {
            this.event(r, { t: 'exit', reason: tx('SSH bağlantısı kapandı.') });
            this.close(r);
          }
        });
        client.once('ready', () => {
          void auth.save().catch(() => this.event(r, { t: 'status', msg: tx('Parola kasaya kaydedilemedi.') })).then(() => {
            try {
              this.guard(r);
              client.setNoDelay(o.tcp_nodelay !== false);
              ready = true;
              resolve(client);
            } catch (error) { reject(error); }
          });
        });
        client.connect({
          host: conn.host, port: conn.port, sock, username: conn.credentials.username,
          authHandler: auth.handler, tryKeyboard: true, algorithms,
          readyTimeout: Math.max(o.connect_timeout || 20, 120) * 1000,
          keepaliveInterval: (o.keepalive || 0) * 1000, keepaliveCountMax: o.keepalive_count || 3,
          forceIPv4: o.ip_version === 'ipv4', forceIPv6: o.ip_version === 'ipv6',
          hostVerifier: (key, done) => {
            void this.verify(r, conn, key, legacy).then((ok) => {
              if (!r.closed && this.service.same(r.token)) done(ok);
            }, (error) => {
              reject(error);
              if (!r.closed) done(false);
            }).catch(() => {});
          },
        });
      });
    } catch (error) {
      client.destroy();
      if (sock) {
        r.sockets.delete(sock);
        sock.destroy();
      }
      throw error;
    }
  }
  async connect(r) {
    if(r.conn.protocol==='serial'){
      const o=r.conn.options,stream=new this.serial({path:r.conn.host,baudRate:o.baud_rate,dataBits:o.data_bits,stopBits:o.stop_bits,parity:o.parity,rtscts:o.rtscts,xon:o.xon,xoff:o.xoff,autoOpen:false});r.stream=stream;
      stream.on('error',()=>{if(!r.closed){this.event(r,{t:'error',msg:tx('Seri port açılamadı veya aygıt çıkarıldı. Portu ve erişim izinlerini kontrol edin.')});this.close(r);}});
      await callback(stream,'open');this.guard(r);await callback(stream,'set',{dtr:o.dtr,rts:o.rts});this.guard(r);this.connected(r,{protocol:'serial',host:r.conn.host,username:'',baud_rate:o.baud_rate});
    }else{
      r.conn=await this.selectProfile(r,r.conn);
      this.event(r,{t:'status',msg:`${r.conn.host}:${r.conn.port}${tx(" adresine bağlanılıyor…")}`});
      const chain=[r.conn];let conn=r.conn;while(conn.jump_session_id){requireValue(chain.length<9,tx('En fazla 8 atlama sunucusu desteklenir.'));conn=this.service.connection(r.token,conn.jump_session_id,true);requireValue(conn.protocol==='ssh'&&!chain.some(c=>c.id===conn.id),tx('Atlama sunucusu döngüsü geçersiz.'));chain.unshift(conn);}
      let client;for(let i=0;i<chain.length;i++){
        const hop=i<chain.length-1?await this.selectProfile(r,chain[i]):chain[i];
        client=await this.clientConnect(r,hop,client);this.guard(r);
      }
      r.client=client;r.stream=await callback(client,'shell',{term:r.conn.options.term_type,cols:r.cols,rows:r.rows});this.guard(r);
      r.client.on('tcp connection',(info,accept,reject)=>{const rule=r.remoteForwards?.find(f=>f.bound===info.destPort&&info.destIP==='127.0.0.1');if(!rule||r.closed||!this.service.same(r.token)){reject();return;}const channel=accept();const local=net.connect({host:rule.host,port:rule.port});this.pipe(r,channel,local);});
      await this.forwards(r);this.guard(r);this.connected(r,{protocol:'ssh',host:r.conn.host,port:r.conn.port,username:r.conn.credentials.username||'',server_version:client._remoteVer||''});
      if(r.conn.options.trace)this.event(r,{t:'status',msg:tx('SSH güvenli bağlantısı kuruldu. Tüneller yalnız bu bilgisayarın 127.0.0.1 adresinde dinler.')});
    }
    r.stream.on('data',bytes=>this.output(r,bytes));r.stream.stderr?.on('data',bytes=>this.output(r,bytes));
    r.stream.once('close',()=>{if(!r.closed){this.event(r,{t:'exit',reason:r.conn.protocol==='serial'?tx('Seri port kapandı.'):tx('Uzak kabuk kapandı.')});this.close(r);}});
    r.stream.on('error',()=>{});
    void this.automate(r).catch(err=>{if(!r.closed)this.event(r,{t:'status',msg:err instanceof UserError?err.message:tx('Oturum açma otomasyonu durduruldu.')});});
  }
  connected(r, info) {
    r.status = 'connected';
    const autoLog = r.conn.options.log_enabled === true;
    if (autoLog) this.authorizeLog(r);
    this.event(r, { t: 'connected', tid: r.id, cols: r.cols, rows: r.rows, autoLog, ...info });
    if (r.conn.protocol === 'ssh') this.event(r, { t: 'status', msg: tx('SSH bağlantısı kuruldu.') });
    const event = r.conn.protocol + '.connected';
    if (!r.conn.id) {
      void this.service.store.audit(event).catch(() => {});
      return;
    }
    void this.service.terminalSave(r.token, (draft) => {
      const connection = draft.space.connections.find((item) => item.id === r.conn.id);
      if (connection) connection.last_connected_at = new Date().toISOString();
    }, event).catch(() => {});
  }
  output(r,bytes){
    if(r.closed||!this.service.same(r.token))return;
    const log = this.logging.get(r.id + ':' + r.generation);
    if (log && !log.saving && log.bytes < MAX_LOG_BYTES) {
      const chunk = Buffer.from(bytes.subarray(0, MAX_LOG_BYTES - log.bytes));
      log.chunks.push(chunk);
      log.bytes += chunk.length;
      if (log.bytes === MAX_LOG_BYTES) {
        void this.saveLog(r, false).then(({ name }) => this.event(r, { t: 'log-saved', name }),
          (error) => this.event(r, { t: 'status', msg: error instanceof UserError ? error.message : tx('Günlük kaydedilemedi.') }));
      }
    }
    const data=Buffer.from(bytes),sequence=++r.outputSequence;r.unacked.set(sequence,data.length);r.unackedBytes+=data.length;
    if(r.unackedBytes>512*1024)r.stream.pause();if(r.unackedBytes>4*1024*1024){this.event(r,{t:'error',msg:tx('Terminal çıktı sınırı aşıldı; oturum kapatıldı.')});this.close(r);return;}
    this.event(r,{t:'data',bytes:new Uint8Array(data),sequence});
    const input=r.automationInput;
    if(input){
      input.text=(input.text+input.decoder.write(data)).slice(-65536);
      input.check?.();
    }
  }
  waitForLoginText(r,input,{expect,timeout},initial=false){
    const signal=r.controller.signal;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{
        clearTimeout(timer);
        input.check=null;
        signal.removeEventListener('abort',abort);
      };
      const abort=()=>{cleanup();reject(new UserError(423,tx('Giriş komut dosyası durduruldu.')));};
      const timer=setTimeout(()=>{
        cleanup();
        if(initial)resolve();
        else reject(new UserError(408,tx('Bekle/Gönder kuralı zaman aşımına uğradı.')));
      },timeout*1000);
      signal.addEventListener('abort',abort,{once:true});
      input.check=()=>{
        if(initial){
          if(r.conn.protocol==='serial'){
            if(!input.text)return;
            cleanup();
            resolve();
            return;
          }
          const screen=input.text.replace(LOG_ESCAPE,'').trimEnd();
          const line=screen.slice(Math.max(screen.lastIndexOf('\n'),screen.lastIndexOf('\r'))+1);
          const proceed=/\b(?:press|hit)\s+(?:any key|<?enter>?|<?return>?)\s+(?:to continue|to get started)[.\s:!]*$/i.test(line);
          const prompt=/[#>$%❯➜]$/.test(line) && !/([#>$%])\1{2,}$/.test(line);
          if(!proceed && !prompt)return;
          cleanup();
          resolve(proceed?'continue':'ready');
          return;
        }
        const index=input.text.indexOf(expect);
        if(index<0)return;
        input.text=input.text.slice(index+expect.length);
        cleanup();
        resolve();
      };
      input.check();
    });
  }
  async automate(r){
    const automation=r.conn.automation||{},options=r.conn.options,signal=r.controller.signal;
    const rules=options.login_rules_enabled===false?[]:automation.login_rules||[];
    const script=options.login_script_enabled===false?'':automation.login_script||'';
    const initial=!rules[0]?.expect && (rules.length || (r.conn.protocol==='ssh' && script));
    const input=rules.length||initial?{text:'',decoder:iconv.getDecoder(options.encoding),check:null}:null;
    r.automationInput=input;
    try{
      if(initial){
        // A greeting can precede the prompt. Some consoles consume one key before opening the CLI.
        const state=await this.waitForLoginText(r,input,{timeout:r.conn.protocol==='serial'?1:3},true);
        if(state==='continue'){
          this.guard(r);
          input.text='';
          r.stream.write(iconv.encode('\r',options.encoding));
          const next=await this.waitForLoginText(r,input,{timeout:5},true);
          requireValue(next==='ready',tx('Devam ekranı kapanmadı. Giriş komutu gönderilmedi.'));
        }
      }
      if(rules.length&&!rules[0].expect)await pause(options.login_script_delay_ms,signal);
      for(const rule of rules){
        this.guard(r);
        if(rule.expect)await this.waitForLoginText(r,input,rule);
        this.guard(r);
        const send=rule.send.replace(/\r\n|\n/g,'\r')+(rule.enter?'\r':'');
        r.stream.write(iconv.encode(send,options.encoding));
        await pause(options.login_script_delay_ms,signal);
      }
      r.automationInput=null;
      if(options.login_script_enabled===false)return;
      const parameters=automation.login_script_parameters||'';
      for(const line of script.split(/\r\n|\n|\r/)){
        if(!line||line.startsWith('#!'))continue;
        await pause(options.login_script_delay_ms,signal);
        this.guard(r);
        const command=line.replaceAll('{{parametre}}',()=>parameters);
        r.stream.write(iconv.encode(command+'\r',options.encoding));
      }
    }finally{
      r.automationInput=null;
      r.conn.automation=null;
    }
  }
  pipe(r,a,b){r.sockets.add(a);r.sockets.add(b);a.on('error',()=>b.destroy());b.on('error',()=>a.destroy());a.on('close',()=>{r.sockets.delete(a);b.destroy();});b.on('close',()=>{r.sockets.delete(b);a.destroy();});a.pipe(b).pipe(a);}
  async forwards(r){
    r.remoteForwards=[];for(const rule of r.conn.options.forwards||[]){this.guard(r);
      if(rule.direction==='local'){
        const server=net.createServer(socket=>{if(r.closed||!this.service.same(r.token)){socket.destroy();return;}r.sockets.add(socket);r.client.forwardOut('127.0.0.1',socket.remotePort||0,rule.host,rule.port,(err,channel)=>{if(err||r.closed){socket.destroy();channel?.destroy();return;}this.pipe(r,socket,channel);});});r.servers.push(server);server.on('error',()=>{});server.listen(rule.listen_port,'127.0.0.1');await once(server,'listening');this.guard(r);this.event(r,{t:'status',msg:tx('Yerel tünel: 127.0.0.1:')+server.address().port+' → '+rule.host+':'+rule.port});
      }else{const bound=await callback(r.client,'forwardIn','127.0.0.1',rule.listen_port);r.remoteForwards.push({...rule,bound});this.event(r,{t:'status',msg:tx('Uzak tünel: 127.0.0.1:')+bound+' → '+rule.host+':'+rule.port});}
    }
  }
  async toggleSudo(r, body) {
    requireValue(r.conn.protocol === 'ssh' && r.status === 'connected', tx('SFTP için bağlı SSH oturumu gerekir.'));
    if (body.enabled === false) {
      this.guardSftp(r, body.sudoId);
      requireValue(body.sudoId, tx('Sudo oturumu kapalı.'));
      r.sudo.controller.abort();
      return { enabled: false };
    }
    requireValue(body.enabled === true && body.confirmed === true, tx('Sudo modu için açık onay gerekir.'));
    requireValue(!r.sudo, tx('Bu SSH bağlantısında başka bir SFTP sudo oturumu açık.'), 409);
    const entry = r.sudo = { id: randomUUID(), controller: new AbortController() };
    const signal = AbortSignal.any([r.controller.signal, entry.controller.signal]);
    const release = () => {
      if (r.sudo !== entry) return;
      delete r.sudo;
      if (entry.channel) {
        this.event(r, { t: 'sftp-sudo-closed', sudoId: entry.id });
        void this.service.store.audit('sftp.sudo_closed').catch(() => {});
      }
    };
    try {
      const pending = sudoSftp(r.client, body.password, signal);
      delete body.password;
      const channel = await pending;
      this.guard(r);
      requireValue(channel.readable, tx('Sudo oturumu kapalı.'), 409);
      entry.channel = channel;
      channel.once('close', release);
      void this.service.store.audit('sftp.sudo_opened').catch(() => {});
      return { enabled: true, sudoId: entry.id };
    } catch (error) {
      entry.controller.abort();
      release();
      throw error;
    }
  }
  guardSftp(r, sudoId) {
    this.guard(r);
    if (sudoId !== undefined) {
      requireValue(typeof sudoId === 'string' && r.sudo?.id === sudoId && r.sudo.channel?.readable,
        tx('Sudo oturumu kapalı.'), 409);
    }
  }
  async sftp(r, sudoId) {
    requireValue(r.conn.protocol === 'ssh' && r.status === 'connected', tx('SFTP için bağlı SSH oturumu gerekir.'));
    this.guardSftp(r, sudoId);
    if (sudoId !== undefined) return r.sudo.channel;
    if (!r.sftpPromise) {
      r.sftpPromise = callback(r.client, 'sftp').then(s => {
        s.on('error', () => {});
        s.once('close', () => { r.sftpPromise = null; });
        return s;
      }).catch(() => {
        r.sftpPromise = null;
        throw new UserError(400, tx('SFTP kanalı açılamadı. Sunucuda SFTP desteğini kontrol edin.'));
      });
    }
    const s = await r.sftpPromise;
    this.guard(r);
    return s;
  }
  async readText(r,s,file){
    const meta=await callback(s,'stat',file);this.guard(r);requireValue(meta.isFile()&&meta.size<=MAX_TEXT,tx('En fazla 2 MiB metin dosyası açılabilir.'));
    const chunks=[];let size=0;const reader=s.createReadStream(file);reader.on('error',()=>{});const closed=new Promise(resolve=>reader.once('close',resolve));
    try{for await(const part of reader){this.guard(r);size+=part.length;requireValue(size<=MAX_TEXT,tx('Dosya boyutu sınırı aşıldı.'));chunks.push(part);}}finally{if(!reader.destroyed)reader.destroy();await closed;}this.guard(r);const bytes=Buffer.concat(chunks);
    try{requireValue(!bytes.includes(0),tx('İkili dosya metin düzenleyicide açılamaz.'));const bom=bytes[0]===239&&bytes[1]===187&&bytes[2]===191;let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new UserError(400,tx('Dosya UTF-8 metin değil.'));}return {content,bom,revision:createHash('sha256').update(bytes).digest('hex')};}finally{bytes.fill(0);}
  }
  async sftpRequest(r,body){
    const s=await this.sftp(r,body.sudoId),file=remotePath(body.path||'.');
    const guard = () => this.guardSftp(r, body.sudoId);
    guard();
    const chmod = body.operation === 'op' && body.body?.op === 'chmod';
    if (body.operation === 'remove' || chmod) {
      const controller = new AbortController(), transfer_id = randomUUID();
      const check = () => {
        guard();
        requireValue(!controller.signal.aborted, chmod ? tx('İzin değişikliği durduruldu.') : tx('Silme durduruldu.'), 409);
      };
      let last = 0;
      r.transfers ??= new Map();
      r.transfers.set(transfer_id, controller);
      try {
        const options = {
          call: async (method, ...args) => {
            check();
            const value = await callback(s, method, ...args);
            guard();
            return value;
          },
          progress: count => {
            if (Date.now() - last < 200) return;
            last = Date.now();
            this.event(r, chmod ? { t: 'sftp-chmod', transfer_id, changed: count }
              : { t: 'sftp-removal', transfer_id, removed: count });
          },
        };
        if (chmod) {
          const { path, mode, scope } = body.body;
          const result = await changePermissions({ ...options, source: remotePath(path), mode, scope });
          void this.service.store.audit('sftp.permissions_changed').catch(() => {});
          return result;
        }
        const result = await removeSelection({
          ...options, directory: body.path, items: body.items, elevated: !!body.sudoId,
          guard: check,
          confirm: this.dialogs.confirmRemoval ?? (async (warning, paths, count) => {
            const reply = await this.request(r, {
              t: 'sftp-confirm-removal', promptId: body.promptId, warning, paths, count,
            });
            return reply.confirmed === true;
          }),
        });
        if (result.removed) void this.service.store.audit('sftp.removed').catch(() => {});
        return result;
      } catch (error) {
        guard();
        const action = chmod ? 'sftp.permissions' : 'sftp.removal';
        void this.service.store.audit(action + (controller.signal.aborted ? '_stopped' : '_failed')).catch(() => {});
        throw error;
      } finally { r.transfers.delete(transfer_id); }
    }
    if(body.operation==='list'){const canonical=await callback(s,'realpath',file);const rows=await callback(s,'readdir',canonical);guard();return {path:canonical,entries:rows.filter(e=>!['.','..'].includes(e.filename)).map(e=>({name:e.filename,dir:e.attrs.isDirectory(),link:e.attrs.isSymbolicLink(),size:e.attrs.size,mtime:new Date(e.attrs.mtime*1000).toISOString(),perm:(e.attrs.mode&0o7777).toString(8),uid:e.attrs.uid,gid:e.attrs.gid})).sort((a,b)=>Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name,'tr'))};}
    if(body.operation==='text'&&body.method==='GET')return await this.readText(r,s,file);
    if(body.operation==='text'&&body.method==='PUT'){
      const b=body.body||{};text(b.content,MAX_TEXT);requireValue(['lf','crlf','cr'].includes(b.newline),tx('Satır sonu biçimi geçersiz.'));requireValue(b.revision===null||(typeof b.revision==='string'&&/^[a-f0-9]{64}$/.test(b.revision)),tx('Dosya sürümü geçersiz.'));
      if(b.revision!==null){const current=await this.readText(r,s,file);requireValue(current.revision===b.revision,tx('Dosya uzakta değişti. Yeniden açın; değişiklikleriniz korunuyor.'),409);}
      const nl=b.newline==='crlf'?'\r\n':b.newline==='cr'?'\r':'\n';const output=Buffer.from((b.bom?'\uFEFF':'')+b.content.replace(/\r\n?|\n/g,nl),'utf8');requireValue(output.length<=MAX_TEXT,tx('Dosya en fazla 2 MiB olabilir.'));
      const handle=await callback(s,'open',file,b.revision===null?'wx':'r+');try{guard();let offset=0;while(offset<output.length){guard();const length=Math.min(32768,output.length-offset);await callback(s,'write',handle,output,offset,length,offset);offset+=length;}await callback(s,'fsetstat',handle,{size:output.length});guard();return {revision:createHash('sha256').update(output).digest('hex')};}finally{output.fill(0);await callback(s,'close',handle).catch(()=>{});}
    }
    if(body.operation==='bookmarks'){
      const endpoint=JSON.stringify([r.conn.host,r.conn.port,r.conn.credentials.username||'']);
      if(body.method==='PUT'){
        const b=body.body||{};const target=remotePath(b.path);requireValue(typeof b.starred==='boolean'&&(!b.kind||['file','directory'].includes(b.kind)),tx('Yer imi geçersiz.'));
        await this.service.terminalSave(r.token,draft=>{const a=shellSpace(draft.space).bookmarks;const index=a.findIndex(x=>x.endpoint===endpoint&&x.path===target);if(b.starred&&index<0){requireValue(a.length<5000,tx('Yer imi sınırı aşıldı.'));a.push({id:randomUUID(),endpoint,path:target,kind:b.kind||'directory'});}else if(!b.starred&&index>=0)a.splice(index,1);},'ssh.bookmark_updated');
      }
      guard();return {server:[r.conn.host,r.conn.port,r.conn.credentials.username||''],bookmarks:shellSpace(this.service.doc.space).bookmarks.filter(x=>x.endpoint===endpoint).map(({path,kind})=>({path,kind}))};
    }
    if(body.operation==='op'){
      const b=body.body||{},source=remotePath(b.path);if(b.op==='mkdir')await callback(s,'mkdir',source);
      else if(b.op==='touch'){const h=await callback(s,'open',source,'wx');await callback(s,'close',h);}
      else if(b.op==='rename'){const target=remotePath(b.target);let exists=false;try{await callback(s,'lstat',target);exists=true;}catch(err){if(err.code!==2)throw err;}requireValue(!exists,tx('Hedef zaten var; farklı bir ad seçin.'),409);await callback(s,'rename',source,target);}
      else throw new UserError(400,tx('Dosya işlemi geçersiz.'));guard();return {ok:true};
    }
    if(body.operation==='upload-bytes'){
      const bytes=body.bytes;requireValue(bytes instanceof Uint8Array&&bytes.length<=MAX_TEXT,tx('Sürükle-bırak dosyası en fazla 2 MiB olabilir. Büyük dosyalar için Yükle düğmesini kullanın.'));
      let exists=false;try{await callback(s,'lstat',file);exists=true;}catch(err){if(err.code!==2)throw err;}
      if(exists){requireValue(await this.dialogs.confirm?.(tx('Uzak dosyanın üzerine yazılsın mı?')), tx('Yükleme iptal edildi.'));guard();}
      const stream=s.createWriteStream(file,{flags:exists?'w':'wx'});await this.streamTransfer(r,Readable.from([Buffer.from(bytes)]),stream,{name:path.posix.basename(file),total:bytes.length,direction:'upload'});guard();return {ok:true};
    }
    throw new UserError(404,tx('SFTP işlemi bulunamadı.'));
  }
  async withTransfer(r, work) {
    this.guard(r);
    const transfer_id = randomUUID(), controller = new AbortController();
    const signal = AbortSignal.any([r.controller.signal, controller.signal]);
    r.transfers ??= new Map();
    r.transfers.set(transfer_id, controller);
    let info, loaded = 0, last = 0;
    const publish = (done = false, cancelled = false) => {
      if (info) this.event(r, { t: 'transfer', transfer_id, ...info, loaded, done, cancelled });
    };
    const start = next => { info = next; loaded = 0; publish(); };
    const check = () => {
      this.guard(r);
      requireValue(!signal.aborted, tx('Dosya aktarımı durduruldu.'), 409);
    };
    const stream = async (input, output, next) => {
      start(next);
      const meter = new Transform({ transform: (chunk, _encoding, done) => {
        try {
          check();
          loaded += chunk.length;
          if (Date.now() - last > 100) { last = Date.now(); publish(); }
          done(null, chunk);
        } catch (error) { done(error); }
      } });
      await pipeline(input, meter, output, { signal });
      check();
    };
    try {
      const result = await work({ check, start, stream });
      publish(true);
      return result;
    } catch (error) {
      publish(true, true);
      if (error.name === 'AbortError') throw new UserError(409, tx('Dosya aktarımı durduruldu.'));
      throw error;
    } finally { r.transfers.delete(transfer_id); }
  }
  streamTransfer(r, input, output, info) {
    return this.withTransfer(r, ({ stream }) => stream(input, output, info));
  }
  async uploadDropped(body, paths) {
    this.service.acquire();
    const r = this.get(body);
    requireValue(Array.isArray(paths) && paths.length && paths.every(file =>
      typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0')),
      tx('Bırakılan öğeler okunamadı. Yükle menüsünden seçim yapın.'));
    try { return await this.uploadLocal(r, body, paths); }
    catch (error) { throw sftpError(error, 'upload'); }
  }
  async uploadLocal(r, body, dropped) {
    const directory = remotePath(body.path || '.');
    this.guardSftp(r, body.sudoId);
    const sources = dropped ?? await (body.folders === true ? this.dialogs.openFolders?.() : this.dialogs.openMany?.());
    if (!sources?.length) return null;
    const s = await this.sftp(r, body.sudoId);
    return this.withTransfer(r, async ({ check, start, stream }) => {
      const guard = () => { check(); this.guardSftp(r, body.sudoId); };
      const result = await uploadSelection({
        sources, directory, guard, confirm: this.dialogs.confirm,
        call: async (method, ...args) => {
          guard();
          const value = await callback(s, method, ...args);
          guard();
          return value;
        },
        progress: name => start({ name, direction: 'upload', total: 0 }),
        send: (local, remote, name, total, exists) => {
          guard();
          return stream(createReadStream(local), s.createWriteStream(remote, { flags: exists ? 'w' : 'wx' }),
            { name, total, direction: 'upload' });
        },
      });
      void this.service.store.audit('sftp.uploaded').catch(() => {});
      return result;
    });
  }
  async downloadLocal(r,body){
    const remote=remotePath(body.path),file=await this.dialogs.save?.(path.posix.basename(remote),[]);if(!file)return null;const s=await this.sftp(r,body.sudoId);this.guard(r);
    const temporary=file+'.'+randomUUID()+'.part';let handle;try{handle=await open(temporary,'wx',0o600);const stream=handle.createWriteStream();const meta=await callback(s,'stat',remote);await this.streamTransfer(r,s.createReadStream(remote),stream,{name:path.posix.basename(remote),total:meta.size,direction:'download'});this.guard(r);const {rename}=await import('node:fs/promises');await rename(temporary,file);return {ok:true};}finally{await handle?.close().catch(()=>{});await rm(temporary,{force:true});}
  }
  async preview(token,body){
    requireValue(Array.isArray(body.ids)||typeof body.host==='string',tx('Sunucu seçimi geçersiz.'));const targets=body.ids?.length?body.ids.map(id=>this.service.connection(token,id)): [{host:body.host,port:Number(body.port||22)}];requireValue(targets.length<=100,tx('En fazla 100 sunucu kontrol edilebilir.'));
    const keys=[];for(const conn of targets){requireValue(this.service.same(token),tx('Kasa kilitlendi.'),423);if(conn.jump_session_id){keys.push({host:conn.host,port:conn.port,name:conn.name,error:tx('Atlama sunucusu üzerinden ilk onayı terminalden verin.')});continue;}
      const result=await new Promise(resolve=>{const c=this.client(),finish=row=>{clearTimeout(timer);setImmediate(()=>c.destroy());resolve(row);};const timer=setTimeout(()=>finish({host:conn.host,port:conn.port,name:conn.name,error:tx('Anahtar alınamadı.')}),10000);c.on('error',()=>finish({host:conn.host,port:conn.port,name:conn.name,error:tx('Anahtar alınamadı.')}));
        c.connect({host:conn.host,port:conn.port,username:'key-preview',readyTimeout:10000,authHandler:()=>false,hostVerifier:key=>{const parsed=ssh2.utils.parseKey(key),fp=fingerprint(key),pub=parsed.type+' '+key.toString('base64');const known=shellSpace(this.service.doc.space).known_hosts.filter(h=>h.host===conn.host&&h.port===conn.port);const row={host:conn.host,port:conn.port,name:conn.name||conn.host,key_type:parsed.type,public_key:pub,fingerprint:fp,trusted:known.some(h=>h.fingerprint===fp),changed:known.some(h=>h.key_type===parsed.type&&h.fingerprint!==fp)};this.previews.set(JSON.stringify([token.epoch,conn.host,conn.port,pub]),Date.now());finish(row);return false;}});
      });keys.push(result);
    }requireValue(this.service.same(token),tx('Kasa kilitlendi.'),423);return {keys};
  }
  async approve(token,body){requireValue(body.confirmed===true&&Array.isArray(body.keys)&&body.keys.length<=100,tx('Anahtar onayı gerekli.'));return this.service.terminalSave(token,draft=>{for(const k of body.keys){const stamp=this.previews.get(JSON.stringify([token.epoch,k.host,k.port,k.public_key]));requireValue(stamp&&Date.now()-stamp<300000,tx('Önce SSH anahtarlarını yeniden getirin.'));requireValue(fingerprint(ssh2.utils.parseKey(k.public_key).getPublicSSH())===k.fingerprint,tx('SSH parmak izi değişti.'));trustHost(draft.space,k.host,k.port,k.public_key,true);}return {count:body.keys.length};},'ssh.host_keys_trusted');}
  close(r){
    if(r.closed)return;r.closed=true;r.status='disconnected';r.controller.abort();for(const q of r.requests.values()){clearTimeout(q.timer);q.reject(new UserError(423,tx('Oturum kapandı.')));}r.requests.clear();for(const s of r.servers)s.close();for(const s of r.sockets)s.destroy();r.stream?.destroy();for(const c of r.clients)c.destroy();r.conn.credentials={};r.conn.automation=null;
    this.sessions.delete(r.id);void this.service.store.audit(r.conn.protocol+'.disconnected');
  }
  lock(){for(const r of this.sessions.values())this.close(r);this.previews.clear();for(const log of this.logging.values())for(const chunk of log.chunks)chunk.fill(0);this.logging.clear();}
  async finish(){this.lock();}
}
