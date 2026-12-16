import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { posix } from 'node:path';
import ssh2 from 'ssh2';
import { parsedPrivate } from '../src/shell/data.mjs';

export function fixtureKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return parsedPrivate(privateKey.export({ type: 'pkcs8', format: 'pem' }));
}

export async function sshFixture(t,{key=fixtureKey(),publicKey=null,keyboard=false,hostKeyAlgorithms,banner,shellReadyDelay=0,shellGreeting="",waitForKey=false,exec}={}) {
  const sockets=new Set(),inputs=[],auth=[],sizes=[],files=new Map([['/note.txt',{data:Buffer.from('\uFEFFbir\r\niki\r\n'),mode:0o100640,uid:1000,gid:1000,mtime:1700000000}]]);
  const attrs=row=>({mode:row.mode,size:row.data?.length||0,uid:row.uid||1000,gid:row.gid||1000,atime:1700000000,mtime:row.mtime||1700000000});
  const server=new ssh2.Server({hostKeys:[{key}],algorithms:{serverHostKey:hostKeyAlgorithms},banner},client=>{
    sockets.add(client);client.on('error',()=>{});client.on('close',()=>sockets.delete(client));
    client.on('authentication',ctx=>{
      auth.push(ctx.method);
      if(keyboard==='password'){
        if(ctx.username==='tester'&&ctx.method==='keyboard-interactive'){
          ctx.prompt([{prompt:'Password: ',echo:false}],answers=>answers[0]==='fixture-only-password'?ctx.accept():ctx.reject(['keyboard-interactive']));
        }else ctx.reject(['keyboard-interactive']);
        return;
      }
      if(ctx.username!=='tester'){ctx.reject(['password','publickey','keyboard-interactive']);return;}
      if(keyboard&&ctx.method==='keyboard-interactive'){ctx.prompt([{prompt:'One-time test code',echo:false}],answers=>answers[0]==='111111'?ctx.accept():ctx.reject());return;}
      if(ctx.method==='password'&&ctx.password==='fixture-only-password'){ctx.accept();return;}
      if(ctx.method==='publickey'&&publicKey&&ctx.key.data.equals(publicKey.getPublicSSH())){
        if(!ctx.signature||publicKey.verify(ctx.blob,ctx.signature,ctx.hashAlgo))ctx.accept();else ctx.reject();return;
      }
      ctx.reject(['password','publickey','keyboard-interactive']);
    });
    client.on('ready',()=>{
      client.on('tcpip', (accept,reject,info)=>{const channel=accept(),socket=net.connect({host:info.destIP,port:info.destPort});sockets.add(socket);socket.on('error',()=>channel.destroy());channel.on('error',()=>socket.destroy());socket.on('close',()=>sockets.delete(socket));channel.pipe(socket).pipe(channel);});
      client.on('request',(accept,reject,name,info)=>{
        if(name!=='tcpip-forward')return reject?.();
        const listener=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));client.forwardOut('127.0.0.1',listener.address().port,'127.0.0.1',socket.remotePort||0,(err,channel)=>{if(err){socket.destroy();return;}channel.on('error',()=>socket.destroy());socket.pipe(channel).pipe(socket);});});
        listener.listen(info.bindPort,'127.0.0.1',()=>{accept(listener.address().port);});client.once('close',()=>listener.close());
      });
      client.on('session',accept=>{
        const session=accept();session.on('pty',(accept,reject,info)=>{sizes.push([info.cols,info.rows]);accept();});session.on('window-change',(accept,reject,info)=>{sizes.push([info.cols,info.rows]);accept?.();});
        if (exec) session.on('exec', (accept, reject, info) => exec(accept(), info.command));
        session.on('shell', accept => {
          const stream = accept();
          let ready = !shellReadyDelay && !waitForKey;
          if (shellGreeting) stream.write(shellGreeting);
          if (waitForKey) stream.write('\x1b[1mPress any key to continue . . .\x1b[0m');
          if (ready) stream.write('READY>');
          else if (!waitForKey) {
            const timer = setTimeout(() => { ready = true; stream.write('READY>'); }, shellReadyDelay);
            stream.once('close', () => clearTimeout(timer));
          }
          stream.on('data', bytes => {
            const accepted = ready ? bytes : bytes.subarray(1);
            if (!ready && waitForKey) {
              ready = true;
              stream.write('\r\nconsole# ');
              if (!accepted.length) return;
            }
            inputs.push(Buffer.from(accepted));
            stream.write(Buffer.concat([Buffer.from('echo:'), accepted]));
          });
        });
        session.on('sftp',accept=>{
          const s=accept(),handles=new Map();if(process.env.RSM_FIXTURE_TRACE==='1')for(const kind of ['OPENDIR','READDIR','CLOSE','STAT','FSTAT','OPEN','READ','WRITE','FSETSTAT'])s.on(kind,(id)=>console.log('SFTP_PACKET',kind,id));let n=0;const code=ssh2.utils.sftp.STATUS_CODE,flags=ssh2.utils.sftp.OPEN_MODE;
          const ok=id=>s.status(id,code.OK),error=(id,err=code.FAILURE)=>s.status(id,err),handle=(id,row)=>{const b=Buffer.alloc(4);b.writeUInt32BE(++n);handles.set(n,row);s.handle(id,b);};
          const find=(h)=>h?.length===4?handles.get(h.readUInt32BE()):null;
          s.on('REALPATH',(id,p)=>s.name(id,[{filename:p==='.'?'/':p,longname:'',attrs:{}}]));
          const stat=(id,p)=>p==='/'?s.attrs(id,{mode:0o40755,size:0,uid:1000,gid:1000,atime:1700000000,mtime:1700000000}):files.has(p)?s.attrs(id,attrs(files.get(p))):error(id,code.NO_SUCH_FILE);
          s.on('STAT',stat);s.on('LSTAT',stat);
          s.on('OPEN',(id,p,f)=>{
            if((f&flags.EXCL)&&files.has(p))return error(id,code.FAILURE);
            if(!files.has(p)){if(!(f&flags.CREAT))return error(id,code.NO_SUCH_FILE);files.set(p,{data:Buffer.alloc(0),mode:0o100600});}
            if(f&flags.TRUNC)files.get(p).data=Buffer.alloc(0);handle(id,{path:p});
          });
          s.on('READ',(id,h,offset,length)=>{const row=find(h);if(!row)return error(id);const data=files.get(row.path).data;if(offset>=data.length)s.status(id,code.EOF);else s.data(id,data.subarray(offset,offset+length));});
          s.on('WRITE',(id,h,offset,bytes)=>{const row=find(h);if(!row)return error(id);const file=files.get(row.path);const next=Buffer.alloc(Math.max(file.data.length,offset+bytes.length));file.data.copy(next);bytes.copy(next,offset);file.data=next;ok(id);});
          s.on('CLOSE',(id,h)=>{if(!find(h))return error(id);handles.delete(h.readUInt32BE());ok(id);});
          s.on('FSTAT',(id,h)=>{const row=find(h);if(!row)return error(id);s.attrs(id,attrs(files.get(row.path)));});
          s.on('FSETSTAT',(id,h,a)=>{const row=find(h);if(!row)return error(id);const file=files.get(row.path);if(a.size!==undefined){const next=Buffer.alloc(a.size);file.data.copy(next);file.data=next;}ok(id);});
          s.on('SETSTAT',(id,p,a)=>{const row=files.get(p);if(!row)return error(id,code.NO_SUCH_FILE);if(a.mode!==undefined)row.mode=(row.mode&0o170000)|(a.mode&0o7777);ok(id);});
          s.on('OPENDIR',(id,p)=>handle(id,{directory:p,read:false}));
          s.on('READDIR',(id,h)=>{const row=find(h);if(!row)return error(id);if(row.read)return s.status(id,code.EOF);row.read=true;s.name(id,[...files].filter(([name])=>posix.dirname(name)===row.directory).map(([name,f])=>({filename:posix.basename(name),longname:name,attrs:attrs(f)})));});
          s.on('RENAME',(id,a,b)=>{if(!files.has(a))return error(id,code.NO_SUCH_FILE);files.set(b,files.get(a));files.delete(a);ok(id);});
          s.on('REMOVE',(id,p)=>{files.delete(p);ok(id);});s.on('RMDIR',(id,p)=>{files.delete(p);ok(id);});
          s.on('MKDIR',(id,p)=>{files.set(p,{data:Buffer.alloc(0),mode:0o40755});ok(id);});
        });
      });
    });
  });
  server.on('error',()=>{});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{for(const socket of sockets){socket.destroy?.();socket.end?.();}await new Promise(resolve=>server.close(resolve));});
  return {port:server.address().port,inputs,auth,sizes,files,server,key,publicKey:ssh2.utils.parseKey(key),sockets};
}
export async function until(check,ms=10000){const end=Date.now()+ms;while(Date.now()<end){const result=check();if(result)return result;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('Beklenen test olayı oluşmadı.');}
export function hash(bytes){return createHash('sha256').update(bytes).digest('hex');}
