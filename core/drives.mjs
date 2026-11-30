// Les drives de l'utilisateur : ~/.config/mod-file-browser/drives.json (600). Chacun a un id (stable : il sert
// dans les clés des fichiers joints), un nom, une icône (logo d'un service ou icône générique), une couleur,
// un connecteur (sources.mjs) et ses réglages. Sans fichier : kDrive, VPS et Google Drive, comme avant.
// Le registre des fournisseurs est reconstruit dès que le fichier change, dans chaque processus.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { CONFIG_DIR, FbError, loadConfig } from './config.mjs'
import { writeFileSync, renameSync, rmSync } from 'node:fs'
import { clean } from './util.mjs'
import { registerProvider, resetProviders, setRefresher } from './providers.mjs'
import { CONNECTORS, checkFolderRoots } from './sources.mjs'
import { removeRemote, remoteExists, rcloneProvider } from './rclone.mjs'
import { deleteIndex, indexStatus, withIndexSearch } from './indexes.mjs'

export const DRIVES_FILE = () => path.join(process.env.FB_CONFIG_DIR || CONFIG_DIR, 'drives.json')

// Sans drives.json : le serveur lui-même, plus kDrive et Google Drive s'ils sont déjà configurés sur la machine.
function defaultDrives() {
  // Non configurés : présents mais masqués (un fichier déjà joint reste valide ; l'assistant les fait apparaître).
  const cfg = loadConfig()
  return [
    { id: 'kdrive', name: 'kDrive', short: 'kDrive', icon: { type: 'logo', name: 'infomaniak' }, color: null, connector: 'kdrive-api', settings: {},
      hidden: !(existsSync(path.join(CONFIG_DIR, 'kdrive-token')) && cfg.driveId) },
    { id: 'vps', name: 'VPS', short: 'VPS', icon: { type: 'icon', name: 'server' }, color: null, connector: 'server-folder', settings: {} },
    { id: 'gdrive', name: 'Google Drive', short: 'Drive', icon: { type: 'logo', name: 'googledrive' }, color: null, connector: 'google-executor', settings: {},
      hidden: !existsSync(cfg.executorBin) },
  ]
}

const ID_RE = /^[a-z][a-z0-9-]{1,30}$/
// Réglages de l'index de recherche du drive (voir indexes.mjs) : seulement des valeurs connues.
const INDEX_EVERY = ['hourly', '6h', 'daily', 'weekly']
function normalizeIndex(x) {
  if (!x || typeof x !== 'object') return undefined
  const out = {}
  if (typeof x.enabled === 'boolean') out.enabled = x.enabled
  if (INDEX_EVERY.includes(x.every)) out.every = x.every
  return Object.keys(out).length ? out : undefined
}
const ICON_RE = /^[a-z0-9-]{1,40}$/
const COLOR_RE = /^#[0-9a-f]{6}$/i
function checkIcon(icon) {
  if (!icon || typeof icon !== 'object' || !['icon', 'logo'].includes(icon.type) || !ICON_RE.test(String(icon.name ?? ''))) {
    throw new FbError('bad_request', 'Icône invalide')
  }
  return { type: icon.type, name: icon.name }
}
const checkColor = c => {
  if (c == null || c === '') return null
  if (!COLOR_RE.test(String(c))) throw new FbError('bad_request', 'Couleur invalide (#rrggbb)')
  return String(c).toLowerCase()
}
const checkName = n => {
  const s = clean(String(n ?? ''), 60).trim()
  if (!s) throw new FbError('bad_request', 'Nom du drive vide')
  return s
}

function normalize(d) {
  if (!d || !ID_RE.test(String(d.id)) || !CONNECTORS[d.connector]) return null
  const out = {
    id: d.id, name: clean(String(d.name || d.id), 60), short: d.short ? clean(String(d.short), 20) : undefined,
    icon: (() => { try { return checkIcon(d.icon) } catch { return { type: 'icon', name: 'cloud' } } })(),
    color: (() => { try { return checkColor(d.color) } catch { return null } })(),
    connector: d.connector, settings: {}, hidden: d.hidden === true,
  }
  const index = normalizeIndex(d.index)
  if (index) out.index = index
  if (d.connector === 'rclone') out.settings = { type: String(d.settings?.type || '').slice(0, 40) }
  if (d.connector === 'server-folder' && Array.isArray(d.settings?.roots)) out.settings = { roots: d.settings.roots.map(String).slice(0, 20) }
  if (d.connector === 'kdrive-api' && /^\d+$/.test(String(d.settings?.driveId ?? ''))) {
    out.settings = { driveId: String(d.settings.driveId), rootId: /^\d+$/.test(String(d.settings.rootId ?? '')) ? String(d.settings.rootId) : '1', rootName: clean(String(d.settings.rootName || 'kDrive'), 80) }
  }
  return out
}

export function readDrives() {
  try {
    const raw = JSON.parse(readFileSync(DRIVES_FILE(), 'utf8'))
    const seen = new Set()
    const list = (Array.isArray(raw.drives) ? raw.drives : []).map(normalize).filter(d => d && !seen.has(d.id) && seen.add(d.id))
    return list
  } catch { return defaultDrives().map(d => ({ ...d, hidden: d.hidden === true })) }
}

async function writeDrives(list) {
  const file = DRIVES_FILE()
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, JSON.stringify({ version: 1, drives: list.map(({ short, ...d }) => (short ? { ...d, short } : d)) }, null, 2) + '\n', { mode: 0o600 })
  await fs.rename(tmp, file)
  loadDrives(true)
}

// (Re)construit le registre des fournisseurs à partir des drives.
let loadedStamp = null
export function loadDrives(force = false) {
  let stamp = 'defaults'
  try { const st = statSync(DRIVES_FILE()); stamp = `${st.mtimeMs}:${st.size}` } catch { /* pas de fichier */ }
  if (!force && stamp === loadedStamp) return
  loadedStamp = stamp
  resetProviders()
  for (const d of readDrives()) {
    const p = withIndexSearch(d, CONNECTORS[d.connector].make(d)) // recherche par l'index du drive, quelle que soit sa source
    registerProvider({ ...p, id: d.id, label: d.name, short: d.short || d.name, icon: d.icon, color: d.color, connector: d.connector, hidden: d.hidden })
  }
}
setRefresher(() => loadDrives())
loadDrives(true)

// Id d'un nouveau drive, d'après son nom : « Koofr perso » → « koofr-perso » (unique).
export function newDriveId(name) {
  const used = new Set(readDrives().map(d => d.id))
  let base = String(name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
  if (!/^[a-z]/.test(base)) base = `drive-${base}`.replace(/-+$/, '')
  if (base.length < 2) base = 'drive'
  let id = base
  for (let i = 2; used.has(id) || ['home', 'all', 'drives'].includes(id); i++) id = `${base}-${i}`
  return id
}

// Liste pour le panneau : réglages sans secret (aucun n'est gardé ici : ils sont dans rclone.conf).
export function drivesView() {
  const cfg = loadConfig()
  return readDrives().map(d => {
    let index = null
    try { index = indexStatus(cfg, d) } catch { /* état illisible : rien d'affiché */ }
    return { ...d, connectorLabel: CONNECTORS[d.connector].label, index }
  })
}
export const connectorsView = () => {
  const present = new Set(readDrives().map(d => d.id))
  const hidden = new Set(readDrives().filter(d => d.hidden).map(d => d.id))
  return Object.entries(CONNECTORS).map(([id, c]) => ({ id, label: c.label, addable: !c.single || !present.has(c.single) || hidden.has(c.single) }))
}

// Ajoute un drive. rclone : sa section « fb-<id> » doit avoir été créée par setupStart (et l'essai réussi).
export async function addDrive(cfg, input) {
  const list = readDrives()
  const conn = CONNECTORS[input?.connector]
  if (!conn) throw new FbError('bad_request', 'Connecteur inconnu')
  const id = conn.single || (input.connector === 'rclone' ? String(input.id ?? '') : newDriveId(input.name))
  if (!ID_RE.test(id)) throw new FbError('bad_request', 'Identifiant de drive invalide')
  const existing = list.find(d => d.id === id)
  if (existing && !(conn.single && existing.hidden)) throw new FbError('conflict', 'Ce drive existe déjà')
  const drive = { id, name: checkName(input.name), icon: checkIcon(input.icon), color: checkColor(input.color), connector: input.connector, settings: {}, hidden: false }
  if (input.connector === 'server-folder') drive.settings = { roots: checkFolderRoots(input.settings?.roots) }
  if (input.connector === 'kdrive-api') drive.settings = await setupKdriveApi(cfg, input.settings ?? {})
  if (input.connector === 'rclone') {
    if (!(await remoteExists(cfg, id))) throw new FbError('bad_request', 'Connexion non configurée : reprendre l\'assistant.')
    drive.settings = { type: String(input.settings?.type || '').slice(0, 40) }
    await rcloneProvider(drive).test(cfg) // ne garde que ce qui répond
  }
  // kDrive API ou Google Drive déjà présents mais masqués : ils prennent les nouveaux réglages et réapparaissent.
  await writeDrives(existing ? list.map(d => (d.id === id ? drive : d)) : [...list, drive])
  return drive
}

// kDrive par l'API : token (gardé dans ~/.config/mod-file-browser/kdrive-token, 600), identifiant du drive et
// dossier de départ. Essayé avant d'être gardé ; un essai raté remet l'ancien token.
async function setupKdriveApi(cfg, s) {
  const driveId = String(s.driveId ?? '').trim()
  const rootId = String(s.rootId ?? '').trim() || '1'
  if (!/^\d{1,12}$/.test(driveId)) throw new FbError('bad_request', 'Identifiant du drive attendu (le nombre dans l\'adresse kdrive.infomaniak.com/app/drive/<id>/…)')
  if (!/^\d{1,15}$/.test(rootId)) throw new FbError('bad_request', 'Dossier de départ : identifiant numérique attendu')
  const file = path.join(CONFIG_DIR, 'kdrive-token')
  const token = String(s.token ?? '').trim()
  let backup = null
  if (token) {
    if (!/^[A-Za-z0-9._-]{20,400}$/.test(token)) throw new FbError('bad_request', 'Token kDrive invalide')
    if (existsSync(file)) { backup = `${file}.${process.pid}.old`; renameSync(file, backup) }
    writeFileSync(file, token + '\n', { mode: 0o600 })
  } else if (!existsSync(file)) throw new FbError('bad_request', 'Token kDrive attendu')
  try {
    const { listKdrive } = await import('./kdrive.mjs')
    const l = await listKdrive({ ...cfg, driveId, kdriveRoot: Number(rootId), kdriveRootName: 'kDrive' }, rootId, { fresh: true })
    if (backup) rmSync(backup, { force: true })
    return { driveId, rootId, rootName: clean(String(l.name || 'kDrive'), 80) }
  } catch (err) {
    if (token) { rmSync(file, { force: true }); if (backup) renameSync(backup, file) }
    throw err
  }
}

export async function updateDrive(id, patch = {}) {
  const list = readDrives()
  const d = list.find(x => x.id === id)
  if (!d) throw new FbError('not_found', 'Drive inconnu')
  if (patch.name !== undefined) { d.name = checkName(patch.name); d.short = undefined }
  if (patch.icon !== undefined) d.icon = checkIcon(patch.icon)
  if (patch.color !== undefined) d.color = checkColor(patch.color)
  if (patch.hidden !== undefined) d.hidden = patch.hidden === true
  if (patch.index !== undefined) d.index = normalizeIndex(patch.index)
  await writeDrives(list)
  return d
}

export async function reorderDrives(ids) {
  const list = readDrives()
  if (!Array.isArray(ids)) throw new FbError('bad_request', 'Ordre attendu')
  const pos = id => { const i = ids.indexOf(id); return i < 0 ? Infinity : i }
  await writeDrives([...list].sort((a, b) => pos(a.id) - pos(b.id)))
}

// Retire un drive du panneau (et sa connexion rclone). Aucun fichier n'est touché. Confirmation exigée.
export async function removeDrive(cfg, id, { confirm = false } = {}) {
  if (confirm !== true) throw new FbError('confirm_required', 'Confirmation requise avant de retirer un drive')
  const list = readDrives()
  const d = list.find(x => x.id === id)
  if (!d) throw new FbError('not_found', 'Drive inconnu')
  if (list.length === 1) throw new FbError('bad_request', 'Il faut garder au moins un drive')
  await deleteIndex(cfg, id).catch(() => {}) // son index de recherche part avec lui
  await writeDrives(list.filter(x => x.id !== id))
  if (d.connector === 'rclone') await removeRemote(cfg, id)
}

export const hasDrivesFile = () => existsSync(DRIVES_FILE())
