// Source « Google Drive » : comptes Google reliés dans Executor, appelés par sa CLI ou sa connexion MCP.
import { promises as fs, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import readline from 'node:readline'
import { FbError, STATE_DIR, VERSION } from './config.mjs'
import { byDirThenName, clean, extOf, fileType } from './util.mjs'

const GD_FOLDER = 'application/vnd.google-apps.folder'
const GD_FIELDS = 'id,name,mimeType,size,parents,webViewLink,webContentLink,modifiedTime'
export const ACC_RE = /^acc_[0-9a-f-]{36}$/
export const GD_ID_RE = /^[A-Za-z0-9_-]{1,200}$/

function executor(cfg, args, timeout = 45000) {
  if (!existsSync(cfg.executorBin)) {
    return Promise.reject(new FbError('not_connected', 'Google Drive : la CLI Executor n\'est pas installée sur le VPS.'))
  }
  return new Promise((resolve, reject) => {
    execFile(cfg.executorBin, args, { timeout, maxBuffer: 32 * 1024 * 1024, cwd: os.tmpdir() }, (err, stdout) => {
      let json = null
      try { json = JSON.parse(stdout) } catch { /* sortie non JSON */ }
      if (json?.error?.code === 'NotSignedIn') {
        return reject(new FbError('not_connected', 'Google Drive : le VPS n\'est pas connecté à Executor. Lancer `executor login` et approuver le code.'))
      }
      if (err && !json) return reject(new FbError('gdrive_error', `Google Drive : Executor ne répond pas (${err.killed ? 'délai dépassé' : 'échec de la commande'})`))
      if (json?.error) return reject(new FbError('gdrive_error', `Google Drive : ${clean(json.error.code || 'erreur', 60)} — ${clean(json.error.message, 200)}`))
      resolve(json)
    })
  })
}

// Connexion gardée ouverte vers Executor (`executor mcp`), pour les processus qui durent (panneau, serveur MCP) :
// un appel prend alors environ 1 s au lieu de 3 à 4 s, le temps de lancer la CLI à chaque fois.
let link = null
function executorLink(cfg) {
  if (link) return link
  const child = spawn(cfg.executorBin, ['mcp'], { stdio: ['pipe', 'pipe', 'ignore'], cwd: os.tmpdir() })
  const waiting = new Map()
  let next = 0
  const drop = () => { if (link === me) link = null; for (const w of waiting.values()) w.reject(new FbError('gdrive_error', 'Google Drive : connexion à Executor interrompue')); waiting.clear() }
  const rpc = (method, params, timeout = 30000) => new Promise((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => { waiting.delete(id); reject(new FbError('gdrive_error', 'Google Drive : Executor ne répond pas (délai dépassé)')) }, timeout)
    waiting.set(id, { resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) } })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let msg; try { msg = JSON.parse(line) } catch { return }
    const w = waiting.get(msg.id); if (!w) return
    waiting.delete(msg.id)
    msg.error ? w.reject(new FbError('gdrive_error', `Google Drive : ${clean(msg.error.message || 'erreur Executor', 200)}`)) : w.resolve(msg.result)
  })
  child.on('exit', drop); child.on('error', drop); child.stdin.on('error', drop)
  const ready = rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'file-browser', version: VERSION } })
    .then(() => { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n') })
  // Un échec au démarrage ne doit pas faire tomber le processus : il sera signalé au premier appel.
  ready.catch(() => { if (link === me) { link = null; child.kill() } })
  // Executor occupe ~170 Mo : arrêté après 5 minutes sans appel, relancé au suivant.
  let idle = null
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => { if (link === me) link = null; child.kill() }, 5 * 60e3); idle.unref?.() }
  touch()
  const me = { child, call: async calls => {
    touch()
    await ready
    const res = await rpc('tools/call', { name: 'call', arguments: { calls } })
    return JSON.parse(res?.content?.[0]?.text || 'null')
  } }
  link = me
  return me
}
export function warmGdrive(cfg) { // lancé au démarrage du panneau : le premier clic n'attend pas la connexion
  try { if (process.env.FB_PERSIST === '1' && existsSync(cfg.executorBin)) executorLink(cfg) } catch { /* sera retenté au premier appel */ }
}

// Plusieurs appels en un seul envoi : ils partent ensemble, les réponses reviennent dans l'ordre.
export async function executorCalls(cfg, calls) {
  let out = null
  if (process.env.FB_PERSIST === '1' && existsSync(cfg.executorBin)) {
    try { out = await executorLink(cfg).call(calls) }
    catch { if (link) { link.child.kill(); link = null } } // repli sur la CLI ci-dessous
  }
  if (!out) out = await executor(cfg, ['call', '--input', JSON.stringify(calls)])
  // Appel mis en pause par Executor (approbation de la personne demandée) : on s'arrête, sans relancer en boucle.
  if (!out?.execution && /approvalUrl|"paused"|"pending"/.test(JSON.stringify(out ?? null))) {
    throw new FbError('approval_required', 'Google Drive : Executor demande une approbation pour cet appel. L\'approuver dans Executor, puis relancer.')
  }
  const results = out?.execution?.value
  if (!out?.execution?.ok || !Array.isArray(results)) throw new FbError('gdrive_error', 'Google Drive : réponse inattendue d\'Executor')
  return results.map(r => {
    if (!r.ok) throw new FbError('gdrive_error', `Google Drive : ${clean(r.error?.message || r.error || 'appel refusé', 200)}`)
    return r.value
  })
}

// Comptes Google reliés dans Executor. Gardés une heure : la liste change rarement et l'appel prend quelques secondes.
export async function gdriveAccounts(cfg, { fresh = false } = {}) {
  const cache = path.join(STATE_DIR, 'gdrive-accounts.json')
  if (!fresh) {
    try {
      const c = JSON.parse(await fs.readFile(cache, 'utf8'))
      if (Date.now() - c.at < 3600e3 && c.accounts?.length && c.bin === cfg.executorBin) return c.accounts
    } catch { /* pas de cache */ }
  }
  const out = await executor(cfg, ['search', '--namespace', 'google', '--limit', '1'])
  const text = (out?.namespaces || []).map(n => n.accounts || '').join(' | ')
  const accounts = [...text.matchAll(/(acc_[0-9a-f-]{36}) \(([^)]+)\)/g)].map(m => ({ id: m[1], email: clean(m[2], 200) }))
  if (!accounts.length) throw new FbError('not_connected', 'Google Drive : aucun compte Google relié dans Executor.')
  await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 })
  await fs.writeFile(cache, JSON.stringify({ at: Date.now(), bin: cfg.executorBin, accounts }), { mode: 0o600 })
  return accounts
}

const safeLink = l => /^https:\/\/[a-z.]*google\.com\//.test(String(l ?? '')) ? clean(l, 500) : undefined

export const gdriveEntry = (acc, f, extra = {}) => {
  const kind = f.mimeType === GD_FOLDER ? 'dir' : 'file'
  return {
    source: 'gdrive', kind, name: clean(f.name), id: f.id, ref: `${acc.id}:${f.id}`,
    account: acc.id, accountEmail: acc.email, mime: f.mimeType ? clean(f.mimeType, 120) : undefined,
    size: f.size ? Number(f.size) : undefined, modified: f.modifiedTime ? Date.parse(f.modifiedTime) : undefined,
    type: fileType(f.name, { kind, mime: f.mimeType }), link: safeLink(f.webViewLink),
    downloadLink: kind === 'file' ? safeLink(f.webContentLink) : undefined, ...extra,
  }
}

const gdriveListCall = (acc, q, pageToken, orderBy = 'folder,name') => ({
  path: 'tools.google.api.drive.files.driveFilesList',
  input: { accountId: acc.id, input: { query: {
    q, fields: `nextPageToken,files(${GD_FIELDS})`, pageSize: 1000, orderBy,
    supportsAllDrives: true, includeItemsFromAllDrives: true, ...(pageToken ? { pageToken } : {}),
  } } },
})

// `where` : rien ou « accounts » = la liste des comptes ; sinon « <compte>:<dossier> »,
// le dossier valant root (Mon Drive), shared (Partagés avec moi) ou un id de dossier.
export async function parseGdriveWhere(cfg, where) {
  const w = String(where ?? '').trim()
  if (!w || w === 'accounts') return null
  const [accId, folder = 'root'] = w.split(':')
  if (!ACC_RE.test(accId) || !GD_ID_RE.test(folder)) throw new FbError('bad_id', `Emplacement Google Drive invalide : ${w}`)
  const acc = (await gdriveAccounts(cfg)).find(a => a.id === accId)
  if (!acc) throw new FbError('not_found', 'Compte Google inconnu d\'Executor')
  return { acc, folder }
}

// Dossiers vus (compte:id → nom, parent) pour le fil d'Ariane, et listages gardés deux minutes
// dans les processus qui durent : revenir sur un dossier est immédiat.
const folders = new Map()
const gdriveSeen = new Map()
export async function listGdrive(cfg, where, page, { fresh = false } = {}) {
  if (process.env.FB_PERSIST !== '1') return listGdriveNow(cfg, where, page)
  const key = `${where ?? ''}|${page ?? ''}`
  const hit = gdriveSeen.get(key)
  if (!fresh && hit && Date.now() - hit.at < 120e3) return hit.value
  const value = await listGdriveNow(cfg, where, page)
  gdriveSeen.set(key, { at: Date.now(), value })
  if (gdriveSeen.size > 200) gdriveSeen.delete(gdriveSeen.keys().next().value)
  return value
}

function crumbsGdrive(acc, folder, name) {
  const top = { label: 'Google Drive', where: 'accounts' }
  const base = f => ({ label: `${f === 'shared' ? 'Partagés avec moi' : 'Mon Drive'} · ${acc.email}`, where: `${acc.id}:${f}` })
  if (folder === 'root' || folder === 'shared') return [top, base(folder)]
  const chain = [{ label: name, where: `${acc.id}:${folder}` }]
  let cur = folders.get(`${acc.id}:${folder}`)?.parent
  let start = 'root'
  for (let hops = 0; cur && hops < 12; hops++) {
    if (cur === 'root' || cur === 'shared') { start = cur; break }
    const f = folders.get(`${acc.id}:${cur}`)
    if (!f) { chain.unshift({ label: '…', where: `${acc.id}:${cur}` }); break }
    chain.unshift({ label: f.name, where: `${acc.id}:${cur}` })
    cur = f.parent
  }
  return [top, base(start), ...chain]
}

async function listGdriveNow(cfg, where, page) {
  const at = await parseGdriveWhere(cfg, where)
  if (!at) {
    const accounts = await gdriveAccounts(cfg)
    return {
      source: 'gdrive', where: 'accounts', name: 'Google Drive', path: 'Google Drive', crumbs: [{ label: 'Google Drive', where: 'accounts' }],
      parent: null, roots: [{ label: 'Comptes', where: 'accounts' }], truncated: false,
      entries: accounts.flatMap(a => [
        { source: 'gdrive', kind: 'dir', type: 'folder', name: `Mon Drive · ${a.email}`, id: 'root', ref: `${a.id}:root`, account: a.id, accountEmail: a.email, virtual: true },
        { source: 'gdrive', kind: 'dir', type: 'folder', name: `Partagés avec moi · ${a.email}`, id: 'shared', ref: `${a.id}:shared`, account: a.id, accountEmail: a.email, virtual: true },
      ]),
    }
  }
  const { acc, folder } = at
  const q = folder === 'shared' ? 'sharedWithMe = true and trashed = false' : `'${folder}' in parents and trashed = false`
  if (page && (String(page).length > 4000 || /[\u0000-\u001f]/.test(String(page)))) throw new FbError('bad_page', 'Page invalide')
  const calls = [gdriveListCall(acc, q, page)]
  const named = folder !== 'root' && folder !== 'shared'
  if (named) {
    calls.push({ path: 'tools.google.api.drive.files.driveFilesGet',
      input: { accountId: acc.id, input: { path: { fileId: folder }, query: { fields: 'id,name,parents', supportsAllDrives: true } } } })
  }
  const [pageData, info] = await executorCalls(cfg, calls)
  const files = pageData.files || []
  const name = named ? clean(info.name) : folder === 'shared' ? 'Partagés avec moi' : 'Mon Drive'
  if (named) folders.set(`${acc.id}:${folder}`, { name, parent: folders.get(`${acc.id}:${folder}`)?.parent || info.parents?.[0] || null })
  for (const f of files) if (f.mimeType === GD_FOLDER) folders.set(`${acc.id}:${f.id}`, { name: clean(f.name), parent: folder })
  const location = named ? name : `${name} · ${acc.email}`
  return {
    source: 'gdrive', where: `${acc.id}:${folder}`, name, path: `Google Drive (${acc.email}) › ${name}`,
    crumbs: crumbsGdrive(acc, folder, name),
    // Un dossier partagé n'a pas toujours de parent visible : on revient alors à la liste des comptes.
    parent: named && info.parents?.[0] ? `${acc.id}:${info.parents[0]}` : 'accounts',
    roots: [{ label: 'Comptes', where: 'accounts' }],
    entries: files.map(f => gdriveEntry(acc, f, { location })).sort(byDirThenName), truncated: false,
    next: pageData.nextPageToken || null, // au-delà de 1000 entrées : la page suivante se charge à la demande
  }
}

// Résultats de tools.google.drive.search (tous les comptes, noms et contenus, du plus récent au plus ancien).
const SEARCH_MIME = { doc: 'application/vnd.google-apps.document', sheet: 'application/vnd.google-apps.spreadsheet', slides: 'application/vnd.google-apps.presentation', folder: GD_FOLDER, pdf: 'application/pdf' }
async function driveSearch(cfg, query, max) {
  const accounts = await gdriveAccounts(cfg)
  const [out] = await executorCalls(cfg, [{ path: 'tools.google.drive.search', input: { query, max } }])
  const byEmail = new Map(accounts.map(a => [a.email, a]))
  return (out?.files || []).flatMap(f => {
    const acc = byEmail.get(f.account)
    if (!acc || !GD_ID_RE.test(String(f.fileId || ''))) return []
    const native = ['doc', 'sheet', 'slides'].includes(f.type) && !extOf(f.name)
    const mimeType = f.type === 'folder' ? GD_FOLDER : native || f.type === 'pdf' ? SEARCH_MIME[f.type] : undefined
    return [gdriveEntry(acc, { id: f.fileId, name: f.name, mimeType, size: f.size, modifiedTime: f.modified, webViewLink: f.link }, { location: `Google Drive · ${acc.email}` })]
  })
}

export async function searchGdrive(cfg, where, query, limit = 50) {
  const text = String(query || '').trim()
  if (!text) throw new FbError('bad_query', 'Recherche vide')
  const needle = text.toLowerCase()
  const entries = (await driveSearch(cfg, text, limit)).map(e => ({ ...e, match: e.name.toLowerCase().includes(needle) ? 'name' : 'content' }))
  entries.sort((a, b) => (a.match === 'name' ? 0 : 1) - (b.match === 'name' ? 0 : 1))
  return { source: 'gdrive', where: where || 'accounts', query: text, entries, truncated: entries.length >= limit }
}

export const recentGdrive = (cfg, limit = 8) => driveSearch(cfg, '', limit)

export async function infoGdrive(cfg, accountId, id) {
  const at = await parseGdriveWhere(cfg, `${accountId}:${id}`)
  const [f] = await executorCalls(cfg, [{ path: 'tools.google.api.drive.files.driveFilesGet',
    input: { accountId: at.acc.id, input: { path: { fileId: at.folder }, query: { fields: GD_FIELDS, supportsAllDrives: true } } } }])
  return gdriveEntry(at.acc, f)
}

// Lit un fichier Drive en texte (Docs en Markdown, Sheets en CSV, Slides en texte).
export async function readGdrive(cfg, accountId, id, maxCharacters = 60000) {
  const at = await parseGdriveWhere(cfg, `${accountId}:${id}`)
  const [out] = await executorCalls(cfg, [{ path: 'tools.google.drive.read',
    input: { account: at.acc.email, fileId: at.folder, maxCharacters: Math.min(Math.max(1000, Number(maxCharacters) || 60000), 100000) } }])
  return out
}

export const gdriveText = out => typeof out === 'string' ? out : String(out?.text ?? out?.content ?? out?.markdown ?? JSON.stringify(out, null, 1))
export const isGoogleNative = mime => /^application\/vnd\.google-apps\.(document|spreadsheet|presentation)$/.test(mime || '')

// Grande miniature d'un fichier Drive (image, vidéo, PDF) et durée d'une vidéo. Executor ne rend pas le contenu
// lui-même ; la miniature vient du lien court que Google donne (sans identifiant), lu depuis le VPS.
export async function gdriveThumb(cfg, accountId, id, px = 720) {
  const at = await parseGdriveWhere(cfg, `${accountId}:${id}`)
  const [f] = await executorCalls(cfg, [{ path: 'tools.google.api.drive.files.driveFilesGet',
    input: { accountId: at.acc.id, input: { path: { fileId: at.folder }, query: { fields: 'thumbnailLink,videoMediaMetadata', supportsAllDrives: true } } } }])
  const duration = Number(f?.videoMediaMetadata?.durationMillis) || undefined
  const link = String(f?.thumbnailLink ?? '')
  if (!/^https:\/\/[a-z0-9-]+\.googleusercontent\.com\/[^\s]*$/.test(link)) return { duration }
  const res = await fetch(link.replace(/=s\d+$/, '') + `=s${px}`, { signal: AbortSignal.timeout(20000) }).catch(() => null)
  const mime = res?.headers.get('content-type') || ''
  if (!res?.ok || !/^image\/(jpeg|png|webp|gif)$/.test(mime)) return { duration }
  const buf = Buffer.from(await res.arrayBuffer())
  return buf.length <= 600 * 1024 ? { mime, buf, duration } : { duration }
}
