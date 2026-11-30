// Source « kDrive » : API REST d'Infomaniak. Le token est lu sur disque à chaque appel et ne sort jamais d'ici.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CONFIG_DIR, FbError } from './config.mjs'
import { byDirThenName, clean, fileType } from './util.mjs'

function readToken() {
  const file = path.join(CONFIG_DIR, 'kdrive-token')
  let token
  try { token = readFileSync(file, 'utf8').trim() }
  catch { throw new FbError('token_missing', `Token kDrive introuvable : ${file}`) }
  if (!token) throw new FbError('token_missing', `Token kDrive vide : ${file}`)
  return token
}

// Adresse de l'API : Infomaniak, et rien d'autre. Seuls les tests et la démo (FB_KDRIVE_FAKE=1, avec
// leur propre dossier de configuration) peuvent viser un faux serveur sur la machine elle-même.
const INFOMANIAK = 'https://api.infomaniak.com'
export function kdriveApi(cfg) {
  const base = String(cfg.kdriveApi || INFOMANIAK).replace(/\/+$/, '')
  if (base === INFOMANIAK) return base
  const fakeAllowed = process.env.FB_KDRIVE_FAKE === '1' && Boolean(process.env.FB_CONFIG_DIR)
  if (fakeAllowed && /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(base)) return base
  throw new FbError('config_invalid', `Adresse de l'API kDrive refusée : ${base} (seul ${INFOMANIAK} est accepté)`)
}

async function kdriveCall(cfg, method, pathAndQuery, body) {
  const token = readToken()
  const url = `${kdriveApi(cfg)}${pathAndQuery}` // hors du try : une adresse refusée n'est pas une erreur réseau
  let res
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    })
  } catch (e) {
    throw new FbError('network', `kDrive injoignable (${e?.name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau'})`)
  }
  let json = null
  try { json = await res.json() } catch { /* corps non JSON */ }
  if (res.status === 401) throw new FbError('token_invalid', 'kDrive refuse le token (401). Le régénérer dans le manager Infomaniak.')
  if (res.status === 404) throw new FbError('not_found', 'Élément kDrive introuvable (404)')
  if (!res.ok || json?.result !== 'success') {
    throw new FbError('kdrive_error', `kDrive : réponse inattendue (HTTP ${res.status}${json?.error?.code ? ', ' + clean(json.error.code, 60) : ''})`)
  }
  return json
}
const kdriveGet = (cfg, p) => kdriveCall(cfg, 'GET', p)

// Appel brut (GET) pour l'indexeur : statut, JSON et en-têtes (quota de requêtes), sans lever d'erreur sur le statut HTTP.
export async function kdriveFetch(cfg, pathAndQuery, { timeout = 60000 } = {}) {
  const token = readToken()
  const url = `${kdriveApi(cfg)}${pathAndQuery}`
  let res
  try { res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout) }) }
  catch (e) { throw new FbError('network', `kDrive injoignable (${e?.name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau'})`) }
  let json = null
  try { json = await res.json() } catch { /* corps non JSON */ }
  return { status: res.status, json, headers: res.headers }
}

// Flux du contenu d'un fichier (Range possible). Le corps est lu par l'appelant.
export async function kdriveDownload(cfg, id, { range } = {}) {
  const token = readToken()
  const res = await fetch(`${kdriveApi(cfg)}/2/drive/${cfg.driveId}/files/${kdriveId(cfg, id)}/download`, {
    headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) },
    signal: AbortSignal.timeout(range ? 20000 : 30 * 60e3),
  }).catch(e => { throw new FbError('network', `kDrive injoignable (${e?.name === 'TimeoutError' ? 'délai dépassé' : 'erreur réseau'})`) })
  if (res.status === 401) throw new FbError('token_invalid', 'kDrive refuse le token (401).')
  if (!res.ok) throw new FbError('kdrive_error', `kDrive : téléchargement refusé (HTTP ${res.status})`)
  return res
}

// Miniature d'un fichier (kDrive refuse au-delà de 400 px) ; null s'il n'y en a pas.
export async function kdriveThumb(cfg, id) {
  const token = readToken()
  const res = await fetch(`${kdriveApi(cfg)}/2/drive/${cfg.driveId}/files/${kdriveId(cfg, id)}/thumbnail?width=400&height=400`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000),
  }).catch(() => null)
  const mime = res?.headers.get('content-type') || ''
  if (!res?.ok || !mime.startsWith('image/')) return null
  const buf = Buffer.from(await res.arrayBuffer())
  return buf.length <= 600 * 1024 ? { mime, buf } : null
}

// Réglages propres à un drive kDrive (assistant du panneau) par-dessus ceux de config.json.
export const kdriveDriveCfg = (drive, cfg) => (drive?.settings?.driveId
  ? { ...cfg, driveId: drive.settings.driveId, kdriveRoot: Number(drive.settings.rootId || 1), kdriveRootName: drive.settings.rootName || drive.name }
  : cfg)

export const kdriveLink = (cfg, id) => `https://kdrive.infomaniak.com/app/drive/${cfg.driveId}/redirect/${id}`

export function kdriveEntry(cfg, x) {
  const kind = x.type === 'dir' ? 'dir' : 'file'
  const p = x.path ? clean(x.path) : undefined
  return {
    source: 'kdrive', kind, name: clean(x.name), id: x.id, ref: String(x.id), driveId: String(cfg.driveId),
    path: p, location: p ? path.posix.dirname(p) : undefined,
    size: kind === 'file' ? x.size : undefined,
    modified: x.last_modified_at ? x.last_modified_at * 1000 : undefined,
    mime: x.mime_type ? clean(x.mime_type, 120) : undefined,
    type: fileType(x.name, { kind, mime: x.mime_type }),
    link: kdriveLink(cfg, x.id),
  }
}

async function kdrivePaged(cfg, base, max) {
  const items = []
  let cursor = '', truncated = false
  for (;;) {
    const json = await kdriveGet(cfg, `${base}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    items.push(...json.data)
    if (!json.has_more || !json.cursor) break
    if (items.length >= max) { truncated = true; break }
    cursor = json.cursor
  }
  return { items: items.slice(0, max), truncated: truncated || items.length > max }
}

export const kdriveId = (cfg, where) => {
  const id = String(where ?? '').trim() || String(cfg.kdriveRoot)
  if (!/^\d+$/.test(id)) throw new FbError('bad_id', `Identifiant kDrive invalide : ${id}`)
  return id
}

// Dossiers déjà vus (drive:id → nom, parent) : sert au fil d'Ariane sans requête de plus.
const folders = new Map()
const remember = (cfg, x) => { if (x.type === 'dir' || x.id) folders.set(`${cfg.driveId}:${x.id}`, { name: clean(x.name), parent: x.parent_id ? String(x.parent_id) : null }) }

// Fil d'Ariane jusqu'à la racine configurée (cfg.kdriveRoot : 1 = racine du drive, ou dossier de départ d'un
// drive kDrive ajouté), libellée cfg.kdriveRootName. reached : faux si le dossier n'est pas sous cette racine.
async function crumbsKdrive(cfg, id) {
  const root = String(cfg.kdriveRoot)
  const chain = []
  let cur = String(id)
  for (let hops = 0; cur && hops < 32; hops++) {
    if (cur === root) { chain.unshift({ label: cfg.kdriveRootName || 'kDrive', where: root }); return { chain, reached: true } }
    if (Number(cur) <= 1) break // racine du drive, hors de la racine configurée
    let f = folders.get(`${cfg.driveId}:${cur}`)
    if (!f) {
      try { remember(cfg, (await kdriveGet(cfg, `/3/drive/${cfg.driveId}/files/${cur}`)).data); f = folders.get(`${cfg.driveId}:${cur}`) } catch { break }
    }
    if (!f) break
    chain.unshift({ label: f.name, where: cur })
    cur = f.parent
  }
  return { chain, reached: false }
}

// Listages gardés 30 s dans les processus qui durent : aller-retour entre dossiers sans attente.
const seen = new Map()
export async function listKdrive(cfg, where, { fresh = false } = {}) {
  const id = kdriveId(cfg, where)
  const key = `${cfg.driveId}:${cfg.kdriveRoot}:${cfg.kdriveRootName}:${id}` // le fil d'Ariane dépend du drive et de sa racine
  const hit = seen.get(key)
  if (!fresh && hit && Date.now() - hit.at < 30e3) return hit.value
  const value = await listKdriveNow(cfg, id)
  seen.set(key, { at: Date.now(), value })
  if (seen.size > 200) seen.delete(seen.keys().next().value)
  return value
}

async function listKdriveNow(cfg, id) {
  const d = cfg.driveId
  const [info, page] = await Promise.all([
    kdriveGet(cfg, `/3/drive/${d}/files/${id}?with=path`),
    kdrivePaged(cfg, `/3/drive/${d}/files/${id}/files?order_by=name&order=asc&with=path`, 5000),
  ])
  remember(cfg, info.data)
  for (const x of page.items) if (x.type === 'dir') remember(cfg, x)
  if (info.data.type !== 'dir') throw new FbError('not_a_directory', `Ce n'est pas un dossier : ${clean(info.data.name)}`)
  const entries = page.items.map(x => kdriveEntry(cfg, x)).sort(byDirThenName)
  const parentId = Number(info.data.parent_id) || 0
  const { chain, reached } = await crumbsKdrive(cfg, id)
  // Parent : tant qu'on n'est pas à la racine configurée. Hors de cette racine, jamais au-dessus des dossiers du drive.
  const atRoot = id === String(cfg.kdriveRoot)
  return {
    source: 'kdrive', where: id, name: clean(info.data.name), path: clean(info.data.path),
    crumbs: chain,
    parent: !atRoot && parentId >= 1 && (reached || parentId > 1) ? String(parentId) : null,
    roots: [{ label: cfg.kdriveRootName, where: String(cfg.kdriveRoot) }], entries, truncated: page.truncated,
  }
}

export async function infoKdrive(cfg, where) {
  const info = await kdriveGet(cfg, `/3/drive/${cfg.driveId}/files/${kdriveId(cfg, where)}?with=path`)
  remember(cfg, info.data)
  return kdriveEntry(cfg, info.data)
}

export async function searchKdrive(cfg, where, query, limit = 200) {
  const id = kdriveId(cfg, where)
  if (!String(query || '').trim()) throw new FbError('bad_query', 'Recherche vide')
  const page = await kdrivePaged(cfg,
    `/3/drive/${cfg.driveId}/files/search?query=${encodeURIComponent(query)}&directory_id=${id}&with=path`, limit)
  // kDrive cherche aussi dans le contenu des fichiers : les correspondances par nom passent devant.
  const needle = String(query).toLowerCase()
  const entries = page.items.map(x => {
    const e = kdriveEntry(cfg, x)
    return { ...e, match: e.name.toLowerCase().includes(needle) ? 'name' : 'content' }
  }).sort((a, b) => (a.match === 'name' ? 0 : 1) - (b.match === 'name' ? 0 : 1))
  return { source: 'kdrive', where: id, query, entries, truncated: page.truncated }
}

export async function recentKdrive(cfg, limit = 10) {
  const json = await kdriveGet(cfg, `/3/drive/${cfg.driveId}/files/recents?limit=${limit}&with=path`)
  return json.data.map(x => kdriveEntry(cfg, x))
}

export async function favoritesKdrive(cfg, limit = 30) {
  const json = await kdriveGet(cfg, `/3/drive/${cfg.driveId}/files/favorites?limit=${limit}&with=path`)
  for (const x of json.data) if (x.type === 'dir') remember(cfg, x)
  return json.data.map(x => kdriveEntry(cfg, x)).sort(byDirThenName)
}

// Lien de partage existant (lecture seule) : null s'il n'y en a pas.
export async function getShareLink(cfg, id) {
  try {
    const json = await kdriveGet(cfg, `/2/drive/${cfg.driveId}/files/${kdriveId(cfg, id)}/link`)
    return json.data?.url ? { url: clean(json.data.url, 500), right: json.data.right, validUntil: json.data.valid_until ? json.data.valid_until * 1000 : null } : null
  } catch (e) {
    if (e.code === 'not_found' || e.code === 'kdrive_error') return null
    throw e
  }
}

// Crée un lien public, avec une date d'expiration. Action visible de l'extérieur : l'appelant a demandé confirmation.
export async function createShareLink(cfg, id, { days = 30 } = {}) {
  const validUntil = Math.floor(Date.now() / 1000) + Math.max(1, Math.min(365, Number(days) || 30)) * 86400
  const json = await kdriveCall(cfg, 'POST', `/2/drive/${cfg.driveId}/files/${kdriveId(cfg, id)}/link`,
    { right: 'public', can_download: true, can_edit: false, can_comment: false, valid_until: validUntil })
  return { url: clean(json.data?.url, 500), right: 'public', validUntil: validUntil * 1000 }
}
