import { tx } from '../../renderer/static/js/language.js';
import { randomUUID } from 'node:crypto';
import { requireValue } from '../errors.mjs';
import { emptyShell, protect, reveal, shellSpace } from './data.mjs';

export function selectShell(source,picked,settings,passwords) {
  const original=source.doc.space.shell;if(!original)return;
  const selected=picked.doc.space,keys=new Set([...selected.connections,...selected.credentials].map(c=>c.key_id).filter(Boolean));
  const credentials=new Set(selected.credentials.map(c=>c.id)),connections=new Set(selected.connections.map(c=>c.id));
  for(const c of selected.connections)if(c.protocol&&c.protocol!=='rdp'){
    c.options=structuredClone(c.options);c.options.auth_profile_id=credentials.has(c.credential_id)?c.credential_id||'':'';
    if(c.jump_session_id&&!connections.has(c.jump_session_id))c.jump_session_id=null;
  }
  selected.shell=emptyShell();selected.shell.keys=original.keys.filter(k=>settings||keys.has(k.id)).map(k=>({...structuredClone(k),secrets:passwords?{...k.secrets}:{}}));
  if(settings)for(const name of ['known_hosts','quick_folders','quick_sets','commands','highlights','bookmarks','imports'])selected.shell[name]=structuredClone(original[name]);
}
export function rekeyShell(source,target) {
  const s=target.doc.space.shell;if(!s)return;
  for(const group of ['keys','commands'])for(const row of s[group]){
    const secrets={};for(const field of Object.keys(row.secrets||{}))secrets[field]=protect(target.key,target.doc.profile.id,row.id,field,reveal(source.key,source.doc.profile.id,row,field));row.secrets=secrets;
  }
}
export function mergeShell(source,target,picked) {
  const from=picked.doc.space.shell;if(!from)return 0;const to=shellSpace(target.doc.space);let count=0;
  const occupied=new Map();for(const group of ['folders','connections','credentials','recordings'])for(const row of target.doc.space[group])occupied.set(row.id,group);
  for(const group of Object.keys(emptyShell()).filter(g=>g!=='imports'))for(const row of to[group])occupied.set(row.id,'shell.'+group);
  for(const group of Object.keys(emptyShell())){
    if(group==='imports'){to.imports=[...new Set([...to.imports,...from.imports])];continue;}
    for(const row of from[group]){const owner=occupied.get(row.id);requireValue(!owner||owner==='shell.'+group,tx('Terminal kaydı mevcut kayıt kimliğiyle çakışıyor.'),409);if(owner)continue;
      const next=structuredClone(row);if(next.secrets)for(const field of Object.keys(next.secrets))next.secrets[field]=protect(target.key,target.doc.profile.id,next.id,field,reveal(source.key,source.doc.profile.id,row,field));
      to[group].push(next);occupied.set(next.id,'shell.'+group);count++;
    }
  }
  return count;
}
export function treeTransfer(space,key,uid,body,workspace) {
  requireValue(['copy','move'].includes(body.action)&&Array.isArray(body.folder_ids)&&Array.isArray(body.session_ids)&&body.folder_ids.length<=2000&&body.session_ids.length<=10000,tx('Ağaç seçimi geçersiz.'));
  const target=body.target_folder_id||null;if(target)requireValue(space.folders.some(f=>f.id===target),tx('Hedef klasör bulunamadı.'),404);
  const chosen=new Set(body.folder_ids);for(const id of chosen)requireValue(space.folders.some(f=>f.id===id),tx('Klasör bulunamadı.'),404);
  const roots=space.folders.filter(f=>{if(!chosen.has(f.id))return false;let parent=f.parent_id;while(parent){if(chosen.has(parent))return false;parent=space.folders.find(r=>r.id===parent)?.parent_id;}return true;});
  const selected=new Set(roots.map(f=>f.id));let changed=true;while(changed){changed=false;for(const f of space.folders)if(selected.has(f.parent_id)&&!selected.has(f.id)){selected.add(f.id);changed=true;}}
  requireValue(!selected.has(target),tx('Klasör kendi altına taşınamaz.'));
  const folders=space.folders.filter(f=>selected.has(f.id)),connections=space.connections.filter(c=>selected.has(c.folder_id)||body.session_ids.includes(c.id));
  if(body.action==='move'){
    for(const f of roots)workspace(space,key,uid,'PUT',['folders',f.id],{parent_id:target});
    for(const c of connections)if(!selected.has(c.folder_id))workspace(space,key,uid,'PUT',['connections',c.id],{folder_id:target});
  }else{
    const ids=new Map([...folders,...connections].map(r=>[r.id,randomUUID()]));
    for(const f of folders)space.folders.push({...structuredClone(f),id:ids.get(f.id),parent_id:ids.get(f.parent_id)||target});
    for(const c of connections){const next={...structuredClone(c),id:ids.get(c.id),folder_id:ids.get(c.folder_id)||target,last_connected_at:null,secrets:{}};
      for(const field of Object.keys(c.secrets))next.secrets[field]=protect(key,uid,next.id,field,reveal(key,uid,c,field));if(next.jump_session_id)next.jump_session_id=ids.get(next.jump_session_id)||next.jump_session_id;space.connections.push(next);}
  }
  return {folders:folders.length,sessions:connections.length};
}
