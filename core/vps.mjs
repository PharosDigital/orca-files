// Source « VPS » : fichiers du serveur, confinés aux dossiers autorisés (liens symboliques résolus).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FbError, CONFIG_DIR, STATE_DIR, CACHE_DIR } from './config.mjs'
import { byDirThenName, fileType } from './util.mjs'

export const inside = (root, p) => p === root || p.startsWith(root + path.sep)

// Secrets : jamais lus, listés, cherchés ni indexés, quel que soit le réglage. Tout nom qui commence par un point
// (.ssh, .config, .env, .aws…), plus ces fichiers de clés et de jetons même sans point.
const SECRET_NAMES = new Set(['kdrive-token', 'web-key', 'rclone.conf', 'config.env', 'credentials.json', 'authorized_keys', 'known_hosts'])
const SECRET_RE = [/\.(pem|key|env|p12|pfx|ppk|jks|keystore|kdbx)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i]
export const secretName = name => {
  const n = String(name)
  return n.startsWith('.') || SECRET_NAMES.has(n.toLowerCase()) || SECRET_RE.some(r => r.test(n))
}
// Un chemin absolu est protégé si l'un de ses segments l'est, ou s'il est sous les dossiers de ce navigateur.
const ownDir = abs => [CONFIG_DIR, STATE_DIR, CACHE_DIR].some(d => inside(path.resolve(d), abs))
export const secretPath = p => {
  const abs = path.resolve(String(p))
  return abs.split(path.sep).some(seg => seg && secretName(seg)) || ownDir(abs)
}
// Entrée rencontrée en parcourant un dossier déjà autorisé : il suffit de vérifier son nom (et nos dossiers).
export const secretEntry = (full, name = path.basename(full)) => secretName(name) || ownDir(full)
const refuseSecret = p => {
  if (secretPath(p)) throw new FbError('hidden_path', `Chemin protégé (dossier caché ou fichier secret) : ${p}`)
}

// Racines réelles ; une racine elle-même protégée (sous un dossier caché…) est ignorée.
async function realRoots(cfg) {
  const out = []
  for (const r of cfg.vpsRoots) {
    try { const real = await fs.realpath(r); if (!secretPath(real)) out.push(real) } catch { /* racine absente : ignorée */ }
  }
  return out
}

// Résout un chemin et refuse tout ce qui sort des racines autorisées ou touche un secret : point de passage
// unique de toute lecture VPS (liste, infos, aperçu, lecture, copie, jointure, recherche, chemin local, import).
// Le chemin demandé est vérifié avant d'être résolu (pas d'indice d'existence), le chemin réel après
// (un lien symbolique vers un dossier caché est refusé).
export async function resolveVps(cfg, where) {
  const wanted = path.resolve(where || cfg.vpsDefault)
  refuseSecret(wanted)
  let real
  try { real = await fs.realpath(wanted) }
  catch { throw new FbError('not_found', `Chemin introuvable sur le VPS : ${wanted}`) }
  const roots = await realRoots(cfg)
  if (!roots.some(r => inside(r, real))) {
    throw new FbError('outside_roots', `Chemin hors des dossiers autorisés (${cfg.vpsRoots.join(', ')}) : ${wanted}`)
  }
  refuseSecret(real)
  return { real, roots }
}

// Entrée d'un listing ou d'une recherche à montrer : ni secret, ni lien symbolique vers un secret.
async function shown(d, full) {
  if (secretEntry(full, d.name)) return false
  if (!d.isSymbolicLink()) return true
  try { return !secretPath(await fs.realpath(full)) } catch { return true } // lien cassé : montré, illisible
}

const rootLabel = r => path.basename(r) || r

// Racines qui ne sont pas sous une autre (le dossier personnel couvre ~/projets) : chaque fichier parcouru une fois.
export const outerRoots = roots => roots.filter((r, i) => !roots.some((o, j) => (o !== r || j < i) && inside(o, r)))

export async function vpsRoots(cfg) {
  return (await realRoots(cfg)).map(r => ({ label: rootLabel(r), where: r }))
}

function vpsEntry(full, name, st, kindHint) {
  const kind = st ? (st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other') : kindHint
  return {
    source: 'vps', kind, name, ref: full, path: full,
    size: kind === 'file' ? st?.size : undefined,
    modified: st ? Math.round(st.mtimeMs) : undefined,
    type: fileType(name, { kind }),
  }
}

export async function listVps(cfg, where) {
  const { real, roots } = await resolveVps(cfg, where)
  const st = await fs.stat(real)
  if (!st.isDirectory()) throw new FbError('not_a_directory', `Ce n'est pas un dossier : ${real}`)
  const dirents = await fs.readdir(real, { withFileTypes: true })
  const entries = (await Promise.all(dirents
    .map(async d => {
      const full = path.join(real, d.name)
      if (!(await shown(d, full))) return null
      let s = null
      try { s = await fs.stat(full) } catch { /* lien cassé */ }
      return vpsEntry(full, d.name, s, d.isDirectory() ? 'dir' : 'file')
    }))).filter(Boolean)
  entries.sort(byDirThenName)
  // Racines imbriquées (le dossier personnel et ~/projets) : le fil d'Ariane part de la plus large.
  const root = roots.filter(r => inside(r, real)).sort((a, b) => a.length - b.length)[0]
  const crumbs = [{ label: rootLabel(root), where: root }]
  for (const seg of path.relative(root, real).split(path.sep).filter(Boolean)) {
    crumbs.push({ label: seg, where: path.join(crumbs[crumbs.length - 1].where, seg) })
  }
  const parent = path.dirname(real)
  return {
    source: 'vps', where: real, name: path.basename(real) || real, path: real, crumbs,
    parent: roots.some(r => inside(r, parent)) ? parent : null,
    roots: roots.map(r => ({ label: rootLabel(r), where: r })), entries, truncated: false,
  }
}

// Dossiers lourds sans intérêt pour la recherche (les dossiers cachés sont déjà exclus).
export const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', 'target', 'bower_components', 'site-packages'])

export async function searchVps(cfg, where, query, limit = 200) {
  const { real } = await resolveVps(cfg, where)
  const needle = String(query || '').toLowerCase()
  if (!needle) throw new FbError('bad_query', 'Recherche vide')
  const entries = []
  let visited = 0, truncated = false
  const queue = [real]
  while (queue.length && !truncated) {
    const dir = queue.shift()
    let dirents
    try { dirents = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const d of dirents) {
      if (secretEntry(path.join(dir, d.name), d.name)) continue
      if (++visited > 50000 || entries.length >= limit) { truncated = true; break }
      const full = path.join(dir, d.name)
      if (d.name.toLowerCase().includes(needle) && await shown(d, full)) {
        let s = null
        try { s = await fs.stat(full) } catch { /* lien cassé */ }
        entries.push({ ...vpsEntry(full, d.name, s, d.isDirectory() ? 'dir' : 'file'), location: dir, match: 'name' })
      }
      if (d.isDirectory() && !SKIP.has(d.name)) queue.push(full) // les liens symboliques ne sont pas suivis
    }
  }
  entries.sort(byDirThenName)
  return { source: 'vps', where: real, query, entries, truncated }
}

// Fichiers modifiés récemment sous les racines (parcours borné), du plus récent au plus ancien.
export async function recentVps(cfg, limit = 8, maxDepth = 4) {
  const roots = await realRoots(cfg)
  const found = []
  let visited = 0
  const walk = async (dir, depth) => {
    if (depth > maxDepth || visited > 20000) return
    let dirents
    try { dirents = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const d of dirents) {
      if (SKIP.has(d.name) || secretEntry(path.join(dir, d.name), d.name) || ++visited > 20000) continue
      const full = path.join(dir, d.name)
      if (d.isDirectory()) await walk(full, depth + 1)
      else if (d.isFile()) {
        try { const s = await fs.stat(full); found.push({ ...vpsEntry(full, d.name, s), location: dir }) } catch { /* disparu */ }
      }
    }
  }
  for (const r of outerRoots(roots)) await walk(r, 1)
  return found.sort((a, b) => b.modified - a.modified).slice(0, limit)
}

export async function infoVps(cfg, ref) {
  const { real } = await resolveVps(cfg, ref)
  const st = await fs.stat(real)
  return { ...vpsEntry(real, path.basename(real), st), location: path.dirname(real) }
}
