// Connecteur rclone : chaque drive ajouté (Koofr, OneDrive, Dropbox, Nextcloud, SFTP, S3… plus de 70 services)
// est une section « fb-<id> » du fichier rclone.conf du navigateur (~/.config/mod-file-browser/rclone.conf, 600).
//
// Les identifiants ne passent jamais par la ligne de commande : la configuration se fait par l'API de contrôle
// de rclone (rclone rcd, sur 127.0.0.1, avec un mot de passe aléatoire transmis par l'environnement), qui
// obscurcit les mots de passe avant de les écrire. Une référence de fichier est son chemin dans le drive.
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_DIR, FbError } from './config.mjs'
import { clean, fileType } from './util.mjs'

export const rcloneBin = cfg => cfg.rclone?.bin || path.join(os.homedir(), '.local', 'share', 'file-browser-tools', 'rclone', 'rclone')
export const rcloneConfig = cfg => cfg.rclone?.config || path.join(CONFIG_DIR, 'rclone.conf')
const env = cfg => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) if (k.startsWith('RCLONE_')) delete e[k] // aucune option ni drive hérités
  e.RCLONE_CONFIG = rcloneConfig(cfg)
  return e
}
export const remoteName = id => `fb-${id}`

function run(cfg, args, { timeout = 30000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  const bin = rcloneBin(cfg)
  if (!existsSync(bin)) return Promise.reject(new FbError('not_connected', 'rclone n\'est pas installé sur le serveur.'))
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer, encoding: 'utf8', env: env(cfg), cwd: os.tmpdir() }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout)
      reject(rcloneError(stderr || err.message, err.killed))
    })
  })
}
function rcloneError(text, killed) {
  const msg = String(text).split('\n').map(l => l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d (NOTICE|ERROR|INFO|CRITICAL)\s*:\s*/, '')).filter(Boolean).pop() || 'erreur'
  if (killed) return new FbError('network', 'Le drive ne répond pas (délai dépassé).')
  if (/directory not found|object not found|doesn't exist|no such file|not found/i.test(msg)) return new FbError('not_found', 'Élément introuvable dans le drive.')
  if (/401|403|unauthori[sz]ed|forbidden|invalid.*(token|credentials|password)|authentication|login failed/i.test(msg)) return new FbError('auth_failed', `Connexion refusée par le service : ${clean(msg, 160)}`)
  return new FbError('rclone_error', `rclone : ${clean(msg, 200)}`)
}
const parseJson = out => { try { return JSON.parse(out) } catch { throw new FbError('rclone_error', 'rclone : réponse illisible') } }

// ---------- Catalogue des services ----------

// Types qui donnent accès aux disques du serveur ou combinent d'autres drives : jamais proposés (le
// connecteur « Dossier du serveur » sert à ça, avec ses garde-fous).
const HIDDEN_TYPES = new Set(['local', 'alias', 'union', 'combine', 'chunker', 'crypt', 'hasher', 'compress', 'cache', 'memory', 'tardigrade', 'archive'])
// Options jamais proposées ni acceptées : celles qui exécutent une commande sur le serveur, lisent un de ses
// fichiers (clé SSH, fichier d'identifiants, certificat), utilisent ses identifiants ambiants (environnement,
// profils cloud, agent SSH) ou parlent à ses sockets locaux. Une clé d'accès volée n'ouvre donc pas plus que les
// drives eux-mêmes.
const forbiddenOption = name => /^(ssh|server_command|key_use_agent|env_auth|profile|unix_socket|config_file|shared_credentials_file)$/.test(name)
  || /_command$|_file$|_file_pass$|_path$/.test(name)
// Réglages qui désignent une adresse : jamais ce serveur lui-même ni le service de métadonnées du cloud.
const ADDRESS_OPTIONS = new Set(['url', 'endpoint', 'host', 'hostname', 'server', 'api_url', 'auth_url', 'region_endpoint'])
// cfg.rclone.allowLocalAddresses : tests seulement (un service sur cette machine), à ne jamais activer sinon.
async function checkAddressOption(cfg, name, value) {
  if (!ADDRESS_OPTIONS.has(name) || cfg.rclone?.allowLocalAddresses === true) return
  let host = String(value).trim()
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) host = new URL(host).hostname // sans port
    else if (/^[^:]+:\d+$/.test(host)) host = host.replace(/:\d+$/, '') // « hôte:port » (IPv4 ou nom seulement)
  } catch { throw new FbError('bad_request', `Adresse invalide : ${name}`) }
  host = host.replace(/^\[|\]$/g, '').toLowerCase()
  const bad = ip => /^(127\.|0\.|169\.254\.)/.test(ip) || /^(::1?|0:0:0:0:0:0:0:[01])$/.test(ip) || /^fe[89ab][0-9a-f]:/i.test(ip) || /^::ffff:(127\.|169\.254\.|0\.)/i.test(ip)
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === 'metadata.google.internal' || bad(host)) {
    throw new FbError('bad_request', `Adresse refusée pour ${name} : ce serveur ou un service interne`)
  }
  const { lookup } = await import('node:dns/promises')
  const addrs = await lookup(host, { all: true }).catch(() => [])
  if (addrs.some(a => bad(a.address))) throw new FbError('bad_request', `Adresse refusée pour ${name} : elle désigne ce serveur ou un service interne`)
}
const OAUTH_OPTIONS = ['token', 'client_id', 'client_secret', 'auth_url', 'token_url', 'client_credentials']

let catalogCache = null
export async function rcloneCatalog(cfg) {
  if (catalogCache?.bin === rcloneBin(cfg)) return catalogCache.list
  const all = parseJson(await run(cfg, ['config', 'providers'], { timeout: 20000, maxBuffer: 64 * 1024 * 1024 }))
  const list = all.filter(b => !HIDDEN_TYPES.has(b.Name) && !(cfg.rclone?.hiddenTypes || []).includes(b.Name)).map(b => ({
    type: b.Name,
    description: clean(b.Description, 200),
    oauth: b.Options.some(o => o.Name === 'token') && b.Options.some(o => o.Name === 'client_id'),
    options: b.Options.filter(o => !forbiddenOption(o.Name) && !OAUTH_OPTIONS.includes(o.Name)).map(o => ({
      name: o.Name, help: clean(String(o.Help || '').split('\n')[0], 300), type: o.Type, default: o.DefaultStr ?? '',
      required: !!o.Required, password: !!o.IsPassword, advanced: !!o.Advanced, exclusive: !!o.Exclusive, provider: o.Provider || '',
      examples: (o.Examples || []).slice(0, 80).map(x => ({ value: String(x.Value), help: clean(String(x.Help || '').split('\n')[0], 160), provider: x.Provider || '' })),
    })),
  }))
  catalogCache = { bin: rcloneBin(cfg), list }
  return list
}

// ---------- API de contrôle (rcd) : configuration sans identifiants dans la ligne de commande ----------

let rcd = null
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }).on('error', reject)
})
async function control(cfg) {
  if (rcd && rcd.child.exitCode == null && !rcd.child.killed && rcd.bin === rcloneBin(cfg) && rcd.conf === rcloneConfig(cfg)) { rcd.touch(); return rcd }
  const bin = rcloneBin(cfg)
  if (!existsSync(bin)) throw new FbError('not_connected', 'rclone n\'est pas installé sur le serveur.')
  await fs.mkdir(path.dirname(rcloneConfig(cfg)), { recursive: true, mode: 0o700 })
  const port = await freePort()
  const pass = crypto.randomBytes(24).toString('hex')
  const child = spawn(bin, ['rcd', '--rc-addr', `127.0.0.1:${port}`], {
    env: { ...env(cfg), RCLONE_RC_USER: 'fb', RCLONE_RC_PASS: pass }, cwd: os.tmpdir(), stdio: ['ignore', 'ignore', 'ignore'],
  })
  const me = { child, bin, conf: rcloneConfig(cfg), port, auth: 'Basic ' + Buffer.from(`fb:${pass}`).toString('base64'), timer: null }
  me.touch = () => { clearTimeout(me.timer); me.timer = setTimeout(() => { child.kill(); if (rcd === me) rcd = null }, 5 * 60e3); me.timer.unref?.() }
  me.touch()
  child.unref?.()
  rcd = me
  for (let i = 0; i < 60; i++) { // prêt en général en moins d'une seconde
    try { await rc(cfg, 'rc/noop', {}, me); return me } catch { await new Promise(r => setTimeout(r, 100)) }
  }
  child.kill()
  throw new FbError('rclone_error', 'rclone : l\'API de contrôle ne démarre pas')
}
export function stopControl() { if (rcd) { rcd.child.kill(); rcd = null } }
async function rc(cfg, route, body, me) {
  const r = me ?? await control(cfg)
  const res = await fetch(`http://127.0.0.1:${r.port}/${route}`, {
    method: 'POST', headers: { Authorization: r.auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  })
  const out = await res.json().catch(() => ({}))
  if (route.startsWith('config/')) await fs.chmod(rcloneConfig(cfg), 0o600).catch(() => {})
  if (!res.ok) throw rcloneError(out.error || `HTTP ${res.status}`)
  return out
}

// « rclone authorize "onedrive" "eyJ…" » : arguments repris de l'aide de rclone.
function authorizeArgs(help) {
  const m = /rclone authorize ((?:"[^"\n]*"\s*)+)/.exec(String(help))
  if (!m) return null
  const args = [...m[1].matchAll(/"([^"\n]*)"/g)].map(x => x[1])
  return args.length && args.every(a => /^[A-Za-z0-9_.:=+/-]{1,4000}$/.test(a)) ? args : null
}
// Une question de rclone pendant la configuration, pour le panneau.
function questionOf(o) {
  return {
    name: o.Name, help: clean(o.Help, 3000), type: o.Type, default: o.DefaultStr ?? '', password: !!o.IsPassword,
    required: !!o.Required, exclusive: !!o.Exclusive,
    examples: (o.Examples || []).slice(0, 200).map(x => ({ value: String(x.Value), help: clean(String(x.Help || '').split('\n')[0], 200) })),
    // Connexion par compte : rclone attend le résultat de « rclone authorize … », que le serveur obtient lui-même.
    oauth: o.Name === 'config_token' ? authorizeArgs(o.Help) : null,
  }
}

// État de configuration en cours, par drive : la question posée par rclone et son état opaque restent ici.
const pending = new Map()
async function step(cfg, id, st) {
  const name = remoteName(id)
  for (let i = 0; i < 20 && st.State && st.Option?.Name === 'config_is_local'; i++) { // pas de navigateur sur le VPS
    st = await rc(cfg, 'config/update', { name, parameters: {}, opt: { nonInteractive: true, continue: true, state: st.State, result: 'false' } })
  }
  if (st.Error) { pending.delete(id); throw new FbError('setup_failed', clean(st.Error, 300)) }
  if (!st.State) { pending.delete(id); return { done: true } }
  const question = questionOf(st.Option || {})
  pending.set(id, { state: st.State, question })
  return { done: false, question: { ...question, oauth: !!question.oauth } }
}

const VALUE_RE = /^[^\u0000-\u0008\u000a-\u001f\u007f]*$/
// Crée (ou recrée) le drive rclone « fb-<id> » avec les réglages saisis dans le panneau.
export async function setupStart(cfg, id, type, values = {}) {
  const svc = (await rcloneCatalog(cfg)).find(b => b.type === type)
  if (!svc) throw new FbError('bad_request', `Service inconnu : ${type}`)
  const known = new Set(svc.options.map(o => o.name))
  const parameters = {}
  for (const [k, v] of Object.entries(values || {})) {
    if (!known.has(k) || forbiddenOption(k)) throw new FbError('bad_request', `Réglage refusé : ${k}`)
    const s = String(v ?? '')
    if (!s) continue
    if (s.length > 4000 || !VALUE_RE.test(s)) throw new FbError('bad_request', `Valeur invalide pour ${k}`)
    await checkAddressOption(cfg, k, s)
    parameters[k] = s
  }
  const name = remoteName(id)
  await rc(cfg, 'config/delete', { name }).catch(() => {})
  pending.delete(id)
  return step(cfg, id, await rc(cfg, 'config/create', { name, type, parameters, opt: { nonInteractive: true, obscure: true } }))
}
// Réponse du panneau à la question en cours.
export async function setupAnswer(cfg, id, result) {
  const p = pending.get(id)
  if (!p) throw new FbError('expired', 'Configuration expirée : recommencer.')
  const s = String(result ?? '')
  if (s.length > 4000 || !VALUE_RE.test(s)) throw new FbError('bad_request', 'Réponse invalide')
  return step(cfg, id, await rc(cfg, 'config/update', { name: remoteName(id), parameters: {}, opt: { nonInteractive: true, continue: true, state: p.state, result: s, obscure: true } }))
}
export async function removeRemote(cfg, id) {
  pending.delete(id)
  await rc(cfg, 'config/delete', { name: remoteName(id) }).catch(() => {})
}
export async function remoteExists(cfg, id) {
  const out = await run(cfg, ['listremotes'], { timeout: 10000 }).catch(() => '')
  return out.split('\n').includes(`${remoteName(id)}:`)
}

// ---------- Connexion par compte (OAuth), relayée vers le navigateur du PC ----------
//
// rclone authorize tourne sur le VPS et attend le retour du service sur 127.0.0.1:53682. Le navigateur est
// sur le PC : le plugin écoute le même port sur le PC, reçoit le retour (« ?state=…&code=… ») et le transmet
// (ou l'utilisateur colle l'adresse) ; le serveur le rejoue vers rclone, qui rend le jeton, aussitôt remis à
// la configuration sans jamais repartir vers le panneau. Une connexion à la fois, 10 minutes au plus.
let auth = null
export async function oauthStart(cfg, id) {
  const p = pending.get(id)
  if (!p?.question?.oauth) throw new FbError('bad_request', 'Pas de connexion par compte en attente pour ce drive.')
  oauthCancel()
  const child = spawn(rcloneBin(cfg), ['authorize', ...p.question.oauth, '--auth-no-open-browser'], { env: env(cfg), cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] })
  const me = { id, child, out: '', err: '', url: null, state: null }
  auth = me
  child.stdout.on('data', d => { me.out += d })
  child.stderr.on('data', d => { me.err += d })
  me.done = new Promise(resolve => child.on('close', code => resolve(code)))
  setTimeout(() => { if (auth === me) oauthCancel() }, 10 * 60e3).unref?.()
  for (let i = 0; i < 100 && !me.url; i++) {
    const m = /http:\/\/127\.0\.0\.1:53682\/auth\?state=([A-Za-z0-9_-]+)/.exec(me.out + me.err)
    if (m) { me.url = m[0]; me.state = m[1] }
    else if (child.exitCode != null) break
    else await new Promise(r => setTimeout(r, 100))
  }
  if (!me.url) {
    const why = (me.err || me.out).split('\n').filter(Boolean).pop() || 'pas de lien'
    oauthCancel()
    throw new FbError('setup_failed', /address already in use/i.test(why) ? 'Une autre connexion rclone est déjà en cours sur le serveur.' : `rclone authorize : ${clean(why, 200)}`)
  }
  // La page locale de rclone redirige vers la page de connexion du service : c'est elle que le PC ouvre.
  const res = await fetch(me.url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
  const login = res.headers.get('location')
  if (!login || !/^https:\/\//.test(login)) { oauthCancel(); throw new FbError('setup_failed', 'rclone authorize : lien de connexion introuvable') }
  return { loginUrl: login }
}
// redirect : l'adresse complète reçue par le navigateur (http://127.0.0.1:53682/?state=…&code=…).
export async function oauthFinish(cfg, id, redirect) {
  const me = auth
  if (!me || me.id !== id) throw new FbError('expired', 'Connexion expirée : recommencer.')
  let u
  try { u = new URL(String(redirect).trim()) } catch { throw new FbError('bad_request', 'Adresse de retour illisible : copiez toute l\'adresse affichée par le navigateur.') }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new FbError('bad_request', 'Adresse de retour inattendue (elle commence par http://127.0.0.1:53682/).')
  if (u.searchParams.get('state') !== me.state) throw new FbError('bad_request', 'Cette adresse ne correspond pas à la connexion en cours.')
  if (u.searchParams.get('error')) { oauthCancel(); throw new FbError('auth_failed', `Connexion refusée : ${clean(u.searchParams.get('error_description') || u.searchParams.get('error'), 200)}`) }
  await fetch(`http://127.0.0.1:53682${u.pathname}${u.search}`, { signal: AbortSignal.timeout(30000) }).catch(() => {})
  await Promise.race([me.done, new Promise(r => setTimeout(r, 30000))])
  const m = /--->\s*(\{[\s\S]*?\})\s*<---/.exec(me.out)
  if (auth === me) auth = null
  me.child.kill()
  if (!m) throw new FbError('auth_failed', `Connexion non terminée : ${clean((me.err || '').split('\n').filter(Boolean).pop() || 'pas de jeton', 200)}`)
  return setupAnswer(cfg, id, m[1].replace(/\s+/g, ''))
}
export function oauthCancel() {
  if (auth) { auth.child.kill(); auth = null }
}

// ---------- Le drive lui-même ----------

export function parsePath(ref) {
  const p = String(ref ?? '').replace(/^\/+|\/+$/g, '')
  if (p.length > 4096 || /[\u0000-\u001f\u007f]/.test(p) || (p && p.split('/').some(s => s === '..' || s === '.' || s === ''))) {
    throw new FbError('bad_id', 'Chemin invalide')
  }
  return p
}

// Fournisseur pour un drive rclone : drive = { id, name, settings: { type } }.
// Entrée du panneau d'après un élément de « rclone lsjson » (Path relatif à dir).
export function rcloneEntry(drive, dir, x) {
  const p = dir ? `${dir}/${x.Path}` : x.Path
  const kind = x.IsDir ? 'dir' : 'file'
  const mime = !x.IsDir && x.MimeType ? clean(String(x.MimeType).split(';')[0], 120) : undefined
  const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
  return {
    source: drive.id, kind, name: clean(x.Name), ref: p,
    size: kind === 'file' && x.Size >= 0 ? Number(x.Size) : undefined,
    modified: x.ModTime ? Date.parse(x.ModTime) || undefined : undefined,
    mime, type: fileType(x.Name, { kind, mime }),
    location: parent ? `${drive.name} › ${parent.split('/').join(' › ')}` : drive.name,
  }
}

// Tout le contenu d'un drive rclone, pour son index (peut être long : une heure au plus).
export async function rcloneListAll(cfg, driveId) {
  const out = await run(cfg, ['lsjson', '-R', '--fast-list', '--', `${remoteName(driveId)}:`], { timeout: 3600e3, maxBuffer: 1024 * 1024 * 1024 })
  return parseJson(out)
}

export function rcloneProvider(drive) {
  const remote = remoteName(drive.id)
  const target = p => `${remote}:${p}`
  const entryOf = (dir, x) => rcloneEntry(drive, dir, x)
  async function list(cfg, where) {
    const dir = parsePath(where)
    const items = parseJson(await run(cfg, ['lsjson', '--', target(dir)], { timeout: 60000 }))
    const segs = dir ? dir.split('/') : []
    return {
      source: drive.id, where: dir, name: segs.at(-1) || drive.name, path: [drive.name, ...segs].join(' › '),
      crumbs: [{ label: drive.name, where: '' }, ...segs.map((s, i) => ({ label: s, where: segs.slice(0, i + 1).join('/') }))],
      parent: segs.length ? segs.slice(0, -1).join('/') : null,
      entries: items.map(x => entryOf(dir, x)),
    }
  }
  async function info(cfg, ref) {
    const p = parsePath(ref)
    if (!p) return { source: drive.id, kind: 'dir', type: 'folder', name: drive.name, ref: '', virtual: true }
    const x = parseJson(await run(cfg, ['lsjson', '--stat', '--', target(p)]))
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
    const base = p.slice(dir ? dir.length + 1 : 0) // rclone ne donne pas toujours le nom d'un dossier
    return entryOf(dir, { ...x, Path: base, Name: base })
  }
  // Recherche par nom : rclone parcourt le drive (profondeur et durée bornées).
  async function search(cfg, where, query, limit = 50) {
    const q = String(query ?? '').trim()
    if (!q) throw new FbError('bad_query', 'Recherche vide')
    const dir = parsePath(where)
    const out = await run(cfg, ['lsjson', '-R', '--max-depth', '8', '--ignore-case', '--include', `*${q.replace(/[\\*?[\]{}]/g, c => `\\${c}`)}*`, '--', target(dir)], { timeout: 45000 })
    const needle = q.toLocaleLowerCase('fr') // rclone renvoie aussi les dossiers traversés
    const entries = parseJson(out).filter(x => String(x.Name).toLocaleLowerCase('fr').includes(needle)).slice(0, limit).map(x => entryOf(dir, x))
    return { source: drive.id, where: dir, query: q, entries, truncated: entries.length >= limit }
  }
  async function open(cfg, entry, { start = 0, end } = {}) {
    const p = parsePath(entry.ref)
    const args = ['cat']
    if (start > 0) args.push('--offset', String(start))
    if (end != null) args.push('--count', String(Math.max(0, end - start)))
    args.push('--', target(p))
    const bin = rcloneBin(cfg)
    if (!existsSync(bin)) throw new FbError('not_connected', 'rclone n\'est pas installé sur le serveur.')
    const child = spawn(bin, args, { env: env(cfg), cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', d => { if (err.length < 2000) err += d })
    child.on('close', code => { if (code && !child.stdout.destroyed) child.stdout.destroy(rcloneError(err || `code ${code}`)) })
    child.stdout.on('close', () => { if (child.exitCode == null) child.kill() }) // lecteur parti : rclone s'arrête
    return { stream: child.stdout, length: undefined } // taille inconnue d'avance : flux sans Content-Length
  }
  // Lien public : seulement après confirmation (vérifiée par le serveur web). Tous les services ne le permettent pas.
  async function share(cfg, ref, { create = false, days = 30 } = {}) {
    if (!create) return null // rclone ne sait pas lire un lien existant sans en créer un
    const p = parsePath(ref)
    const d = Math.min(Math.max(Number(days) || 30, 1), 365)
    const out = await run(cfg, ['link', '--expire', `${d}d`, '--', target(p)], { timeout: 30000 })
      .catch(e => { throw /support/i.test(e.message) ? new FbError('not_supported', `${drive.name} : pas de lien de partage pour ce service.`) : e })
    const url = out.trim().split('\n').pop()
    if (!/^https?:\/\//.test(url)) throw new FbError('rclone_error', 'rclone : lien de partage illisible')
    return { url, validUntil: Date.now() + d * 86400e3 }
  }
  return {
    caps: { bytes: true, search: 'name', recent: false, thumbnail: false, share: true, editor: false },
    available: cfg => existsSync(rcloneBin(cfg)),
    list, info, search, open, share,
    searchEverywhere: (cfg, q, limit) => search(cfg, '', q, limit),
    checkRef: ref => { parsePath(ref) },
    test: async cfg => { await run(cfg, ['lsjson', '--max-depth', '1', '--', target('')], { timeout: 45000 }) },
  }
}
