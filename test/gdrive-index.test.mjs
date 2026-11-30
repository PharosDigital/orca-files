// Index universel : Google Drive (exploration complète, Changes API, approbation demandée), recherche dans tous
// les drives à la fois, et « chaque type de source a un indexeur » (un connecteur nouveau est indexé sans code
// propre). Sans réseau : faux Executor (fakes/executor.mjs) et faux kDrive.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { startFakeKdrive } from '../fakes/kdrive.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-gindex-'))
const dirs = { config: path.join(tmp, 'config'), state: path.join(tmp, 'state'), cache: path.join(tmp, 'cache'), index: path.join(tmp, 'index'), projets: path.join(tmp, 'projets') }
mkdirSync(dirs.config, { recursive: true })
mkdirSync(dirs.projets, { recursive: true })
writeFileSync(path.join(dirs.projets, 'Facture VPS kbis.txt'), 'x')
const GD = path.join(tmp, 'gdrive.json')
Object.assign(process.env, {
  FB_CONFIG_DIR: dirs.config, FB_STATE_DIR: dirs.state, FB_CACHE_DIR: dirs.cache, FB_INDEX_DIR: dirs.index,
  FB_KDRIVE_FAKE: '1', FB_KDRIVE_GAP_MS: '0', FB_INDEX_GAP_MS: '0', FB_FAKE_GDRIVE: GD,
})
delete process.env.FB_PERSIST

const A = 'acc_00000000-0000-4000-8000-00000000000a'
const B = 'acc_00000000-0000-4000-8000-00000000000b'
const F = 'application/vnd.google-apps.folder'
const iso = d => `${d}T10:00:00.000Z`
const G = {
  accounts: [{ id: A, email: 'pro@exemple.fr' }, { id: B, email: 'perso@exemple.fr' }],
  files: {
    [A]: [
      { id: 'dAdmin', name: 'Administratif', mimeType: F, parents: ['root'], modifiedTime: iso('2026-01-01') },
      { id: 'dSoc', name: 'Société', mimeType: F, parents: ['dAdmin'], modifiedTime: iso('2026-01-01') },
      // L'enfant avant son dossier : les chemins se refont quand même.
      { id: 'fK25', name: 'Extrait Kbis 2025.pdf', mimeType: 'application/pdf', parents: ['dSoc'], size: 1200, modifiedTime: iso('2025-05-02') },
      { id: 'fFac', name: 'Facture mars.pdf', mimeType: 'application/pdf', parents: ['dAdmin'], size: 300, modifiedTime: iso('2026-03-03') },
      { id: 'fDoc', name: 'Brief Kbis', mimeType: 'application/vnd.google-apps.document', parents: ['dAdmin'], modifiedTime: iso('2024-02-02') },
      { id: 'fShared', name: 'Kbis client partagé.pdf', mimeType: 'application/pdf', parents: ['dossier-invisible'], size: 50, modifiedTime: iso('2026-06-06'), shared: true },
      { id: 'fOld', name: 'Kbis ancien.pdf', mimeType: 'application/pdf', parents: ['root'], size: 10, modifiedTime: iso('2020-01-01'), trashed: true },
    ],
    [B]: [
      { id: 'fPerso', name: 'Invoice perso.pdf', mimeType: 'application/pdf', parents: ['root'], size: 70, modifiedTime: iso('2026-10-10') },
    ],
  },
  changes: { [A]: [{ fileId: 'x0' }, { fileId: 'x1' }], [B]: [] },
}
const saveG = () => writeFileSync(GD, JSON.stringify(G))
saveG()

let kd, lib, cfg, ix
before(async () => {
  kd = await startFakeKdrive({ tree: { id: 500, name: 'Démo', type: 'dir', last_modified_at: 1, children: [
    { id: 511, name: 'KBIS Exemple SAS - Décembre 2022.pdf', type: 'file', size: 5, last_modified_at: Math.floor(Date.parse('2022-12-15') / 1000) },
    { id: 512, name: 'Facture kDrive novembre.pdf', type: 'file', size: 5, last_modified_at: Math.floor(Date.parse('2026-11-20') / 1000) },
  ] }, token: 'jeton-de-test' })
  writeFileSync(path.join(dirs.config, 'kdrive-token'), 'jeton-de-test\n', { mode: 0o600 })
  writeFileSync(path.join(dirs.config, 'config.json'), JSON.stringify({ driveId: '1234567', kdriveRoot: 500, kdriveRootName: 'Démo', kdriveApi: kd.url,
    vpsRoots: [dirs.projets], vpsDefault: dirs.projets, executorBin: path.join(HERE, '..', 'fakes', 'executor.mjs') }))
  lib = await import('../core/lib.mjs')
  ix = await import('../core/index-engine.mjs')
  cfg = lib.loadConfig()
})
after(async () => { await kd?.close(); rmSync(tmp, { recursive: true, force: true }) })

const gdrive = () => lib.readDrives().find(d => d.id === 'gdrive')

test('Google Drive : activé par défaut, une fois par jour, comme le kDrive', () => {
  const st = lib.indexStatus(cfg, gdrive())
  assert.deepEqual([st.supported, st.available, st.enabled, st.every, st.exists], [true, true, true, 'daily', false])
  assert.match(st.method, /Changes API|changements du Google Drive/)
})

test('Google Drive : exploration complète, deux comptes, chemins refaits par les parents, corbeille exclue', async () => {
  const r = await lib.refreshDrive(cfg, 'gdrive', { full: true })
  assert.equal(r.mode, 'full')
  assert.equal(r.accounts, 2)
  assert.equal(r.calls, 2) // jetons + racines en un appel, puis une page par compte, ensemble
  // Fichiers : 5 du compte A (corbeille exclue) + 1 du compte B ; dossiers : 2 + racines (Mon Drive, Partagés avec moi) × 2.
  assert.deepEqual([r.files, r.dirs], [5, 6])
  const idx = ix.loadIndex('drive-gdrive')
  const pathOf = name => ix.searchIndex(idx, name, { limit: 5 }).hits.find(h => h.name === name)?.path
  assert.equal(pathOf('Extrait Kbis 2025.pdf'), '/pro@exemple.fr/Mon Drive/Administratif/Société/Extrait Kbis 2025.pdf')
  assert.equal(pathOf('Kbis client partagé.pdf'), '/pro@exemple.fr/Partagés avec moi/Kbis client partagé.pdf') // parent invisible
  assert.equal(pathOf('Invoice perso.pdf'), '/perso@exemple.fr/Mon Drive/Invoice perso.pdf')
  assert.equal(ix.searchIndex(idx, 'ancien').total, 0)
  assert.deepEqual(idx.meta.gdrive[A].pageToken, '2')
})

test('Google Drive : la recherche du panneau passe par l\'index (même forme que la recherche en direct)', async () => {
  const r = await lib.searchSource(cfg, 'gdrive', 'kbis')
  assert.ok(r.index)
  assert.deepEqual(r.entries.map(e => [e.name, e.match]), [
    ['Kbis client partagé.pdf', 'name'], ['Extrait Kbis 2025.pdf', 'name'], ['Brief Kbis', 'name'],
  ])
  const e = r.entries[1]
  assert.deepEqual([e.source, e.kind, e.ref, e.account, e.accountEmail, e.id, e.type, e.size], ['gdrive', 'file', `${A}:fK25`, A, 'pro@exemple.fr', 'fK25', 'pdf', 1200])
  assert.equal(e.modified, Date.parse(iso('2025-05-02')))
  assert.equal(e.link, 'https://drive.google.com/file/d/fK25')
  assert.equal(e.downloadLink, 'https://drive.google.com/uc?id=fK25&export=download')
  assert.equal(e.location, '/pro@exemple.fr/Mon Drive/Administratif/Société')
  assert.equal(r.entries[2].downloadLink, undefined) // Google Doc : pas de téléchargement direct
  assert.equal(lib.keyOf(e), `gdrive:${A}:fK25`)
  // Synonymes : « facture » trouve « Invoice » ; sous un dossier, sous Mon Drive d'un compte.
  assert.deepEqual((await lib.searchSource(cfg, 'gdrive', 'facture')).entries.map(x => x.name), ['Invoice perso.pdf', 'Facture mars.pdf'])
  assert.deepEqual((await lib.search(cfg, 'gdrive', `${A}:dSoc`, 'kbis')).entries.map(x => x.name), ['Extrait Kbis 2025.pdf'])
  assert.deepEqual((await lib.search(cfg, 'gdrive', `${B}:root`, 'facture')).entries.map(x => x.name), ['Invoice perso.pdf'])
})

test('Google Drive : rien de changé, un seul appel ; puis renommé, déplacé, mis à la corbeille, ajouté', async () => {
  const quiet = await lib.refreshDrive(cfg, 'gdrive')
  assert.equal(quiet.mode, 'incremental')
  assert.deepEqual([quiet.calls, quiet.touched], [1, 0])
  const files = G.files[A]
  files.find(f => f.id === 'fFac').name = 'Facture mars (payée).pdf'
  files.find(f => f.id === 'dSoc').parents = ['root'] // dossier déplacé : son contenu suit
  files.find(f => f.id === 'fDoc').trashed = true
  files.push({ id: 'fNew', name: 'K-bis novembre 2026.pdf', mimeType: 'application/pdf', parents: ['dSoc'], size: 5, modifiedTime: iso('2026-11-29') })
  G.changes[A].push({ fileId: 'fFac' }, { fileId: 'dSoc' }, { fileId: 'fDoc' }, { fileId: 'fNew' }, { fileId: 'disparu', removed: true })
  saveG()
  const r = await lib.refreshDrive(cfg, 'gdrive')
  assert.equal(r.mode, 'incremental')
  assert.deepEqual([r.calls, r.touched, r.added, r.updated, r.removed], [1, 5, 1, 2, 1])
  const idx = ix.loadIndex('drive-gdrive')
  assert.deepEqual(ix.searchIndex(idx, 'kbis', { kind: 'file' }).hits.map(h => h.path), [
    '/pro@exemple.fr/Mon Drive/Société/K-bis novembre 2026.pdf',
    '/pro@exemple.fr/Partagés avec moi/Kbis client partagé.pdf',
    '/pro@exemple.fr/Mon Drive/Société/Extrait Kbis 2025.pdf',
  ])
  assert.deepEqual(ix.searchIndex(idx, 'payée').hits.map(h => h.name), ['Facture mars (payée).pdf'])
  assert.equal(idx.meta.gdrive[A].pageToken, '7')
})

test('Google Drive : jeton refusé → exploration complète ; approbation demandée → arrêt, sans boucle', async () => {
  G.changes[A] = [] // le jeton gardé (7) n'existe plus
  saveG()
  assert.equal((await lib.refreshDrive(cfg, 'gdrive')).mode, 'full')
  G.paused = true
  saveG()
  await assert.rejects(lib.refreshDrive(cfg, 'gdrive', { full: true }), { code: 'approval_required' })
  const st = lib.indexStatus(cfg, gdrive())
  assert.match(st.blocked.message, /approbation/)
  assert.ok(st.exists) // l'ancien index reste utilisable
  assert.deepEqual((await lib.refreshDue(cfg, { now: Date.now() + 2 * 86400e3 })).map(r => r.drive).includes('gdrive'), false) // le minuteur n'insiste pas
  delete G.paused
  saveG()
  await lib.refreshDrive(cfg, 'gdrive') // à la main : le blocage est levé
  assert.equal(lib.indexStatus(cfg, gdrive()).blocked, undefined)
})

test('recherche dans tous les drives à la fois : meilleur rang, puis le plus récent ; chaque résultat porte son drive', async () => {
  await lib.refreshDrive(cfg, 'kdrive', { full: true })
  await lib.refreshDrive(cfg, 'vps')
  const r = lib.searchIndexes(cfg, 'facture')
  assert.deepEqual(r.results.map(x => [x.drive.id, x.hit.name, x.hit.match]), [
    ['vps', 'Facture VPS kbis.txt', 'name'], // fichier créé aujourd'hui
    ['kdrive', 'Facture kDrive novembre.pdf', 'name'],
    ['gdrive', 'Invoice perso.pdf', 'name'],
    ['gdrive', 'Facture mars (payée).pdf', 'name'],
  ])
  const latest = lib.searchIndexes(cfg, 'kbis', { latest: true, ext: 'pdf' })
  assert.deepEqual(latest.results.map(x => [x.drive.id, x.hit.name]), [['gdrive', 'K-bis novembre 2026.pdf']])
  assert.deepEqual(lib.searchIndexes(cfg, 'kbis', { drives: ['kdrive'] }).results.map(x => x.hit.name), ['KBIS Exemple SAS - Décembre 2022.pdf'])
})

test('chaque type de source a un indexeur ; un connecteur nouveau est indexé et cherchable sans code propre', async () => {
  const { CONNECTORS } = await import('../core/sources.mjs')
  for (const connector of Object.keys(CONNECTORS)) {
    const x = lib.indexerFor({ id: 'x', connector })
    for (const fn of ['cfg', 'available', 'key', 'refresh', 'entry']) assert.equal(typeof x[fn], 'function', `${connector}.${fn}`)
  }
  assert.deepEqual(lib.SPECIFIC_INDEXERS.sort(), ['google-executor', 'kdrive-api', 'rclone', 'server-folder'])
  assert.equal(lib.indexerFor({ connector: 'inconnu' }), lib.GENERIC_INDEXER)

  // Une source qui ne sait que lister (pas de recherche en direct), avec pages et sous-dossiers.
  const tree = { '': [['Archives', 'dir'], ['Kbis 2019.pdf', 'file']], Archives: [['Kbis 2018.pdf', 'file'], ['Notes', 'dir']], 'Archives/Notes': [['kbis-notes.txt', 'file']] }
  CONNECTORS['test-list'] = { label: 'Source de test', make: drive => ({
    caps: { bytes: false, search: false, recent: false, thumbnail: false, share: false, editor: false },
    info: async () => ({}),
    async list(c, where, page) {
      const all = (tree[where] || []).map(([name, kind], i) => ({ source: drive.id, kind, name, ref: where ? `${where}/${name}` : name, modified: Date.parse(`201${8 + (i % 2)}-01-01`) }))
      const half = Math.ceil(all.length / 2)
      return page ? { entries: all.slice(half) } : { entries: all.slice(0, half), next: all.length > half ? 'p2' : null }
    },
  }) }
  const list = { version: 1, drives: lib.readDrives() }
  list.drives.push({ id: 'archives', name: 'Archives test', icon: { type: 'icon', name: 'box' }, color: null, connector: 'test-list', settings: {}, hidden: false })
  writeFileSync(path.join(dirs.config, 'drives.json'), JSON.stringify(list))
  const st = lib.indexStatus(cfg, lib.readDrives().find(d => d.id === 'archives'))
  assert.deepEqual([st.enabled, st.method], [true, lib.GENERIC_INDEXER.label])
  await assert.rejects(lib.search(cfg, 'archives', undefined, 'kbis'), { code: 'not_supported' }) // sans index, pas de recherche
  const r = await lib.refreshDrive(cfg, 'archives')
  assert.deepEqual([r.files, r.dirs, r.calls], [3, 2, 5]) // 3 dossiers listés : 2 pages, 2 pages, 1 page
  const s = await lib.searchSource(cfg, 'archives', 'kbis')
  assert.ok(s.index)
  assert.deepEqual(s.entries.map(e => [e.source, e.ref, e.location, e.match]), [
    ['archives', 'Kbis 2019.pdf', 'Archives test', 'name'],
    ['archives', 'Archives/Kbis 2018.pdf', 'Archives test › Archives', 'name'],
    ['archives', 'Archives/Notes/kbis-notes.txt', 'Archives test › Archives › Notes', 'name'],
  ])
  assert.deepEqual((await lib.search(cfg, 'archives', 'Archives/Notes', 'kbis')).entries.map(e => e.ref), ['Archives/Notes/kbis-notes.txt'])
  assert.ok(lib.searchIndexes(cfg, 'kbis').results.some(x => x.drive.id === 'archives'))
})

test('CLI : drive-index cherche dans tous les drives, kdrive-index reste sur le kDrive', async () => {
  const run = (bin, ...a) => new Promise(resolve => execFile(path.join(HERE, '..', 'bin', bin), a, { encoding: 'utf8', env: process.env, timeout: 20000 },
    (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })))
  const all = JSON.parse((await run('drive-index', 'search', 'facture', '--json')).stdout)
  assert.deepEqual(all.map(x => x.drive), ['vps', 'kdrive', 'gdrive', 'gdrive'])
  assert.ok(all.every(x => x.driveName && x.path && x.date))
  const text = await run('drive-index', 'search', 'facture')
  assert.match(text.stdout.split('\n')[0], /^\d{4}-\d{2}-\d{2} .* VPS +\/.*Facture VPS kbis\.txt$/)
  assert.match((await run('drive-index', '--help')).stdout.split('\n')[0], /drive-index search "<requête>" .*tous les drives/)
  const k = JSON.parse((await run('kdrive-index', 'search', 'kbis', '--latest', '--json')).stdout)
  assert.deepEqual([k.drive, k.id, k.name], ['kdrive', 511, 'KBIS Exemple SAS - Décembre 2022.pdf'])
  assert.match((await run('kdrive-index', 'search', 'kbis')).stdout, /^2022-12-15 .* id 511 /)
  const latest = JSON.parse((await run('drive-index', 'search', 'kbis', '--latest', '--json', '--ext', 'pdf')).stdout)
  assert.deepEqual([latest.drive, latest.name], ['gdrive', 'K-bis novembre 2026.pdf'])
  assert.equal((await run('drive-index', 'search', 'kbis', '--drive', 'inconnu')).status, 2)
})
