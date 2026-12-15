import { tx } from './language.js';
// Yerel Electron IPC. Uygulama verisi renderer deposuna yazılmaz.
export const state = {
  avatar: null,
  keys:[], quick:{folders:[],sets:[],commands:[]}, highlights:[], terminalHandles:new Map(), user:{email:tx('Yerel profil')},
  prefs: {},
  tree: { folders: [], connections: [] },
  credentials: [],
  palettes: null,
  terminalPalettes: null,
  icons: [],
};

const listeners = new Map();

export function on(name, fn) {
  const list = listeners.get(name) || listeners.set(name, []).get(name);
  list.push(fn);
  return () => { const index = list.indexOf(fn); if (index >= 0) list.splice(index, 1); };
}

export function emit(name, data) { (listeners.get(name) || []).forEach((fn) => fn(data)); }

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function unwrap(invocation) {
  let response;
  try { response = await invocation; }
  catch { throw new ApiError(0, tx('Yerel uygulama işlemi tamamlanamadı.')); }
  if (response?.ok === true) return response.result;
  const status = response?.status || 500;
  if (status === 423) emit('vault-status-check');
  throw new ApiError(status, response?.message || tx('Yerel uygulama işlemi tamamlanamadı.'));
}

export async function api(method, route, body, {raw=false}={}) {
  let value;
  if(route.startsWith('/api/sftp/')) {
    const url=new URL(route,location.origin),parts=url.pathname.split('/'),id=parts[3],handle=state.terminalHandles.get(id);
    if(!handle)throw new ApiError(404,tx('Terminal kapalı.'));
    value=await terminal('sftp',{id,generation:handle.generation,operation:parts[4],method,body,path:url.searchParams.get('path')||'.'});
  }else if(route.startsWith('/api/host-keys/')) value=await terminal(route.endsWith('preview')?'host-preview':'host-approve',body);
  else value=await unwrap(window.desktop.request(method, route, body));
  return raw?new Response(typeof value==='string'?value:JSON.stringify(value)):value;
}

export const get = (route) => api('GET', route);
export const post = (route, body) => api('POST', route, body ?? {});
export const put = (route, body) => api('PUT', route, body ?? {});
export const del = (route) => api('DELETE', route);
export const rdp = (action, body) => unwrap(window.desktop.rdp(action, body));
export const media = (action, body = {}) => unwrap(window.desktop.media(action, body));

let prefsQueue = Promise.resolve();
export function savePrefs(patch) {
  Object.assign(state.prefs, patch);
  prefsQueue = prefsQueue.catch(() => {}).then(() => put('/api/profile/preferences', { prefs: patch }))
    .catch((error) => emit('toast', { msg: error.message, type: 'err' }));
  emit('prefs', state.prefs);
  return prefsQueue;
}

export const terminal=(action,body={})=>unwrap(window.desktop.terminal(action,body));
export const external=(url)=>unwrap(window.desktop.external(url));
export const persistPrefs=savePrefs;
