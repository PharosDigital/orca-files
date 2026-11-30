// Source « VPS » : fichiers du serveur, confinés aux dossiers autorisés (liens symboliques résolus).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FbError } from './config.mjs'
import { byDirThenName, fileType } from './util.mjs'

async function realRoots(cfg) {
  const out = []
  for (const r of cfg.vpsRoots) {
    try { out.push(await fs.realpath(r)) } catch { /* racine absente : ignorée */ }
  }
  return out
}

export const inside = (root, p) => p === root || p.startsWith(root + path.sep)

// Résout un chemin et refuse tout ce qui sort des racines autorisées.
export async function resolveVps(cfg, where) {
  const wanted = path.resolve(where || cfg.vpsDefault)
  let real
  try { real = await fs.realpath(wanted) }
  catch { throw new FbError('not_found', `Chemin introuvable sur le VPS : ${wanted}`) }
  const roots = await realRoots(cfg)
  if (!roots.some(r => inside(r, real))) {
    throw new FbError('outside_roots', `Chemin hors des dossiers autorisés (${cfg.vpsRoots.join(', ')}) : ${wanted}`)
  }
  return { real, roots }
}

const rootLabel = r => path.basename(r) || r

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
  const entries = await Promise.all(dirents
    .filter(d => cfg.showHidden || !d.name.startsWith('.'))
    .map(async d => {
      const full = path.join(real, d.name)
      let s = null
      try { s = await fs.stat(full) } catch { /* lien cassé */ }
      return vpsEntry(full, d.name, s, d.isDirectory() ? 'dir' : 'file')
    }))
  entries.sort(byDirThenName)
  const root = roots.filter(r => inside(r, real)).sort((a, b) => b.length - a.length)[0]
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

const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'dist', 'build', '.next'])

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
      if (!cfg.showHidden && d.name.startsWith('.')) continue
      if (++visited > 50000 || entries.length >= limit) { truncated = true; break }
      const full = path.join(dir, d.name)
      if (d.name.toLowerCase().includes(needle)) {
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
      if (d.name.startsWith('.') || SKIP.has(d.name) || ++visited > 20000) continue
      const full = path.join(dir, d.name)
      if (d.isDirectory()) await walk(full, depth + 1)
      else if (d.isFile()) {
        try { const s = await fs.stat(full); found.push({ ...vpsEntry(full, d.name, s), location: dir }) } catch { /* disparu */ }
      }
    }
  }
  for (const r of roots) await walk(r, 1)
  return found.sort((a, b) => b.modified - a.modified).slice(0, limit)
}

export async function infoVps(cfg, ref) {
  const { real } = await resolveVps(cfg, ref)
  const st = await fs.stat(real)
  return { ...vpsEntry(real, path.basename(real), st), location: path.dirname(real) }
}
