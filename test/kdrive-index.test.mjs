// Index de recherche des drives : recherche (classement, accents, synonymes, --latest), exploration et mise à jour
// du kDrive contre le faux serveur, réglages drive par drive (désactiver efface, fréquence, dossiers du serveur),
// et retour à la recherche en direct quand l'index manque, est désactivé ou périmé. Sans réseau.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { startFakeKdrive } from '../fakes/kdrive.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-index-'))
const dirs = { config: path.join(tmp, 'config'), state: path.join(tmp, 'state'), cache: path.join(tmp, 'cache'), index: path.join(tmp, 'index') }
mkdirSync(dirs.config, { recursive: true })
Object.assign(process.env, {
  FB_CONFIG_DIR: dirs.config, FB_STATE_DIR: dirs.state, FB_CACHE_DIR: dirs.cache, FB_INDEX_DIR: dirs.index,
  FB_KDRIVE_FAKE: '1', FB_KDRIVE_GAP_MS: '0',
})

const ts = d => Math.floor(Date.parse(d) / 1000)

// ---------- Recherche, sur un index fabriqué à la main ----------

// [id, parent, dossier, nom, taille, modifié, ajouté, mime]
const DATA = {
  meta: { v: 1, driveId: '42', refreshedAt: Date.now() },
  anchors: {},
  items: [
    [9, 1, 1, 'Private', null, ts('2026-11-01'), null, null],
    [100, 9, 1, 'Dossier Alice', null, ts('2026-11-01'), null, null],
    [101, 100, 1, 'Administratif', null, ts('2026-01-01'), null, null],
    [102, 100, 1, 'Société', null, ts('2025-06-01'), null, null],
    [103, 100, 1, 'Kbis anciens', null, ts('2027-01-01'), null, null],
    [1001, 101, 0, 'KBIS Exemple SAS - Décembre 2022.pdf', 245000, ts('2022-12-15'), ts('2022-12-15'), 'application/pdf'],
    [1002, 102, 0, "Extrait d'immatriculation 2025.pdf", 120000, ts('2025-05-02'), ts('2025-05-02'), 'application/pdf'],
    [1003, 101, 0, 'K-bis mars 2024.PDF', 99000, ts('2024-03-10'), ts('2024-03-10'), 'application/pdf'],
    [1004, 101, 0, 'Invoice - Acme.pdf', 5000, ts('2026-02-01'), ts('2026-02-01'), 'application/pdf'],
    [1005, 103, 0, 'scan.pdf', 8000, ts('2026-10-01'), ts('2026-10-01'), 'application/pdf'],
    [1006, 101, 0, 'kbis-export.csv', 300, ts('2023-01-01'), ts('2023-01-01'), 'text/csv'],
    [1007, 102, 0, 'Devis tournage.docx', 7000, ts('2026-03-01'), ts('2026-03-01'), null],
    [1008, 102, 0, 'Quotation - Globex.pdf', 7000, ts('2026-11-20'), ts('2026-11-20'), 'application/pdf'],
    [1009, 9, 0, 'Projet Kiosque Hibiscus.rar', 9000, ts('2026-11-25'), ts('2026-11-25'), null], // « k » + « bis » : jamais « kbis »
  ],
}
let ix
before(async () => { ix = await import('../core/index-engine.mjs') })
const idx = () => ix.buildIndex(DATA)
const ids = r => r.hits.map(h => h.id)

test('pliage : sans accents, sans casse, sans séparateurs', () => {
  assert.equal(ix.fold('ÉCOLE Société Œuvre'), 'ecole societe oeuvre')
  assert.equal(ix.compact('K-bis'), 'kbis')
  assert.equal(ix.compact("Extrait d'Immatriculation"), 'extraitdimmatriculation')
})

test('synonymes : variantes de la requête', () => {
  const v = ix.queryVariants('kbis').map(x => x.join(' '))
  assert.ok(v.includes('kbis') && v.includes('extrait dimmatriculation') && v.includes('extrait kbis'))
  assert.deepEqual(ix.queryVariants('extrait kbis')[0], ['extrait', 'kbis'])
  assert.ok(ix.queryVariants('facture 2026').some(x => x.join(' ') === 'invoice 2026'))
  assert.ok(ix.queryVariants('devis').some(x => x.join(' ') === 'quotation'))
  assert.deepEqual(ix.queryVariants('   '), [])
  assert.deepEqual(ix.queryVariants('k bis')[0], ['kbis']) // une lettre seule se colle au mot suivant
})

test('classement : nom avant chemin, puis le plus récent d\'abord', () => {
  const r = ix.searchIndex(idx(), 'kbis')
  // Noms (dossier compris, synonymes compris) du plus récent au plus ancien, puis le fichier trouvé par son dossier.
  assert.deepEqual(ids(r), [103, 1002, 1003, 1006, 1001, 1005])
  assert.deepEqual(r.hits.map(h => h.match), ['name', 'name', 'name', 'name', 'name', 'path'])
  assert.equal(r.hits[4].path, '/Private/Dossier Alice/Administratif/KBIS Exemple SAS - Décembre 2022.pdf')
  assert.equal(r.hits[4].modified, '2022-12-15')
  assert.equal(r.total, 6)
})

test('accents et casse ignorés, dans les noms et dans les chemins', () => {
  assert.deepEqual(ids(ix.searchIndex(idx(), 'DECEMBRE')), [1001])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'décembre exemple')), [1001])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'societe', { kind: 'file' })), [1008, 1007, 1002])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'alice administratif kbis', { kind: 'file' })), [1003, 1006, 1001])
})

test('synonymes dans la recherche', () => {
  assert.deepEqual(ids(ix.searchIndex(idx(), 'facture')), [1004])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'devis', { kind: 'file' })), [1008, 1007])
  assert.deepEqual(ids(ix.searchIndex(idx(), "extrait d'immatriculation", { ext: 'pdf' })), [1002, 1003, 1001, 1005])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'k-bis', { ext: 'pdf' })), [1002, 1003, 1001, 1005])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'K bis', { ext: 'pdf' })), [1002, 1003, 1001, 1005])
})

test('--latest : le fichier le plus récent parmi les meilleurs, jamais un dossier', () => {
  const r = ix.searchIndex(idx(), 'kbis', { latest: true })
  assert.deepEqual(ids(r), [1002])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'kbis', { latest: true, ext: 'csv' })), [1006])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'introuvable', { latest: true })), [])
})

test('filtres : extensions, limite, dossier', () => {
  assert.deepEqual(ids(ix.searchIndex(idx(), 'kbis', { ext: '.CSV' })), [1006])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'kbis', { limit: 2 })), [103, 1002])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'kbis', { under: 101 })), [1003, 1006, 1001])
  assert.deepEqual(ids(ix.searchIndex(idx(), 'kbis', { kind: 'dir' })), [103])
  assert.throws(() => ix.searchIndex(idx(), ' - '), { code: 'bad_query' })
})

// ---------- Exploration et mise à jour, contre le faux kDrive ----------

const file = (id, name, date, extra = {}) => ({ id, name, type: 'file', size: 1000 + id, mime_type: 'application/pdf', last_modified_at: ts(date), ...extra })
const TREE = {
  id: 500, name: 'Démo', type: 'dir', last_modified_at: ts('2026-01-01'), children: [
    { id: 510, name: 'Administratif', type: 'dir', last_modified_at: ts('2026-01-01'), children: [
      file(511, 'KBIS Exemple SAS - Décembre 2022.pdf', '2022-12-15', { content: 'kbis' }),
      file(512, 'Facture 12.pdf', '2026-02-01', { content: 'voir le kbis joint' }), // « kbis » dans le texte seulement
      file(513, 'Extrait Kbis 2026.pdf', '2026-06-01'),
    ] },
    { id: 520, name: 'Projets', type: 'dir', last_modified_at: ts('2026-01-01'), children: [file(521, 'brief.md', '2026-01-05')] },
  ],
}

let kd, cfg, lib
before(async () => {
  kd = await startFakeKdrive({ tree: TREE, token: 'jeton-de-test' })
  writeFileSync(path.join(dirs.config, 'kdrive-token'), 'jeton-de-test\n', { mode: 0o600 })
  // Tout drive est indexé par défaut : le VPS pointe sur un dossier de test, Google Drive sur le faux Executor.
  mkdirSync(path.join(tmp, 'projets'), { recursive: true })
  const gd = path.join(tmp, 'gdrive.json')
  writeFileSync(gd, JSON.stringify({ accounts: [{ id: 'acc_00000000-0000-4000-8000-000000000001', email: 'studio@exemple.fr' }],
    files: { 'acc_00000000-0000-4000-8000-000000000001': [{ id: 'g1', name: 'Facture Kbis Drive.pdf', mimeType: 'application/pdf', parents: ['root'], size: 9, modifiedTime: '2026-03-01T10:00:00Z' }] } }))
  process.env.FB_FAKE_GDRIVE = gd
  writeFileSync(path.join(dirs.config, 'config.json'), JSON.stringify({ driveId: '1234567', kdriveRoot: 500, kdriveRootName: 'Démo', kdriveApi: kd.url,
    vpsRoots: [path.join(tmp, 'projets')], vpsDefault: path.join(tmp, 'projets'), executorBin: path.join(HERE, '..', 'fakes', 'executor.mjs') }))
  lib = await import('../core/lib.mjs')
  cfg = lib.loadConfig()
})
after(async () => { await kd?.close(); rmSync(tmp, { recursive: true, force: true }) })

const gz = f => JSON.parse(zlib.gunzipSync(readFileSync(f)).toString('utf8'))
const ungz = (f, data) => writeFileSync(f, zlib.gzipSync(JSON.stringify(data)), { mode: 0o600 })

const KEY = 'kdrive-1234567'

test('sans index : la recherche passe par l\'API en ligne', async () => {
  const st = lib.indexStatus(cfg, lib.readDrives().find(d => d.id === 'kdrive'))
  assert.deepEqual([st.supported, st.enabled, st.every, st.exists], [true, true, 'daily', false]) // kDrive : activé par défaut, une fois par jour
  const r = await lib.search(cfg, 'kdrive', undefined, 'kbis')
  assert.equal(r.index, undefined)
  assert.ok(r.entries.some(e => e.id === 512 && e.match === 'content'))
})

test('exploration complète : tout le drive, chemins, fichier en 600', async () => {
  const r = await lib.refreshDrive(cfg, 'kdrive', { full: true })
  assert.equal(r.mode, 'full')
  assert.equal(r.files, 4)
  assert.equal(r.dirs, 2)
  assert.deepEqual(r.expected, { count: 6, files: 4, directories: 2 })
  const f = ix.indexFile(KEY)
  assert.equal(statSync(f).mode & 0o777, 0o600)
  assert.equal(statSync(dirs.index).mode & 0o777, 0o700)
  const st = lib.drivesView().find(d => d.id === 'kdrive').index
  assert.deepEqual([st.exists, st.usable, st.stats.files, st.running], [true, true, 4, false])
  assert.ok(st.bytes > 0)
  const hit = ix.searchIndex(ix.loadIndex(KEY), 'kbis', { latest: true }).hits[0]
  assert.equal(hit.id, 513)
  assert.equal(hit.path, '/Private/Démo/Administratif/Extrait Kbis 2026.pdf')
})

test('index à jour : la recherche du panneau l\'utilise (noms, du plus récent au plus ancien), même forme de résultat', async () => {
  const r = await lib.search(cfg, 'kdrive', undefined, 'kbis')
  assert.ok(r.index?.refreshedAt)
  assert.deepEqual(r.entries.map(e => e.id), [513, 511])
  const e = r.entries[0]
  assert.equal(e.source, 'kdrive')
  assert.equal(e.ref, '513')
  assert.equal(e.kind, 'file')
  assert.equal(e.path, '/Private/Démo/Administratif/Extrait Kbis 2026.pdf')
  assert.equal(e.location, '/Private/Démo/Administratif')
  assert.equal(e.modified, ts('2026-06-01') * 1000)
  assert.equal(e.type, 'pdf')
  assert.equal(e.match, 'name')
  assert.equal(e.link, 'https://kdrive.infomaniak.com/app/drive/1234567/redirect/513')
  assert.ok((await lib.searchSource(cfg, 'kdrive', 'kbis')).index)
  // Dans un sous-dossier seulement ; rien dans l'index : recherche en direct.
  assert.equal((await lib.search(cfg, 'kdrive', '520', 'kbis')).index, undefined)
  assert.deepEqual((await lib.search(cfg, 'kdrive', '520', 'brief')).entries.map(e => e.id), [521])
})

test('mise à jour par l\'activité : renommé, supprimé, ajouté', async () => {
  const now = Math.floor(Date.now() / 1000)
  const n = kd.byId.get(511)
  kd.byId.set(511, { ...n, name: 'KBIS 2022 (ancien).pdf', last_modified_at: now })
  kd.byId.delete(521)
  kd.byId.set(530, { id: 530, name: 'K-bis novembre 2026.pdf', type: 'file', size: 10, parent_id: 510, path: '/Private/Démo/Administratif/K-bis novembre 2026.pdf', last_modified_at: now + 1 })
  kd.activities.push(
    { id: 1, created_at: now, action: 'file_rename', file_id: 511 },
    { id: 2, created_at: now, action: 'file_trash', file_id: 521 },
    { id: 3, created_at: now, action: 'file_create', file_id: 530 },
    { id: 4, created_at: now, action: 'file_access', file_id: 513 },
  )
  const r = await lib.refreshDrive(cfg, 'kdrive')
  assert.equal(r.mode, 'incremental')
  assert.deepEqual([r.touched, r.added, r.updated, r.removed], [3, 1, 1, 1])
  assert.equal(r.files, 4)
  const idx = ix.loadIndex(KEY)
  assert.deepEqual(ix.searchIndex(idx, 'kbis').hits.map(h => [h.id, h.name]),
    [[530, 'K-bis novembre 2026.pdf'], [511, 'KBIS 2022 (ancien).pdf'], [513, 'Extrait Kbis 2026.pdf']])
  assert.equal(ix.searchIndex(idx, 'brief').total, 0)
})

test('fréquence : refreshDue ne met à jour que les index dont le tour est venu', async () => {
  // Premier passage : les drives jamais indexés (VPS, Google Drive) ; le kDrive vient de l'être.
  assert.deepEqual((await lib.refreshDue(cfg)).map(r => [r.drive, r.mode]), [['vps', 'full'], ['gdrive', 'full']])
  assert.deepEqual(await lib.refreshDue(cfg), []) // tous à jour, une fois par jour
  assert.deepEqual((await lib.refreshDue(cfg, { now: Date.now() + 86400e3 })).map(r => [r.drive, r.mode]),
    [['kdrive', 'incremental'], ['vps', 'full'], ['gdrive', 'incremental']])
  const st = await lib.setIndex(cfg, 'kdrive', { every: 'weekly' })
  assert.equal(st.every, 'weekly')
  assert.equal(lib.readDrives().find(d => d.id === 'kdrive').index.every, 'weekly')
  assert.deepEqual((await lib.refreshDue(cfg, { now: Date.now() + 2 * 86400e3 })).map(r => r.drive), ['vps', 'gdrive']) // le kDrive attend sa semaine
  await assert.rejects(lib.setIndex(cfg, 'kdrive', { every: 'toujours' }), { code: 'bad_request' })
})

test('index périmé (plus de deux fois sa fréquence) : retour à la recherche en direct', async () => {
  const f = ix.indexFile(KEY)
  const data = gz(f)
  data.meta.refreshedAt = Date.now() - 15 * 86400e3 // hebdomadaire : utilisable 14 jours
  await ix.writeIndex(KEY, data)
  const st = lib.indexStatus(cfg, lib.readDrives().find(d => d.id === 'kdrive'))
  assert.equal(st.usable, false)
  const r = await lib.search(cfg, 'kdrive', undefined, 'kbis')
  assert.equal(r.index, undefined)
  assert.ok(r.entries.some(e => e.match === 'content'))
  // Index abîmé : ignoré aussi.
  writeFileSync(f, 'pas du gzip')
  assert.equal((await lib.search(cfg, 'kdrive', undefined, 'kbis')).index, undefined)
  await lib.refreshDrive(cfg, 'kdrive', { full: true })
})

test('désactiver efface l\'index ; la recherche repasse en direct ; réactiver le reconstruit', async () => {
  assert.ok(existsSync(ix.indexFile(KEY)))
  const st = await lib.setIndex(cfg, 'kdrive', { enabled: false })
  assert.deepEqual([st.enabled, st.exists], [false, false])
  assert.ok(!existsSync(ix.indexFile(KEY)))
  assert.equal((await lib.search(cfg, 'kdrive', undefined, 'kbis')).index, undefined)
  await assert.rejects(lib.refreshDrive(cfg, 'kdrive'), { code: 'disabled' })
  assert.equal((await lib.setIndex(cfg, 'kdrive', { enabled: true, every: 'daily' })).enabled, true)
  await lib.refreshDrive(cfg, 'kdrive')
  assert.ok((await lib.search(cfg, 'kdrive', undefined, 'kbis')).index)
})

test('dossiers du serveur : chemins absolus, dossiers cachés exclus', async () => {
  const root = path.join(tmp, 'projets')
  mkdirSync(path.join(root, 'Société', 'Kbis'), { recursive: true })
  mkdirSync(path.join(root, '.secret'))
  mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true })
  writeFileSync(path.join(root, 'Société', 'Kbis', 'scan.pdf'), 'x')
  writeFileSync(path.join(root, 'Société', 'Extrait K-bis 2026.pdf'), 'x')
  writeFileSync(path.join(root, '.secret', 'kbis.pdf'), 'x')
  writeFileSync(path.join(root, 'node_modules', 'x', 'kbis.js'), 'x')
  const real = realpathSync(root)
  assert.equal(lib.indexStatus(cfg, lib.readDrives().find(d => d.id === 'vps')).enabled, true) // activé par défaut, comme tout drive
  const r = await lib.refreshDrive(cfg, 'vps')
  assert.equal(r.files, 2)
  const s = await lib.search(cfg, 'vps', undefined, 'kbis')
  assert.ok(s.index)
  // Noms d'abord (le fichier, daté, avant le dossier, sans date), puis le fichier trouvé par son dossier.
  assert.deepEqual(s.entries.map(e => [e.source, e.kind, e.path, e.match]), [
    ['vps', 'file', path.join(real, 'Société', 'Extrait K-bis 2026.pdf'), 'name'],
    ['vps', 'dir', path.join(real, 'Société', 'Kbis'), 'name'],
    ['vps', 'file', path.join(real, 'Société', 'Kbis', 'scan.pdf'), 'path'],
  ])
  assert.ok(s.entries.every(e => !e.path.includes('.secret') && !e.path.includes('node_modules')))
  assert.equal(s.entries.find(e => e.name === 'scan.pdf').match, 'path')
  assert.equal(s.entries.find(e => e.name === 'scan.pdf').location, path.join(real, 'Société', 'Kbis'))
  // Sous un dossier.
  assert.deepEqual((await lib.search(cfg, 'vps', path.join(real, 'Société', 'Kbis'), 'scan')).entries.map(e => e.name), ['scan.pdf'])
  await lib.setIndex(cfg, 'vps', { enabled: false })
})

test('pathItems : chemins → éléments, dossiers créés au passage', () => {
  const b = ix.pathItems()
  b.add({ path: 'a/b/c.pdf', size: 3, modified: 10 })
  b.add({ path: 'a/b', dir: true, modified: 5 })
  b.add({ path: 'd.txt', size: 1 })
  const idx = ix.buildIndex({ meta: {}, anchors: b.anchors, items: b.items })
  assert.deepEqual(ix.searchIndex(idx, 'c').hits.map(h => h.path), ['/a/b/c.pdf'])
  assert.equal(idx.items.find(i => i.name === 'b').modified, 5)
  assert.deepEqual(ix.searchIndex(idx, 'pdf', { under: p => p.startsWith('/a/b/') }).hits.map(h => h.name), ['c.pdf'])
})

test('CLI : --help, recherche JSON --latest, état, activer et désactiver', async () => {
  const bin = path.join(HERE, '..', 'bin', 'kdrive-index')
  // Asynchrone : le faux kDrive tourne dans ce processus et doit pouvoir répondre à la CLI.
  const run = (...a) => new Promise(resolve => execFile(bin, a, { encoding: 'utf8', env: process.env, timeout: 20000 },
    (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })))
  const help = await run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout.split('\n')[0], /^Usage : .*kdrive-index search "<requête>" .*--latest/)
  await ix.deleteIndexFiles(KEY)
  const missing = await run('search', 'kbis')
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /index absent/)
  assert.equal((await run('refresh', '--drive', 'kdrive', '--full')).status, 0)
  const latest = await run('search', 'k bis', '--latest', '--json')
  assert.equal(latest.status, 0, latest.stderr)
  const j = JSON.parse(latest.stdout)
  assert.equal(j.id, 530)
  assert.equal(j.drive, 'kdrive')
  assert.equal(j.date, new Date().toISOString().slice(0, 10))
  assert.equal(j.path, '/Private/Démo/Administratif/K-bis novembre 2026.pdf')
  const list = await run('search', 'kbis', '--ext', 'pdf')
  assert.match(list.stdout.split('\n')[0], /^\d{4}-\d{2}-\d{2} .* id 530 .*K-bis novembre 2026\.pdf$/)
  assert.equal(JSON.parse((await run('search', 'rien du tout', '--latest', '--json')).stdout), null)
  assert.equal((await run('search')).status, 2)
  const st = await run('status')
  assert.match(st.stdout, /kdrive \(kDrive\) : index activé, une fois par jour/)
  assert.match(st.stdout, /gdrive \(Google Drive\) : index activé/)
  assert.match((await run('enable', 'vps', '--every', 'weekly')).stdout, /vps : index activé, une fois par semaine/)
  assert.equal((await run('refresh', '--due')).status, 0)
  assert.match((await run('search', 'scan', '--drive', 'vps', '--json')).stdout, /scan\.pdf/)
  assert.match((await run('disable', 'vps')).stdout, /désactivé et effacé/)
  assert.equal((await run('search', 'scan', '--drive', 'vps')).status, 2)
  assert.equal((await run('enable', 'gdrive')).status, 0)
})
