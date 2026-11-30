// Petits outils partagés : type de fichier, tri, tailles, dates, noms sûrs.

const EXT_TYPE = {
  pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', heic: 'image', tif: 'image', tiff: 'image', psd: 'image', ai: 'image', svg: 'image', bmp: 'image', dng: 'image', cr2: 'image', arw: 'image',
  mp4: 'video', mov: 'video', mxf: 'video', avi: 'video', mkv: 'video', m4v: 'video', webm: 'video', braw: 'video', r3d: 'video', mts: 'video',
  wav: 'audio', mp3: 'audio', aac: 'audio', m4a: 'audio', flac: 'audio', aif: 'audio', aiff: 'audio', ogg: 'audio',
  doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', pages: 'doc',
  xls: 'sheet', xlsx: 'sheet', ods: 'sheet', csv: 'sheet', tsv: 'sheet', numbers: 'sheet',
  ppt: 'slides', pptx: 'slides', odp: 'slides', key: 'slides',
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive',
  txt: 'text', md: 'text', markdown: 'text', srt: 'text', vtt: 'text', log: 'text',
  json: 'code', js: 'code', mjs: 'code', ts: 'code', tsx: 'code', py: 'code', sh: 'code', html: 'code', css: 'code', yml: 'code', yaml: 'code', xml: 'code', sql: 'code', toml: 'code',
  prproj: 'project', aep: 'project', drp: 'project', fcpxml: 'project', blend: 'project',
}
const GOOGLE_TYPE = {
  'application/vnd.google-apps.folder': 'folder',
  'application/vnd.google-apps.document': 'doc',
  'application/vnd.google-apps.spreadsheet': 'sheet',
  'application/vnd.google-apps.presentation': 'slides',
  'application/vnd.google-apps.form': 'doc',
}

export const extOf = name => (/\.([^.]+)$/.exec(String(name)) || [])[1]?.toLowerCase() || ''

// Catégorie d'un fichier, pour l'icône et le libellé : folder, pdf, image, video, audio, doc, sheet, slides, archive, text, code, project, other.
export function fileType(name, { kind, mime } = {}) {
  if (kind === 'dir') return 'folder'
  if (mime && GOOGLE_TYPE[mime]) return GOOGLE_TYPE[mime]
  const t = EXT_TYPE[extOf(name)]
  if (t) return t
  if (mime?.startsWith('image/')) return 'image'
  if (mime?.startsWith('video/')) return 'video'
  if (mime?.startsWith('audio/')) return 'audio'
  if (mime?.startsWith('text/')) return 'text'
  return 'other'
}

export const TYPE_LABEL = {
  folder: 'Dossier', pdf: 'PDF', image: 'Image', video: 'Vidéo', audio: 'Audio', doc: 'Document', sheet: 'Tableur',
  slides: 'Présentation', archive: 'Archive', text: 'Texte', code: 'Code', project: 'Projet de montage', other: 'Fichier',
}

const EXT_LABEL = {
  md: 'Markdown', markdown: 'Markdown', txt: 'Texte', csv: 'CSV', tsv: 'CSV', srt: 'Sous-titres', vtt: 'Sous-titres',
  doc: 'Word', docx: 'Word', odt: 'Document', xls: 'Excel', xlsx: 'Excel', ods: 'Tableur', ppt: 'PowerPoint', pptx: 'PowerPoint',
  prproj: 'Projet Premiere', aep: 'Projet After Effects', drp: 'Projet DaVinci', psd: 'Photoshop', ai: 'Illustrator',
}

export function typeLabel(entry) {
  if (entry.mime?.startsWith('application/vnd.google-apps.')) {
    return { folder: 'Dossier', doc: 'Google Docs', sheet: 'Google Sheets', slides: 'Google Slides' }[entry.type] || 'Fichier Google'
  }
  const ext = extOf(entry.name)
  if (entry.type === 'folder') return 'Dossier'
  if (EXT_LABEL[ext]) return EXT_LABEL[ext]
  const base = TYPE_LABEL[entry.type] || 'Fichier'
  return !ext || entry.type === 'pdf' ? base : `${base} ${ext.toUpperCase()}`
}

export const byDirThenName = (a, b) =>
  (a.kind === 'dir' ? 0 : 1) - (b.kind === 'dir' ? 0 : 1) || a.name.localeCompare(b.name, 'fr', { numeric: true })

export function formatSize(n) {
  if (n == null || !Number.isFinite(Number(n))) return ''
  n = Number(n)
  const units = ['o', 'Ko', 'Mo', 'Go', 'To']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${i ? n.toFixed(n < 10 ? 1 : 0).replace('.', ',') : n} ${units[i]}`
}

export function formatDate(ms) {
  if (!ms) return ''
  return new Date(ms).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' })
}

// Nom utilisable sur le disque : sans séparateur ni caractère de contrôle, jamais « . » ou « .. ».
export function safeName(name, fallback = 'fichier') {
  const s = String(name ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\]/gu, ' ').replace(/^\.+/, '').trim().slice(0, 180)
  return s || fallback
}

// Texte venu d'un service (nom de fichier, chemin) : sans caractère de contrôle, longueur bornée.
// Retire aussi les séparateurs de ligne Unicode et les caractères de mise en forme (bidi…),
// qui pourraient déguiser un nom de fichier en consigne dans le texte remis à l'agent.
export const clean = (s, max = 1024) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, max)
