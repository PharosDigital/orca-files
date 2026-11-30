// Connecteurs : les façons de joindre un drive. Un drive (voir drives.mjs) est une instance d'un connecteur,
// avec son nom, son icône et ses réglages ; chaque connecteur fabrique le fournisseur de ce drive
// (contrat décrit dans providers.mjs).
//
//   kdrive-api       kDrive par l'API d'Infomaniak (token dans ~/.config/mod-file-browser/kdrive-token)
//   google-executor  comptes Google reliés dans Executor
//   server-folder    dossiers du serveur (le VPS) ; plusieurs drives possibles, chacun avec ses racines
//   rclone           tout service que rclone sait joindre (Koofr, OneDrive, Dropbox, Nextcloud, SFTP, S3…)
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { CONFIG_DIR, FbError, STATE_DIR, CACHE_DIR } from './config.mjs'
import { listVps, searchVps, recentVps, infoVps, vpsRoots, resolveVps } from './vps.mjs'
import { listKdrive, searchKdrive, recentKdrive, infoKdrive, kdriveDownload, kdriveId, kdriveThumb, getShareLink, createShareLink } from './kdrive.mjs'
import { listGdrive, searchGdrive, recentGdrive, infoGdrive, gdriveThumb, ACC_RE, GD_ID_RE } from './gdrive.mjs'
import { rcloneProvider } from './rclone.mjs'

// Applique fn(cfg) à chaque méthode d'un fournisseur (réglages propres au drive).
function withCfg(fn, p) {
  const out = { ...p }
  for (const [k, v] of Object.entries(p)) if (typeof v === 'function' && !['checkRef', 'downloadUrl'].includes(k)) out[k] = (cfg, ...a) => v(fn(cfg), ...a)
  return out
}

// Garde les octets [start, end) d'un flux qui part du début (serveur qui ignore l'en-tête Range).
function slice(stream, start, end) {
  let pos = 0
  return stream.pipe(new Transform({ transform(chunk, _e, done) {
    const from = Math.max(0, start - pos), to = end == null ? chunk.length : Math.min(chunk.length, end - pos)
    pos += chunk.length
    done(null, to > from ? chunk.subarray(from, to) : undefined)
  } }))
}

// Réglages propres au drive (assistant) par-dessus ceux de config.json.
const kdriveCfg = (drive, cfg) => (drive.settings?.driveId
  ? { ...cfg, driveId: drive.settings.driveId, kdriveRoot: Number(drive.settings.rootId || 1), kdriveRootName: drive.settings.rootName || drive.name }
  : cfg)
const kdriveApi = drive => withCfg(c => kdriveCfg(drive, c), {
  caps: { bytes: true, search: 'content', recent: true, thumbnail: true, share: true, editor: false },
  list: (cfg, where, _page, opts) => listKdrive(cfg, where, opts),
  info: (cfg, ref) => infoKdrive(cfg, ref),
  search: (cfg, where, q, limit) => searchKdrive(cfg, where, q, limit),
  searchEverywhere: (cfg, q, limit) => searchKdrive(cfg, '', q, Math.max(limit, 300)),
  recent: (cfg, limit) => recentKdrive(cfg, limit),
  async open(cfg, entry, { start = 0, end } = {}) {
    if (end != null && end <= start) return { stream: Readable.from([]), length: 0 }
    const ranged = start > 0 || end != null
    const res = await kdriveDownload(cfg, entry.id ?? entry.ref, ranged ? { range: `bytes=${start}-${end == null ? '' : end - 1}` } : {})
    const body = Readable.fromWeb(res.body)
    if (ranged && res.status !== 206) return { stream: slice(body, start, end), length: undefined }
    const announced = res.headers.get('content-length') // la taille réelle, pas celle du listing
    return { stream: body, length: announced && Number.isFinite(Number(announced)) ? Number(announced) : undefined }
  },
  async thumbnail(cfg, ref) {
    const t = await kdriveThumb(cfg, kdriveId(cfg, ref))
    return t ? { mime: t.mime, data: t.buf.toString('base64') } : { data: null }
  },
  async share(cfg, ref, { create = false, days = 30 } = {}) {
    const existing = await getShareLink(cfg, ref)
    if (existing || !create) return existing
    return createShareLink(cfg, ref, { days })
  },
  available: cfg => Boolean(cfg.driveId) && existsSync(path.join(CONFIG_DIR, 'kdrive-token')),
  checkRef: ref => { if (!/^\d+$/.test(String(ref))) throw new FbError('bad_id', 'Identifiant kDrive attendu') },
  item: { key: it => `kdrive:${it.id}`, ref: it => String(it.id) },
})

const googleExecutor = () => ({
  // Executor ne rend pas le contenu des fichiers : Docs, Sheets et Slides en texte, le reste par lien et miniature.
  caps: { bytes: false, search: 'content', recent: true, thumbnail: true, share: false, editor: false },
  list: (cfg, where, page, opts) => listGdrive(cfg, where, page, opts),
  info(cfg, ref) { const [account, id] = String(ref ?? '').split(':'); return infoGdrive(cfg, account, id) },
  search: (cfg, where, q, limit) => searchGdrive(cfg, where, q, limit),
  searchEverywhere: (cfg, q, limit) => searchGdrive(cfg, 'accounts', q, limit),
  recent: (cfg, limit) => recentGdrive(cfg, limit),
  async thumbnail(cfg, ref) {
    const [account, id] = String(ref ?? '').split(':')
    const t = await gdriveThumb(cfg, account, id)
    return { mime: t.mime ?? null, data: t.buf ? t.buf.toString('base64') : null, duration: t.duration ?? null }
  },
  downloadUrl: e => e.downloadLink || e.link || null,
  checkRef: ref => {
    const [a, id] = String(ref ?? '').split(':')
    if (!ACC_RE.test(a) || !GD_ID_RE.test(id ?? '')) throw new FbError('bad_id', 'Compte et identifiant Google Drive attendus')
  },
  item: { key: it => `gdrive:${it.account}:${it.id}`, ref: it => `${it.account}:${it.id}` },
})

// Un dossier du serveur. Le drive « vps » d'origine garde les racines de config.json (vpsRoots) ;
// les autres ont les leurs. Leurs entrées portent l'id du drive comme source.
function serverFolder(drive) {
  const legacy = drive.id === 'vps'
  const c = cfg => (legacy && !drive.settings?.roots ? cfg : { ...cfg, vpsRoots: drive.settings.roots, vpsDefault: drive.settings.roots[0] })
  const tag = x => {
    if (legacy || !x || typeof x !== 'object') return x
    if (Array.isArray(x)) return x.map(tag)
    const out = { ...x }
    if (out.source === 'vps') out.source = drive.id
    if (Array.isArray(out.entries)) out.entries = out.entries.map(tag)
    return out
  }
  return {
    caps: { bytes: true, search: 'content', recent: true, thumbnail: false, share: false, editor: true },
    list: async (cfg, where) => tag(await listVps(c(cfg), where)),
    info: async (cfg, ref) => tag(await infoVps(c(cfg), ref)),
    search: async (cfg, where, q, limit) => tag(await searchVps(c(cfg), where, q, limit)),
    async searchEverywhere(cfg, q, limit) {
      const rs = await Promise.all((await vpsRoots(c(cfg))).map(r => searchVps(c(cfg), r.where, q, limit)))
      return { where: '', entries: tag(rs.flatMap(r => r.entries).slice(0, limit)), truncated: rs.some(r => r.truncated) }
    },
    recent: async (cfg, limit) => tag(await recentVps(c(cfg), limit)),
    async open(cfg, entry, { start = 0, end } = {}) {
      const { real } = await resolveVps(c(cfg), entry.path ?? entry.ref)
      const st = await fs.stat(real)
      if (!st.isFile()) throw new FbError('not_a_file', 'Seuls les fichiers se lisent')
      if (end != null && end <= start) return { stream: Readable.from([]), length: 0 }
      return { stream: createReadStream(real, { start, ...(end != null ? { end: end - 1 } : {}) }), length: Math.min(end ?? st.size, st.size) - start, name: real }
    },
    // Le fichier est déjà sur le serveur : l'agent le lit sur place, sans copie.
    localPath: async (cfg, item) => (await resolveVps(c(cfg), item.path ?? item.ref)).real,
    checkRef: ref => { if (!path.isAbsolute(String(ref ?? ''))) throw new FbError('bad_id', 'Chemin absolu attendu') },
    item: legacy ? { key: it => `vps:${it.path}`, ref: it => it.path } : undefined,
  }
}

// Dossiers qu'un drive « Dossier du serveur » ne peut pas montrer : tout le système (préfixes), tout chemin
// qui passe par un dossier caché (.ssh, .aws, .config, .claude…), le dossier personnel entier et ses parents,
// et les dossiers de ce navigateur.
const SYSTEM_PREFIXES = ['/etc', '/root', '/proc', '/sys', '/dev', '/boot', '/run', '/var', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/snap', '/tmp/.X11-unix']
export function checkFolderRoots(roots) {
  if (!Array.isArray(roots) || !roots.length || roots.length > 20) throw new FbError('bad_request', 'Au moins un dossier attendu')
  return roots.map(r => {
    if (typeof r !== 'string' || !path.isAbsolute(r)) throw new FbError('bad_request', `Chemin absolu attendu : ${r}`)
    let real
    try { real = realpathSync(r) } catch { throw new FbError('not_found', `Dossier introuvable sur le serveur : ${r}`) }
    if (!statSync(real).isDirectory()) throw new FbError('not_a_directory', `Ce n'est pas un dossier : ${r}`)
    const home = os.homedir()
    const under = (p, d) => p === d || p.startsWith(d + path.sep)
    const mine = [CONFIG_DIR, STATE_DIR, CACHE_DIR]
    const bad = real === '/' || SYSTEM_PREFIXES.some(d => under(real, d))
      || real.split(path.sep).some(seg => seg.startsWith('.'))
      || under(home, real) // le dossier personnel lui-même, ou un de ses parents
      || mine.some(d => under(real, d) || under(d, real))
    if (bad) throw new FbError('outside_roots', `Dossier refusé (système, dossier caché, dossier personnel entier ou dossiers de ce navigateur) : ${real}`)
    return real
  })
}

export const CONNECTORS = {
  'kdrive-api': { label: 'kDrive (API Infomaniak)', single: 'kdrive', make: kdriveApi },
  'google-executor': { label: 'Google Drive (via Executor)', single: 'gdrive', make: googleExecutor },
  'server-folder': { label: 'Dossier du serveur', make: serverFolder },
  rclone: { label: 'Service en ligne (rclone)', make: rcloneProvider },
}
