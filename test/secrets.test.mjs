// Secrets du serveur : dossiers cachés (.ssh, .config…), clés et jetons ne sortent par aucune porte VPS
// (liste, infos, aperçu, lecture, copie, jointure, chemin local, recherche, récents, index), même par lien symbolique.
// Sans réseau, dans un dossier personnel factice qui sert de racine, avec ~/projets comme seconde racine.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-secrets-'))
const home = path.join(tmp, 'maison')
const projets = path.join(home, 'projets')
const w = (p, s = 'x') => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, s) }
w(path.join(home, '.ssh', 'id_ed25519'), 'CLE PRIVEE')
w(path.join(home, '.ssh', 'x'), 'x')
w(path.join(home, '.config', 'x'), 'x')
w(path.join(home, '.config', 'mod-file-browser', 'kdrive-token'), 'JETON')
w(path.join(home, '.env'), 'SECRET=1')
w(path.join(home, 'notes.md'), '# notes')
w(path.join(projets, 'ok.txt'), 'bonjour')
w(path.join(projets, 'token-notes.txt'), 'pas un secret')
w(path.join(projets, 'cert.pem'), 'PEM')
w(path.join(projets, 'serveur.key'), 'KEY')
w(path.join(projets, 'prod.env'), 'A=1')
w(path.join(projets, 'kdrive-token'), 'JETON')
w(path.join(projets, 'id_rsa.pub'), 'PUB')
w(path.join(projets, 'rclone.conf'), 'conf')
w(path.join(projets, 'node_modules', 'lourd.txt'), 'x')
w(path.join(projets, 'site', 'index.html'), '<p>')
symlinkSync(path.join(home, '.ssh'), path.join(projets, 'lien-ssh'))
symlinkSync(path.join(home, '.ssh', 'id_ed25519'), path.join(projets, 'lien-cle'))
symlinkSync(path.join(projets, 'ok.txt'), path.join(projets, 'lien-ok'))
// Dossiers du navigateur sans point (réglés par variables d'environnement) : protégés quand même.
const cache = path.join(home, 'fb-cache')
w(path.join(cache, 'files', 'copie.txt'), 'copie')

process.env.FB_CONFIG_DIR = path.join(tmp, 'config')
process.env.FB_STATE_DIR = path.join(tmp, 'state')
process.env.FB_CACHE_DIR = cache
process.env.FB_INDEX_DIR = path.join(tmp, 'index')
process.env.FB_LANG = 'fr'
mkdirSync(process.env.FB_CONFIG_DIR)
writeFileSync(path.join(process.env.FB_CONFIG_DIR, 'config.json'), JSON.stringify({
  vpsRoots: [projets, home], vpsDefault: home, importDir: path.join(projets, '_imports'), executorBin: path.join(tmp, 'pas-de-cli'),
}))

let fb, cfg
before(async () => { fb = await import('../core/lib.mjs'); cfg = fb.loadConfig() })
after(() => rmSync(tmp, { recursive: true, force: true }))

const SECRET_DIRS = [path.join(home, '.ssh'), path.join(home, '.config'), path.join(home, '.config', 'mod-file-browser'), path.join(projets, 'lien-ssh'), cache]
const SECRET_FILES = [
  path.join(home, '.ssh', 'x'), path.join(home, '.ssh', 'id_ed25519'), path.join(home, '.config', 'x'),
  path.join(home, '.config', 'mod-file-browser', 'kdrive-token'), path.join(home, '.env'),
  path.join(projets, 'lien-ssh', 'id_ed25519'), path.join(projets, 'lien-cle'),
  path.join(projets, 'cert.pem'), path.join(projets, 'serveur.key'), path.join(projets, 'prod.env'),
  path.join(projets, 'kdrive-token'), path.join(projets, 'id_rsa.pub'), path.join(projets, 'rclone.conf'),
  path.join(projets, '..', '.ssh', 'x'), path.join(cache, 'files', 'copie.txt'),
]
const hidden = { code: 'hidden_path' }

test('le dossier personnel s\'ouvre par défaut, sans entrée cachée ni secrète', async () => {
  const l = await fb.list(cfg, 'vps')
  assert.equal(l.where, home)
  assert.deepEqual(l.entries.map(e => e.name), ['projets', 'notes.md'])
  const p = await fb.list(cfg, 'vps', projets)
  assert.deepEqual(p.entries.map(e => e.name).sort(), ['lien-ok', 'node_modules', 'ok.txt', 'site', 'token-notes.txt'])
  assert.equal(p.parent, home, 'racines imbriquées : on remonte de ~/projets au dossier personnel')
  assert.deepEqual(p.crumbs.map(c => c.where), [home, projets])
})

test('lister un dossier caché, un lien vers lui ou les dossiers du navigateur : refusé', async () => {
  for (const d of SECRET_DIRS) await assert.rejects(fb.list(cfg, 'vps', d), hidden, d)
})

test('infos, aperçu, lecture, copie (fb_fetch), jointure et chemin local d\'un secret : refusés', async () => {
  const vps = fb.provider('vps')
  for (const f of SECRET_FILES) {
    await assert.rejects(fb.info(cfg, 'vps', f), hidden, `info ${f}`)
    await assert.rejects(fb.preview(cfg, 'vps', f), hidden, `preview ${f}`)
    await assert.rejects(fb.readRange(cfg, 'vps', f), hidden, `raw ${f}`)
    await assert.rejects((async () => fb.fetchToCache(cfg, await fb.info(cfg, 'vps', f)))(), hidden, `fetch ${f}`)
    await assert.rejects(vps.open(cfg, { path: f }), hidden, `open ${f}`)
    await assert.rejects(vps.localPath(cfg, { path: f }), hidden, `localPath ${f}`)
    await assert.rejects(fb.addToSelection(cfg, [{ source: 'vps', path: f }]), hidden, `attach ${f}`)
  }
  assert.deepEqual((await fb.readSelection()).items, [])
})

test('un chemin caché inexistant est refusé sans dire s\'il existe', async () => {
  await assert.rejects(fb.info(cfg, 'vps', path.join(home, '.ssh', 'absent')), hidden)
  await assert.rejects(fb.info(cfg, 'vps', path.join(home, '.aws', 'credentials')), hidden)
})

test('recherche en direct : ni clé, ni jeton, ni lien vers un secret', async () => {
  for (const q of ['id_ed25519', 'id_rsa', 'kdrive-token', '.pem', 'cert', 'rclone', 'lien-ssh', 'lien-cle', '.ssh', 'copie']) {
    const r = await fb.searchSource(cfg, 'vps', q)
    assert.deepEqual(r.entries, [], q)
  }
  const t = await fb.searchSource(cfg, 'vps', 'token')
  assert.deepEqual(t.entries.map(e => e.path), [path.join(projets, 'token-notes.txt')], 'une seule fois malgré les racines imbriquées')
  await assert.rejects(fb.search(cfg, 'vps', path.join(home, '.ssh'), 'id'), hidden)
})

test('récents : aucun secret', async () => {
  const r = await fb.provider('vps').recent(cfg, 50)
  for (const e of r) assert.ok(!/\.ssh|\.config|\.env|\.pem|\.key|kdrive-token|id_rsa|rclone\.conf|fb-cache/.test(e.path), e.path)
  assert.ok(r.some(e => e.path === path.join(projets, 'ok.txt')))
})

test('index du drive VPS : ni dossiers cachés, ni secrets, ni dossiers lourds', async () => {
  await fb.setIndex(cfg, 'vps', { enabled: true })
  await fb.refreshDrive(cfg, 'vps', { full: true })
  for (const q of ['id_ed25519', 'kdrive-token', 'cert', 'serveur', 'prod', 'rclone', 'lourd', 'lien-ssh', 'lien-cle', 'copie', 'ssh', 'config']) {
    assert.deepEqual(fb.searchIndexes(cfg, q, { drives: ['vps'] }).results.map(x => x.hit.path), [], q)
  }
  assert.deepEqual(fb.searchIndexes(cfg, 'token', { drives: ['vps'] }).results.map(x => x.hit.path), [path.join(projets, 'token-notes.txt')])
  const s = await fb.searchWithIndex(fb.readDrives().find(d => d.id === 'vps'), cfg, '', 'ok', 20, () => ({ entries: [] }))
  assert.ok(s.entries.some(e => e.path === path.join(projets, 'ok.txt')))
  assert.ok(s.entries.every(e => !e.path.includes('lien-')), 'les liens symboliques ne sont pas indexés')
})

test('les fichiers ordinaires restent lisibles, y compris par un lien vers un fichier ordinaire', async () => {
  const f = path.join(projets, 'ok.txt')
  assert.equal((await fb.info(cfg, 'vps', f)).name, 'ok.txt')
  assert.equal(Buffer.from((await fb.readRange(cfg, 'vps', f)).data, 'base64').toString(), 'bonjour')
  assert.equal((await fb.preview(cfg, 'vps', f)).text, 'bonjour')
  assert.equal((await fb.fetchToCache(cfg, await fb.info(cfg, 'vps', f))).path, f)
  assert.equal((await fb.info(cfg, 'vps', path.join(projets, 'lien-ok'))).path, f)
  assert.equal((await fb.info(cfg, 'vps', path.join(home, 'notes.md'))).name, 'notes.md')
  const sel = await fb.addToSelection(cfg, [{ source: 'vps', path: f }])
  assert.deepEqual(sel.items.map(i => i.path), [f])
  await fb.clearSelection?.()
})
