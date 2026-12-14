import { requireValue, UserError } from './errors.mjs';
import { PHOTO_LIMIT } from './profile-photo.mjs';
import { MAX_CONFIG_BYTES } from './store.mjs';

const API = 'https://api.github.com';
const BACKUP_FILE = 'workspace.rsmcfg';
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}$/;

function backupError(status) {
  if (status === 401) return new UserError(401, 'GitHub erişim anahtarını denetleyin veya bağlantıyı yenileyin.');
  if (status === 403 || status === 404) return new UserError(403,
    'GitHub deposuna erişilemedi. Depo seçimini ve anahtarın Contents okuma/yazma iznini denetleyin.');
  if (status === 409 || status === 422) return new UserError(409,
    'GitHub yedeği yazılamadı. Deponun varsayılan dalını ve yazma kurallarını denetleyip tekrar deneyin.');
  return new UserError(502, 'GitHub işlemi tamamlanamadı. Bir süre sonra tekrar deneyin.');
}

async function readResponse(response, limit) {
  const reader = response.body?.getReader();
  requireValue(reader, 'GitHub boş bir yanıt gönderdi.', 502);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      requireValue(size <= limit, 'GitHub yanıtı boyut sınırını aşıyor.', 502);
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export class GitHubBackup {
  constructor(fetcher = fetch) {
    this.fetch = fetcher;
  }

  async request(url, options, signal) {
    try {
      return await this.fetch(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
    } catch {
      throw new UserError(502, 'GitHub bağlantısı kurulamadı veya zaman aşımına uğradı.');
    }
  }

  async api(route, accessToken, signal, { body, missing = false } = {}) {
    const response = await this.request(API + route, {
      method: body ? 'PUT' : 'GET',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(missing && { Accept: 'application/vnd.github.object+json' }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    }, signal);
    if (!response.ok || body) {
      await response.body?.cancel().catch(() => {});
      if (response.ok || (missing && response.status === 404)) return null;
      throw backupError(response.status);
    }
    try { return JSON.parse(await readResponse(response, 2 * 1024 * 1024)); }
    catch { throw new UserError(502, 'GitHub yanıtı okunamadı.'); }
  }

  async repo(target, accessToken, signal) {
    const route = '/repos/' + target.login + '/' + encodeURIComponent(target.repository);
    const repo = await this.api(route, accessToken, signal);
    requireValue(repo.private === true && repo.visibility === 'private' && repo.owner?.id === target.accountId
      && repo.owner.type === 'User' && repo.archived === false && repo.disabled === false
      && Number.isSafeInteger(repo.id) && REPOSITORY.test(repo.name) && repo.permissions?.push !== false,
      'Kendi hesabınıza ait, yazılabilir ve özel bir GitHub deposu seçin.', 403);
    requireValue(!target.repositoryId || target.repositoryId === repo.id,
      'GitHub deposu değişmiş. Bağlantıyı yeniden kurun.', 409);
    requireValue(typeof repo.default_branch === 'string' && repo.default_branch.length > 0,
      'Deponun varsayılan dalı bulunamadı. GitHub’da depoya bir README ekleyin.', 409);
    return { route, repo };
  }

  async connect(accessToken, repository, signal) {
    requireValue(typeof accessToken === 'string' && /^github_pat_[A-Za-z0-9_]{20,480}$/.test(accessToken),
      'GitHub ince ayarlı kişisel erişim anahtarını girin.');
    requireValue(typeof repository === 'string' && REPOSITORY.test(repository) && !['.', '..'].includes(repository),
      'Özel GitHub deponuzun adını girin.');
    const user = await this.api('/user', accessToken, signal);
    requireValue(user.type === 'User' && LOGIN.test(user.login) && Number.isSafeInteger(user.id) && user.id > 0,
      'Kişisel GitHub hesabı doğrulanamadı.', 403);
    const target = { login: user.login, accountId: user.id, repository };
    const { repo } = await this.repo(target, accessToken, signal);
    return { ...target, repository: repo.name, repositoryId: repo.id };
  }

  async avatar(accountId, signal) {
    requireValue(Number.isSafeInteger(accountId) && accountId > 0, 'GitHub hesabı geçersiz.');
    const response = await this.request('https://avatars.githubusercontent.com/u/' + accountId + '?s=256', {}, signal);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UserError(502, 'GitHub profil resmi alınamadı.');
    }
    return readResponse(response, PHOTO_LIMIT);
  }

  async upload(target, accessToken, snapshot, signal, guard) {
    requireValue(LOGIN.test(target.login) && REPOSITORY.test(target.repository) && !['.', '..'].includes(target.repository)
      && Number.isSafeInteger(target.repositoryId) && target.repositoryId > 0, 'GitHub bağlantısını yeniden kurun.');
    const { route, repo } = await this.repo(target, accessToken, signal);
    const file = route + '/contents/' + BACKUP_FILE;
    const previous = await this.api(file + '?ref=' + encodeURIComponent(repo.default_branch), accessToken, signal, { missing: true });
    requireValue(previous === null || (previous.type === 'file' && /^[a-f0-9]{40}$/.test(previous.sha)),
      'GitHub yedek yolunda bir dosya çakışması var.', 409);
    const bytes = await snapshot();
    requireValue(bytes.length <= MAX_CONFIG_BYTES, 'Şifreli yedek dosyası boyut sınırını aşıyor.');
    guard();
    await this.api(file, accessToken, signal, { body: {
      message: 'Şifreli kasa yedeğini kaydet',
      content: bytes.toString('base64'),
      branch: repo.default_branch,
      ...(previous && { sha: previous.sha }),
    } });
    return BACKUP_FILE;
  }
}
