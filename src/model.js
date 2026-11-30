// Logique pure du panneau (tri, filtres, formats, aperçus) : sans DOM, testée à part (model.test.ts).
import { LANG, locale, t } from './i18n.js'

// Sources : les trois historiques par défaut, puis celles que le serveur annonce (fb.sources), avec leurs capacités.
export const SOURCE_NAME = { kdrive: 'kDrive', vps: 'VPS', gdrive: 'Google Drive' }
export const SOURCE_SHORT = { kdrive: 'kDrive', vps: 'VPS', gdrive: 'Drive' }
const NO_CAPS = { bytes: false, search: false, recent: false, thumbnail: false, share: false, editor: false }
export const SOURCE_CAPS = {
  kdrive: { bytes: true, search: 'content', recent: true, thumbnail: true, share: true, editor: false },
  vps: { bytes: true, search: 'content', recent: true, thumbnail: false, share: false, editor: true },
  gdrive: { bytes: false, search: 'content', recent: true, thumbnail: true, share: false, editor: false },
}
export const SOURCE_IDS = ['kdrive', 'vps', 'gdrive']
// Apparence des drives (icône, couleur), annoncée par le serveur.
export const SOURCE_LOOK = {
  kdrive: { icon: { type: 'icon', name: 'cloud' }, color: null },
  vps: { icon: { type: 'icon', name: 'server' }, color: null },
  gdrive: { icon: { type: 'icon', name: 'drive' }, color: null },
}
export function setSources(list) {
  if (!Array.isArray(list) || !list.length) return false
  SOURCE_IDS.splice(0, SOURCE_IDS.length, ...list.map(x => x.id))
  for (const x of list) {
    SOURCE_NAME[x.id] = x.label || x.id
    SOURCE_SHORT[x.id] = x.short || x.label || x.id
    SOURCE_CAPS[x.id] = { ...NO_CAPS, ...x.caps }
    SOURCE_LOOK[x.id] = { icon: x.icon ?? { type: 'icon', name: 'cloud' }, color: x.color ?? null }
  }
  return true
}
export const capsOf = source => SOURCE_CAPS[source] ?? NO_CAPS

export const keyOf = e =>
  e.source === 'vps' ? `vps:${e.path ?? e.ref}` : e.source === 'gdrive' ? `gdrive:${e.account}:${e.id}`
    : e.source === 'kdrive' ? `kdrive:${e.id}` : `${e.source}:${e.ref}`

// Référence d'un élément pour l'API (les éléments joints n'en gardent pas toujours une).
export const refOf = e => e.ref ?? (e.source === 'vps' ? e.path : e.source === 'gdrive' ? `${e.account}:${e.id}` : String(e.id))

export function size(n) {
  if (n == null || !Number.isFinite(Number(n))) return ''
  n = Number(n)
  const fr = LANG === 'fr'
  const units = fr ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  const num = i ? n.toFixed(n < 10 ? 1 : 0) : String(n)
  return `${fr ? num.replace('.', ',') : num} ${units[i]}`
}

// « à l'instant », « il y a 12 min », « il y a 3 h », « hier », « il y a 4 j », puis la date (en anglais : « 3 h ago »…).
export function ago(ms, now = Date.now()) {
  if (!ms) return ''
  const s = Math.max(0, (now - ms) / 1000)
  if (s < 60) return t('à l\'instant')
  if (s < 3600) return t('il y a {n} min', { n: Math.floor(s / 60) })
  if (s < 86400) return t('il y a {n} h', { n: Math.floor(s / 3600) })
  if (s < 2 * 86400) return t('hier')
  if (s < 30 * 86400) return t('il y a {n} j', { n: Math.floor(s / 86400) })
  return new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })
}

export const fullDate = ms => (ms ? new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) : '')

const EXT = s => (/\.([^.]+)$/.exec(String(s)) || [])[1]?.toLowerCase() || ''
const EXT_TYPE = {
  pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', heic: 'image', svg: 'image', bmp: 'image', tif: 'image', tiff: 'image', psd: 'image',
  mp4: 'video', mov: 'video', m4v: 'video', webm: 'video', mkv: 'video', avi: 'video', mxf: 'video', braw: 'video', r3d: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', ogg: 'audio', aif: 'audio', aiff: 'audio',
  doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', xls: 'sheet', xlsx: 'sheet', ods: 'sheet', csv: 'sheet', tsv: 'sheet',
  ppt: 'slides', pptx: 'slides', odp: 'slides', key: 'slides', zip: 'archive', rar: 'archive', '7z': 'archive', gz: 'archive',
  txt: 'text', md: 'text', markdown: 'text', srt: 'text', vtt: 'text', log: 'text',
  json: 'code', js: 'code', mjs: 'code', ts: 'code', py: 'code', sh: 'code', html: 'code', css: 'code', yml: 'code', yaml: 'code', xml: 'code',
  prproj: 'project', aep: 'project', drp: 'project',
}
export const typeOf = e => (e.kind === 'dir' ? 'folder' : e.type || EXT_TYPE[EXT(e.name)] || 'other')

const TYPE_LABEL = {
  folder: 'Dossier', pdf: 'PDF', image: 'Image', video: 'Vidéo', audio: 'Audio', doc: 'Document', sheet: 'Tableur',
  slides: 'Présentation', archive: 'Archive', text: 'Texte', code: 'Code', project: 'Projet de montage', other: 'Fichier',
}
const EXT_LABEL = {
  md: 'Markdown', markdown: 'Markdown', txt: 'Texte', csv: 'CSV', tsv: 'CSV', srt: 'Sous-titres', vtt: 'Sous-titres',
  doc: 'Word', docx: 'Word', xls: 'Excel', xlsx: 'Excel', ppt: 'PowerPoint', pptx: 'PowerPoint',
  prproj: 'Projet Premiere', aep: 'Projet After Effects', drp: 'Projet DaVinci', psd: 'Photoshop',
}
export function typeLabel(e) {
  const ty = typeOf(e)
  if (e.mime?.startsWith('application/vnd.google-apps.')) return { doc: 'Google Docs', sheet: 'Google Sheets', slides: 'Google Slides', folder: t('Dossier') }[ty] || t('Fichier Google')
  if (ty === 'folder') return t('Dossier')
  const ext = EXT(e.name)
  if (EXT_LABEL[ext]) return t(EXT_LABEL[ext])
  return ext && ty !== 'pdf' ? t('{type} {ext}', { type: t(TYPE_LABEL[ty]), ext: ext.toUpperCase() }) : t(TYPE_LABEL[ty])
}

// Comment montrer le fichier dans l'aperçu.
const BIN_MAX = { pdf: 40, image: 25, video: 60, audio: 30 } // Mo : au-delà, miniature et lien
export function previewKind(e) {
  if (e.kind === 'dir' || e.virtual) return 'none'
  const t = typeOf(e)
  const ext = EXT(e.name)
  const googleNative = e.mime?.startsWith('application/vnd.google-apps.')
  const caps = capsOf(e.source)
  if (!caps.bytes) { // contenu non lisible (Google Drive) : texte exporté, ou grande miniature
    if (e.source === 'gdrive' && (googleNative || /^text\//.test(e.mime || ''))) return 'text'
    return caps.thumbnail && ['image', 'video', 'pdf'].includes(t) ? 'thumb' : 'none'
  }
  if (BIN_MAX[t] && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'pdf', 'mp4', 'webm', 'm4v', 'mov', 'mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) {
    return (e.size ?? 0) <= BIN_MAX[t] * 1048576 ? t : 'thumb'
  }
  if (['text', 'code', 'doc', 'sheet', 'slides'].includes(t) && !['doc', 'rtf', 'odt', 'xls', 'ods', 'ppt', 'odp', 'key'].includes(ext)) return 'text'
  if (['image', 'video', 'pdf'].includes(t)) return 'thumb'
  return 'none'
}

export const MIME = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
}
// « 1 min 45 », « 12 s », « 1 h 03 »
export function duration(ms) {
  const s = Math.round(Number(ms) / 1000)
  if (!Number.isFinite(s) || s <= 0) return ''
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}`
}

export const mimeOf = e => e.mime && !e.mime.startsWith('application/vnd.google-apps') ? e.mime : MIME[EXT(e.name)] || 'application/octet-stream'

// ---------- Tri et filtres ----------
// Libellés lus à l'affichage, dans la langue de l'interface.
export const SORTS = {
  name: { get label() { return t('Nom (A → Z)') } },
  'name-desc': { get label() { return t('Nom (Z → A)') } },
  recent: { get label() { return t('Plus récents') } },
  old: { get label() { return t('Plus anciens') } },
  big: { get label() { return t('Plus lourds') } },
  small: { get label() { return t('Plus légers') } },
  relevance: { get label() { return t('Pertinence') }, searchOnly: true },
}
const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })
export function sortEntries(entries, sort = 'name', { dirsFirst = true } = {}) {
  const list = [...entries]
  const byName = (a, b) => collator.compare(a.name, b.name)
  const cmp = {
    name: byName,
    'name-desc': (a, b) => byName(b, a),
    recent: (a, b) => (b.modified ?? 0) - (a.modified ?? 0) || byName(a, b),
    old: (a, b) => (a.modified ?? Infinity) - (b.modified ?? Infinity) || byName(a, b),
    big: (a, b) => (b.size ?? -1) - (a.size ?? -1) || byName(a, b),
    small: (a, b) => (a.size ?? Infinity) - (b.size ?? Infinity) || byName(a, b),
    relevance: (a, b) => (a.match === 'content' ? 1 : 0) - (b.match === 'content' ? 1 : 0),
  }[sort] || byName
  const dir = e => (e.kind === 'dir' || e.virtual ? 0 : 1)
  return list.sort((a, b) => (dirsFirst && !['big', 'small'].includes(sort) ? dir(a) - dir(b) : 0) || cmp(a, b))
}
export function filterEntries(entries, filter = 'all') {
  if (filter === 'dirs') return entries.filter(e => e.kind === 'dir' || e.virtual)
  if (filter === 'files') return entries.filter(e => e.kind !== 'dir' && !e.virtual)
  return entries
}

export function shortLocation(e) {
  if (e.source === 'gdrive') return e.accountEmail ?? ''
  const parts = String(e.location ?? '').split(/[/›]/).map(s => s.trim()).filter(Boolean)
  return parts.slice(-2).join(' › ')
}

// ---------- Texte des aperçus ----------
export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// Markdown simple et sûr : titres, listes, gras, italique, code, paragraphes. Le texte est échappé d'abord.
export function markdownToHtml(md) {
  const inline = s => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
  const out = []
  let list = null
  const close = () => { if (list) { out.push(`</${list}>`); list = null } }
  for (const raw of String(md ?? '').split('\n')) {
    const line = raw.trimEnd()
    let m
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) { close(); out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`) }
    else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul' } out.push(`<li>${inline(m[1])}</li>`) }
    else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol' } out.push(`<li>${inline(m[1])}</li>`) }
    else if (!line.trim()) close()
    else { close(); out.push(`<p>${inline(line)}</p>`) }
  }
  close()
  return out.join('')
}

export function csvRows(text, max = 200) {
  const lines = String(text ?? '').split(/\r?\n/).filter(l => l.length).slice(0, max)
  const sep = (lines[0]?.match(/;/g)?.length ?? 0) > (lines[0]?.match(/,/g)?.length ?? 0) ? ';' : lines[0]?.includes('\t') ? '\t' : ','
  return lines.map(l => l.split(sep))
}
