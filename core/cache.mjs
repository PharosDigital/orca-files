// Copies locales des fichiers joints (kDrive, Google Drive) sur le VPS, pour que l'agent les lise
// avec ses propres outils (Read de Claude Code lit les PDF et les images). Plus un texte extrait
// des fichiers Word, Excel et PowerPoint, qu'aucun agent ne lit tel quel.
// Rien ne sort du VPS : les fichiers viennent du kDrive ou du Drive de l'utilisateur et restent chez lui.
import { createWriteStream, promises as fs } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { CACHE_DIR, FbError } from './config.mjs'
import { extOf, safeName } from './util.mjs'
import { provider } from './providers.mjs'
import { gdriveText, isGoogleNative, readGdrive } from './gdrive.mjs'

const FILES = path.join(CACHE_DIR, 'files')
const TEXT = path.join(CACHE_DIR, 'text')

function cachePath(item) {
  if (item.source === 'kdrive') return path.join(FILES, 'kdrive', String(Number(item.id)), safeName(item.name))
  if (item.source === 'gdrive') {
    const ext = item.mime?.includes('spreadsheet') ? '.csv' : item.mime?.includes('document') ? '.md' : '.txt'
    return path.join(FILES, 'gdrive', safeName(item.account), safeName(item.id), safeName(item.name) + ext)
  }
  if (item.source === 'vps' || !item.ref) return null
  // Autres sources : un dossier par élément, nommé d'après l'empreinte de sa clé.
  const h = crypto.createHash('sha256').update(`${item.source}:${item.ref}`).digest('hex').slice(0, 24)
  return path.join(FILES, safeName(item.source), h, safeName(item.name))
}

// Chemin de la copie locale si elle existe et n'est pas plus ancienne que le fichier d'origine.
export async function localCopy(item, cfg) {
  if (item.kind === 'dir') return null
  if (item.source === 'vps') return item.path
  const lp = onServer(item)
  if (lp) return cfg ? lp(cfg, item).catch(() => null) : null
  const p = cachePath(item)
  if (!p) return null
  try {
    const st = await fs.stat(p)
    if (item.modified && st.mtimeMs + 1000 < item.modified) return null
    return p
  } catch { return null }
}

async function writeAtomic(dest, write) {
  await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 })
  const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`
  try {
    await write(part)
    await fs.rename(part, dest)
  } catch (e) {
    await fs.rm(part, { force: true })
    throw e
  }
}

const inflight = new Map()

// Copie un fichier joint sur le VPS. maxBytes protège des rushes de plusieurs gigaoctets.
export function fetchToCache(cfg, item, { maxBytes = cfg.fetchMaxMb * 1024 * 1024 } = {}) {
  const key = `${item.source}:${item.account || ''}:${item.id || item.path || item.ref}`
  if (!inflight.has(key)) {
    inflight.set(key, doFetch(cfg, item, maxBytes).finally(() => inflight.delete(key)))
  }
  return inflight.get(key)
}

async function doFetch(cfg, item, maxBytes) {
  if (item.kind === 'dir') throw new FbError('not_a_file', 'Un dossier ne se copie pas : demander ses fichiers un par un.')
  if (item.source === 'vps') return { path: item.path, text: await officeText(item.path) }
  if (onServer(item)) { const p = await onServer(item)(cfg, item); return { path: p, text: await officeText(p) } }
  const existing = await localCopy(item)
  if (existing) return { path: existing, text: await officeText(existing), cached: true }
  const dest = cachePath(item)
  const p = provider(item.source)
  if (p.caps.bytes) {
    if (item.size != null && item.size > maxBytes) {
      throw new FbError('too_large', `Fichier trop lourd pour une copie automatique (${Math.round(item.size / 1048576)} Mo, limite ${Math.round(maxBytes / 1048576)} Mo).`)
    }
    const { stream } = await p.open(cfg, item, {})
    let seen = 0
    const meter = new Transform({ transform(chunk, _e, done) {
      seen += chunk.length
      done(seen > maxBytes ? new FbError('too_large', 'Fichier plus lourd qu\'annoncé : copie interrompue.') : null, chunk)
    } })
    await writeAtomic(dest, part => pipeline(stream, meter, createWriteStream(part, { mode: 0o600 })))
  } else if (item.source !== 'gdrive') {
    throw new FbError('not_supported', `${p.label} : le contenu ne se copie pas. Utiliser le lien.`)
  } else {
    if (!isGoogleNative(item.mime) && !/^text\//.test(item.mime || '')) {
      throw new FbError('not_supported', 'Google Drive : seuls Docs, Sheets, Slides et les fichiers texte se copient en texte. Utiliser le lien pour les autres.')
    }
    const text = gdriveText(await readGdrive(cfg, item.account, item.id, 100000))
    await writeAtomic(dest, part => fs.writeFile(part, text, { mode: 0o600 }))
  }
  if (item.modified) await fs.utimes(dest, new Date(), new Date(item.modified)).catch(() => {})
  return { path: dest, text: await officeText(dest) }
}

// Le contenu de l'élément peut-il être copié sur le VPS (source qui lit les octets) ?
export function copyable(it) {
  try { const p = provider(it.source); return it.source !== 'vps' && !p.localPath && p.caps.bytes } catch { return false }
}
// Fichier déjà sur le serveur (dossier du serveur) : fonction qui donne son chemin réel, sinon null.
function onServer(it) {
  try { const p = provider(it.source); return p.localPath ? (cfg, item) => p.localPath(cfg, item) : null } catch { return null }
}

// Copie en arrière-plan des petits fichiers qu'on vient de joindre : prêts quand le message part.
// Trois copies à la fois, 300 Mo au plus par lot : joindre 500 fichiers ne lance pas 500 téléchargements.
export function prefetch(cfg, items) {
  const max = cfg.prefetchMaxMb * 1024 * 1024
  let budget = 300 * 1024 * 1024
  const todo = []
  for (const it of items) {
    if (it.kind === 'dir' || it.source === 'vps') continue
    if (it.source === 'gdrive') { if (!isGoogleNative(it.mime)) continue }
    else if (!copyable(it) || it.size == null || it.size > max || it.size > budget) continue
    budget -= it.size ?? 0
    todo.push(it)
  }
  const worker = async () => { for (let it = todo.shift(); it; it = todo.shift()) await fetchToCache(cfg, it, { maxBytes: max }).catch(() => { /* fb_fetch plus tard */ }) }
  const done = Promise.all([worker(), worker(), worker()])
  pruneCache(cfg).catch(() => {})
  return done
}

// Supprime les copies plus anciennes que cacheDays (dossier par dossier, borné).
let lastPrune = 0
export async function pruneCache(cfg) {
  if (Date.now() - lastPrune < 3600e3) return
  lastPrune = Date.now()
  const limit = Date.now() - cfg.cacheDays * 86400e3
  for (const base of [...(await fs.readdir(FILES).catch(() => [])).map(d => path.join(FILES, d)), TEXT]) {
    let names = []
    try { names = await fs.readdir(base) } catch { continue }
    for (const n of names.slice(0, 5000)) {
      const p = path.join(base, n)
      try { if ((await fs.stat(p)).atimeMs < limit && (await fs.stat(p)).mtimeMs < limit) await fs.rm(p, { recursive: true, force: true }) } catch { /* déjà parti */ }
    }
  }
}

// ---------- Texte des fichiers Office (docx, xlsx, pptx) ----------

// Lecteur zip minimal (répertoire central, méthodes stockée et deflate) : pas de dépendance.
// Bornes contre les « bombes zip » : 2 000 entrées lues au plus, 32 Mo décompressés au total, 16 Mo par entrée,
// et jamais deux entrées sur les mêmes données compressées.
const ZIP_MAX_ENTRIES = 2000
const ZIP_MAX_TOTAL = 32 * 1024 * 1024
const ZIP_MAX_ENTRY = 16 * 1024 * 1024
function unzip(buf, wanted) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('zip illisible')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map()
  const seen = new Set()
  let total = 0
  if (count > ZIP_MAX_ENTRIES) throw new Error('zip : trop d\'entrées')
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    if (wanted(name)) {
      if (seen.has(local) || local + 30 > buf.length) throw new Error('zip : entrées superposées')
      seen.add(local)
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + csize)
      const room = Math.min(ZIP_MAX_ENTRY, ZIP_MAX_TOTAL - total)
      if (room <= 0) throw new Error('zip : contenu trop volumineux')
      const body = method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: room }) : data.subarray(0, room)
      total += body.length
      out.set(name, body)
    }
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const xmlText = xml => xml
  .replace(/<w:tab\/>|<a:tab\/>/g, '\t')
  .replace(/<\/w:p>|<\/a:p>|<w:br\/>|<a:br\/>/g, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim()

function officeToText(file, buf) {
  const ext = extOf(file)
  if (ext === 'docx') return xmlText(unzip(buf, n => n === 'word/document.xml').get('word/document.xml')?.toString('utf8') || '')
  if (ext === 'pptx') {
    const slides = [...unzip(buf, n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).entries()]
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a[0])[1]) - Number(/(\d+)\.xml$/.exec(b[0])[1]))
    return slides.map(([, x], i) => `--- Diapositive ${i + 1} ---\n${xmlText(x.toString('utf8'))}`).join('\n\n')
  }
  if (ext === 'xlsx') {
    // Lecture linéaire (découpe sur les balises, sans expression régulière à retour arrière) et bornée.
    const files = unzip(buf, n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    const sharedXml = (files.get('xl/sharedStrings.xml')?.toString('utf8') || '').slice(0, 16 * 1024 * 1024)
    const shared = sharedXml.split('<si>').slice(1).map(part => xmlText(part.split('</si>')[0]))
    const sheets = [...files.entries()].filter(([n]) => n.includes('worksheets')).sort()
    return sheets.map(([n, x]) => {
      const xml = x.toString('utf8').slice(0, 16 * 1024 * 1024)
      const rows = xml.split('<row').slice(1).slice(0, 20000).map(row => row.split('</row>')[0].split('<c').slice(1).map(cell => {
        const head = cell.slice(0, cell.indexOf('>') + 1)
        const body = cell.split('</c>')[0]
        const v = body.includes('<v>') ? body.split('<v>')[1].split('</v>')[0] : body.includes('<t') ? xmlText(body.slice(body.indexOf('<t'))) : ''
        return (/t="s"/.test(head) ? shared[Number(v)] ?? '' : xmlText(v)).replace(/;/g, ',')
      }).join(';'))
      return `--- ${path.basename(n, '.xml')} ---\n${rows.join('\n')}`
    }).join('\n\n')
  }
  return null
}

// Chemin d'un .txt tiré d'un fichier Office (mis en cache), ou null pour les autres types.
export async function officeText(file) {
  if (!['docx', 'xlsx', 'pptx'].includes(extOf(file))) return null
  let st
  try { st = await fs.stat(file) } catch { return null }
  if (st.size > 100 * 1024 * 1024) return null
  const id = crypto.createHash('sha256').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 24)
  const dest = path.join(TEXT, `${id}-${safeName(path.basename(file))}.txt`)
  try { await fs.access(dest); return dest } catch { /* à produire */ }
  try {
    const text = officeToText(file, await fs.readFile(file))
    if (!text) return null
    await writeAtomic(dest, part => fs.writeFile(part, text.slice(0, 2_000_000), { mode: 0o600 }))
    return dest
  } catch { return null }
}
