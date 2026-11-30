// Indexeur Google Drive : remplit l'index (index-engine.mjs) pour tous les comptes Google reliés dans Executor.
//
//   Exploration complète : files.list (trashed = false, 1 000 par page, drives partagés compris), les comptes en
//   parallèle dans un même appel à Executor ; les chemins sont refaits à partir des parents.
//   Mise à jour : Drive Changes API (changes.list depuis le jeton gardé) : un seul appel à Executor pour tous les
//   comptes quand rien n'a changé. Exploration complète chaque semaine, ou si un jeton n'est plus accepté.
//
// Arborescence de l'index, par compte : /<adresse>/Mon Drive/…, /<adresse>/Partagés avec moi/… (fichiers dont le
// parent n'est pas visible), /<adresse>/<drive partagé>/…. Chaque élément garde sa référence « compte:id » (9e colonne).
// Un appel qui demande une approbation dans Executor arrête la mise à jour (erreur approval_required), sans boucle.
import { FbError } from './config.mjs'
import { executorCalls, gdriveAccounts } from './gdrive.mjs'
import { readIndexData, writeIndex } from './index-engine.mjs'

const FOLDER = 'application/vnd.google-apps.folder'
const FIELDS = 'id,name,mimeType,parents,modifiedTime,size,driveId,trashed'
const FULL_EVERY_MS = 7 * 86400e3
const MAX_CHANGE_PAGES = 50 // au-delà de 50 000 changements, une exploration complète coûte moins
const secs = t => (t ? Math.floor(Date.parse(t) / 1000) || null : null)
const SHARED = 'shared'

const call = (acc, tool, query = {}, path) => ({ path: `tools.google.api.drive.${tool}`, input: { accountId: acc.id, input: { query, ...(path ? { path } : {}) } } })

// Lignes de l'index et correspondance « compte:id » → id de l'index, reprises d'un index existant pour la mise à jour.
function builder(existing) {
  const rows = new Map()
  const byRef = new Map()
  const pending = new Map() // id → référence du parent, résolue à la fin (le parent peut arriver après l'enfant)
  let next = 2
  for (const r of existing?.items || []) { rows.set(r[0], r); if (r[8]) byRef.set(r[8], r[0]); if (r[0] >= next) next = r[0] + 1 }
  const idOf = ref => { if (!byRef.has(ref)) byRef.set(ref, next++); return byRef.get(ref) }
  return { rows, byRef, pending, idOf, anchors: { ...(existing?.anchors || {}) } }
}

// Racines d'un compte : Mon Drive, Partagés avec moi, et ses drives partagés.
function addRoots(b, acc, m) {
  const root = (ref, name) => {
    const id = b.idOf(ref)
    b.rows.set(id, [id, 1, 1, name, null, null, null, FOLDER, ref])
    b.anchors[id] = `/${acc.email}/${name}`
  }
  root(`${acc.id}:${m.rootId}`, 'Mon Drive')
  root(`${acc.id}:${SHARED}`, 'Partagés avec moi')
  for (const d of m.drives || []) root(`${acc.id}:${d.id}`, d.name)
}

function upsert(b, acc, f) {
  const ref = `${acc.id}:${f.id}`
  const id = b.idOf(ref)
  const known = b.rows.has(id)
  const dir = f.mimeType === FOLDER
  const old = b.rows.get(id)
  b.rows.set(id, [id, old?.[1] ?? null, dir ? 1 : 0, String(f.name ?? ''), dir ? null : (f.size != null ? Number(f.size) : null), secs(f.modifiedTime), null, f.mimeType ?? null, ref])
  b.pending.set(id, f.parents?.[0] ? `${acc.id}:${f.parents[0]}` : null)
  return known
}

// Parents : l'élément de l'index s'il existe, sinon « Partagés avec moi » du compte (parent invisible ou absent).
function resolveParents(b) {
  for (const [id, parentRef] of b.pending) {
    const row = b.rows.get(id)
    if (!row) continue
    const pid = parentRef != null ? b.byRef.get(parentRef) : undefined
    row[1] = pid != null && pid !== id && b.rows.has(pid) ? pid : b.byRef.get(`${row[8].split(':')[0]}:${SHARED}`)
  }
  b.pending.clear()
}

function removeTree(b, id) {
  const kids = new Map()
  for (const r of b.rows.values()) { if (!kids.has(r[1])) kids.set(r[1], []); kids.get(r[1]).push(r[0]) }
  let n = 0
  const drop = x => { if (b.rows.delete(x)) n++; for (const c of kids.get(x) || []) drop(c) }
  drop(id)
  return n
}

function stats(b, t0, extra) {
  const items = [...b.rows.values()]
  return { files: items.filter(r => !r[2]).length, dirs: items.filter(r => r[2]).length, durationMs: Date.now() - t0, ...extra }
}

export async function fullCrawlGdrive(cfg, key, { log = () => {} } = {}) {
  const t0 = Date.now()
  const accounts = await gdriveAccounts(cfg, { fresh: true })
  let calls = 1
  // Jetons de changements pris avant l'exploration : ce qui change pendant sera repris par la mise à jour suivante.
  const pre = await executorCalls(cfg, accounts.flatMap(acc => [
    call(acc, 'changes.driveChangesGetStartPageToken', { supportsAllDrives: true }),
    call(acc, 'files.driveFilesGet', { fields: 'id' }, { fileId: 'root' }),
    call(acc, 'drives.driveDrivesList', { pageSize: 100 }),
  ]))
  const b = builder(null)
  const meta = {}
  accounts.forEach((acc, i) => {
    const [tok, root, drives] = pre.slice(i * 3, i * 3 + 3)
    if (!tok?.startPageToken || !root?.id) throw new FbError('gdrive_error', `Google Drive (${acc.email}) : réponse inattendue d'Executor`)
    meta[acc.id] = { email: acc.email, pageToken: String(tok.startPageToken), rootId: String(root.id), drives: (drives?.drives || []).map(d => ({ id: String(d.id), name: String(d.name) })) }
    addRoots(b, acc, meta[acc.id])
  })
  const tokens = accounts.map(() => '') // '' : première page ; null : compte terminé
  let pages = 0
  while (tokens.some(t => t !== null)) {
    const active = accounts.map((acc, i) => [acc, i]).filter(([, i]) => tokens[i] !== null)
    const res = await executorCalls(cfg, active.map(([acc, i]) => call(acc, 'files.driveFilesList', {
      q: 'trashed = false', pageSize: 1000, fields: `nextPageToken,files(${FIELDS})`, supportsAllDrives: true, includeItemsFromAllDrives: true,
      ...(meta[acc.id].drives.length ? { corpora: 'allDrives' } : {}), ...(tokens[i] ? { pageToken: tokens[i] } : {}),
    })))
    calls++
    res.forEach((r, k) => {
      const [acc, i] = active[k]
      for (const f of r?.files || []) if (f?.id && !f.trashed) upsert(b, acc, f)
      tokens[i] = r?.nextPageToken || null
    })
    if (++pages % 10 === 0) log(`… ${b.rows.size} éléments`)
  }
  resolveParents(b)
  const now = Date.now()
  const st = stats(b, t0, { calls, accounts: accounts.length })
  await writeIndex(key, { meta: { refreshedAt: now, fullCrawlAt: now, mode: 'full', stats: st, gdrive: meta }, anchors: b.anchors, items: [...b.rows.values()] })
  return { mode: 'full', ...st }
}

export async function incrementalGdrive(cfg, key, { log = () => {} } = {}) {
  const t0 = Date.now()
  const data = readIndexData(key)
  const meta = data.meta.gdrive
  if (!meta) throw new FbError('index_invalid', 'Index Google Drive sans jetons de changements')
  const accounts = await gdriveAccounts(cfg)
  if (accounts.length !== Object.keys(meta).length || accounts.some(a => !meta[a.id])) {
    log('Comptes Google changés : exploration complète')
    return { ...(await fullCrawlGdrive(cfg, key, { log })), reason: 'comptes Google changés' }
  }
  const b = builder(data)
  const tokens = accounts.map(a => meta[a.id].pageToken)
  const done = accounts.map(() => false)
  let calls = 0, touched = 0, added = 0, updated = 0, removed = 0
  for (let page = 0; done.some(d => !d); page++) {
    if (page >= MAX_CHANGE_PAGES) return { ...(await fullCrawlGdrive(cfg, key, { log })), reason: 'trop de changements' }
    const active = accounts.map((acc, i) => [acc, i]).filter(([, i]) => !done[i])
    const res = await executorCalls(cfg, active.map(([acc, i]) => call(acc, 'changes.driveChangesList', {
      pageToken: tokens[i], pageSize: 1000, includeRemoved: true, includeItemsFromAllDrives: true, supportsAllDrives: true, spaces: 'drive',
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,changeType,file(${FIELDS}))`,
    })))
    calls++
    res.forEach((r, k) => {
      const [acc, i] = active[k]
      for (const c of r?.changes || []) {
        if (c.changeType === 'drive' || !c.fileId) continue // un drive partagé renommé : repris à l'exploration hebdomadaire
        touched++
        const id = b.byRef.get(`${acc.id}:${c.fileId}`)
        if (c.removed || !c.file || c.file.trashed) { if (id != null && b.rows.has(id)) removed += removeTree(b, id); continue }
        upsert(b, acc, c.file) ? updated++ : added++
      }
      if (r?.newStartPageToken) { meta[acc.id].pageToken = String(r.newStartPageToken); done[i] = true }
      else if (r?.nextPageToken) tokens[i] = r.nextPageToken
      else done[i] = true // réponse sans jeton : on garde l'ancien, la prochaine mise à jour reprendra
    })
  }
  resolveParents(b)
  const st = stats(b, t0, { calls, touched, added, updated, removed, accounts: accounts.length })
  await writeIndex(key, { meta: { ...data.meta, refreshedAt: Date.now(), mode: 'incremental', stats: st, gdrive: meta }, anchors: b.anchors, items: [...b.rows.values()] })
  return { mode: 'incremental', ...st }
}

// Exploration complète si l'index manque, a plus d'une semaine ou si on la demande ; sinon par les changements.
export async function refreshGdriveIndex(cfg, key, { full = false, log = () => {}, now = Date.now() } = {}) {
  let meta = null
  try { meta = readIndexData(key).meta } catch { /* absent ou illisible : exploration complète */ }
  if (full || !meta?.gdrive || now - (meta.fullCrawlAt || 0) > FULL_EVERY_MS) return fullCrawlGdrive(cfg, key, { log })
  try { return await incrementalGdrive(cfg, key, { log }) }
  catch (e) {
    if (['approval_required', 'not_connected'].includes(e.code)) throw e
    log(`Mise à jour impossible (${e.message}) : exploration complète`)
    return fullCrawlGdrive(cfg, key, { log })
  }
}
