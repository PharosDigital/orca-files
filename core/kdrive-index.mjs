// Indexeur kDrive : remplit l'index (index-engine.mjs) par l'API d'Infomaniak.
// La recherche de kDrive cherche aussi dans le contenu et trie du plus ancien au plus récent : « kbis » y rend
// d'abord des factures. L'index, lui, se cherche par nom et chemin, du plus récent au plus ancien.
//
//   Exploration complète : /3/drive/<id>/files/search sans mot-clé rend tout le drive, 1 000 éléments par page.
//   Mise à jour : /3/drive/<id>/activities depuis la dernière fois ; seuls les éléments touchés sont relus.
// Le token n'est lu que par kdrive.mjs ; rien ici ne l'affiche ni ne l'écrit.
import { FbError } from './config.mjs'
import { kdriveFetch } from './kdrive.mjs'
import { readIndexData, writeIndex } from './index-engine.mjs'

const FULL_EVERY_MS = 7 * 86400e3 // une exploration complète par semaine au moins, en plus des mises à jour
const INCREMENTAL_MAX = 250 // au-delà de ce nombre d'éléments touchés, une exploration complète coûte moins de requêtes
// Élément de l'index d'après un fichier de l'API : [id, parent, dossier (1/0), nom, taille, modifié (s), ajouté (s), mime]
const row = x => [x.id, x.parent_id ?? null, x.type === 'dir' ? 1 : 0, String(x.name ?? ''), x.type === 'dir' ? null : (x.size ?? null),
  x.last_modified_at ?? null, x.added_at ?? null, x.mime_type ?? null]

export const kdriveIndexKey = cfg => `kdrive-${Number(cfg.driveId)}`

// ---------- Appels à kDrive, polis ----------

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function makeClient(cfg, { gapMs = Number(process.env.FB_KDRIVE_GAP_MS ?? 250), log = () => {} } = {}) {
  let last = 0, calls = 0
  return {
    get calls() { return calls },
    async get(p, { allow404 = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        const wait = last + gapMs - Date.now()
        if (wait > 0) await sleep(wait)
        last = Date.now()
        calls++
        let r
        try { r = await kdriveFetch(cfg, p) }
        catch (e) { if (attempt < 4) { await sleep(2000 * 2 ** attempt); continue } throw e }
        if (r.status === 429 || r.status >= 500) {
          if (attempt >= 8) throw new FbError('kdrive_error', `kDrive : HTTP ${r.status} répété`)
          const ra = Number(r.headers.get('retry-after')) || (r.status === 429 ? 60 : 5 * (attempt + 1))
          log(`kDrive répond ${r.status} : pause de ${ra} s`)
          await sleep(ra * 1000)
          continue
        }
        if (r.status === 401) throw new FbError('token_invalid', 'kDrive refuse le token (401).')
        if (r.status === 404 && allow404) return null
        if (r.status !== 200 || r.json?.result !== 'success') {
          throw new FbError('kdrive_error', `kDrive : réponse inattendue (HTTP ${r.status}${r.json?.error?.code ? ', ' + String(r.json.error.code).slice(0, 60) : ''})`)
        }
        const remaining = r.headers.get('x-ratelimit-remaining') == null ? NaN : Number(r.headers.get('x-ratelimit-remaining'))
        if (Number.isFinite(remaining) && remaining < 25) { log(`Quota de requêtes presque épuisé (${remaining}) : pause d'une minute`); await sleep(60e3) }
        return r.json
      }
    },
  }
}

// Tous les éléments sous un dossier (le drive entier pour 1), par la recherche sans mot-clé, 1 000 par page.
async function listAllUnder(api, driveId, dirId, onPage) {
  const out = new Map()
  let cursor = ''
  for (let page = 0; page < 5000; page++) {
    const json = await api.get(`/3/drive/${driveId}/files/search?directory_id=${dirId}&limit=1000&order_by=last_modified_at&order=asc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    for (const x of json.data || []) if (x?.id) out.set(x.id, x)
    onPage?.(out.size)
    if (!json.has_more || !json.cursor) break
    cursor = json.cursor
  }
  return out
}

// Chemins des dossiers parents absents de l'index (ex. un espace qu'on ne voit pas en entier) : lus un par un.
async function fillAnchors(api, driveId, byId, anchors) {
  const missing = new Set()
  for (const r of byId.values()) if (r[1] && r[1] !== 1 && !byId.has(r[1]) && !(r[1] in anchors)) missing.add(r[1])
  for (const id of [...missing].slice(0, 500)) {
    const json = await api.get(`/3/drive/${driveId}/files/${id}?with=path`, { allow404: true })
    anchors[id] = json?.data?.path ? String(json.data.path) : '/…'
  }
  for (const k of Object.keys(anchors)) if (byId.has(Number(k)) || ![...byId.values()].some(r => r[1] === Number(k))) delete anchors[k]
}

async function serverNow(api, driveId) {
  const json = await api.get(`/3/drive/${driveId}/files/1`, { allow404: true })
  return json?.response_at || Math.floor(Date.now() / 1000)
}

export async function fullCrawl(cfg, { log = () => {}, client } = {}) {
  const driveId = String(cfg.driveId)
  const api = client || makeClient(cfg, { log })
  const t0 = Date.now()
  const startedAt = await serverNow(api, driveId) // les changements pendant l'exploration seront repris par la mise à jour suivante
  let lastLog = 0
  const found = await listAllUnder(api, driveId, 1, n => { if (n - lastLog >= 20000) { lastLog = n; log(`… ${n} éléments`) } })
  const byId = new Map([...found.values()].map(x => [x.id, row(x)]))
  const anchors = {}
  await fillAnchors(api, driveId, byId, anchors)
  let expected = null
  try { expected = (await api.get(`/3/drive/${driveId}/files/1/count?depth=unlimited`)).data } catch { /* facultatif */ }
  const now = Date.now()
  const items = [...byId.values()]
  const stats = { files: items.filter(r => !r[2]).length, dirs: items.filter(r => r[2]).length, durationMs: now - t0, calls: api.calls, expected }
  const data = { meta: { driveId, refreshedAt: now, fullCrawlAt: now, activityFrom: startedAt, mode: 'full', stats }, anchors, items }
  await writeIndex(kdriveIndexKey(cfg), data)
  return { mode: 'full', ...stats }
}

// Actions de l'activité kDrive qui ne changent ni nom, ni place, ni contenu.
const IGNORED = /^file_(access|favorite|share|comment|categor|lock|unlock|color)/

export async function incrementalRefresh(cfg, { log = () => {}, client } = {}) {
  const driveId = String(cfg.driveId)
  const api = client || makeClient(cfg, { log })
  const t0 = Date.now()
  const data = readIndexData(kdriveIndexKey(cfg))
  const from = Math.max(0, (data.meta.activityFrom || Math.floor(data.meta.refreshedAt / 1000)) - 300) // 5 min de recouvrement
  const touched = new Set()
  let cursor = '', serverAt = null
  for (let page = 0; page < 50; page++) {
    const json = await api.get(`/3/drive/${driveId}/activities?lang=fr&limit=1000&from_date=${from}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    serverAt ??= json.response_at || Math.floor(Date.now() / 1000)
    for (const a of json.data || []) if (a.file_id > 1 && /^file_/.test(a.action) && !IGNORED.test(a.action)) touched.add(a.file_id)
    if (touched.size > INCREMENTAL_MAX) return { ...(await fullCrawl(cfg, { log, client: api })), reason: `${touched.size}+ éléments modifiés` }
    if (!json.has_more || !json.cursor) break
    cursor = json.cursor
  }
  const byId = new Map(data.items.map(r => [r[0], r]))
  const anchors = data.anchors || {}
  const children = () => { const m = new Map(); for (const r of byId.values()) { if (!m.has(r[1])) m.set(r[1], []); m.get(r[1]).push(r[0]) } return m }
  const dropTree = (id, kids) => { byId.delete(id); for (const c of kids.get(id) || []) dropTree(c, kids) }
  let updated = 0, removed = 0, added = 0
  for (const id of touched) {
    const json = await api.get(`/3/drive/${driveId}/files/${id}`, { allow404: true })
    const x = json?.data
    if (!x || (x.status && x.status !== 'ok')) { // supprimé, à la corbeille ou invisible
      if (byId.has(id)) { const n = byId.size; dropTree(id, children()); removed += n - byId.size }
      continue
    }
    const known = byId.has(id)
    byId.set(id, row(x))
    known ? updated++ : added++
    if (x.type === 'dir' && !known) { // dossier arrivé avec son contenu (déplacé, restauré) : son contenu aussi
      for (const [cid, c] of await listAllUnder(api, driveId, id)) { if (!byId.has(cid)) added++; byId.set(cid, row(c)) }
    }
  }
  await fillAnchors(api, driveId, byId, anchors)
  const now = Date.now()
  const items = [...byId.values()]
  const stats = { files: items.filter(r => !r[2]).length, dirs: items.filter(r => r[2]).length, durationMs: now - t0, calls: api.calls,
    touched: touched.size, added, updated, removed, expected: data.meta.stats?.expected ?? null }
  await writeIndex(kdriveIndexKey(cfg), { meta: { ...data.meta, refreshedAt: now, activityFrom: serverAt, mode: 'incremental', stats }, anchors, items })
  return { mode: 'incremental', ...stats }
}

// Met à jour : exploration complète si l'index manque, a plus d'une semaine ou si on la demande ; sinon par l'activité.
// Le verrou est pris par l'appelant (indexes.mjs).
export async function refreshKdriveIndex(cfg, { full = false, log = () => {}, now = Date.now() } = {}) {
  if (!cfg?.driveId) throw new FbError('config_invalid', 'kDrive non configuré (identifiant du drive absent).')
  let meta = null
  try { meta = readIndexData(kdriveIndexKey(cfg)).meta } catch { /* absent ou illisible : exploration complète */ }
  if (full || !meta || now - (meta.fullCrawlAt || 0) > FULL_EVERY_MS) return fullCrawl(cfg, { log })
  try { return await incrementalRefresh(cfg, { log }) }
  catch (e) {
    if (e.code === 'token_invalid' || e.code === 'network') throw e
    log(`Mise à jour impossible (${e.message}) : exploration complète`)
    return fullCrawl(cfg, { log })
  }
}
