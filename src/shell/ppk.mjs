import { tx } from '../../renderer/static/js/language.js';
// PuTTY PPK v2/v3 decoding follows the public format specification.
// Private bytes stay in a worker and in the encrypted local vault.
import { createHash, createHmac, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { argon2d, argon2i, argon2id } from 'hash-wasm';
import { requireValue } from '../errors.mjs';
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
const string=b=>{b=Buffer.isBuffer(b)?b:Buffer.from(b);return Buffer.concat([u32(b.length),b]);};
function reader(blob){let offset=0;return ()=>{requireValue(offset+4<=blob.length,tx('PPK yapısı geçersiz.'));const length=blob.readUInt32BE(offset);offset+=4;requireValue(length<=blob.length-offset,tx('PPK yapısı geçersiz.'));const data=blob.subarray(offset,offset+length);offset+=length;return data;};}
export async function decodePpk(source,passphrase='') {
  requireValue(typeof source==='string'&&source.length<=256000&&typeof passphrase==='string'&&passphrase.length<=1000,tx('PPK anahtarı geçersiz.'));
  const lines=source.replace(/\r\n?/g,'\n').trim().split('\n');let at=0;
  const header=(name)=>{const line=lines[at++];requireValue(line?.startsWith(name+': '),tx('PPK başlığı geçersiz.'));return line.slice(name.length+2);};
  const first=lines[at++].match(/^PuTTY-User-Key-File-([23]): (ssh-rsa|ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521))$/);requireValue(first,tx('PPK v2/v3 ve RSA, ECDSA veya ED25519 anahtarı seçin.'));
  const version=Number(first[1]),type=first[2],encryption=header('Encryption'),comment=header('Comment');requireValue(['none','aes256-cbc'].includes(encryption),tx('PPK şifrelemesi desteklenmiyor.'));
  const blob=(name)=>{const count=Number(header(name+'-Lines'));requireValue(Number.isInteger(count)&&count>0&&count<=4000&&at+count<=lines.length,tx('PPK satır sayısı geçersiz.'));const data=lines.slice(at,at+count).join('');at+=count;requireValue(/^[A-Za-z0-9+/]+={0,2}$/.test(data),tx('PPK kodlaması geçersiz.'));return Buffer.from(data,'base64');};
  const pub=blob('Public');let material=Buffer.alloc(0),macKey=Buffer.alloc(0),clear;
  try{
    if(version===3&&encryption!=='none'){
      const kdf=header('Key-Derivation'),memory=Number(header('Argon2-Memory')),passes=Number(header('Argon2-Passes')),parallelism=Number(header('Argon2-Parallelism')),saltHex=header('Argon2-Salt');
      requireValue(['Argon2d','Argon2i','Argon2id'].includes(kdf)&&Number.isInteger(memory)&&memory>=8&&memory<=262144&&Number.isInteger(passes)&&passes>=1&&passes<=100&&Number.isInteger(parallelism)&&parallelism>=1&&parallelism<=16&&memory*passes<=4194304&&/^(?:[0-9a-f]{2}){8,64}$/i.test(saltHex),tx('PPK Argon2 ayarları desteklenen sınırları aşıyor.'));
      material=Buffer.from(await ({Argon2d:argon2d,Argon2i:argon2i,Argon2id:argon2id}[kdf])({password:passphrase,salt:Buffer.from(saltHex,'hex'),parallelism,iterations:passes,memorySize:memory,hashLength:80,outputType:'binary'}));macKey=material.subarray(48);
    }else if(version===2){macKey=createHash('sha1').update('putty-private-key-file-mac-key').update(encryption==='none'?'':passphrase).digest();}
    const encrypted=blob('Private'),expected=header('Private-MAC');requireValue(at===lines.length&&new RegExp('^[a-f0-9]{'+(version===3?64:40)+'}$','i').test(expected),tx('PPK doğrulama kodu geçersiz.'));
    if(encryption==='none')clear=Buffer.from(encrypted);
    else{
      if(version===2)material=Buffer.concat([createHash('sha1').update(u32(0)).update(passphrase).digest(),createHash('sha1').update(u32(1)).update(passphrase).digest()]);
      requireValue(encrypted.length%16===0,tx('PPK şifreli veri boyutu geçersiz.'));const decipher=createDecipheriv('aes-256-cbc',material.subarray(0,32),version===3?material.subarray(32,48):Buffer.alloc(16));decipher.setAutoPadding(false);clear=Buffer.concat([decipher.update(encrypted),decipher.final()]);
    }
    const computed=createHmac(version===3?'sha256':'sha1',macKey).update(Buffer.concat([string(type),string(encryption),string(comment),string(pub),string(clear)])).digest();requireValue(timingSafeEqual(computed,Buffer.from(expected,'hex')),tx('PPK passphrase hatalı veya dosya hasarlı.'));
    const p=reader(pub),r=reader(clear);requireValue(p().toString()===type,tx('PPK ortak anahtarı eşleşmiyor.'));let body;
    if(type==='ssh-rsa'){const e=p(),n=p(),d=r(),primeP=r(),primeQ=r(),iqmp=r();body=Buffer.concat([string(type),string(n),string(e),string(d),string(iqmp),string(primeP),string(primeQ)]);}
    else if(type.startsWith('ecdsa-'))body=Buffer.concat([string(type),string(p()),string(p()),string(r())]);
    else{const publicPoint=p(),exponent=r();requireValue(publicPoint.length===32&&exponent.length<=33,tx('ED25519 anahtarı geçersiz.'));let seed=exponent;while(seed.length>32&&seed[0]===0)seed=seed.subarray(1);const padded=Buffer.alloc(32);seed.copy(padded,32-seed.length);body=Buffer.concat([string(type),string(publicPoint),string(Buffer.concat([padded,publicPoint]))]);padded.fill(0);}
    const check=randomBytes(4);let privateBlob=Buffer.concat([check,check,body,string(comment)]);const padding=8-privateBlob.length%8;privateBlob=Buffer.concat([privateBlob,Buffer.from(Array.from({length:padding},(_,i)=>i+1))]);
    const packed=Buffer.concat([Buffer.from('openssh-key-v1\0'),string('none'),string('none'),string(''),u32(1),string(pub),string(privateBlob)]);
    const out='-----BEGIN OPENSSH PRIVATE KEY-----\n'+packed.toString('base64').match(/.{1,70}/g).join('\n')+'\n-----END OPENSSH PRIVATE KEY-----';body.fill(0);privateBlob.fill(0);packed.fill(0);return out;
  }finally{clear?.fill(0);material.fill(0);macKey.fill(0);}
}
