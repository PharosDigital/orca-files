// Drives de l'utilisateur : registre, connecteur rclone (avec un vrai serveur WebDAV local protégé par mot de
// passe, servi par rclone), dossiers du serveur, apparence, ordre, masquage, retrait, connexion par compte.
// Les tests rclone sont sautés si rclone n'est pas installé (FB_TEST_RCLONE pour un autre chemin).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const BIN = process.env.FB_TEST_RCLONE || path.join(os.homedir(), '.local', 'share', 'file-browser-tools', 'rclone', 'rclone')
const skip = existsSync(BIN) ? false : 'rclone absent'

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'fb-drives-')))
const data = path.join(tmp, 'koofr-like')
mkdirSync(path.join(data, 'Clients', 'Arlo'), { recursive: true })
writeFileSync(path.join(data, 'Clients', 'Arlo', 'brief arlo.md'), '# Brief Arlo\n\nCampagne printemps.\n')
const bin = Buffer.alloc(3000, 0).map((_, i) => i % 251)
writeFileSync(path.join(data, 'Clients', 'logo.png'), bin)
writeFileSync(path.join(data, 'notes.txt'), 'rien')
const folder = path.join(tmp, 'projets-clients')
mkdirSync(path.join(folder, 'Nova'), { recursive: true })
writeFileSync(path.join(folder, 'Nova', 'devis.md'), '# Devis Nova\n')

process.env.FB_CONFIG_DIR = path.join(tmp, 'config')
process.env.FB_STATE_DIR = path.join(tmp, 'state')
process.env.FB_CACHE_DIR = path.join(tmp, 'cache')
process.env.FB_INDEX_DIR = path.join(tmp, 'index') // jamais les index réels
delete process.env.FB_PERSIST
process.env.FB_LANG = 'fr' // textes remis aux agents vérifiés en français (l'anglais : test dédié)
const fb = await import('../core/lib.mjs')
const cfg = { ...fb.loadConfig(), executorBin: path.join(tmp, 'pas-d-executor'), vpsRoots: [tmp], vpsDefault: tmp, rclone: { bin: BIN, allowLocalAddresses: true } }
mkdirSync(process.env.FB_CONFIG_DIR, { recursive: true, mode: 0o700 })

// Serveur WebDAV local, avec identifiant et mot de passe : un vrai service distant, en miniature.
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
let dav = null
async function startDav() {
  const port = await freePort()
  const child = spawn(BIN, ['serve', 'webdav', data, '--addr', `127.0.0.1:${port}`, '--user', 'studio', '--pass', 'mot-de-passe-test'], { stdio: 'ignore', env: { ...process.env, RCLONE_CONFIG: '/dev/null' } })
  for (let i = 0; i < 50; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)
    if (up) return { child, url: `http://127.0.0.1:${port}/` }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('WebDAV de test : pas démarré')
}
after(() => { dav?.child.kill(); fb.stopControl(); fb.oauthCancel() })

test('sans drives.json : le serveur, plus kDrive et Google Drive masqués tant qu\'ils ne sont pas configurés', () => {
  // kDrive et Google Drive non configurés ici : présents (fichiers joints valides) mais masqués, et proposés à l'ajout.
  const executor = existsSync(fb.loadConfig().executorBin) // Executor installé sur la machine de test : Google Drive visible
  assert.deepEqual(fb.readDrives().map(d => [d.id, d.connector, d.hidden]), [['kdrive', 'kdrive-api', true], ['vps', 'server-folder', false], ['gdrive', 'google-executor', !executor]])
  assert.deepEqual(fb.SOURCES, ['kdrive', 'vps', 'gdrive'])
  assert.deepEqual(fb.connectorsView().map(c => [c.id, c.addable]), [['kdrive-api', true], ['google-executor', !executor], ['server-folder', true], ['rclone', true]])
  assert.equal(fb.newDriveId('Koofr perso'), 'koofr-perso')
  assert.equal(fb.newDriveId('VPS'), 'vps-2')
  assert.equal(fb.newDriveId('Été 2026 !'), 'ete-2026')
  assert.equal(fb.newDriveId('2026'), 'drive-2026')
})

test('catalogue : services de rclone, sans disques locaux ni options qui lancent une commande', { skip }, async () => {
  const cat = await fb.rcloneCatalog(cfg)
  const types = cat.map(s => s.type)
  for (const t of ['koofr', 'onedrive', 'dropbox', 'webdav', 'sftp', 's3']) assert.ok(types.includes(t), t)
  for (const t of ['local', 'alias', 'union', 'crypt']) assert.ok(!types.includes(t), t)
  const sftp = cat.find(s => s.type === 'sftp')
  assert.ok(!sftp.options.some(o => o.name === 'ssh' || /_command$/.test(o.name)))
  assert.equal(cat.find(s => s.type === 'onedrive').oauth, true)
  assert.equal(cat.find(s => s.type === 'koofr').oauth, false)
  await assert.rejects(fb.setupStart(cfg, 'x-sftp', 'sftp', { host: 'h', ssh: 'touch /tmp/pwned' }), { code: 'bad_request' })
  await assert.rejects(fb.setupStart(cfg, 'x-local', 'local', {}), { code: 'bad_request' })
  await assert.rejects(fb.setupStart(cfg, 'x-dav', 'webdav', { url: 'http://a\nb' }), { code: 'bad_request' })
})

test('rclone : un drive WebDAV protégé, ajouté, parcouru, lu, joint et décrit à l\'agent', { skip }, async () => {
  dav = await startDav()
  const id = fb.newDriveId('Studio Koofr')
  assert.equal(id, 'studio-koofr')
  const st = await fb.setupStart(cfg, id, 'webdav', { url: dav.url, vendor: 'other', user: 'studio', pass: 'mot-de-passe-test' })
  assert.deepEqual(st, { done: true })
  // Mot de passe jamais en clair dans la configuration, fichier lisible par le seul propriétaire.
  const conf = path.join(process.env.FB_CONFIG_DIR, 'rclone.conf')
  assert.ok(!readFileSync(conf, 'utf8').includes('mot-de-passe-test'))
  assert.equal(statSync(conf).mode & 0o777, 0o600)
  // Un drive qui ne répond pas n'est pas ajouté.
  await assert.rejects(fb.addDrive(cfg, { connector: 'rclone', id: 'absent', name: 'Absent', icon: { type: 'icon', name: 'cloud' } }), { code: 'bad_request' })
  const drive = await fb.addDrive(cfg, { connector: 'rclone', id, name: 'Studio Koofr', icon: { type: 'logo', name: 'mono-koofr' }, color: '#2F9E44', settings: { type: 'webdav' } })
  assert.deepEqual(drive.icon, { type: 'logo', name: 'mono-koofr' })
  assert.equal(drive.color, '#2f9e44')
  assert.deepEqual(fb.SOURCES, ['kdrive', 'vps', 'gdrive', id])
  const info = (await fb.sourcesInfo(cfg)).find(s => s.id === id)
  assert.deepEqual([info.label, info.connector, info.caps.bytes, info.caps.search], ['Studio Koofr', 'rclone', true, 'name'])

  const root = await fb.list(cfg, id)
  assert.deepEqual(root.entries.map(e => [e.name, e.kind]).sort(), [['Clients', 'dir'], ['notes.txt', 'file']])
  assert.deepEqual(root.crumbs, [{ label: 'Studio Koofr', where: '' }])
  const sub = await fb.list(cfg, id, 'Clients/Arlo')
  assert.deepEqual(sub.crumbs.map(c => c.label), ['Studio Koofr', 'Clients', 'Arlo'])
  assert.equal(sub.parent, 'Clients')
  const e = sub.entries[0]
  assert.deepEqual([e.source, e.ref, e.location], [id, 'Clients/Arlo/brief arlo.md', 'Studio Koofr › Clients › Arlo'])
  await assert.rejects(fb.list(cfg, id, 'Clients/../..'), { code: 'bad_id' })

  const found = await fb.searchSource(cfg, id, 'ARLO')
  assert.deepEqual(found.entries.map(x => x.ref).sort(), ['Clients/Arlo', 'Clients/Arlo/brief arlo.md'])
  // Index de recherche : la recherche passe par lui dès qu'il existe (même forme de résultat).
  assert.deepEqual([fb.drivesView().find(d => d.id === id).index.enabled, fb.drivesView().find(d => d.id === id).index.method], [true, 'exploration complète du drive à chaque mise à jour (rclone)']) // activé par défaut, comme tout drive
  await fb.setIndex(cfg, id, { enabled: true, every: '6h' })
  const built = await fb.refreshDrive(cfg, id)
  assert.deepEqual([built.mode, built.files, built.dirs], ['full', 3, 2])
  const viaIndex = await fb.searchSource(cfg, id, 'ARLO')
  assert.ok(viaIndex.index)
  assert.deepEqual(viaIndex.entries.map(x => [x.source, x.ref, x.kind, x.location, x.match]).sort(), [
    [id, 'Clients/Arlo', 'dir', 'Studio Koofr › Clients', 'name'],
    [id, 'Clients/Arlo/brief arlo.md', 'file', 'Studio Koofr › Clients › Arlo', 'name'],
  ])
  assert.deepEqual((await fb.searchSource(cfg, id, 'clients png')).entries.map(x => [x.ref, x.match, x.size]), [['Clients/logo.png', 'path', 3000]])
  assert.deepEqual((await fb.search(cfg, id, 'Clients/Arlo', 'md')).entries.map(x => x.ref), ['Clients/Arlo/brief arlo.md'])
  await fb.setIndex(cfg, id, { enabled: false })
  assert.equal(fb.drivesView().find(d => d.id === id).index.exists, false)
  const pv = await fb.preview(cfg, id, 'Clients/Arlo/brief arlo.md')
  assert.equal(pv.kind, 'markdown')
  assert.match(pv.text, /Campagne printemps/)
  const parts = []
  for (let off = 0; off < bin.length; off += 1000) parts.push(Buffer.from((await fb.readRange(cfg, id, 'Clients/logo.png', off, 1000)).data, 'base64'))
  assert.deepEqual(Buffer.concat(parts), bin)

  const sel = await fb.addToSelection(cfg, [e], { trusted: true })
  assert.equal(fb.keyOf(sel.items[0]), `${id}:Clients/Arlo/brief arlo.md`)
  await fb.prefetch(cfg, sel.added)
  const local = await fb.localCopy(sel.items[0])
  assert.equal(readFileSync(local, 'utf8'), readFileSync(path.join(data, 'Clients', 'Arlo', 'brief arlo.md'), 'utf8'))
  const text = await fb.contextFor(cfg, await fb.readSelection())
  assert.match(text, /"source":"Studio Koofr"/)
  assert.ok(text.includes(JSON.stringify(local).slice(1, -1)))
  await fb.clearSelection()
  await assert.rejects(fb.provider(id).share(cfg, 'notes.txt', { create: true }), { code: 'not_supported' })
})

test('dossier du serveur : un drive par dossier, lu sur place, dossiers sensibles refusés', async () => {
  await assert.rejects(fb.addDrive(cfg, { connector: 'server-folder', name: 'Système', icon: { type: 'icon', name: 'server' }, settings: { roots: ['/etc'] } }), { code: 'outside_roots' })
  await assert.rejects(fb.addDrive(cfg, { connector: 'server-folder', name: 'Maison', icon: { type: 'icon', name: 'home' }, settings: { roots: [os.homedir()] } }), { code: 'outside_roots' })
  await assert.rejects(fb.addDrive(cfg, { connector: 'server-folder', name: 'Config', icon: { type: 'icon', name: 'lock' }, settings: { roots: [process.env.FB_CONFIG_DIR] } }), { code: 'outside_roots' })
  await assert.rejects(fb.addDrive(cfg, { connector: 'server-folder', name: 'Rien', icon: { type: 'icon', name: 'box' }, settings: { roots: [path.join(tmp, 'absent')] } }), { code: 'not_found' })
  const d = await fb.addDrive(cfg, { connector: 'server-folder', name: 'Projets clients', icon: { type: 'icon', name: 'briefcase' }, color: null, settings: { roots: [folder] } })
  assert.equal(d.id, 'projets-clients')
  const l = await fb.list(cfg, d.id)
  assert.deepEqual(l.entries.map(e => [e.name, e.source]), [['Nova', d.id]])
  const f = (await fb.list(cfg, d.id, path.join(folder, 'Nova'))).entries[0]
  assert.equal(f.source, d.id)
  await assert.rejects(fb.list(cfg, d.id, tmp), { code: 'outside_roots' })
  await fb.addToSelection(cfg, [f], { trusted: true })
  const text = await fb.contextFor(cfg, await fb.readSelection())
  assert.match(text, /"chemin":"[^"]*Nova\/devis\.md"/) // lu sur place, sans copie
  assert.ok(!text.includes('"copie_locale":'))
  await fb.clearSelection()
})

test('apparence, ordre, masquage et retrait (confirmation exigée)', { skip }, async () => {
  const id = 'studio-koofr'
  await fb.updateDrive(id, { name: 'Koofr Studio', icon: { type: 'icon', name: 'star' }, color: '#dc2626' })
  assert.equal(fb.SOURCE_NAME[id], 'Koofr Studio')
  await assert.rejects(fb.updateDrive(id, { icon: { type: 'logo', name: '<script>' } }), { code: 'bad_request' })
  await assert.rejects(fb.updateDrive(id, { color: 'red' }), { code: 'bad_request' })
  await fb.reorderDrives([id, 'projets-clients', 'vps', 'kdrive', 'gdrive'])
  assert.deepEqual(fb.SOURCES, [id, 'projets-clients', 'vps', 'kdrive', 'gdrive'])
  await fb.updateDrive('gdrive', { hidden: true })
  assert.ok(!(await fb.sourcesInfo(cfg)).some(s => s.id === 'gdrive'))
  assert.ok(!(await fb.searchAll(cfg, 'devis')).groups.some(g => g.source === 'gdrive'))
  assert.doesNotThrow(() => fb.provider('gdrive')) // masqué, mais les fichiers déjà joints restent lisibles
  await assert.rejects(fb.removeDrive(cfg, id), { code: 'confirm_required' })
  await fb.removeDrive(cfg, id, { confirm: true })
  assert.ok(!fb.SOURCES.includes(id))
  assert.ok(!readFileSync(path.join(process.env.FB_CONFIG_DIR, 'rclone.conf'), 'utf8').includes(`[fb-${id}]`))
  const mode = statSync(path.join(process.env.FB_CONFIG_DIR, 'drives.json')).mode & 0o777
  assert.equal(mode, 0o600)
})

test('rclone : options qui lisent les fichiers ou identifiants du serveur, et adresses internes, refusées', { skip }, async () => {
  const strict = { ...cfg, rclone: { bin: BIN } }
  const cat = await fb.rcloneCatalog(strict)
  const names = new Set(cat.flatMap(s => s.options.map(o => o.name)))
  for (const n of ['key_file', 'key_use_agent', 'env_auth', 'service_account_file', 'unix_socket', 'shared_credentials_file', 'client_certificate_path', 'profile']) assert.ok(!names.has(n), n)
  await assert.rejects(fb.setupStart(strict, 'x-sftp', 'sftp', { host: 'prod.example', key_file: '/home/u/.ssh/id_ed25519' }), { code: 'bad_request' })
  await assert.rejects(fb.setupStart(strict, 'x-s3', 's3', { provider: 'AWS', env_auth: 'true' }), { code: 'bad_request' })
  for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:8010/', 'http://localhost/', 'http://[::1]/', 'http://metadata.google.internal/']) {
    await assert.rejects(fb.setupStart(strict, 'x-dav', 'webdav', { url }), { code: 'bad_request' }, url)
  }
  await fb.removeRemote(strict, 'x-dav')
})

test('dossier du serveur : préfixes système, dossiers cachés, dossier personnel et ses parents refusés', () => {
  for (const r of ['/etc/ssh', '/var/log', '/proc/self', '/usr/local', path.join(os.homedir(), '.claude'), path.dirname(os.homedir()), '/']) {
    if (!existsSync(r)) continue
    assert.throws(() => fb.checkFolderRoots([r]), { code: 'outside_roots' }, r)
  }
  const hidden = path.join(tmp, '.secrets'); mkdirSync(hidden, { recursive: true })
  assert.throws(() => fb.checkFolderRoots([hidden]), { code: 'outside_roots' })
})

test('connexion par compte : rclone demande un jeton, le serveur obtient la page de connexion du service', { skip }, async () => {
  const st = await fb.setupStart(cfg, 'onedrive-test', 'onedrive', { region: 'global' })
  assert.equal(st.done, false)
  assert.equal(st.question.name, 'config_token')
  assert.equal(st.question.oauth, true)
  const { loginUrl } = await fb.oauthStart(cfg, 'onedrive-test')
  assert.match(loginUrl, /^https:\/\/login\.microsoftonline\.com\//)
  await assert.rejects(fb.oauthFinish(cfg, 'onedrive-test', 'http://127.0.0.1:53682/?state=faux&code=x'), { code: 'bad_request' })
  await assert.rejects(fb.oauthFinish(cfg, 'onedrive-test', 'https://evil.example/?state=x'), { code: 'bad_request' })
  await assert.rejects(fb.oauthFinish(cfg, 'autre-drive', 'http://127.0.0.1:53682/?state=x'), { code: 'expired' })
  fb.oauthCancel()
  await fb.removeRemote(cfg, 'onedrive-test')
})
