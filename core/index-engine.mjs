// Moteur des index de drives : la liste de tous les fichiers et dossiers d'un drive (noms, chemins, tailles, dates),
// gardée sur le serveur, et la recherche dedans : noms puis chemins, sans accents ni casse, du plus récent au plus ancien.
// Les indexeurs (indexes.mjs, kdrive-index.mjs) remplissent l'index ; ce module le stocke et y cherche.
//
//   Stockage : un JSON compressé (gzip) par drive, mode 600, dans ~/.local/share/file-browser/index/ (dossier 700),
//   avec un petit fichier .meta.json à côté (date, nombres) que le panneau lit sans charger l'index.
//   Node 20 n'a pas node:sqlite et le noyau n'a aucune dépendance npm : tout tient en mémoire, 260 000 éléments
//   se parcourent en quelques dizaines de millisecondes.
//   Un élément : [id, parent, dossier (1/0), nom, taille, modifié (s), ajouté (s), mime, référence?]. La racine a l'id 1 ;
//   la référence (facultative) est l'identifiant de l'élément dans sa source (Google Drive, indexeur générique) ;
//   « anchors » donne le chemin d'un dossier dont le parent n'est pas dans l'index (racines, espaces partiels).
import { existsSync, readFileSync, statSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { FbError } from './config.mjs'
import { extOf } from './util.mjs'

const FB_HOME = process.env.FB_HOME || path.join(os.homedir(), '.local', 'share', 'file-browser')
export const INDEX_DIR = process.env.FB_INDEX_DIR || path.join(FB_HOME, 'index')
const VERSION = 1
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,80}$/
const checkKey = key => { if (!KEY_RE.test(String(key))) throw new FbError('bad_request', `Clé d'index invalide : ${key}`); return String(key) }
export const indexFile = key => path.join(INDEX_DIR, `${checkKey(key)}.json.gz`)
const metaFile = key => path.join(INDEX_DIR, `${checkKey(key)}.meta.json`)
const lockFile = key => path.join(INDEX_DIR, `${checkKey(key)}.lock`)

// ---------- Texte : sans accents, sans casse, sans séparateurs ----------

export const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/ß/g, 'ss')
// « K-bis », « K bis » et « KBIS » donnent tous « kbis » ; « d'immatriculation » donne « dimmatriculation ».
export const compact = s => fold(s).replace(/[^\p{L}\p{N}]+/gu, '')

// Synonymes : chaque groupe rassemble des expressions équivalentes (une requête qui en contient une cherche aussi les autres).
export const SYNONYMS = [
  ['kbis', 'k-bis', 'extrait kbis', "extrait d'immatriculation", 'extrait immatriculation'],
  ['facture', 'invoice'],
  ['devis', 'quotation', 'quote'],
]
// Mots de la requête, sans accents ni séparateurs. Une lettre seule se colle au mot suivant (« k bis » → « kbis ») :
// seule, elle se trouverait partout (« K » de « Kiosque » + « bis » de « Hibiscus »).
function tokensOf(s) {
  const raw = fold(s).split(/[\s/\\]+/).map(compact).filter(Boolean)
  const out = []
  for (let i = 0; i < raw.length; i++) out.push(raw[i].length === 1 && i + 1 < raw.length ? raw[i] + raw[++i] : raw[i])
  return out
}
const GROUPS = SYNONYMS.map(g => {
  const seen = new Set()
  return g.map(tokensOf).filter(t => t.length && !seen.has(t.join(' ')) && seen.add(t.join(' ')))
    .sort((a, b) => b.length - a.length) // l'expression la plus longue d'abord : « extrait kbis » avant « kbis »
})

// Variantes d'une requête (listes de mots) : la requête elle-même, puis ses formes avec synonymes.
export function queryVariants(query) {
  const base = tokensOf(query)
  if (!base.length) return []
  let variants = [base]
  for (const group of GROUPS) {
    const next = []
    for (const v of variants) {
      next.push(v)
      for (const phrase of group) {
        const at = indexOfSeq(v, phrase)
        if (at < 0) continue
        for (const other of group) if (other !== phrase) next.push([...v.slice(0, at), ...other, ...v.slice(at + phrase.length)])
        break
      }
    }
    variants = next
  }
  const uniq = new Map(variants.map(v => [v.join(' '), v]))
  return [...uniq.values()].slice(0, 24)
}
function indexOfSeq(list, seq) {
  for (let i = 0; i + seq.length <= list.length; i++) if (seq.every((t, j) => list[i + j] === t)) return i
  return -1
}

// ---------- Index en mémoire ----------

// Construit l'index consultable à partir des données stockées : chemins recalculés par les parents.
export function buildIndex(data) {
  const byId = new Map()
  for (const r of data.items) byId.set(r[0], r)
  const anchors = new Map(Object.entries(data.anchors || {}).map(([k, v]) => [Number(k), v]))
  const dirPath = new Map(), dirKey = new Map()
  const pathOf = (id, hops = 0) => {
    if (id === 1 || id == null) return ''
    if (dirPath.has(id)) return dirPath.get(id)
    const r = byId.get(id)
    let p
    if (anchors.has(id)) p = anchors.get(id)
    else if (!r || hops > 64) p = `/…`
    else p = `${pathOf(r[1], hops + 1)}/${r[3]}`
    dirPath.set(id, p)
    return p
  }
  const keyOf = id => { // chemin du dossier, sans accents ni séparateurs
    if (!dirKey.has(id)) dirKey.set(id, compact(pathOf(id)))
    return dirKey.get(id)
  }
  const items = data.items.map(r => ({
    id: r[0], parent: r[1], dir: r[2] === 1, name: r[3], size: r[4], modified: r[5], added: r[6], mime: r[7], ref: r[8] ?? null,
    key: compact(r[3]), ext: r[2] === 1 ? '' : extOf(r[3]),
  }))
  let byRef = null
  return {
    meta: data.meta, byId, items,
    // Élément d'après sa référence dans la source (9e colonne : drives qui ont leurs propres identifiants).
    byRef(ref) {
      if (!byRef) { byRef = new Map(); for (const it of items) if (it.ref != null) byRef.set(String(it.ref), it) }
      return byRef.get(String(ref)) ?? null
    },
    pathOf: it => (anchors.has(it.id) ? anchors.get(it.id) : `${pathOf(it.parent)}/${it.name}`),
    parentKey: it => keyOf(it.parent),
    under(it, dirId) { // l'élément est-il dans le dossier dirId (à n'importe quelle profondeur) ?
      if (!dirId || Number(dirId) === 1) return true
      dirId = Number(dirId)
      let p = it.parent
      for (let hops = 0; p && p !== 1 && hops < 64; hops++) { if (p === dirId) return true; p = byId.get(p)?.[1] }
      return false
    },
  }
}

// Recherche : tous les mots de la requête (ou d'une variante) dans le nom (rang 2) ou dans le chemin (rang 1).
// Tri : rang, puis date de modification, la plus récente d'abord.
export function searchIndex(idx, query, { limit = 50, ext, under, kind, latest = false } = {}) {
  const variants = queryVariants(query)
  if (!variants.length) throw new FbError('bad_query', 'Recherche vide')
  const exts = ext ? String(ext).split(',').map(e => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean) : null
  const hits = []
  for (const it of idx.items) {
    if (exts && (it.dir || !exts.includes(it.ext))) continue
    if ((kind === 'file' || latest) && it.dir) continue
    if (kind === 'dir' && !it.dir) continue
    let tier = 0
    for (const v of variants) {
      if (v.every(t => it.key.includes(t))) { tier = 2; break }
      if (!tier) { const full = idx.parentKey(it) + it.key; if (v.every(t => full.includes(t))) tier = 1 }
    }
    if (tier && (!under || (typeof under === 'function' ? under(idx.pathOf(it), it) : idx.under(it, under)))) hits.push({ it, tier })
  }
  hits.sort((a, b) => b.tier - a.tier || (b.it.modified ?? 0) - (a.it.modified ?? 0) || a.it.name.localeCompare(b.it.name, 'fr'))
  const max = latest ? 1 : Math.max(1, Number(limit) || 50)
  return { total: hits.length, hits: hits.slice(0, max).map(({ it, tier }) => ({ ...publicItem(idx, it), match: tier === 2 ? 'name' : 'path' })) }
}

const day = s => (s ? new Date(s * 1000).toISOString().slice(0, 10) : null)
function publicItem(idx, it) {
  return {
    id: it.id, name: it.name, path: idx.pathOf(it), type: it.dir ? 'dir' : 'file', ext: it.ext || null, size: it.size,
    mime: it.mime, modified: day(it.modified), last_modified_at: it.modified, added_at: it.added, parent_id: it.parent, ref: it.ref,
  }
}

// ---------- Lecture et écriture ----------

const cache = new Map() // fichier → { mtimeMs, size, idx } : un processus qui dure ne relit que si le fichier a changé

// Un index écrit avant la version 1.5.1 n'a pas de clé : kdrive-<id> d'après son driveId.
const keyOfMeta = meta => meta?.key ?? (meta?.driveId ? `kdrive-${meta.driveId}` : null)

export function readIndexData(key) {
  const file = indexFile(key)
  const data = JSON.parse(zlib.gunzipSync(readFileSync(file)).toString('utf8'))
  if (data?.meta?.v !== VERSION || keyOfMeta(data.meta) !== key || !Array.isArray(data.items)) {
    throw new FbError('index_invalid', `Index illisible : ${file}`)
  }
  return data
}

export function loadIndex(key) {
  const file = indexFile(key)
  let st
  try { st = statSync(file) } catch { return null }
  const hit = cache.get(file)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.idx
  cache.delete(file) // libère l'ancien avant de charger le nouveau
  const idx = buildIndex(readIndexData(key))
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, idx })
  return idx
}

// État d'un index sans le charger : { exists, refreshedAt, fullCrawlAt, stats, bytes, running }.
export function indexMeta(key) {
  const file = indexFile(key)
  const running = isLocked(key)
  let st
  try { st = statSync(file) } catch { return { exists: false, running } }
  let meta = null
  try { meta = JSON.parse(readFileSync(metaFile(key), 'utf8')) } catch {
    try { meta = readIndexData(key).meta } catch (e) { return { exists: true, bytes: st.size, running, error: e.message } }
  }
  return { exists: true, bytes: st.size, running, refreshedAt: meta.refreshedAt, fullCrawlAt: meta.fullCrawlAt, mode: meta.mode, stats: meta.stats }
}

export async function writeIndex(key, data) {
  await fs.mkdir(INDEX_DIR, { recursive: true, mode: 0o700 })
  await fs.chmod(INDEX_DIR, 0o700).catch(() => {})
  data.meta = { ...data.meta, v: VERSION, key }
  const file = indexFile(key)
  const part = `${file}.${process.pid}.part`
  await fs.writeFile(part, zlib.gzipSync(JSON.stringify(data), { level: 6 }), { mode: 0o600 })
  await fs.rename(part, file)
  await fs.writeFile(`${metaFile(key)}.${process.pid}.part`, JSON.stringify(data.meta), { mode: 0o600 })
  await fs.rename(`${metaFile(key)}.${process.pid}.part`, metaFile(key))
}

export async function deleteIndexFiles(key) {
  for (const f of [indexFile(key), metaFile(key)]) { await fs.rm(f, { force: true }); cache.delete(f) }
}

function isLocked(key) {
  try { return Date.now() - statSync(lockFile(key)).mtimeMs < 2 * 3600e3 } catch { return false }
}

// Un seul rafraîchissement à la fois par index (minuteur, panneau, commande à la main) ; un verrou de plus de 2 h est abandonné.
export async function withLock(key, fn) {
  await fs.mkdir(INDEX_DIR, { recursive: true, mode: 0o700 })
  const lock = lockFile(key)
  try { await fs.writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 }) }
  catch {
    if (isLocked(key)) throw new FbError('busy', 'Une mise à jour de cet index est déjà en cours.')
    await fs.writeFile(lock, String(process.pid), { mode: 0o600 })
  }
  try { return await fn() } finally { await fs.rm(lock, { force: true }) }
}

// Chemins synthétiques → éléments : pour les drives qui ne donnent que des chemins (rclone, dossiers du serveur).
// add({ path: 'a/b/c.pdf', dir, size, modified (s), mime }) ; les dossiers manquants sont créés au passage.
export function pathItems({ anchors = {} } = {}) {
  const dirs = new Map([['', 1]])
  const dirRows = new Map()
  const items = []
  let next = 2
  const dirId = p => {
    if (dirs.has(p)) return dirs.get(p)
    const cut = p.lastIndexOf('/')
    const parent = dirId(cut < 0 ? '' : p.slice(0, cut))
    const id = next++
    dirs.set(p, id)
    const r = [id, parent, 1, cut < 0 ? p : p.slice(cut + 1), null, null, null, null]
    dirRows.set(id, r)
    items.push(r)
    return id
  }
  return {
    items, anchors,
    // Racine supplémentaire (dossier du serveur) : son chemin affiché est donné tel quel.
    root(key, shown) { const id = next++; dirs.set(key, id); anchors[id] = shown; items.push([id, 1, 1, path.basename(shown) || shown, null, null, null, null]); return id },
    add(x) {
      const p = String(x.path).replace(/^\/+|\/+$/g, '')
      if (!p) return
      if (x.dir) {
        const id = dirId(p)
        const r = dirRows.get(id) // complète la date et la référence du dossier
        if (r && x.modified) r[5] = x.modified
        if (r && x.ref != null) r[8] = x.ref
        return
      }
      const cut = p.lastIndexOf('/')
      items.push([next++, dirId(cut < 0 ? '' : p.slice(0, cut)), 0, cut < 0 ? p : p.slice(cut + 1), x.size ?? null, x.modified ?? null, null, x.mime ?? null, ...(x.ref != null ? [x.ref] : [])])
    },
  }
}
