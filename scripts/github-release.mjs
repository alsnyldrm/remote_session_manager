import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UPDATE_CHANNEL } from '../src/update-channel.mjs';
import { installerName, Updates, validateInstaller } from '../src/updates.mjs';

const { repository } = UPDATE_CHANNEL;
const planPath = path.join('dist', 'release-plan.json');
const stableInstallerName = 'Remote-Session-Manager-win-x64.exe';
const notesPath = path.join('dist', 'release-changes.json');
const windowsVersion = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', windowsHide: true }).trim();
const packageVersion = async () => JSON.parse(await readFile('package.json', 'utf8')).version;

function optionalGithub(...args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status === 0) return JSON.parse(result.stdout);
  if (result.stderr.includes('HTTP 404')) return null;
  throw new Error(result.stderr.trim() || 'GitHub yayını okunamadı.');
}

function parts(version) {
  assert.match(version, windowsVersion, 'Windows sürümü geçersiz.');
  const values = version.split('.').map(Number);
  assert.ok(values.every((value) => value <= 65535), 'Windows sürüm bileşeni 65535 değerini aşamaz.');
  return values;
}

function nextVersion(current, previous) {
  const a = parts(current);
  if (!previous) return current;
  const b = parts(previous);
  const difference = a.map((value, index) => value - b[index]).find(Boolean);
  if (difference > 0) return current;
  for (let index = b.length - 1; index >= 0; index--) {
    if (++b[index] <= 65535) return b.join('.');
    b[index] = 0;
  }
  throw new Error('Yeni Windows sürüm numarası oluşturulamadı.');
}

async function plan() {
  const latest = optionalGithub('api', 'repos/' + repository + '/releases/latest');
  if (latest) {
    const publishedCommit = git('rev-parse', latest.tag_name + '^{commit}');
    const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', publishedCommit, 'HEAD'], { windowsHide: true });
    if (ancestry.error) throw ancestry.error;
    if (ancestry.status === 1 || publishedCommit === git('rev-parse', 'HEAD')) {
      console.log('skip');
      return;
    }
    assert.equal(ancestry.status, 0, 'Önceki yayınla kaynak geçmişi karşılaştırılamadı.');
  }
  const commit = git('rev-parse', 'HEAD');
  let version = nextVersion(await packageVersion(), latest?.tag_name.slice(1));
  const releases = optionalGithub('api', 'repos/' + repository + '/releases?per_page=100') ?? [];
  const reserved = new Set(releases.filter((entry) => !entry.draft || entry.target_commitish !== commit).map((entry) => entry.tag_name));
  while (reserved.has('v' + version)) version = nextVersion(version, version);
  const range = latest ? latest.tag_name + '..HEAD' : 'HEAD';
  const changes = git('log', '-10', '--format=%s', range, '--', 'src', 'renderer', 'native', 'build', 'package.json')
    .split(/\r?\n/).map((line) => line.trim().slice(0, 300)).filter(Boolean);
  if (!changes.length) changes.push(git('show', '-s', '--format=%s', 'HEAD').slice(0, 300));
  await mkdir('dist', { recursive: true });
  await writeFile(planPath, JSON.stringify({ version, commit, changes }));
  await writeFile(notesPath, JSON.stringify(changes));
  console.log(version);
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return 'sha256:' + hash.digest('hex');
}

async function publish() {
  const { version, commit, changes } = JSON.parse(await readFile(planPath, 'utf8'));
  assert.equal(version, await packageVersion(), 'Derleme sürümü yayın planıyla eşleşmiyor.');
  assert.equal(commit, git('rev-parse', 'HEAD'), 'Derleme commit kimliği yayın planıyla eşleşmiyor.');
  const tag = 'v' + version;
  const directory = path.join('dist', version);
  const installer = path.join(directory, installerName(version));
  const stableInstaller = path.join(directory, stableInstallerName);
  const notes = path.join(directory, 'release-notes.md');
  const manifest = path.join(directory, 'manifest.json');
  const report = JSON.parse(await readFile(path.join(directory, 'package-verification.json'), 'utf8'));
  assert.equal(report.version, version);
  await validateInstaller(installer, version);
  await copyFile(installer, stableInstaller);
  const assets = await Promise.all([installer, manifest, stableInstaller].map(async (file) => ({
    name: path.basename(file), file, size: (await stat(file)).size, digest: await digest(file),
  })));
  assert.equal(assets[0].digest, 'sha256:' + report.sha256, 'Yüklenecek kurucu doğrulanan paketle eşleşmiyor.');
  assert.equal(assets[0].size, report.installerBytes);
  assert.equal(assets[2].digest, assets[0].digest, 'Sabit adlı kurucu doğrulanan paketten farklı.');
  assert.equal(assets[2].size, assets[0].size);
  await writeFile(notes, changes.map((line) => '- ' + line).join('\n') +
    '\n\n[Kaynak kodu (ZIP)](https://github.com/' + repository + '/archive/refs/tags/' + tag + '.zip) · ' +
    '[GPLv3](https://github.com/' + repository + '/blob/' + tag + '/LICENSE)\n');
  const args = ['--repo', repository];
  const existing = JSON.parse(gh('release', 'list', ...args, '--limit', '100', '--json', 'tagName,isDraft'))
    .find((item) => item.tagName === tag);
  if (!existing) {
    gh('release', 'create', tag, ...args, '--draft', '--target', commit,
      '--title', 'Remote Session Manager ' + version, '--notes-file', notes);
  }
  const view = () => JSON.parse(gh('release', 'view', tag, ...args, '--json', 'isDraft,targetCommitish,assets'));
  const draft = view();
  assert.ok(draft.isDraft && draft.targetCommitish === commit, 'Aynı etikette farklı bir yayın mevcut.');
  for (const asset of assets) {
    if (draft.assets.some((item) => item.name === asset.name && item.digest === asset.digest && item.size === asset.size)) continue;
    gh('release', 'upload', tag, ...args, asset.file, '--clobber');
  }
  const verified = view();
  for (const asset of assets) {
    assert.ok(verified.assets.some((item) => item.name === asset.name && item.digest === asset.digest && item.size === asset.size),
      'GitHub yayın eki yerel dosyayla eşleşmiyor: ' + asset.name);
  }
  gh('release', 'edit', tag, ...args, '--draft=false', '--latest');
  console.log('Kararlı GitHub yayını açıldı ' + tag);
  const directoryForCheck = await mkdtemp(path.join(os.tmpdir(), 'rsm-live-update-'));
  try {
    const loaded = new Updates(directoryForCheck, '0.0.0', async (download) => {
      assert.equal(await digest(download), assets[0].digest);
    }, { channel: { ...UPDATE_CHANNEL, private: true }, managedToken: process.env.GH_TOKEN });
    const offer = await loaded.check(() => {});
    assert.equal(offer.version, version, 'GitHub henüz yeni imzalı sürümü sunmuyor.');
    assert.deepEqual(offer.changes, changes);
    assert.equal((await loaded.approve(offer.id, () => {})).state, 'installing');
    assert.equal(gh('api', 'repos/' + repository + '/git/ref/tags/' + tag, '--jq', '.object.sha'), commit);
    console.log('İmzalı bildirim, kurucu indirme ve uzak etiket gerçek GitHub yayını üzerinden doğrulandı.');
  } finally {
    await rm(directoryForCheck, { recursive: true, force: true });
  }
}

try {
  const action = process.argv[2];
  if (action === 'plan') await plan();
  else if (action === 'publish') await publish();
  else throw new Error('Kullanım: node scripts/github-release.mjs plan|publish');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
