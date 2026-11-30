// kDrive : fil d'Ariane et parent jusqu'à la racine configurée (racine du drive = 1, ou dossier de départ
// d'un drive kDrive ajouté, settings.rootId). Sans réseau : faux serveur kDrive local.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeKdrive } from '../fakes/kdrive.mjs'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-kcrumbs-'))
process.env.FB_CONFIG_DIR = path.join(tmp, 'config')
process.env.FB_STATE_DIR = path.join(tmp, 'state')
process.env.FB_CACHE_DIR = path.join(tmp, 'cache')
process.env.FB_INDEX_DIR = path.join(tmp, 'index')
process.env.FB_KDRIVE_FAKE = '1'
mkdirSync(process.env.FB_CONFIG_DIR)
mkdirSync(path.join(tmp, 'projets'))

const dir = (id, name, children = []) => ({ id, name, type: 'dir', last_modified_at: 1700000000, children })
// Racine du drive (1) › Private (9) › Clients (20) › Arlo (21) ; Common documents (3) à côté.
const tree = dir(1, 'Racine', [dir(9, 'Private', [dir(20, 'Clients', [dir(21, 'Arlo')])]), dir(3, 'Common documents')])

let fb, kdrive, kd, cfg
before(async () => {
  kd = await startFakeKdrive({ tree, rootPath: '' })
  writeFileSync(path.join(process.env.FB_CONFIG_DIR, 'kdrive-token'), 'jeton-de-test\n', { mode: 0o600 })
  writeFileSync(path.join(process.env.FB_CONFIG_DIR, 'config.json'), JSON.stringify({
    driveId: '1234567', kdriveRoot: 1, kdriveRootName: 'kDrive', kdriveApi: kd.url,
    vpsRoots: [path.join(tmp, 'projets')], vpsDefault: path.join(tmp, 'projets'), executorBin: path.join(tmp, 'pas-de-cli'),
  }))
  fb = await import('../core/lib.mjs')
  kdrive = await import('../core/kdrive.mjs')
  cfg = fb.loadConfig()
})
after(async () => { await kd?.close(); rmSync(tmp, { recursive: true, force: true }) })

const where = l => [l.crumbs.map(c => `${c.label}:${c.where}`), l.parent]

test('racine = drive entier (1) : on remonte de Private à kDrive', async () => {
  assert.deepEqual(where(await fb.list(cfg, 'kdrive', '9')), [['kDrive:1', 'Private:9'], '1'])
  assert.deepEqual(where(await fb.list(cfg, 'kdrive', '21')), [['kDrive:1', 'Private:9', 'Clients:20', 'Arlo:21'], '20'])
  assert.deepEqual(where(await fb.list(cfg, 'kdrive', '3')), [['kDrive:1', 'Common documents:3'], '1'])
  assert.deepEqual(where(await fb.list(cfg, 'kdrive')), [['kDrive:1'], null], 'à la racine : pas de parent')
})

test('drive kDrive ajouté avec un dossier de départ (settings.rootId) : fil et parent s\'arrêtent à lui', async () => {
  const c = kdrive.kdriveDriveCfg({ name: 'Clients', settings: { driveId: '1234567', rootId: '20', rootName: 'Clients' } }, cfg)
  assert.deepEqual(where(await fb.list(c, 'kdrive', '21')), [['Clients:20', 'Arlo:21'], '20'])
  assert.deepEqual(where(await fb.list(c, 'kdrive', '20')), [['Clients:20'], null])
  // Même dossier, autre racine : le cache de listage ne mélange pas les deux fils d'Ariane.
  assert.deepEqual(where(await fb.list(cfg, 'kdrive', '21'))[0][0], 'kDrive:1')
  // Hors du dossier de départ : fil partiel, jamais de remontée à la racine du drive.
  assert.deepEqual(where(await fb.list(c, 'kdrive', '9')), [['Private:9'], null])
  const whole = kdrive.kdriveDriveCfg({ name: 'Tout', settings: { driveId: '1234567', rootId: '1', rootName: 'Mon kDrive' } }, cfg)
  assert.deepEqual(where(await fb.list(whole, 'kdrive', '9')), [['Mon kDrive:1', 'Private:9'], '1'])
})
