// Noyau commun du navigateur de fichiers : sources (VPS, kDrive, Google Drive, drives rclone ; voir providers.mjs), aperçu, copies locales
// et sélection partagée. Aucune dépendance npm. Utilisé par la CLI, le serveur MCP, le panneau et les hooks d'agents.
import { FbError } from './config.mjs'
import './drives.mjs' // construit les fournisseurs à partir des drives de l'utilisateur (drives.json)
import { allProviders, isAvailable, provider } from './providers.mjs'
import { favoritesKdrive } from './kdrive.mjs'
import { deliveries } from './selection.mjs'

export * from './config.mjs'
export { SOURCES, SOURCE_NAME, checkSource, provider, allProviders, registerProvider, sourcesInfo } from './providers.mjs'
export { rcloneCatalog, setupStart, setupAnswer, oauthStart, oauthFinish, oauthCancel, removeRemote, stopControl } from './rclone.mjs'
export { checkFolderRoots } from './sources.mjs'
export { readDrives, drivesView, connectorsView, addDrive, updateDrive, reorderDrives, removeDrive, newDriveId, loadDrives } from './drives.mjs'
export * from './util.mjs'
export { resolveVps, listVps, searchVps, recentVps, infoVps, vpsRoots, inside } from './vps.mjs'
export { kdriveApi, kdriveDownload, kdriveThumb, listKdrive, infoKdrive, searchKdrive, recentKdrive, favoritesKdrive, getShareLink, createShareLink } from './kdrive.mjs'
export { warmGdrive, gdriveAccounts, listGdrive, searchGdrive, recentGdrive, infoGdrive, readGdrive, gdriveText } from './gdrive.mjs'
export { preview } from './preview.mjs'
export { localCopy, fetchToCache, prefetch, officeText } from './cache.mjs'
export { importTarget } from './importing.mjs'
export { indexStatus, setIndex, deleteIndex, refreshDrive, refreshDue, startRefresh, searchWithIndex, searchIndexes, withIndexSearch, indexerFor, GENERIC as GENERIC_INDEXER, SPECIFIC_INDEXERS, EVERY as INDEX_EVERY } from './indexes.mjs'
export * from './selection.mjs'

export function list(cfg, source, where, page, { fresh = false } = {}) {
  return provider(source).list(cfg, where, page, { fresh })
}

export function search(cfg, source, where, query, limit) {
  const p = provider(source)
  if (!p.caps.search) throw new FbError('not_supported', `${p.label} : pas de recherche`)
  return p.search(cfg, where, query, limit)
}

// Un élément d'après sa source et sa référence (chemin, id kDrive, « compte:id » Google, « drive:chemin » rclone…).
export async function info(cfg, source, ref) {
  const p = provider(source)
  p.checkRef?.(ref)
  return p.info(cfg, ref)
}

const settle = async (source, p) => {
  try { return { source, entries: await p, error: null } }
  catch (e) { return { source, entries: [], error: { code: e.code || 'error', message: e instanceof FbError ? e.message : 'Source indisponible' } } }
}

// Sources configurées qui savent faire `cap` (une source non configurée n'apparaît pas).
async function usable(cfg, cap) {
  const out = []
  for (const p of allProviders()) if ((!cap || p.caps[cap]) && await isAvailable(cfg, p)) out.push(p)
  return out
}

// Recherche dans toutes les sources à la fois : une source en panne n'empêche pas les autres de répondre.
export async function searchAll(cfg, query, limit = 40) {
  const q = String(query || '').trim()
  if (!q) throw new FbError('bad_query', 'Recherche vide')
  const ps = await usable(cfg, 'search')
  const groups = await Promise.all(ps.map(p => settle(p.id, p.searchEverywhere(cfg, q, limit).then(r => r.entries.slice(0, limit)))))
  return { query: q, groups }
}

// Recherche dans une seule source, depuis sa racine (VPS : toutes les racines ; Drive : tous les comptes).
export async function searchSource(cfg, source, query, limit = 100) {
  const p = provider(source)
  const q = String(query || '').trim()
  if (!q) throw new FbError('bad_query', 'Recherche vide')
  if (!p.caps.search) throw new FbError('not_supported', `${p.label} : pas de recherche`)
  return { query: q, source, where: '', ...(await p.searchEverywhere(cfg, q, limit)), source }
}

// Lit tout un flux, sans dépasser `max` octets.
export async function readStream(stream, max) {
  const chunks = []
  let total = 0
  for await (const c of stream) {
    chunks.push(c)
    total += c.length
    if (total >= max) break
  }
  stream.destroy?.()
  return Buffer.concat(chunks).subarray(0, max)
}

// Morceau d'un fichier pour l'aperçu (PDF, image, vidéo courte), en base64 : le panneau d'Orca n'a pas
// accès au réseau, les octets passent par le worker, par morceaux de moins de 1 Mio.
const RAW_MAX = 100 * 1024 * 1024
const RAW_CHUNK = 700 * 1024
export async function readRange(cfg, source, ref, offset = 0, length = RAW_CHUNK) {
  const p = provider(source)
  const start = Math.max(0, Math.floor(Number(offset) || 0))
  const len = Math.min(RAW_CHUNK, Math.max(1, Math.floor(Number(length) || RAW_CHUNK)))
  const e = await info(cfg, source, ref)
  if (e.kind !== 'file') throw new FbError('not_a_file', 'L\'aperçu ne concerne que les fichiers')
  if (!p.caps.bytes) throw new FbError('not_supported', `Aperçu ${p.label} : ouvrir le fichier dans le drive.`)
  const size = e.size ?? 0
  if (size > RAW_MAX) throw new FbError('too_large', `Fichier trop lourd pour l'aperçu (${Math.round(size / 1048576)} Mo).`)
  const end = Math.min(size, start + len)
  let data = Buffer.alloc(0)
  if (end > start) {
    const { stream } = await p.open(cfg, e, { start, end })
    data = await readStream(stream, end - start)
  }
  return { name: e.name, mime: e.mime || null, type: e.type, size, offset: start, length: data.length, data: data.toString('base64') }
}

// Miniature (kDrive : 400 px ; Google Drive : 720 px et durée d'une vidéo), en base64 ; data null s'il n'y en a pas.
export async function thumbnail(cfg, source, ref) {
  const p = provider(source)
  if (!p.caps.thumbnail) return { data: null }
  try { p.checkRef?.(ref); return await p.thumbnail(cfg, ref) } catch { return { data: null } }
}

// Accueil du panneau : favoris kDrive, fichiers récents de toutes les sources, derniers envois.
export async function home(cfg) {
  const ps = await usable(cfg, 'recent')
  const [favorites, sent, ...groups] = await Promise.all([
    settle('kdrive', ps.some(p => p.connector === 'kdrive-api') ? favoritesKdrive(cfg) : Promise.resolve([])),
    deliveries(),
    ...ps.map(p => settle(p.id, p.recent(cfg, p.connector === 'kdrive-api' ? 10 : 8))),
  ])
  const recents = groups.flatMap(g => g.entries)
    .filter(e => e.modified)
    .sort((a, b) => b.modified - a.modified)
    .slice(0, 16)
  const errors = [favorites, ...groups].filter(g => g.error).map(g => ({ source: g.source, ...g.error }))
  return {
    favorites: favorites.entries,
    recents,
    sent: sent.slice(0, 5).map(d => ({ at: d.at, agent: d.agent, count: d.count, names: d.names, where: d.where ?? null })),
    errors: errors.filter((e, i) => errors.findIndex(x => x.source === e.source) === i),
  }
}
