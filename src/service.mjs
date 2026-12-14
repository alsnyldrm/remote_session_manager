import { treeTransfer } from './shell/transfer.mjs';
import { SHELL_OPTIONS, ALGORITHMS } from './shell/options.mjs';
import { shellData, shellSpace } from './shell/data.mjs';
import { sessionEntries } from './shell/imports.mjs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { checkVaultPassword, configPasswordKey, lockDelay, openText, sealText } from './crypto.mjs';
import { CONFIG_SALT_BYTES, MAX_CONFIG_BYTES, encodeConfig, readBounded } from './store.mjs';
import { MAX_CSV_BYTES, writeCsv } from './csv.mjs';
import { recordingIndex } from './recordings.mjs';
import { describeWorkspace, folderPaths, mergeWorkspace, portableWorkspace, readConnectionFile, selectWorkspace, transferFileFormat } from './transfer.mjs';
import { emptySpace, importCsvEntries, registerTrust, rdpConnection, validateTransferWorkspace, workspace } from './workspace.mjs';
import { requireValue, UserError } from './errors.mjs';
import { paletteOperation, palettesOf, validPaletteId } from './palettes.mjs';
import { normalizeBurgundyPalette, terminalPaletteOperation, terminalPalettesOf } from './shell/palettes.mjs';

const boolPrefs = new Set(['sidebar_autohide', 'show_sidebar', 'show_toolbar', 'show_addressbar', 'show_details', 'confirm_close', 'show_compose', 'show_quickbar', 'copy_on_select', 'scroll_on_output', 'scroll_on_input', 'cursor_blink', 'toolbar_locked', 'toolbar_in_menu', 'session_browser_startup','show_session_browser', 'vault_lock_on_system']);
const fonts = new Set(['Urbanist', 'Fira Code', 'Ubuntu Mono', 'Segoe UI', 'Arial', 'Georgia']);
const isoNow = () => new Date().toISOString();

function prefsOf(input) {
  const prefs = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (typeof value === 'boolean' && boolPrefs.has(key)) prefs[key] = value;
    if (key === 'theme' && ['dark', 'light'].includes(value)) prefs[key] = value;
    if (key === 'sidebar_side' && ['right', 'left'].includes(value)) prefs[key] = value;
    if (key === 'ui_font' && fonts.has(value)) prefs[key] = value;
    if (key === 'ui_palette' && validPaletteId(value)) prefs[key] = value;
    if (key === 'sidebar_width' && Number.isInteger(value)) prefs[key] = Math.max(180, Math.min(700, value));
    if (key === 'vault_timeout') {
      requireValue(Number.isInteger(value) && value >= 0 && value <= 1440, 'Kasa zaman aşımını 0 ile 1440 arasında tam dakika olarak girin.');
      prefs[key] = value;
    }
    if (key === 'tree_expanded' && Array.isArray(value)) prefs[key] = value.slice(0, 2000).filter((id) => typeof id === 'string' && id.length <= 40);
  }
  for(const [key,value] of Object.entries(input??{})){
    if(['font_size','scrollback'].includes(key)&&Number.isInteger(value))prefs[key]=Math.max(key==='font_size'?8:100,Math.min(key==='font_size'?40:100000,value));
    if(['font_family','color_scheme','cursor_style','bell','quick_command_set','highlight_set','log_template','log_directory','log_destination','timezone','clock_format','session_browser_view','session_browser_folder'].includes(key)&&(value===null||(typeof value==='string'&&value.length<=500&&!value.includes('\0'))))prefs[key]=value;
    if(key==='timezone'&&value){try{new Intl.DateTimeFormat('tr',{timeZone:value});}catch{throw new UserError(400,'Saat dilimi geçersiz.');}}
  }
  return prefs;
}

export class LocalService {
  constructor(store, version, hooks = {}) {
    this.store = store;
    this.version = version;
    this.hooks = hooks;
    this.session = null;
    this.epoch = 0;
    this.failures = 0;
    this.lockedUntil = 0;
    this.lastActive = 0;
    this.lockReason = null;
    this.queue = Promise.resolve();
  }

  run(callback) {
    const result = this.queue.then(callback);
    this.queue = result.catch(() => {});
    return result;
  }

  get doc() { return this.session?.doc; }
  get profile() { return this.doc?.profile; }
  get key() { return this.session?.key; }

  async save(draft, options) {
    const session = this.session;
    requireValue(session, 'Kasa kilitli. Önce kasayı açın.', 423);
    await this.store.save(draft, session.fileKey, session.salt, session.key, options);
    session.doc = draft;
  }

  acquire() {
    this.tick();
    requireValue(this.key, 'Kasa kilitli. Önce kasayı açın.', 423);
    return { id: this.profile.id, key: this.key, epoch: this.epoch };
  }

  same(token) { return token.epoch === this.epoch && token.id === this.profile?.id && Boolean(this.key); }

  lock(reason, notify = true) {
    const session = this.session;
    this.epoch++;
    this.session = null;
    this.discardTransfer();
    this.githubOperation?.controller.abort();
    if (!session) return;
    this.lockReason = reason;
    this.hooks.lock?.();
    session.key.fill(0);
    session.fileKey.fill(0);
    void this.store.audit('vault.locked', reason);
    if (notify) this.hooks.send?.({ type: 'locked', reason });
  }

  lockForSystem(reason) {
    if (this.profile?.prefs.vault_lock_on_system === false) this.tick();
    else this.lock(reason);
  }

  tick() {
    if (!this.key) return;
    const minutes = this.profile.prefs.vault_timeout ?? 15;
    if (minutes > 0 && performance.now() - this.lastActive >= minutes * 60_000) this.lock('timeout');
  }

  touch() {
    this.tick();
    if (!this.key) return false;
    this.lastActive = performance.now();
    return true;
  }

  status() {
    this.tick();
    const timeout = this.profile?.prefs.vault_timeout ?? 15;
    const idleDeadline = this.key && timeout ? this.lastActive + timeout * 60_000 : null;
    const remainingMs = idleDeadline === null ? null : Math.max(0, idleDeadline - performance.now());
    return {
      unlocked: Boolean(this.key),
      lock_reason: this.key ? null : this.lockReason,
      has_vault: this.store.hasWorkspace,
      legacy_workspace: this.store.hasLegacy,
      idle_deadline: idleDeadline,
      remaining_ms: remainingMs,
      remaining: remainingMs === null ? null : Math.ceil(remainingMs / 1000),
      password_locked_until: this.lockedUntil > Date.now() ? new Date(this.lockedUntil).toISOString() : null,
    };
  }

  checkEpoch(epoch) {
    requireValue(epoch === this.epoch, 'Kasa kilitlendi. Yeniden deneyin.', 423);
  }

  async unlock(password, config) {
    requireValue(this.lockedUntil <= Date.now(), 'Çok fazla hatalı deneme. Tekrar denemeden önce bekleyin.', 429);
    try { return await this.store.unlock(password, config); }
    catch (error) {
      if (error.status !== 403) throw error;
      const delay = lockDelay(++this.failures);
      this.lockedUntil = delay ? Date.now() + delay : 0;
      await this.store.audit('vault.unlock_failed');
      if (delay) throw new UserError(429, 'Çok fazla hatalı deneme. Kasa geçici olarak kilitlendi.');
      throw error;
    }
  }

  async vault(action, body) {
    if (action === 'change-password') return this.changePassword(body);
    if (action === 'reset') return this.reset(body.confirm);
    requireValue(['setup', 'unlock', 'import'].includes(action), 'Kasa işlemi bulunamadı.', 404);
    requireValue(!this.session, 'Kasa zaten açık.', 409);
    const epoch = this.epoch;
    let next;
    let event;
    let importedBytes;
    try {
      if (action === 'setup') {
        requireValue(!this.store.hasWorkspace, 'Kasa zaten oluşturuldu.', 409);
        requireValue(checkVaultPassword(body.password, true), 'Kasa şifresi 12–512 karakter olmalıdır.');
        const salt = randomBytes(CONFIG_SALT_BYTES);
        const fileKey = await configPasswordKey(body.password, salt);
        next = {
          fileKey, salt, key: randomBytes(32),
          doc: { format: 3, profile: { id: randomUUID(), prefs: {}, avatar: null }, space: emptySpace() },
        };
        this.checkEpoch(epoch);
        await this.store.save(next.doc, fileKey, salt, next.key);
        event = 'vault.created';
      } else if (action === 'import') {
        requireValue(!this.store.hasWorkspace || body.confirm === true, 'Mevcut kasayı yedeklemek için onay verin.', 409);
        requireValue(body.bytes instanceof Uint8Array && body.bytes.byteLength <= MAX_CONFIG_BYTES, 'Çalışma alanı dosyası geçersiz.');
        importedBytes = Buffer.from(body.bytes);
        next = await this.unlock(body.password, importedBytes);
        validateTransferWorkspace(next);
        event = 'vault.imported';
      } else {
        requireValue(this.store.hasWorkspace, 'Önce bir kasa oluşturun veya şifreli dosya açın.', 409);
        next = await this.unlock(body.password);
        event = 'vault.unlocked';
      }
      normalizeBurgundyPalette(next.doc);
      if (importedBytes) {
        this.checkEpoch(epoch);
        await this.store.importConfig(importedBytes, () => this.checkEpoch(epoch));
      }
      const records = await recordingIndex(path.join(this.store.directory, 'recordings'), next.doc.profile.id, next.key);
      const indexed = new Set(next.doc.space.recordings.map((entry) => entry.id));
      next.doc.space.recordings.unshift(...records.filter((entry) => !indexed.has(entry.id)));
      this.checkEpoch(epoch);
      this.session = next;
      next = null;
      this.failures = 0;
      this.lockedUntil = 0;
      this.lastActive = performance.now();
      await this.store.audit(event);
      this.checkEpoch(epoch);
      return { ok: true };
    } finally {
      next?.fileKey.fill(0);
      next?.key.fill(0);
    }
  }

  async changePassword(body) {
    const token = this.acquire();
    const session = this.session;
    requireValue(checkVaultPassword(body.current) && checkVaultPassword(body.password, true),
      'Mevcut şifreyi ve en az 12 karakterli yeni şifreyi girin.');
    const current = await configPasswordKey(body.current, session.salt);
    try {
      this.checkEpoch(token.epoch);
      requireValue(timingSafeEqual(session.fileKey, current), 'Mevcut kasa şifresi hatalı.', 403);
    } finally { current.fill(0); }
    const salt = randomBytes(CONFIG_SALT_BYTES);
    let fileKey = await configPasswordKey(body.password, salt);
    try {
      this.checkEpoch(token.epoch);
      await this.store.save(session.doc, fileKey, salt, session.key);
      this.checkEpoch(token.epoch);
      session.fileKey.fill(0);
      session.fileKey = fileKey;
      session.salt = salt;
      fileKey = null;
      await this.store.audit('vault.password_changed');
      return { ok: true };
    } finally { fileKey?.fill(0); }
  }

  async reset(confirm) {
    requireValue(confirm === 'SIFIRLA' && this.store.hasWorkspace, 'Onay için SIFIRLA yazın.');
    this.lock('vault_reset', false);
    await this.store.archive();
    this.failures = 0;
    this.lockedUntil = 0;
    await this.store.audit('vault.reset');
    this.hooks.send?.({ type: 'locked', reason: 'vault_reset' });
    return { ok: true };
  }

  guardTransfer(token) {
    this.tick();
    requireValue(this.same(token), 'Kasa kilitlendi. Yeniden deneyin.', 423);
  }

  githubStatus(token) {
    this.guardTransfer(token);
    const link = this.doc.githubBackup;
    if (!link?.oauth) return null;
    const { login, gistId, lastBackup } = link;
    return { login, gistId: gistId ?? null, lastBackup: lastBackup ?? null };
  }

  githubSnapshot(token) {
    return this.run(() => {
      this.guardTransfer(token);
      const { doc, fileKey, salt, key } = this.session;
      const { githubBackup: _access, ...portable } = doc;
      portable.space = { ...doc.space, recordings: [] };
      return encodeConfig(portable, fileKey, salt, key);
    });
  }

  async github(action, client, decodePhoto, showCode) {
    const token = this.acquire();
    if (action === 'status') return this.githubStatus(token);
    if (action === 'cancel') {
      if (this.githubOperation?.action === 'connect') this.githubOperation.controller.abort();
      return null;
    }
    requireValue(!this.githubOperation, 'Bir GitHub işlemi zaten sürüyor.', 409);
    const controller = new AbortController();
    this.githubOperation = { action, controller };
    const { signal } = controller;
    const guard = () => this.guardTransfer(token);
    const context = 'github-gist-access/v1/' + token.id;
    const sealAccess = (credentials) => sealText(token.key, context, JSON.stringify(credentials));
    const change = (apply, event) => this.run(async () => {
      guard();
      signal.throwIfAborted();
      const draft = structuredClone(this.doc);
      apply(draft);
      await this.save(draft, { beforeCommit: () => { guard(); signal.throwIfAborted(); } });
      await this.store.audit(event);
      guard();
    });
    try {
      if (action === 'connect') {
        const { login, accountId, credentials } = await client.connect(signal, showCode);
        let avatar;
        try { avatar = decodePhoto(await client.avatar(accountId, signal)); }
        catch { guard(); }
        await change((draft) => {
          const previous = draft.githubBackup?.oauth && draft.githubBackup.accountId === accountId ? draft.githubBackup : {};
          draft.githubBackup = { ...previous, oauth: true, login, accountId, sealedAccess: sealAccess(credentials) };
          if (avatar) draft.profile.avatar = avatar;
        }, 'github.connected');
        return { link: this.githubStatus(token), avatar: this.profile.avatar, avatarUnavailable: !avatar };
      }
      const target = this.doc.githubBackup;
      if (action === 'disconnect' && target) {
        await change((draft) => { delete draft.githubBackup; }, 'github.disconnected');
        return null;
      }
      requireValue(target?.oauth === true, 'Önce GitHub’a bağlanın.', 409);
      if (action === 'avatar') {
        const photo = decodePhoto(await client.avatar(target.accountId, signal));
        return { avatar: await this.setAvatar(token, photo) };
      }
      requireValue(action === 'backup' || action === 'download', 'GitHub işlemi bulunamadı.', 404);
      const previous = JSON.parse(openText(token.key, context, target.sealedAccess));
      const credentials = await client.refresh(previous, signal);
      if (credentials !== previous) {
        await change((draft) => { draft.githubBackup.sealedAccess = sealAccess(credentials); }, 'github.access_refreshed');
      }
      if (action === 'download') {
        const bytes = await client.download(target, credentials.access, signal);
        guard();
        return bytes;
      }
      const bytes = await this.githubSnapshot(token);
      const { name, gistId } = await client.upload(target, credentials.access, bytes, signal, guard);
      await change((draft) => {
        Object.assign(draft.githubBackup, { gistId, lastBackup: isoNow() });
      }, 'github.backup_saved');
      return { name, link: this.githubStatus(token) };
    } catch (error) {
      guard();
      if (action === 'connect' && signal.aborted) return null;
      throw error;
    } finally { this.githubOperation = null; }
  }

  transferInfo(token) {
    this.guardTransfer(token);
    return { path: this.store.workspace, ...describeWorkspace({ doc: this.doc }) };
  }

  exportTransfer(token, file, format, body) {
    return this.run(async () => {
      const guard = () => this.guardTransfer(token);
      guard();
      const session = this.session;
      let bytes;
      if (format === 'backup') {
        bytes = await this.store.readConfig();
      } else {
        requireValue(format === 'rsmcfg' || format === 'csv', 'Dışa aktarım biçimi geçersiz.');
        const source = { doc: session.doc, key: session.key };
        const picked = selectWorkspace(source, body.selection, format === 'csv');
        if (format === 'csv') {
          bytes = writeCsv(picked.doc.space, folderPaths(picked.doc.space.folders));
        } else {
          requireValue(checkVaultPassword(body.password), 'Mevcut kasa şifresini girin.');
          const current = await configPasswordKey(body.password, session.salt);
          try {
            guard();
            requireValue(timingSafeEqual(current, session.fileKey), 'Mevcut kasa şifresi hatalı.', 403);
          } finally { current.fill(0); }
          const salt = randomBytes(CONFIG_SALT_BYTES);
          const fileKey = await configPasswordKey(body.password, salt);
          const key = randomBytes(32);
          try {
            guard();
            const copy = portableWorkspace(source, picked, key, randomUUID());
            bytes = encodeConfig(copy.doc, fileKey, salt, key, picked.transfer);
          } finally { fileKey.fill(0); key.fill(0); }
        }
      }
      await this.store.writeExport(file, bytes, guard);
      await this.store.audit('transfer.exported.' + format);
      guard();
      return { name: path.basename(file) };
    });
  }

  selectTransferFile(token, file) {
    this.guardTransfer(token);
    const format = transferFileFormat(file);
    this.discardTransfer();
    const id = randomUUID();
    this.pendingTransfer = { id, file, format, epoch: token.epoch };
    return { id, name: path.basename(file), format };
  }

  discardTransfer(id) {
    const transfer = this.pendingTransfer;
    if (!transfer || (id !== undefined && id !== transfer.id)) return;
    this.pendingTransfer = null;
    transfer.preview?.key?.fill(0);
  }

  transferSource(token, id) {
    this.guardTransfer(token);
    const selected = this.pendingTransfer;
    requireValue(selected && selected.id === id && selected.epoch === token.epoch, 'Aktarım dosyasını yeniden seçin.', 409);
    return selected;
  }

  previewTransfer(token, id, password) {
    return this.run(async () => {
      const selected = this.transferSource(token, id);
      requireValue(!selected.preview, 'Dosya zaten doğrulandı.', 409);
      const encrypted = selected.format === 'rsmcfg';
      const fileLimit = encrypted ? MAX_CONFIG_BYTES : selected.format === 'csv' ? MAX_CSV_BYTES : 10_000_000;
      const bytes = await readBounded(selected.file, fileLimit);
      if (!encrypted) {
        try {
          this.transferSource(token, id);
          selected.preview = readConnectionFile(bytes, selected.format, path.basename(selected.file));
          const { entries, skipped } = selected.preview;
          return { rows: entries.length, skipped };
        } finally { bytes.fill(0); }
      }
      this.transferSource(token, id);
      const preview = await this.unlock(password, bytes);
      preview.fileKey.fill(0);
      try {
        this.transferSource(token, id);
        validateTransferWorkspace(preview);
        normalizeBurgundyPalette(preview.doc);
        const summary = describeWorkspace(preview);
        selected.preview = preview;
        this.failures = 0;
        this.lockedUntil = 0;
        return summary;
      } catch (error) {
        preview.key.fill(0);
        throw error;
      }
    });
  }

  applyTransfer(token, id, selection) {
    return this.run(async () => {
      const selected = this.transferSource(token, id);
      const source = selected.preview;
      requireValue(source, 'Önce dosyayı doğrulayın.', 409);
      let applied;
      if (selected.format !== 'rsmcfg') {
        const doc = structuredClone(this.doc);
        const result = importCsvEntries(doc.space, token.key, token.id, source, selection?.folder_id ?? null);
        applied = { doc, result, changed: result.folders_created || result.connections_created || result.folders_corrected || result.connections_corrected };
      } else {
        const picked = selectWorkspace(source, selection);
        applied = mergeWorkspace(this.session, source, picked);
      }
      if (applied.changed) {
        await this.save(applied.doc, { backup: true, beforeCommit: () => this.transferSource(token, id) });
        await this.store.audit('transfer.imported.' + selected.format);
      }
      this.discardTransfer(id);
      this.guardTransfer(token);
      return { ...applied.result, backup: Boolean(applied.changed) };
    });
  }

  setAvatar(token, avatar) {
    return this.run(async () => {
      const guard = () => this.guardTransfer(token);
      guard();
      const draft = structuredClone(this.doc);
      draft.profile.avatar = avatar;
      await this.save(draft, { beforeCommit: guard });
      await this.store.audit(avatar ? 'profile.photo_saved' : 'profile.photo_removed');
      guard();
      return avatar;
    });
  }

  connection(token, id, includeCredentials = false) {
    requireValue(this.same(token), 'Kasa kilitli. Önce kasayı açın.', 423);
    return rdpConnection(this.doc.space, this.key, token.id, id, includeCredentials);
  }

  terminalSave(token,update,event='shell.configuration_updated') {
    return this.run(async()=>{requireValue(this.same(token),'Kasa kilitlendi.',423);const draft=structuredClone(this.doc);const result=await update(draft);requireValue(this.same(token),'Kasa kilitlendi.',423);await this.save(draft,{beforeCommit:()=>this.checkEpoch(token.epoch)});await this.store.audit(event);return result;});
  }

  rememberTrust(token, id, endpoint, fingerprint) {
    return this.run(async () => {
      requireValue(this.same(token), 'Kasa kilitli. Önce kasayı açın.', 423);
      const draft = structuredClone(this.doc);
      registerTrust(draft.space, id, endpoint, fingerprint);
      await this.save(draft);
      await this.store.audit('rdp.certificate_trusted');
    });
  }

  rdpAudit(id, connected, token) {
    return this.run(async () => {
      const row = this.same(token) && this.doc.space.connections.find((item) => item.id === id);
      if (row && connected) {
        const draft = structuredClone(this.doc);
        draft.space.connections.find((item) => item.id === id).last_connected_at = isoNow();
        await this.save(draft);
      }
      await this.store.audit(connected ? 'rdp.connected' : 'rdp.disconnected');
    });
  }

  recording(record, token) {
    return this.run(async () => {
      if (!this.same(token)) return false;
      const draft = structuredClone(this.doc);
      if (draft.space.recordings.some((entry) => entry.id === record.id)) return true;
      draft.space.recordings.unshift(record);
      await this.save(draft);
      await this.store.audit('rdp.recorded');
      return true;
    });
  }

  removeRecording(id) {
    return this.run(async () => {
      const token = this.acquire();
      const draft = structuredClone(this.doc);
      const items = draft.space.recordings;
      requireValue(items.some((entry) => entry.id === id), 'Oturum kaydı bulunamadı.', 404);
      draft.space.recordings = items.filter((entry) => entry.id !== id);
      await this.save(draft);
      await this.store.audit('rdp.recording_deleted');
      await this.hooks.deleteRecordings?.(token.id, [id]);
      return { ok: true };
    });
  }

  request(method, route, body = {}) {
    return this.run(async () => {
      requireValue(typeof route === 'string' && /^\/api\/[a-z0-9-]+(?:\/[a-z0-9-]+){0,2}$/.test(route), 'İşlem geçersiz.');
      requireValue(['GET', 'POST', 'PUT', 'DELETE'].includes(method), 'İşlem geçersiz.');
      requireValue(body !== null && typeof body === 'object' && !Array.isArray(body), 'İstek geçersiz.');
      const parts = route.split('/').slice(2);
      const [group, action, item] = parts;
      if (method === 'GET' && route === '/api/state') return { ...this.status(), prefs: this.profile?.prefs ?? {}, version: this.version };
      if (group === 'vault' && !item) {
        if (method === 'GET' && action === 'status') return this.status();
        if (method === 'POST' && action === 'lock') { this.lock('manual'); return { ok: true }; }
        if (method === 'POST') return this.vault(action, body);
      }
      const token = this.acquire();
      if (route === '/api/vault/export' && method === 'GET') return new Uint8Array(await this.store.readConfig());
      if(route==='/api/session-options'&&method==='GET')return {defaults:SHELL_OPTIONS,algorithms:ALGORITHMS};
      if(route==='/api/prefs'&&method==='GET')return this.profile.prefs;
      if ((route === '/api/prefs' || route === '/api/profile/preferences') && method === 'PUT') {
        const patch = prefsOf(body.prefs);
        const draft = structuredClone(this.doc);
        Object.assign(draft.profile.prefs, patch);
        await this.save(draft, { beforeCommit: () => this.checkEpoch(token.epoch) });
        this.checkEpoch(token.epoch);
        if (Object.hasOwn(patch, 'vault_timeout') || Object.hasOwn(patch, 'vault_lock_on_system')) this.lastActive = performance.now();
        return draft.profile.prefs;
      }
      if (route === '/api/profile' && method === 'GET') return { avatar: this.profile.avatar };
      if (group === 'palettes' && !item) {
        if (method === 'GET' && !action) return palettesOf(this.doc.space);
        const draft = structuredClone(this.doc);
        const result = paletteOperation(draft, method, action, body);
        await this.save(draft);
        await this.store.audit('workspace.palettes_updated');
        return result;
      }
      if (group === 'terminal-palettes' && !item) {
        if (method === 'GET' && !action) return terminalPalettesOf(this.doc.space);
        const draft = structuredClone(this.doc);
        const result = terminalPaletteOperation(draft, method, action, body);
        await this.save(draft);
        await this.store.audit('workspace.terminal_palettes_updated');
        return result;
      }
      if (route === '/api/recordings' && method === 'GET') return this.doc.space.recordings;
      if(route==='/api/audit'&&method==='GET'){
        try{const bytes=await readBounded(this.store.auditPath,1024*1024+10000);this.checkEpoch(token.epoch);return bytes.toString('utf8').split('\n').filter(Boolean).slice(-300).map(line=>JSON.parse(line)).map(({at,action})=>({at,action}));}catch(error){if(error.code==='ENOENT')return [];throw error;}
      }
      if(route==='/api/tree/transfer'&&method==='POST'){
        const draft=structuredClone(this.doc),result=treeTransfer(draft.space,token.key,token.id,body,workspace);await this.save(draft);await this.store.audit('workspace.transferred');return result;
      }
      if(group==='auth-profiles'){
        const converted={...body};if(body.password==='')converted.clear_password=true;
        if(method==='DELETE')requireValue(!this.doc.space.connections.some(c=>c.credential_id===action),'Önce kimlik bilgisinin bağlantı atamalarını kaldırın.',409);
        if(item==='duplicate'&&method==='POST'){
          const source=this.doc.space.credentials.find(c=>c.id===action);requireValue(source,'Kimlik bilgisi bulunamadı.',404);
          const draft=structuredClone(this.doc);const id=randomUUID();const row=structuredClone(source);row.id=id;row.name=source.name.slice(0,190)+' (Kopya)';
          const {rekeyRecord}=await import('./workspace.mjs');const moved=rekeyRecord(source,{doc:this.doc,key:token.key},{doc:{profile:{id:token.id}},key:token.key},true);
          const {reveal,protect}=await import('./shell/data.mjs');row.secrets={};for(const field of Object.keys(moved.secrets))row.secrets[field]=protect(token.key,token.id,id,field,reveal(token.key,token.id,source,field));draft.space.credentials.push(row);await this.save(draft);return workspace(draft.space,token.key,token.id,'GET',['credentials'],{}).find(c=>c.id===id);
        }
        const route=['credentials',action];if(method==='GET')return workspace(this.doc.space,token.key,token.id,method,route,converted);
        const draft=structuredClone(this.doc),result=workspace(draft.space,token.key,token.id,method,route,converted);await this.save(draft);await this.store.audit('credentials.updated');return result;
      }
      if(group==='sessions'&&action==='import'&&method==='POST'){
        const draft=structuredClone(this.doc),entries=sessionEntries(body);
        const result=importCsvEntries(draft.space,token.key,token.id,{entries,skipped:0},body.folder_id??null);
        await this.save(draft,{backup:true,beforeCommit:()=>this.checkEpoch(token.epoch)});await this.store.audit('shell.imported');return {...result,count:result.connections_created};
      }
      if(['keys','known-hosts','quick-command-folders','quick-command-sets','quick-commands','highlight-sets'].includes(group)){
        if(method==='GET')return shellData(this.doc.space,token.key,token.id,method,parts,body);
        if(group==='keys'&&item==='export'){
          const current=await configPasswordKey(body.pin,this.session.salt);try{this.checkEpoch(token.epoch);requireValue(timingSafeEqual(current,this.session.fileKey),'Kasa şifresi hatalı.',403);}finally{current.fill(0);}
        }
        const draft=structuredClone(this.doc);
        const result=await shellData(draft.space,token.key,token.id,method,parts,body);
        this.checkEpoch(token.epoch);await this.save(draft);await this.store.audit('shell.configuration_updated');return result;
      }
      if (['tree', 'folders', 'connections', 'credentials','sessions'].includes(group)) {
        if (method === 'GET') return workspace(this.doc.space, token.key, token.id, method, parts, body);
        const draft = structuredClone(this.doc);
        const result = workspace(draft.space, token.key, token.id, method, parts, body);
        await this.save(draft);
        await this.store.audit(group + '.' + { POST: 'created', PUT: 'updated', DELETE: 'deleted' }[method]);
        return result;
      }
      throw new UserError(404, 'İşlem bulunamadı.');
    });
  }
}
