// Index de recherche universel : chaque drive, quelle que soit sa source, a son index, ses réglages et la même
// recherche. Réglages dans drives.json, drive par drive :
//   "index": { "enabled": true | false, "every": "hourly" | "6h" | "daily" | "weekly" }
// Sans réglage : activé, une fois par jour. Désactiver efface l'index (place rendue) ; la recherche repasse en direct.
//
// Interface d'un indexeur (le moteur commun, stockage et recherche, est dans index-engine.mjs) :
//   label                         méthode, affichée dans le panneau
//   cfg(drive, cfg)               réglages propres au drive
//   available(cfg, drive)         la source est configurée (sinon : pas d'index possible pour l'instant)
//   key(drive, cfg)               nom du fichier d'index
//   refresh(drive, cfg, { full, log })   liste tout, ou met à jour par les changements si la source le permet
//   entry(drive, cfg, hit, idx)   entrée du panneau d'après un résultat (même forme que la recherche en direct)
//   under?(drive, cfg, where, idx)  filtre « sous ce dossier » (par défaut : d'après la référence du dossier)
//
// Indexeurs rapides, propres à une source :
//   kdrive-api       API d'Infomaniak ; mises à jour par l'activité du drive, exploration complète chaque semaine
//   google-executor  API Google Drive via Executor ; mises à jour par la Changes API, exploration complète chaque semaine
//   rclone           « rclone lsjson -R » (OneDrive, Dropbox, S3, WebDAV, Koofr…) : re-listage complet
//   server-folder    parcours des dossiers du serveur (cachés, node_modules, .git… exclus)
// Toute autre source (y compris un connecteur ajouté plus tard) : l'indexeur commun parcourt le drive dossier par
// dossier avec list(), le contrat que toute source du plugin remplit déjà (providers.mjs). Aucune source sans index.
//
// La recherche (withIndexSearch, posé sur chaque drive à son enregistrement) passe par l'index s'il est activé et
// pas trop vieux (deux fois sa fréquence, 24 h au moins) ; sinon, ou s'il ne trouve rien, la recherche en direct.
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FbError } from './config.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { INDEX_DIR, deleteIndexFiles, indexMeta, loadIndex, pathItems, searchIndex, withLock, writeIndex } from './index-engine.mjs'
import { gdriveEntry } from './gdrive.mjs'
import { refreshGdriveIndex } from './gdrive-index.mjs'
import { isAvailable, provider as providerOf } from './providers.mjs'
import { kdriveDriveCfg, kdriveEntry, kdriveId } from './kdrive.mjs'
import { kdriveIndexKey, refreshKdriveIndex } from './kdrive-index.mjs'
import { rcloneEntry, rcloneListAll } from './rclone.mjs'
import { vpsRoots, outerRoots, secretEntry, secretPath, SKIP } from './vps.mjs'
import { readDrives, updateDrive } from './drives.mjs'
import { fileType } from './util.mjs'

export const EVERY = { hourly: 3600e3, '6h': 6 * 3600e3, daily: 86400e3, weekly: 7 * 86400e3 }
export const maxAgeMs = every => Math.max(86400e3, 2 * (EVERY[every] ?? EVERY.daily))
const SLACK_MS = 5 * 60e3 // une mise à jour « due » dans 5 min est faite tout de suite (le minuteur passe toutes les heures)
const FOLDER_MAX = 1_000_000
const GENERIC_MAX = 500_000 // indexeur commun : éléments au plus
const GENERIC_GAP_MS = Number(process.env.FB_INDEX_GAP_MS ?? 100) // entre deux listages (politesse envers la source)
const sleep = ms => new Promise(r => setTimeout(r, ms))

const secs = ms => (ms ? Math.floor(ms / 1000) : null)
const trimSlashes = s => String(s ?? '').replace(/^\/+|\/+$/g, '')
const underPath = base => (base ? p => p === base || p.startsWith(`${base}/`) : null)

const SPECIFIC = {
  'kdrive-api': {
    label: 'mise à jour par l\'activité du kDrive (rapide), exploration complète chaque semaine',
    cfg: (drive, cfg) => kdriveDriveCfg(drive, cfg),
    available: cfg => Boolean(cfg.driveId),
    key: (drive, cfg) => kdriveIndexKey(cfg),
    refresh: (drive, cfg, opts) => refreshKdriveIndex(cfg, opts),
    under: (drive, cfg, where) => Number(kdriveId(cfg, where)),
    entry: (drive, cfg, h) => kdriveEntry(cfg, { ...h, mime_type: h.mime }),
  },
  rclone: {
    label: 'exploration complète du drive à chaque mise à jour (rclone)',
    cfg: (drive, cfg) => cfg,
    available: () => true,
    key: drive => `drive-${drive.id}`,
    async refresh(drive, cfg, { log = () => {} } = {}) {
      const t0 = Date.now()
      log(`Exploration complète de ${drive.name} (rclone)…`)
      const b = pathItems()
      for (const x of await rcloneListAll(cfg, drive.id)) {
        b.add({ path: x.Path, dir: x.IsDir, size: x.Size >= 0 ? x.Size : null, modified: secs(Date.parse(x.ModTime)), mime: x.MimeType ? String(x.MimeType).split(';')[0] : null })
      }
      return writeFull(`drive-${drive.id}`, b, t0)
    },
    under: (drive, cfg, where) => underPath(trimSlashes(where) && `/${trimSlashes(where)}`),
    entry: (drive, cfg, h) => rcloneEntry(drive, '', {
      Path: trimSlashes(h.path), Name: h.name, IsDir: h.type === 'dir', Size: h.size ?? -1,
      ModTime: h.last_modified_at ? new Date(h.last_modified_at * 1000).toISOString() : null, MimeType: h.mime,
    }),
  },
  'server-folder': {
    label: 'parcours des dossiers du serveur',
    cfg: (drive, cfg) => (drive.id === 'vps' && !drive.settings?.roots ? cfg : { ...cfg, vpsRoots: drive.settings.roots, vpsDefault: drive.settings.roots[0] }),
    available: () => true,
    key: drive => `drive-${drive.id}`,
    async refresh(drive, cfg, { log = () => {} } = {}) {
      const t0 = Date.now()
      const b = pathItems()
      let n = 0
      for (const root of outerRoots((await vpsRoots(cfg)).map(r => r.where))) {
        log(`Parcours de ${root}…`)
        b.root(trimSlashes(root), root)
        const queue = [root]
        while (queue.length && n < FOLDER_MAX) {
          const dir = queue.shift()
          let dirents
          try { dirents = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
          for (const d of dirents) {
            const full = path.join(dir, d.name)
            if (secretEntry(full, d.name) || ++n > FOLDER_MAX) continue // dossiers cachés et secrets : jamais indexés
            if (d.isDirectory()) { if (SKIP.has(d.name)) continue; b.add({ path: full, dir: true }); queue.push(full); continue }
            if (!d.isFile()) continue // les liens symboliques ne sont pas suivis
            let st = null
            try { st = await fs.stat(full) } catch { continue }
            b.add({ path: full, size: st.size, modified: secs(st.mtimeMs) })
          }
        }
      }
      return writeFull(`drive-${drive.id}`, b, t0, n > FOLDER_MAX ? { truncated: true } : {})
    },
    under: (drive, cfg, where) => underPath(where && path.resolve(String(where))),
    hide: h => secretPath(h.path), // index écrit avant 1.7.1 : ses secrets ne sortent pas
    entry: (drive, cfg, h) => ({
      source: drive.id, kind: h.type === 'dir' ? 'dir' : 'file', name: h.name, ref: h.path, path: h.path, location: path.dirname(h.path),
      size: h.type === 'dir' ? undefined : h.size ?? undefined, modified: h.last_modified_at ? h.last_modified_at * 1000 : undefined,
      type: fileType(h.name, { kind: h.type === 'dir' ? 'dir' : 'file' }),
    }),
  },
}

SPECIFIC['google-executor'] = {
  label: 'changements du Google Drive (rapide), exploration complète chaque semaine',
  cfg: (drive, cfg) => cfg,
  available: cfg => existsSync(cfg.executorBin),
  key: drive => `drive-${drive.id}`,
  refresh: (drive, cfg, opts) => refreshGdriveIndex(cfg, `drive-${drive.id}`, opts),
  under(drive, cfg, where, idx) {
    const w = String(where ?? '')
    if (!w || w === 'accounts') return null
    const [acc, folder] = w.split(':')
    const it = idx.byRef(folder === 'root' ? `${acc}:${idx.meta.gdrive?.[acc]?.rootId}` : w)
    return it ? underPath(idx.pathOf(it)) : () => false
  },
  entry(drive, cfg, h, idx) {
    const [accId, fileId] = String(h.ref ?? '').split(':')
    const dir = h.type === 'dir'
    const native = /^application\/vnd\.google-apps\./.test(h.mime || '')
    const e = gdriveEntry({ id: accId, email: idx.meta.gdrive?.[accId]?.email }, {
      id: fileId, name: h.name, mimeType: h.mime, size: h.size, modifiedTime: h.last_modified_at ? new Date(h.last_modified_at * 1000).toISOString() : undefined,
      webViewLink: `https://drive.google.com/${dir ? 'drive/folders' : 'file/d'}/${fileId}`,
      webContentLink: !dir && !native ? `https://drive.google.com/uc?id=${fileId}&export=download` : undefined,
    }, { location: path.posix.dirname(h.path) })
    return { ...e, source: drive.id }
  },
}

// Indexeur commun : parcourt le drive avec list() (contrat de toute source), dossier par dossier, pages comprises.
export const GENERIC = {
  label: 'parcours du drive dossier par dossier (méthode commune à toutes les sources)',
  cfg: (drive, cfg) => cfg,
  available: () => true,
  key: drive => `drive-${drive.id}`,
  async refresh(drive, cfg, { log = () => {} } = {}) {
    const t0 = Date.now()
    const p = providerOf(drive.id)
    const rows = []
    const seen = new Set()
    const queue = [{ where: '', parent: 1 }]
    let next = 2, lists = 0, failed = 0
    while (queue.length && rows.length < GENERIC_MAX) {
      const { where, parent } = queue.shift()
      let page
      do {
        if (lists++ && GENERIC_GAP_MS) await sleep(GENERIC_GAP_MS)
        let l
        try { l = await p.list(cfg, where, page, { fresh: true }) }
        catch (e) { if (!where) throw e; failed++; log(`${drive.name} : dossier illisible (${e.message})`); break }
        for (const e of l.entries || []) {
          const ref = String(e.ref ?? '')
          if (!ref || seen.has(ref)) continue
          seen.add(ref)
          const id = next++
          const dir = e.kind === 'dir'
          rows.push([id, parent, dir ? 1 : 0, String(e.name ?? ''), dir ? null : e.size ?? null, secs(e.modified), null, e.mime ?? null, ref])
          if (dir) queue.push({ where: ref, parent: id })
        }
        page = l.next || null
        if (lists % 200 === 0) log(`… ${rows.length} éléments`)
      } while (page && rows.length < GENERIC_MAX)
    }
    const now = Date.now()
    const stats = { files: rows.filter(r => !r[2]).length, dirs: rows.filter(r => r[2]).length, durationMs: now - t0, calls: lists, ...(failed ? { failed } : {}), ...(rows.length >= GENERIC_MAX ? { truncated: true } : {}) }
    await writeIndex(`drive-${drive.id}`, { meta: { refreshedAt: now, fullCrawlAt: now, mode: 'full', stats }, anchors: {}, items: rows })
    return { mode: 'full', ...stats }
  },
  entry(drive, cfg, h) {
    const kind = h.type === 'dir' ? 'dir' : 'file'
    return {
      source: drive.id, kind, name: h.name, ref: h.ref, size: kind === 'file' ? h.size ?? undefined : undefined,
      modified: h.last_modified_at ? h.last_modified_at * 1000 : undefined, mime: h.mime ?? undefined,
      type: fileType(h.name, { kind, mime: h.mime }), location: `${drive.name}${path.posix.dirname(h.path) === '/' ? '' : ` › ${path.posix.dirname(h.path).slice(1).split('/').join(' › ')}`}`,
    }
  },
}

// L'indexeur d'un drive : celui de sa source s'il existe, sinon l'indexeur commun. Jamais aucun.
export const indexerFor = drive => SPECIFIC[drive?.connector] ?? GENERIC
export const SPECIFIC_INDEXERS = Object.keys(SPECIFIC)

// Filtre « sous ce dossier » par défaut : le dossier est retrouvé dans l'index par sa référence.
function refUnder(where, idx) {
  if (where == null || where === '') return null
  const it = idx.byRef(where)
  return it ? underPath(idx.pathOf(it)) : () => false
}

async function writeFull(key, b, t0, extra = {}) {
  const now = Date.now()
  const stats = { files: b.items.filter(r => !r[2]).length, dirs: b.items.filter(r => r[2]).length, durationMs: now - t0, ...extra }
  await writeIndex(key, { meta: { refreshedAt: now, fullCrawlAt: now, mode: 'full', stats }, anchors: b.anchors, items: b.items })
  return { mode: 'full', ...stats }
}

// ---------- Réglages et état ----------

export function indexSettings(drive) {
  const s = drive?.index || {}
  return {
    supported: true, // toute source a un indexeur (le sien ou l'indexeur commun)
    enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
    every: EVERY[s.every] ? s.every : 'daily',
  }
}

function resolve(cfg, drive) {
  const ix = indexerFor(drive)
  const c = ix.cfg(drive, cfg)
  if (!ix.available(c, drive)) return null
  return { ix, cfg: c, key: ix.key(drive, c) }
}

// Mise à jour bloquée par une approbation demandée dans Executor : le minuteur n'insiste pas ; une mise à jour
// lancée à la main (panneau, CLI) réessaie et lève le blocage si elle passe.
const blockedFile = key => path.join(INDEX_DIR, `${key}.blocked.json`)
const readBlocked = key => { try { return JSON.parse(readFileSync(blockedFile(key), 'utf8')) } catch { return null } }

// État d'un drive pour le panneau et la CLI, sans charger l'index.
export function indexStatus(cfg, drive, now = Date.now()) {
  const s = indexSettings(drive)
  const r = resolve(cfg, drive)
  if (!r) return { ...s, available: false }
  const m = indexMeta(r.key)
  const blocked = readBlocked(r.key)
  return {
    ...s, available: true, key: r.key, method: r.ix.label, ...m, ...(blocked ? { blocked } : {}),
    ageMs: m.refreshedAt ? now - m.refreshedAt : null,
    usable: s.enabled && m.exists && !m.error && now - m.refreshedAt < maxAgeMs(s.every),
  }
}

function findDrive(id) {
  const d = readDrives().find(x => x.id === id)
  if (!d) throw new FbError('not_found', `Drive inconnu : ${id}`)
  return d
}

// Change les réglages d'un drive. Désactiver efface l'index (place rendue).
export async function setIndex(cfg, id, patch = {}) {
  const d = findDrive(id)
  const cur = indexSettings(d)
  if (patch.every !== undefined && !EVERY[patch.every]) throw new FbError('bad_request', 'Fréquence attendue : hourly, 6h, daily ou weekly')
  const next = { enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled, every: patch.every ?? cur.every }
  const updated = await updateDrive(id, { index: next })
  if (!next.enabled) await deleteIndex(cfg, id)
  return indexStatus(cfg, updated)
}

export async function deleteIndex(cfg, id) {
  const d = findDrive(id)
  const r = resolve(cfg, d)
  if (r) { await deleteIndexFiles(r.key); await fs.rm(blockedFile(r.key), { force: true }) }
  return indexStatus(cfg, d)
}

// Met à jour l'index d'un drive (verrou : une seule mise à jour à la fois par index).
export async function refreshDrive(cfg, id, { full = false, log = () => {} } = {}) {
  const d = findDrive(id)
  if (!indexSettings(d).enabled) throw new FbError('disabled', `${d.name} : index désactivé (l'activer d'abord).`)
  const r = resolve(cfg, d)
  if (!r) throw new FbError('config_invalid', `${d.name} : drive non configuré.`)
  try {
    const out = await withLock(r.key, () => r.ix.refresh(d, r.cfg, { full, log }))
    await fs.rm(blockedFile(r.key), { force: true })
    return out
  } catch (e) {
    if (e.code === 'approval_required') {
      await fs.mkdir(INDEX_DIR, { recursive: true, mode: 0o700 })
      await fs.writeFile(blockedFile(r.key), JSON.stringify({ at: Date.now(), message: e.message }), { mode: 0o600 })
    }
    throw e
  }
}

// Met à jour les index activés dont la fréquence est atteinte (appelé toutes les heures par le minuteur).
// Drives masqués ou indisponibles, et index bloqués par une approbation : laissés de côté.
export async function refreshDue(cfg, { log = () => {}, now = Date.now() } = {}) {
  const done = []
  for (const d of readDrives()) {
    const st = indexStatus(cfg, d, now)
    if (!st.enabled || !st.available || st.running || st.blocked) continue
    if (st.exists && !st.error && now - st.refreshedAt < EVERY[st.every] - SLACK_MS) continue
    let p = null
    try { p = providerOf(d.id) } catch { /* drive inconnu du registre */ }
    if (!p || !(await isAvailable(cfg, p))) continue
    try { done.push({ drive: d.id, ...(await refreshDrive(cfg, d.id, { log })) }) }
    catch (e) { log(`${d.name} : ${e.message}`); done.push({ drive: d.id, error: e.message }) }
  }
  return done
}

// Lance une mise à jour en arrière-plan (bouton du panneau) : un processus à part, pour ne pas charger le serveur.
export function startRefresh(cfg, id, { full = false } = {}) {
  const d = findDrive(id)
  if (!indexSettings(d).enabled) throw new FbError('disabled', `${d.name} : index désactivé.`)
  const cli = path.join(path.dirname(new URL(import.meta.url).pathname), 'index-cli.mjs')
  const child = spawn(process.execPath, [cli, 'refresh', '--drive', id, ...(full ? ['--full'] : [])], { detached: true, stdio: 'ignore', env: process.env })
  child.unref()
  return { started: true }
}

// ---------- Recherche ----------

const underOf = (r, drive, where, idx) => (r.ix.under ? r.ix.under(drive, r.cfg, where, idx) : refUnder(where, idx)) || undefined

// Recherche par l'index du drive s'il est activé et à jour ; sinon (ou sans résultat) live() : la recherche en direct.
export async function searchWithIndex(drive, cfg, where, query, limit, live) {
  try {
    const s = indexSettings(drive)
    const r = s.enabled ? resolve(cfg, drive) : null
    if (r) {
      const m = indexMeta(r.key)
      if (m.exists && !m.error && Date.now() - m.refreshedAt < maxAgeMs(s.every)) {
        const idx = loadIndex(r.key)
        const res = searchIndex(idx, query, { limit, under: underOf(r, drive, where, idx) })
        if (res.total) {
          return {
            source: drive.id, where, query,
            entries: res.hits.filter(h => !r.ix.hide?.(h)).map(h => ({ ...r.ix.entry(drive, r.cfg, h, idx), match: h.match })),
            truncated: res.total > res.hits.length, index: { refreshedAt: m.refreshedAt },
          }
        }
      }
    }
  } catch (e) { if (e.code === 'bad_query') throw e /* index illisible : recherche en direct */ }
  return live()
}

// Pose la recherche par l'index sur le fournisseur d'un drive (drives.mjs, à l'enregistrement) : toute source,
// même sans recherche en direct, devient cherchable dès que son index existe.
export function withIndexSearch(drive, p) {
  const none = () => Promise.reject(new FbError('not_supported', `${drive.name} : pas de recherche en direct ; activer son index (onglet Drives).`))
  const live = p.search, everywhere = p.searchEverywhere
  return {
    ...p,
    caps: { ...p.caps, search: p.caps?.search || 'name' },
    search: (cfg, where, q, limit) => searchWithIndex(drive, cfg, where, q, limit, live ? () => live(cfg, where, q, limit) : none),
    searchEverywhere: (cfg, q, limit) => searchWithIndex(drive, cfg, '', q, limit,
      everywhere ? () => everywhere(cfg, q, limit) : live ? () => live(cfg, '', q, limit) : none),
  }
}

// Index d'un drive pour la CLI : chargé, ou une erreur parlante.
export function openIndex(cfg, id) {
  const d = findDrive(id)
  const st = indexStatus(cfg, d)
  if (!st.available) throw new FbError('not_connected', `${d.name} : drive non configuré.`)
  if (!st.enabled) throw new FbError('disabled', `${d.name} : index désactivé.`)
  if (!st.exists || st.error) throw new FbError('index_missing', `${d.name} : index absent ou illisible.`)
  const r = resolve(cfg, d)
  const idx = loadIndex(st.key)
  return { drive: d, status: st, idx, hide: h => Boolean(r.ix.hide?.(h)), entry: h => r.ix.entry(d, r.cfg, h, idx), under: where => underOf(r, d, where, idx) }
}

// Recherche dans les index de plusieurs drives (tous les drives indexés par défaut) : meilleur rang d'abord
// (nom, puis chemin), puis le plus récent ; chaque résultat porte son drive.
export function searchIndexes(cfg, query, { drives, limit = 20, latest = false, underWhere, ...opts } = {}) {
  const ids = drives?.length ? drives : readDrives().filter(d => { const st = indexStatus(cfg, d); return st.enabled && st.exists && !st.error }).map(d => d.id)
  const out = [], skipped = []
  let total = 0, searched = 0
  for (const id of ids) {
    let o
    try { o = openIndex(cfg, id) } catch (e) { skipped.push({ drive: id, code: e.code, message: e.message }); continue }
    const r = searchIndex(o.idx, query, { ...opts, latest: false, limit: latest ? 50 : limit, kind: latest ? 'file' : opts.kind,
      under: underWhere != null ? o.under(underWhere) : undefined })
    total += r.total
    searched++
    for (const h of r.hits) if (!o.hide(h)) out.push({ hit: h, entry: o.entry(h), drive: o.drive, status: o.status })
  }
  const tier = x => (x.hit.match === 'name' ? 2 : 1)
  out.sort((a, b) => tier(b) - tier(a) || (b.hit.last_modified_at ?? 0) - (a.hit.last_modified_at ?? 0) || a.hit.name.localeCompare(b.hit.name, 'fr'))
  return { total, searched, results: out.slice(0, latest ? 1 : limit), skipped }
}
