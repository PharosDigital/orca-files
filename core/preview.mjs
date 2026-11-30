// Aperçu léger d'un fichier : début du texte (Markdown, CSV, code, Word…), ses détails et un lien.
import { promises as fs } from 'node:fs'
import { FbError } from './config.mjs'
import { provider } from './providers.mjs'
import { extOf, typeLabel } from './util.mjs'
import { infoVps, resolveVps } from './vps.mjs'
import { gdriveText, infoGdrive, isGoogleNative, readGdrive } from './gdrive.mjs'
import { fetchToCache, localCopy, officeText } from './cache.mjs'

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|sh|ps1|ini|toml|log|srt|vtt|sql)$/i
const IMG_EXT = /\.(png|jpe?g|gif|webp)$/i
const LANG = { md: 'markdown', markdown: 'markdown', json: 'json', yml: 'yaml', yaml: 'yaml', xml: 'xml', html: 'html', htm: 'html', css: 'css', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'shell', ps1: 'powershell', sql: 'sql', toml: 'toml', ini: 'ini', csv: 'csv', tsv: 'csv' }
const PREVIEW_TEXT = 12 * 1024 // assez pour juger d'un fichier ; un panneau d'Orca refuse au-delà de 16 Kio par texte
const PREVIEW_IMAGE = 340 * 1024
const OFFICE_FETCH_MAX = 15 * 1024 * 1024 // un Word ou un Excel plus lourd n'est pas copié pour un simple aperçu
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

function textPreview(name, text, cut) {
  const ext = extOf(name)
  return {
    kind: ext === 'md' || ext === 'markdown' ? 'markdown' : 'text',
    language: LANG[ext] || 'text',
    text: text.slice(0, PREVIEW_TEXT) + (cut || text.length > PREVIEW_TEXT ? '\n…' : ''),
  }
}

// Lit au plus `max` octets d'un flux (un serveur peut ignorer l'en-tête Range).
async function readCapped(stream, max) {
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

async function headOf(file, bytes) {
  const fh = await fs.open(file, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead)
  } finally { await fh.close() }
}

async function officePreview(file) {
  const txt = await officeText(file)
  if (!txt) return null
  const body = (await headOf(txt, PREVIEW_TEXT + 1)).toString('utf8')
  return { kind: 'text', language: 'text', text: body.slice(0, PREVIEW_TEXT) + (body.length > PREVIEW_TEXT ? '\n…' : ''), note: 'Texte extrait du document.' }
}

const details = e => ({ size: e.size, modified: e.modified, mime: e.mime, type: e.type, typeLabel: typeLabel(e), location: e.location })

// images : renvoyer aussi les petites images en data: (le panneau web les affiche ; un panneau Orca ne le peut pas).
export async function preview(cfg, source, ref, { images = false } = {}) {
  const p = provider(source)
  if (source === 'vps') {
    const { real } = await resolveVps(cfg, ref)
    const e = await infoVps(cfg, real)
    if (e.kind !== 'file') throw new FbError('not_a_file', 'L\'aperçu ne concerne que les fichiers')
    const base = { name: e.name, info: details(e) }
    if (IMG_EXT.test(real) && images && e.size <= PREVIEW_IMAGE) {
      return { ...base, kind: 'image', image: `data:${MIME[extOf(real)]};base64,${(await fs.readFile(real)).toString('base64')}` }
    }
    const office = await officePreview(real)
    if (office) return { ...base, ...office }
    if (!IMG_EXT.test(real)) {
      const buf = await headOf(real, PREVIEW_TEXT + 1)
      if (TEXT_EXT.test(real) || (buf.length > 0 && !buf.includes(0))) return { ...base, ...textPreview(real, buf.toString('utf8'), e.size > PREVIEW_TEXT) }
    }
    return { ...base, kind: 'none', note: `${typeLabel(e)} : pas d'aperçu dans le panneau.` }
  }
  if (p.caps.bytes) { // kDrive, drives rclone… : début du fichier lu à la source
    p.checkRef?.(ref)
    const e = await p.info(cfg, ref)
    if (e.kind === 'dir') throw new FbError('not_a_file', 'L\'aperçu ne concerne que les fichiers')
    const base = { name: e.name, info: details(e), link: e.link }
    if (TEXT_EXT.test(e.name)) {
      const head = await p.open(cfg, e, { start: 0, end: Math.min(e.size ?? PREVIEW_TEXT + 1, PREVIEW_TEXT + 1) }).catch(() => null)
      if (head) return { ...base, ...textPreview(e.name, (await readCapped(head.stream, PREVIEW_TEXT + 1)).toString('utf8'), (e.size || 0) > PREVIEW_TEXT) }
    }
    if (['docx', 'xlsx', 'pptx'].includes(extOf(e.name)) && (e.size ?? Infinity) <= OFFICE_FETCH_MAX) {
      const local = (await localCopy(e)) || (await fetchToCache(cfg, e, { maxBytes: OFFICE_FETCH_MAX }).then(r => r.path).catch(() => null))
      const office = local && await officePreview(local)
      if (office) return { ...base, ...office }
    }
    return { ...base, kind: 'none', note: e.link ? `${typeLabel(e)} : l'aperçu complet s'ouvre dans ${p.label}.` : `${typeLabel(e)} : pas d'aperçu dans le panneau.` }
  }
  const [account, id] = String(ref ?? '').split(':')
  const e = await infoGdrive(cfg, account, id)
  if (e.kind === 'dir') throw new FbError('not_a_file', 'L\'aperçu ne concerne que les fichiers')
  const base = { name: e.name, info: details(e), link: e.link }
  if (isGoogleNative(e.mime) || /^text\//.test(e.mime || '')) {
    const text = gdriveText(await readGdrive(cfg, account, id, 6000))
    const sheet = /spreadsheet/.test(e.mime)
    return { ...base, kind: sheet ? 'text' : 'markdown', language: sheet ? 'csv' : 'markdown', text: text.slice(0, PREVIEW_TEXT) }
  }
  return { ...base, kind: 'none', note: `${typeLabel(e)} : l'aperçu s'ouvre dans Google Drive.` }
}

