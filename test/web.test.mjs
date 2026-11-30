// Serveur du panneau (core/web.mjs) lancé pour de vrai, sur 127.0.0.1, avec un faux kDrive et une fausse CLI Executor.
// Clé, cookie de session, en-têtes exigés, attente des changements, tickets de téléchargement, liens de partage.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeKdrive } from '../fakes/kdrive.mjs'
import { demoGdrive, demoKdrive, writeDemoVps } from '../demo/data.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const REPO = path.join(HERE, '..')
const WEB = path.join(REPO, 'core', 'web.mjs')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-web-'))
const projets = path.join(tmp, 'projets')
writeDemoVps(projets)
const K = demoKdrive()
const nodes = []
const walk = n => { nodes.push(n); for (const c of n.children || []) walk(c) }
walk(K.tree)
const ref = name => String(nodes.find(n => n.name === name).id)
const gdriveFile = path.join(tmp, 'gdrive.json')
writeFileSync(gdriveFile, JSON.stringify(demoGdrive()))
const sleep = ms => new Promise(r => setTimeout(r, ms))

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

// Un serveur du panneau avec ses propres dossiers ; `key` : contenu écrit d'avance dans web-key.
async function startServer(name, { executorBin, key }) {
  const base = path.join(tmp, name)
  const d = { config: path.join(base, 'config'), state: path.join(base, 'state'), cache: path.join(base, 'cache'), home: path.join(base, 'home') }
  for (const dir of Object.values(d)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(d.config, 'kdrive-token'), 'jeton-de-test\n', { mode: 0o600 })
  if (key !== undefined) writeFileSync(path.join(d.config, 'web-key'), key, { mode: 0o600 })
  writeFileSync(path.join(d.config, 'config.json'), JSON.stringify({
    driveId: '1234567', kdriveRoot: K.tree.id, kdriveRootName: K.tree.name, kdriveApi: kd.url,
    vpsRoots: [projets], vpsDefault: projets, importDir: path.join(projets, '_imports'), executorBin,
  }))
  const port = await freePort()
  const env = {
    PATH: process.env.PATH, HOME: d.home, FB_CONFIG_DIR: d.config, FB_STATE_DIR: d.state, FB_CACHE_DIR: d.cache,
    FB_KDRIVE_FAKE: '1', FB_FAKE_GDRIVE: gdriveFile, FB_WEB_BIND: '127.0.0.1', FB_WEB_PORT: String(port),
  }
  const child = spawn(process.execPath, [WEB], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const srv = { child, port, dirs: d, env, out: '', err: '' }
  child.stdout.on('data', c => { srv.out += c })
  child.stderr.on('data', c => { srv.err += c })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} : pas démarré\n${srv.err}`)), 10000)
    child.stdout.on('data', () => { if (srv.out.includes('Panneau Fichiers')) { clearTimeout(timer); resolve() } })
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`${name} : arrêté (${code})\n${srv.err}`)) })
  })
  srv.key = readFileSync(path.join(d.config, 'web-key'), 'utf8').trim()
  return srv
}

// Requête HTTP brute : l'en-tête Host reste réglable (fetch ne le permet pas).
function request(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, timeout: 15000 }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* pas du JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('timeout', () => req.destroy(new Error(`délai dépassé : ${method} ${urlPath}`)))
    req.on('error', reject)
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body))
    req.end()
  })
}

let kd, main, broken = []
const get = (p, headers = {}) => request(main.port, 'GET', p, { headers: { 'X-FB-Key': main.key, ...headers } })
const post = (p, body, headers = {}) => request(main.port, 'POST', p,
  { headers: { 'X-FB-Key': main.key, 'X-FB': '1', 'Content-Type': 'application/json', ...headers }, body })

before(async () => {
  kd = await startFakeKdrive({ ...K, token: 'jeton-de-test' })
  // Deux CLI Executor cassées : l'une répond n'importe quoi et s'arrête, l'autre n'est pas exécutable.
  const garbage = path.join(tmp, 'executor-casse')
  writeFileSync(garbage, '#!/bin/sh\necho "pas du JSON"\nexit 3\n', { mode: 0o755 })
  const notExec = path.join(tmp, 'executor-non-executable')
  writeFileSync(notExec, 'rien', { mode: 0o644 })
  ;[main, ...broken] = await Promise.all([
    startServer('principal', { executorBin: path.join(REPO, 'fakes', 'executor.mjs'), key: '' }), // clé vide : doit être remplacée
    startServer('casse', { executorBin: garbage, key: 'ab'.repeat(24) }),
    startServer('non-executable', { executorBin: notExec, key: 'cd'.repeat(24) }),
  ])
})

after(async () => {
  await Promise.all([main, ...broken].filter(Boolean).map(s => new Promise(resolve => {
    if (s.child.exitCode !== null) return resolve()
    s.child.on('exit', resolve)
    s.child.kill()
  })))
  await kd?.close()
  rmSync(tmp, { recursive: true, force: true })
})

test('sans clé : 401 en JSON { error: "bad_key" }', async () => {
  const r = await request(main.port, 'GET', '/api/selection')
  assert.equal(r.status, 401)
  assert.equal(r.json.error, 'bad_key')
  assert.equal((await request(main.port, 'GET', '/')).status, 401)
  assert.equal((await request(main.port, 'GET', '/api/meta', { headers: { 'X-FB-Key': 'ab'.repeat(24) } })).status, 401, 'mauvaise clé')
})

test('un fichier web-key vide est remplacé par une vraie clé ; une clé vide n\'ouvre jamais rien', async () => {
  assert.match(main.key, /^[0-9a-f]{48}$/)
  assert.equal(statSync(path.join(main.dirs.config, 'web-key')).mode & 0o777, 0o600)
  assert.equal((await request(main.port, 'GET', '/api/selection', { headers: { 'X-FB-Key': '' } })).status, 401)
  assert.equal((await request(main.port, 'GET', '/?k=')).status, 401)
  assert.equal((await request(main.port, 'GET', '/?k=0')).status, 401)
  assert.equal((await get('/api/selection')).status, 200)
})

test('421 pour un en-tête Host étranger, même avec la clé', async () => {
  for (const host of [`evil.example:${main.port}`, `localhost:${main.port}`, '127.0.0.1', `127.0.0.1:${main.port + 1}`]) {
    assert.equal((await get('/api/selection', { Host: host })).status, 421, host)
  }
})

test('POST sans X-FB, ou sans JSON : 400 ; corps tableau ou invalide : 400 bad_json', async () => {
  const noHeader = await request(main.port, 'POST', '/api/selection',
    { headers: { 'X-FB-Key': main.key, 'Content-Type': 'application/json' }, body: { op: 'clear' } })
  assert.equal(noHeader.status, 400)
  assert.equal(noHeader.json.error, 'bad_request')
  const notJson = await post('/api/selection', { op: 'clear' }, { 'Content-Type': 'text/plain' })
  assert.equal(notJson.status, 400)
  assert.equal(notJson.json.error, 'bad_request')
  for (const body of ['[]', '[{"op":"clear"}]', 'null', '{"op":', '"clear"']) {
    const r = await post('/api/selection', body)
    assert.equal(r.status, 400, body)
    assert.equal(r.json.error, 'bad_json', body)
  }
})

test('/?k=<clé> pose un cookie fbs<port> qui n\'est pas la clé, et ce cookie ouvre /api/selection', async () => {
  const r = await request(main.port, 'GET', `/?k=${main.key}`)
  assert.equal(r.status, 302)
  assert.equal(r.headers.location, '/')
  const set = r.headers['set-cookie'][0]
  const m = new RegExp(`^fbs${main.port}=([0-9a-f]{48});`).exec(set)
  assert.ok(m, set)
  assert.notEqual(m[1], main.key)
  assert.ok(!set.includes(main.key))
  assert.match(set, /HttpOnly/)
  assert.match(set, /SameSite=Strict/)
  const withCookie = c => request(main.port, 'GET', '/api/selection', { headers: { Cookie: c } })
  const ok = await withCookie(`autre=1; fbs${main.port}=${m[1]}`)
  assert.equal(ok.status, 200)
  assert.ok(Array.isArray(ok.json.items))
  assert.equal((await request(main.port, 'GET', '/', { headers: { Cookie: `fbs${main.port}=${m[1]}` } })).status, 200)
  assert.equal((await withCookie(`fbs${main.port}=${main.key}`)).status, 401, 'la clé elle-même n\'est pas une session')
  assert.equal((await withCookie(`fbs${main.port + 1}=${m[1]}`)).status, 401, 'cookie d\'un autre port')
  assert.equal((await withCookie(`fbs${main.port}=${'0'.repeat(48)}`)).status, 401)
})

test('/api/selection/wait : répond dès que l\'état change, sinon au bout du délai avec la même révision', async () => {
  assert.equal((await post('/api/selection', { op: 'clear' })).status, 200)
  const brief = path.join(projets, 'clip-maison-arlo', 'brief.md')
  const r0 = (await get('/api/selection')).json.revision
  const t0 = Date.now()
  const waiting = get(`/api/selection/wait?since=${encodeURIComponent(r0)}&timeout=20000`)
  await sleep(300)
  const added = await post('/api/selection', { op: 'add', items: [{ source: 'vps', path: brief }] })
  assert.equal(added.status, 200)
  const w = await waiting
  assert.ok(Date.now() - t0 < 3000, `réveil en ${Date.now() - t0} ms`)
  assert.equal(w.status, 200)
  assert.notEqual(w.json.revision, r0)
  assert.deepEqual(w.json.items.map(it => it.path), [realpathSync(brief)])
  assert.equal(w.json.state, 'active')

  const r1 = (await get('/api/selection')).json.revision
  const t1 = Date.now()
  const idle = await get(`/api/selection/wait?since=${encodeURIComponent(r1)}&timeout=1000`)
  const took = Date.now() - t1
  assert.equal(idle.status, 200)
  assert.equal(idle.json.revision, r1)
  assert.ok(took >= 900 && took < 3000, `attente de ${took} ms`)
  await post('/api/selection', { op: 'clear' })
})

test('/api/download : ticket /dl/<ticket>/… à usage unique, avec Content-Disposition', async () => {
  const name = 'Devis été "2027".txt'
  const file = path.join(projets, name)
  writeFileSync(file, 'contenu du devis')
  const d = await post('/api/download', { source: 'vps', ref: file })
  assert.equal(d.status, 200)
  assert.equal(d.json.via, 'ticket')
  const u = new URL(d.json.url)
  assert.equal(u.host, `127.0.0.1:${main.port}`)
  assert.match(u.pathname, /^\/dl\/[0-9a-f]{48}\/[^/]+$/)
  const first = await request(main.port, 'GET', u.pathname) // sans clé : le ticket en tient lieu
  assert.equal(first.status, 200)
  assert.equal(first.text, 'contenu du devis')
  assert.equal(first.headers['content-disposition'], `attachment; filename="Devis _t_ _2027_.txt"; filename*=UTF-8''${encodeURIComponent(name)}`)
  assert.equal((await request(main.port, 'GET', u.pathname)).status, 200, 'réutilisable (reprise du téléchargement)')
  assert.equal((await request(main.port, 'GET', `/dl/${'f'.repeat(48)}/x`)).status, 410)

  const k = await post('/api/download', { source: 'kdrive', ref: ref('Notes montage.txt') })
  const kfile = await request(main.port, 'GET', new URL(k.json.url).pathname)
  assert.equal(kfile.status, 200)
  assert.match(kfile.text, /^Notes montage — Nova/)
  assert.equal((await post('/api/download', { source: 'vps', ref: projets })).status, 400, 'un dossier ne se télécharge pas')
  assert.equal((await post('/api/download', { source: 'vps', ref: '/etc/passwd' })).status, 403)
})

test('/api/share : confirmation exigée (409), puis lien kDrive créé une fois', async () => {
  const id = ref('Devis D-2026-118 - Maison Arlo.pdf')
  assert.deepEqual((await get(`/api/share?source=kdrive&ref=${id}`)).json, { link: null })
  for (const body of [{ source: 'kdrive', ref: id }, { source: 'kdrive', ref: id, confirm: 'true' }, { source: 'kdrive', ref: id, confirm: 1 }]) {
    const r = await post('/api/share', body)
    assert.equal(r.status, 409, JSON.stringify(body))
    assert.equal(r.json.error, 'confirm_required')
  }
  assert.equal(kd.links.size, 0, 'rien de créé sans confirmation')
  const yes = await post('/api/share', { source: 'kdrive', ref: id, confirm: true, days: 7 })
  assert.equal(yes.status, 200)
  assert.equal(yes.json.created, true)
  assert.match(yes.json.link.url, /^https:\/\/kdrive\.infomaniak\.com\/app\/share\//)
  assert.ok(kd.links.has(Number(id)))
  const again = await post('/api/share', { source: 'kdrive', ref: id, confirm: true })
  assert.deepEqual([again.json.created, again.json.link.url], [false, yes.json.link.url])
  assert.equal((await get(`/api/share?source=kdrive&ref=${id}`)).json.link.url, yes.json.link.url)
  assert.equal((await post('/api/share', { source: 'vps', ref: projets, confirm: true })).status, 501)
})

test('/api/home et /api/search?source=all répondent', async () => {
  const h = await get('/api/home')
  assert.equal(h.status, 200)
  assert.deepEqual(h.json.errors, [])
  assert.deepEqual(h.json.favorites.map(e => e.name), ['04 - Rushes', 'Maison Arlo', 'Nova Mobility'])
  assert.ok(h.json.recents.length > 0 && Array.isArray(h.json.sent))
  const s = await get('/api/search?source=all&q=arlo')
  assert.equal(s.status, 200)
  assert.deepEqual(s.json.groups.map(g => [g.source, g.error]), [['kdrive', null], ['vps', null], ['gdrive', null]])
  assert.ok(s.json.groups.every(g => g.entries.length > 0))
  assert.equal((await get('/api/search?source=all&q=')).status, 400)
})

test('/api/meta : version du noyau et du plugin Orca', async () => {
  const m = await get('/api/meta')
  assert.equal(m.status, 200)
  const config = readFileSync(path.join(REPO, 'core', 'config.mjs'), 'utf8')
  assert.equal(m.json.version, /export const VERSION = '([^']+)'/.exec(config)[1])
  assert.equal(m.json.pluginVersion, JSON.parse(readFileSync(path.join(REPO, 'orca-plugin.json'), 'utf8')).version)
  assert.match(m.json.version, /^\d+\.\d+\.\d+$/)
})

test('couplage : code à usage unique contre la clé, nonce renvoyé, cinq essais faux bloquent l\'adresse ; adresses annoncées', async () => {
  const pair = () => {
    const out = execFileSync(process.execPath, [WEB, '--pair'], { env: { ...main.env, FB_PAIR_NONCE: 'a'.repeat(32) }, encoding: 'utf8' }).split('\n').map(l => l.trim())
    const b64 = out.slice(out.indexOf('FB-PAIR-BEGIN') + 1, out.indexOf('FB-PAIR-END')).join('')
    assert.ok(out.every(l => l.length <= 48 || l.startsWith('FB-PAIR')), 'lignes courtes (terminal étroit)')
    return JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'))
  }
  const post = code => request(main.port, 'POST', '/api/pair', { headers: { 'Content-Type': 'application/json', 'X-FB': '1' }, body: JSON.stringify({ code }) })
  const p = pair()
  assert.match(p.code, /^[A-Z0-9]{12}$/)
  assert.equal(p.nonce, 'a'.repeat(32), 'le nonce du plugin revient (preuve que le bloc vient de cette commande)')
  assert.deepEqual(p.addresses, [{ kind: 'local', url: `http://127.0.0.1:${main.port}` }])
  assert.ok(!JSON.stringify(p).includes(main.key), 'la clé n\'est jamais affichée')
  assert.equal((await request(main.port, 'POST', '/api/pair', { headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400)
  assert.equal((await post('MAUVAIS')).status, 403)
  const ok = await post(p.code.toLowerCase())
  assert.equal(ok.status, 200)
  assert.equal(ok.json.key, main.key)
  assert.equal((await post(p.code)).status, 410, 'usage unique')
  const q = pair()
  for (let i = 0; i < 5; i++) await post('FAUX' + i)
  assert.equal((await post(q.code)).status, 503, 'cette adresse est bloquée 10 minutes, même avec le bon code')
  const m = await get('/api/meta')
  assert.deepEqual(m.json.addresses, [{ kind: 'local', url: `http://127.0.0.1:${main.port}` }])
})

test('une CLI Executor cassée au démarrage (FB_PERSIST) ne fait pas tomber le serveur', async () => {
  await sleep(2000)
  for (const s of broken) {
    assert.equal(s.child.exitCode, null, `${s.dirs.config} : serveur arrêté\n${s.err}`)
    const headers = { 'X-FB-Key': s.key }
    const vps = await request(s.port, 'GET', '/api/list?source=vps', { headers })
    assert.equal(vps.status, 200)
    assert.ok(vps.json.entries.some(e => e.name === 'clip-maison-arlo'))
    const gd = await request(s.port, 'GET', '/api/list?source=gdrive', { headers })
    assert.ok([502, 503].includes(gd.status), `gdrive : HTTP ${gd.status}`)
    assert.match(gd.json.error, /^(gdrive_error|not_connected)$/)
    assert.doesNotMatch(s.err, /rejet non géré|erreur interne/)
  }
  assert.doesNotMatch(main.err, /rejet non géré|erreur interne/)
})
