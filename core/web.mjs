#!/usr/bin/env node
// Serveur du panneau « Fichiers » : API pour le plugin Orca (et page web de secours).
// Écoute sur l'adresse Tailscale du VPS (jamais sur Internet) et exige une clé d'accès.
import http from 'node:http'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import path from 'node:path'
import * as fb from './lib.mjs'
import { detectNetwork } from './network.mjs'

process.env.FB_PERSIST = '1' // processus durable : connexion Executor gardée ouverte
// Filet de sécurité : une promesse rejetée sans gestionnaire est journalisée, le serveur reste debout.
process.on('unhandledRejection', e => console.error('rejet non géré :', e?.code || e?.message || e))
const HERE = path.dirname(new URL(import.meta.url).pathname)
const PAGE = readFileSync(path.join(HERE, 'web.html'), 'utf8')
// La page n'a qu'un script, en ligne : la politique de sécurité n'autorise que lui (empreinte sha256).
const SCRIPT_HASH = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join(' ') || "'none'"
const cfg = fb.loadConfig()
fb.warmGdrive(cfg)

// Clé d'accès : 48 caractères hexadécimaux. Un fichier vide ou abîmé est remplacé (jamais d'accès sans clé).
function accessKey() {
  const file = path.join(fb.CONFIG_DIR, 'web-key')
  if (existsSync(file)) {
    const k = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{32,128}$/.test(k)) return k
  }
  mkdirSync(fb.CONFIG_DIR, { recursive: true, mode: 0o700 })
  const key = crypto.randomBytes(24).toString('hex')
  writeFileSync(file, key + '\n', { mode: 0o600 })
  return key
}


const KEY = accessKey()
// Version du plugin Orca livrée avec ce serveur : le plugin du PC la compare à la sienne.
// Installé : ../plugin/orca-plugin.json ; depuis le dépôt : ../orca-plugin.json (le plugin est à la racine).
const PLUGIN_VERSION = (() => {
  for (const p of [path.join(HERE, '..', 'plugin', 'orca-plugin.json'), path.join(HERE, '..', 'orca-plugin.json')]) {
    try { return JSON.parse(readFileSync(p, 'utf8')).version } catch { /* suivant */ }
  }
  return null
})()
const PORT = Number(process.env.FB_WEB_PORT || cfg.web.port)
// Écoute sur 127.0.0.1 et sur l'adresse Tailscale (jamais sur toutes les interfaces) ; adresses annoncées au plugin.
const NET = detectNetwork(cfg, PORT)
const BIND = NET.binds.find(b => b !== '127.0.0.1') ?? NET.binds[0]
const HOSTS = NET.hosts

// Empreinte du zip du plugin livré (/plugin.zip), recalculée quand il change.
let shaCache = null
function pluginSha() {
  const zip = path.join(HERE, '..', 'orca-plugin-file-browser.zip')
  try {
    const st = statSync(zip)
    if (shaCache?.m !== st.mtimeMs) shaCache = { m: st.mtimeMs, sha: crypto.createHash('sha256').update(readFileSync(zip)).digest('hex') }
    return shaCache.sha
  } catch { return null }
}

// ---------- Couplage automatique du plugin Orca ----------
// `web.mjs --pair` (lancé par le plugin dans un terminal de cette machine, via Orca) écrit un code à usage
// unique, valable 2 minutes ; le plugin l'échange ici contre la clé (POST /api/pair). La clé n'apparaît
// jamais dans un terminal. Cinq essais faux effacent le code.
const PAIR_FILE = path.join(fb.STATE_DIR, 'pair.json')
const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const hashCode = c => crypto.createHash('sha256').update(String(c).toUpperCase()).digest('hex')
function newPairing() {
  const bytes = crypto.randomBytes(12)
  const code = [...bytes].map(b => PAIR_ALPHABET[b % PAIR_ALPHABET.length]).join('')
  mkdirSync(fb.STATE_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(PAIR_FILE, JSON.stringify({ hash: hashCode(code), expires: Date.now() + 120e3, misses: 0 }), { mode: 0o600 })
  return code
}
// Essais faux comptés par adresse : 5 bloquent cette adresse 10 minutes (sans toucher au code en cours) ;
// 20 au total effacent le code.
const pairMisses = new Map()
function redeemPairing(code, ip) {
  const m = pairMisses.get(ip)
  if (m && m.count >= 5 && Date.now() - m.at < 10 * 60e3) throw new fb.FbError('busy', 'Trop d\'essais : réessayer dans 10 minutes.')
  let p
  try { p = JSON.parse(readFileSync(PAIR_FILE, 'utf8')) } catch { throw new fb.FbError('expired', 'Aucun couplage en cours : relancer la connexion automatique.') }
  if (Date.now() > p.expires) { try { writeFileSync(PAIR_FILE, '') } catch {} ; throw new fb.FbError('expired', 'Code de couplage expiré.') }
  const a = Buffer.from(hashCode(code)), b = Buffer.from(String(p.hash))
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    p.misses = (p.misses || 0) + 1
    pairMisses.set(ip, { count: (m && Date.now() - m.at < 10 * 60e3 ? m.count : 0) + 1, at: Date.now() })
    writeFileSync(PAIR_FILE, p.misses >= 20 ? '' : JSON.stringify(p), { mode: 0o600 })
    throw new fb.FbError('pair_refused', 'Code de couplage refusé.')
  }
  writeFileSync(PAIR_FILE, '', { mode: 0o600 }) // usage unique
  return { key: KEY, addresses: NET.addresses }
}

const sameKey = given => {
  if (!given || !KEY) return false
  const a = Buffer.from(String(given)), b = Buffer.from(KEY)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
// Navigateur : la clé maîtresse ne sert qu'à ouvrir une session ; le cookie porte un jeton de session
// aléatoire, valable 12 h. Les cookies ne dépendent pas du port : un autre service de la même adresse
// recevrait ce jeton (jamais la clé) ; il expire seul et disparaît au redémarrage du serveur.
const COOKIE = `fbs${PORT}`
const SESSION_MS = 12 * 3600e3
const sessions = new Map()
const validSession = token => {
  const at = token && sessions.get(token)
  if (!at) return false
  if (Date.now() - at > SESSION_MS) { sessions.delete(token); return false }
  return true
}
const cookieSession = req => new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{48})`).exec(req.headers.cookie || '')?.[1]

const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src ${SCRIPT_HASH}; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
}
const reply = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  if (res.headersSent) return res.end()
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, ...extra })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)) // un zip part tel quel
}

async function readJson(req) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 512 * 1024) throw new fb.FbError('too_large', 'Requête trop volumineuse')
  }
  let body
  try { body = JSON.parse(raw || '{}') } catch { throw new fb.FbError('bad_json', 'JSON invalide') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new fb.FbError('bad_json', 'Objet JSON attendu')
  return body
}

// ---------- État partagé et attente des changements ----------

// Sélection telle que le panneau l'affiche.
async function selectionView() {
  const sel = await fb.readSelection()
  return {
    state: fb.selectionState(cfg, sel), ttlHours: cfg.selectionTtlHours, lastDelivery: await fb.lastDelivery(),
    revision: await fb.stateRevision(), ...sel,
  }
}

// Les hooks d'agents écrivent dans le dossier d'état depuis d'autres processus : on le surveille,
// et chaque requête en attente (/api/selection/wait) repart dès qu'il change.
const waiters = new Set()
let wakeTimer = null
function wake() {
  clearTimeout(wakeTimer)
  wakeTimer = setTimeout(() => { for (const w of [...waiters]) w() }, 40) // regroupe les écritures d'un même changement
}
mkdirSync(fb.STATE_DIR, { recursive: true, mode: 0o700 })
try { watch(fb.STATE_DIR, () => wake()) } catch { setInterval(wake, 2000) } // repli : relecture périodique

async function waitForChange(since, ms) {
  if ((await fb.stateRevision()) !== since) return
  await new Promise(resolve => {
    const done = () => { clearTimeout(timer); waiters.delete(check); resolve() }
    const check = async () => { if ((await fb.stateRevision()) !== since) done() }
    const timer = setTimeout(done, ms)
    waiters.add(check)
  })
}

// Gestion des drives depuis le panneau. Les identifiants saisis vont directement à rclone (obscurcis dans
// son fichier de configuration) : ni journal, ni réponse ne les contient.
async function driveOp(body) {
  const id = typeof body.id === 'string' ? body.id : ''
  switch (body.op) {
    case 'setup-start': {
      const newId = fb.newDriveId(body.name)
      return { id: newId, ...(await fb.setupStart(cfg, newId, String(body.type ?? ''), body.values ?? {})) }
    }
    case 'setup-answer': return { id, ...(await fb.setupAnswer(cfg, id, body.result)) }
    case 'oauth-start': return fb.oauthStart(cfg, id)
    case 'oauth-finish': return { id, ...(await fb.oauthFinish(cfg, id, body.redirect)) }
    case 'setup-cancel': fb.oauthCancel(); if (!fb.readDrives().some(d => d.id === id)) await fb.removeRemote(cfg, id); return { ok: true }
    case 'add': return { drive: await fb.addDrive(cfg, body.drive ?? {}), drives: fb.drivesView() }
    case 'update': return { drive: await fb.updateDrive(id, body.patch ?? {}), drives: fb.drivesView() }
    case 'reorder': await fb.reorderDrives(body.ids); return { drives: fb.drivesView() }
    case 'remove': await fb.removeDrive(cfg, id, { confirm: body.confirm === true }); return { drives: fb.drivesView() }
    // Index de recherche du drive : activer (premier passage lancé tout de suite), fréquence, désactiver (efface).
    case 'index-set': {
      const st = await fb.setIndex(cfg, id, { enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined, every: body.every })
      if (st.enabled && !st.exists && !st.running) fb.startRefresh(cfg, id)
      return { drives: fb.drivesView() }
    }
    case 'index-refresh': fb.startRefresh(cfg, id, { full: body.full === true }); return { drives: fb.drivesView() }
    default: throw new fb.FbError('bad_request', 'Opération inconnue')
  }
}

function shareProvider(source, ref) {
  const p = fb.provider(source)
  if (!p.caps.share) throw new fb.FbError('not_supported', `Lien de partage : pas pour ${p.label}`)
  p.checkRef?.(ref)
  return p
}

// ---------- Téléchargements : ticket de 30 minutes, ouvert ou copié depuis le panneau ----------

const tickets = new Map()
function newTicket(item) {
  for (const [t, v] of tickets) if (v.expires < Date.now()) tickets.delete(t)
  const t = crypto.randomBytes(24).toString('hex')
  tickets.set(t, { item, expires: Date.now() + 30 * 60e3 })
  return t
}

const disposition = name => {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

async function serveTicket(req, res, ticket) {
  // Réutilisable 30 minutes : un navigateur qui relance ou reprend le téléchargement doit pouvoir le faire.
  const t = tickets.get(ticket)
  if (!t || t.expires < Date.now()) return reply(res, 410, 'Lien de téléchargement expiré : relancer « Télécharger » depuis le panneau.', 'text/plain; charset=utf-8')
  const { item } = t
  const { stream, length, name } = await fb.provider(item.source).open(cfg, item, {})
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/octet-stream', ...(length != null ? { 'Content-Length': length } : {}), 'Content-Disposition': disposition(name ? path.basename(name) : item.name) })
  return pipeline(stream, res)
}

// ---------- Import depuis le navigateur ----------

// Reçoit un fichier (corps brut), l'écrit sous le dossier d'import et l'ajoute à la sélection.
// Écrit d'abord dans un .part : pas de fichier à moitié reçu.
async function importFile(req, url) {
  const max = cfg.importMaxMb * 1024 * 1024
  if (Number(req.headers['content-length'] || 0) > max) throw new fb.FbError('too_large', `Fichier au-delà de ${cfg.importMaxMb} Mo`)
  req.socket.setTimeout(120000, () => req.destroy(new fb.FbError('import_failed', 'Import interrompu (aucune donnée reçue depuis 2 minutes)')))
  const dest = await fb.importTarget(cfg, url.searchParams.get('name')) // nom réservé (fichier vide créé)
  const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`
  let seen = 0
  const meter = new Transform({ transform(chunk, _enc, done) {
    seen += chunk.length
    done(seen > max ? new fb.FbError('too_large', `Fichier au-delà de ${cfg.importMaxMb} Mo`) : null, chunk)
  } })
  try {
    await pipeline(req, meter, createWriteStream(part, { mode: 0o600, flags: 'wx' }))
    await fsp.rename(part, dest)
  } catch (e) {
    await fsp.rm(part, { force: true }).catch(() => {})
    await fsp.rm(dest, { force: true }).catch(() => {})
    throw e instanceof fb.FbError ? e : new fb.FbError('import_failed', 'Import interrompu')
  }
  await fb.addToSelection(cfg, [{ source: 'vps', path: dest }])
  return { source: 'vps', kind: 'file', name: path.basename(dest), path: dest, ref: dest, size: seen }
}

// ---------- API ----------

const STATUS = { not_a_file: 400, not_a_directory: 400, bad_name: 400, too_large: 413, too_many: 409, not_connected: 503, not_supported: 501, gdrive_error: 502, rclone_error: 502, conflict: 409, pair_refused: 403, auth_failed: 502, setup_failed: 502, expired: 410, bad_request: 400, bad_source: 400, not_found: 404, outside_roots: 403, permission_denied: 403, token_invalid: 502, token_missing: 500, network: 502, kdrive_error: 502, busy: 503, confirm_required: 409, import_failed: 500, disk_full: 507, config_invalid: 500 }
// Erreurs du système de fichiers : un message clair plutôt qu'une erreur interne.
const ERRNO = { EACCES: ['permission_denied', 'Accès refusé par le système'], EPERM: ['permission_denied', 'Accès refusé par le système'], ENOENT: ['not_found', 'Fichier ou dossier introuvable'], ENAMETOOLONG: ['bad_name', 'Nom trop long'], ENOSPC: ['disk_full', 'Disque du VPS plein'], ENOTDIR: ['not_a_directory', 'Ce n\'est pas un dossier'] }

const items = body => {
  const list = Array.isArray(body.items) ? body.items : body.item ? [body.item] : []
  if (list.length > 500) throw new fb.FbError('too_many', 'Trop d\'éléments en une fois')
  return list
}

async function changeSelection(body) {
  const op = body.op
  if (op === 'add') {
    const sel = await fb.addToSelection(cfg, items(body), { trusted: true, ...(body.target !== undefined ? { target: body.target } : {}) })
    fb.prefetch(cfg, sel.added) // copies locales prêtes avant que le message parte
  } else if (op === 'remove') await fb.removeFromSelection(items(body).map(it => fb.keyOf(fb.normalizeItem(it))))
  else if (op === 'clear') await fb.clearSelection()
  else if (op === 'touch') await fb.touchSelection()
  else if (op === 'target') await fb.setTarget(body.target ?? null)
  else if (op === 'restore') { const sel = await fb.restoreDelivery(cfg, body.at, body.target); fb.prefetch(cfg, sel.added) }
  else throw new fb.FbError('bad_op', 'Opération inconnue')
  return selectionView()
}

const writeGuard = req => {
  // En-tête maison + JSON : un formulaire d'un autre site ne peut pas produire cette requête.
  if (req.headers['x-fb'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) {
    throw new fb.FbError('bad_request', 'En-têtes manquants')
  }
}

async function api(req, res, url) {
  const q = url.searchParams
  if (req.method === 'GET') {
    if (url.pathname === '/api/meta') {
      return reply(res, 200, {
        version: fb.VERSION, pluginVersion: PLUGIN_VERSION, vpsDefault: cfg.vpsDefault, kdriveRoot: String(cfg.kdriveRoot), kdriveRootName: cfg.kdriveRootName,
        vpsRoots: await fb.vpsRoots(cfg), importDir: cfg.importDir, importMaxMb: cfg.importMaxMb, prefetchMaxMb: cfg.prefetchMaxMb,
        addresses: NET.addresses, // le plugin s'en sert pour basculer d'une adresse à l'autre
        pluginSha256: pluginSha(), // vérifiée par la commande de mise à jour affichée dans le panneau
      })
    }
    if (url.pathname === '/api/list') return reply(res, 200, await fb.list(cfg, q.get('source'), q.get('where') || undefined, q.get('page') || undefined, { fresh: q.get('fresh') === '1' }))
    if (url.pathname === '/api/info') return reply(res, 200, await fb.info(cfg, q.get('source'), q.get('ref')))
    if (url.pathname === '/api/preview') return reply(res, 200, await fb.preview(cfg, q.get('source'), q.get('ref'), { images: q.get('images') === '1' }))
    if (url.pathname === '/api/search') {
      if (q.get('source') === 'all') return reply(res, 200, await fb.searchAll(cfg, q.get('q')))
      if (!q.get('where')) return reply(res, 200, await fb.searchSource(cfg, q.get('source'), q.get('q')))
      return reply(res, 200, await fb.search(cfg, q.get('source'), q.get('where') || undefined, q.get('q'), 200))
    }
    if (url.pathname === '/api/home') return reply(res, 200, await fb.home(cfg))
    if (url.pathname === '/api/raw') return reply(res, 200, await fb.readRange(cfg, q.get('source'), q.get('ref'), q.get('offset'), q.get('length')))
    if (url.pathname === '/api/thumb') return reply(res, 200, await fb.thumbnail(cfg, q.get('source'), q.get('ref')))
    if (url.pathname === '/api/selection') return reply(res, 200, await selectionView())
    if (url.pathname === '/api/selection/wait') {
      await waitForChange(String(q.get('since') || ''), Math.min(Math.max(Number(q.get('timeout')) || 25000, 1000), 50000))
      return reply(res, 200, await selectionView())
    }
    if (url.pathname === '/api/share') {
      const p = shareProvider(q.get('source') || 'kdrive', q.get('ref'))
      return reply(res, 200, { link: await p.share(cfg, q.get('ref'), { create: false }) })
    }
    if (url.pathname === '/api/sources') return reply(res, 200, { sources: await fb.sourcesInfo(cfg) })
    if (url.pathname === '/api/drives') return reply(res, 200, { drives: fb.drivesView(), connectors: fb.connectorsView() })
    if (url.pathname === '/api/drives/catalog') {
      const all = await fb.rcloneCatalog(cfg)
      const t = q.get('type')
      if (t) return reply(res, 200, all.find(x => x.type === t) ?? (() => { throw new fb.FbError('not_found', 'Service inconnu') })())
      return reply(res, 200, { services: all.map(({ type, description, oauth }) => ({ type, description, oauth })) })
    }
  }
  if (req.method === 'PUT' && url.pathname === '/api/import') {
    if (req.headers['x-fb'] !== '1') return reply(res, 400, { error: 'bad_request', message: 'En-têtes manquants' })
    return reply(res, 200, { imported: await importFile(req, url), selection: await selectionView() })
  }
  if (req.method === 'POST') {
    writeGuard(req)
    const body = await readJson(req)
    if (url.pathname === '/api/selection') return reply(res, 200, await changeSelection(body))
    if (url.pathname === '/api/download') {
      const e = await fb.info(cfg, body.source, body.ref)
      if (e.kind !== 'file') throw new fb.FbError('not_a_file', 'Seuls les fichiers se téléchargent')
      const p = fb.provider(e.source)
      if (p.downloadUrl) return reply(res, 200, { url: p.downloadUrl(e), via: 'link' })
      if (!p.caps.bytes) throw new fb.FbError('not_supported', `${p.label} : téléchargement par le lien du drive`)
      // path : le plugin le complète avec l'adresse par laquelle il joint le serveur (http, https via tailscale serve…).
      const dl = `/dl/${newTicket(e)}/${encodeURIComponent(e.name)}`
      return reply(res, 200, { url: `http://${req.headers.host}${dl}`, path: dl, via: 'ticket', expiresInS: 1800 })
    }
    if (url.pathname === '/api/share') {
      const p = shareProvider(body.source || 'kdrive', body.ref)
      // Action visible de l'extérieur : le panneau a montré ce qu'elle fait et l'utilisateur a confirmé.
      if (body.confirm !== true) throw new fb.FbError('confirm_required', 'Confirmation requise avant de créer un lien public')
      const existing = await p.share(cfg, body.ref, { create: false })
      return reply(res, 200, { link: existing || await p.share(cfg, body.ref, { create: true, days: body.days }), created: !existing })
    }
    if (url.pathname === '/api/drives') return reply(res, 200, await driveOp(body))
    if (url.pathname === '/api/fetch') {
      const e = await fb.info(cfg, body.source, body.ref)
      return reply(res, 200, await fb.fetchToCache(cfg, e))
    }
  }
  reply(res, 404, { error: 'not_found', message: 'Route inconnue' })
}

const server = http.createServer(async (req, res) => {
  try {
    // Refuse les requêtes adressées à un autre nom (protection contre le DNS rebinding).
    if (!HOSTS.has(req.headers.host)) return reply(res, 421, 'Hôte inattendu', 'text/plain; charset=utf-8')
    const url = new URL(req.url, `http://${req.headers.host}`)
    if (url.pathname === '/' && url.searchParams.has('k')) {
      if (!sameKey(url.searchParams.get('k'))) return reply(res, 401, 'Clé refusée', 'text/plain; charset=utf-8')
      const token = crypto.randomBytes(24).toString('hex')
      for (const [t, at] of sessions) if (Date.now() - at > SESSION_MS) sessions.delete(t)
      sessions.set(token, Date.now())
      return reply(res, 302, '', 'text/plain', {
        'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`, Location: '/',
      })
    }
    // Le plugin Orca à installer sur le PC : du code seulement, sans clé ni donnée, donc sans clé d'accès
    // (téléchargeable d'une commande PowerShell). Le serveur n'écoute que sur Tailscale.
    if (url.pathname === '/plugin.zip') {
      const zip = path.join(HERE, '..', 'orca-plugin-file-browser.zip')
      if (!existsSync(zip)) return reply(res, 404, 'Plugin non préparé : relancer install.sh', 'text/plain; charset=utf-8')
      return reply(res, 200, readFileSync(zip), 'application/zip', { 'Content-Disposition': 'attachment; filename="orca-plugin-file-browser.zip"' })
    }
    // Téléchargement : le ticket (aléatoire, 30 minutes) tient lieu de clé.
    const dl = /^\/dl\/([0-9a-f]{48})(?:\/[^/]*)?$/.exec(url.pathname)
    if (dl && req.method === 'GET') return await serveTicket(req, res, dl[1])
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      if (req.headers['x-fb'] !== '1') return reply(res, 400, { error: 'bad_request', message: 'En-têtes manquants' })
      req.setTimeout(10000, () => req.destroy()) // pas de requête lente sans clé
      const body = await readJson(req)
      return reply(res, 200, redeemPairing(String(body.code ?? '').trim(), req.socket.remoteAddress))
    }
    // Le cookie sert au navigateur ; l'en-tête X-FB-Key sert au plugin Orca du PC.
    if (!validSession(cookieSession(req)) && !sameKey(req.headers['x-fb-key'])) {
      return reply(res, 401, { error: 'bad_key', message: 'Accès refusé : clé absente ou périmée.' })
    }
    if (url.pathname === '/') return reply(res, 200, PAGE, 'text/html; charset=utf-8')
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    reply(res, 404, 'Introuvable', 'text/plain; charset=utf-8')
  } catch (e) {
    let err = e
    if (!(e instanceof fb.FbError) && ERRNO[e?.code]) err = new fb.FbError(...ERRNO[e.code])
    if (err instanceof fb.FbError) {
      res.fbError = err.code
      return reply(res, STATUS[err.code] || 400, { error: err.code, message: err.message })
    }
    res.fbError = 'internal'
    console.error('erreur interne :', e?.code || e?.message || e)
    reply(res, 500, { error: 'internal', message: 'Erreur interne du panneau' })
  }
})
// Une ligne par requête d'API : route, statut, durée, code d'erreur. Jamais la requête complète (clé, noms).
server.on('request', (req, res) => {
  const t0 = Date.now()
  res.on('finish', () => {
    const route = String(req.url || '').split('?')[0]
    if (!route.startsWith('/api/') || route === '/api/selection/wait') return
    console.log(JSON.stringify({ r: `${req.method} ${route}`, s: res.statusCode, ms: Date.now() - t0, ...(res.fbError ? { e: res.fbError } : {}) }))
  })
})
server.requestTimeout = 0 // les téléchargements de rushes peuvent durer
server.headersTimeout = 30000

const preferred = NET.addresses.find(a => a.kind !== 'local') ?? NET.addresses[0]
const link = `${preferred?.url ?? `http://${BIND}:${PORT}`}/?k=${KEY}`
if (process.argv.includes('--url')) { console.log(link); process.exit(0) }
// Couplage : un code à usage unique et les adresses, entre deux marqueurs, en morceaux courts (un terminal
// étroit coupe les lignes longues). Le plugin Orca lit ces lignes dans le terminal qu'il a ouvert ici.
if (process.argv.includes('--pair')) {
  const nonce = /^[0-9a-f]{32}$/.test(process.env.FB_PAIR_NONCE || '') ? process.env.FB_PAIR_NONCE : undefined
  const payload = Buffer.from(JSON.stringify({ v: 1, code: newPairing(), addresses: NET.addresses, version: fb.VERSION, nonce })).toString('base64url')
  console.log('FB-PAIR-BEGIN')
  for (let i = 0; i < payload.length; i += 48) console.log(payload.slice(i, i + 48))
  console.log('FB-PAIR-END')
  process.exit(0)
}
for (const b of NET.binds) {
  if (!b || b === '0.0.0.0' || b === '::' || !/^[0-9a-f.:]+$/i.test(b)) {
    console.error('Refus : le panneau ne doit pas écouter sur toutes les interfaces. Régler web.bind sur une adresse précise.')
    process.exit(1)
  }
  // Une adresse publique servirait la clé en clair sur Internet : seulement 127.x, Tailscale (100.64/10) ou un
  // réseau privé, sauf réglage explicite web.allowPublicBind (derrière un proxy https, par exemple).
  const priv = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(b) || b === '::1' || /^f[cd]/i.test(b)
  if (!priv && cfg.web.allowPublicBind !== true) {
    console.error(`Refus : ${b} est une adresse publique. Utiliser Tailscale, ou régler web.allowPublicBind derrière un proxy https.`)
    process.exit(1)
  }
}
server.maxConnections = 256
const servers = NET.binds.map((b, i) => (i === 0 ? server : Object.assign(http.createServer(server.listeners('request')[0]), { requestTimeout: 0, headersTimeout: 30000 })))
servers.forEach((srv, i) => {
  srv.on('error', e => {
    if (i > 0) { console.error(`Écoute ${NET.binds[i]} impossible (${e.code}) : ignorée`); return }
    console.error(`Panneau non démarré : ${e.code === 'EADDRINUSE' ? `port ${PORT} déjà pris` : e.message}`); process.exit(1)
  })
  // Le lien contient la clé : il n'est écrit que sur demande (--url), jamais dans les journaux.
  srv.listen(PORT, NET.binds[i], () => console.log(`Panneau Fichiers ${fb.VERSION} sur http://${NET.binds[i]}:${PORT}/ (lien avec clé : node ${path.join(HERE, 'web.mjs')} --url)`))
})
// Au démarrage du serveur, Tailscale n'a pas toujours son adresse : on la guette, puis on l'ajoute.
if (!process.env.FB_WEB_BIND && !cfg.web.bind && !NET.tailscale.ip) {
  const timer = setInterval(() => {
    const again = detectNetwork(cfg, PORT)
    const ip = again.tailscale.ip
    if (!ip || NET.binds.includes(ip)) return
    clearInterval(timer)
    const srv = Object.assign(http.createServer(server.listeners('request')[0]), { requestTimeout: 0, headersTimeout: 30000 })
    srv.on('error', e => console.error(`Écoute ${ip} impossible (${e.code})`))
    srv.listen(PORT, ip, () => {
      NET.binds.push(ip)
      for (const h of again.hosts) HOSTS.add(h)
      NET.addresses.splice(0, NET.addresses.length, ...again.addresses)
      NET.tailscale = again.tailscale
      console.log(`Panneau Fichiers aussi sur http://${ip}:${PORT}/ (Tailscale)`)
    })
  }, 30000)
  timer.unref?.()
}
