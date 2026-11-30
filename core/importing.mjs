// Import depuis l'appareil (panneau web) : fichier écrit sous le dossier d'import, jamais d'écrasement.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FbError } from './config.mjs'
import { resolveVps } from './vps.mjs'

// Réserve le nom en créant le fichier (exclusif) : deux envois du même nom ne s'écrasent jamais.
export async function importTarget(cfg, rawName) {
  let name = path.basename(String(rawName || '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\\/g, '/')).replace(/^\.+/, '')
  if (!name) throw new FbError('bad_name', 'Nom de fichier invalide')
  // 200 octets au plus (les noms accentués comptent double), extension gardée.
  const ext0 = path.extname(name).slice(0, 20)
  let stem0 = Array.from(name.slice(0, name.length - path.extname(name).length))
  while (Buffer.byteLength(stem0.join('') + ext0) > 200) stem0.pop()
  name = stem0.join('') + ext0
  if (!name) throw new FbError('bad_name', 'Nom de fichier invalide')
  const dir = path.join(cfg.importDir, new Date().toISOString().slice(0, 10))
  await fs.mkdir(dir, { recursive: true })
  await resolveVps(cfg, dir) // le dossier d'import doit être sous une racine autorisée
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length)
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${stem}-${i}${ext}`)
    try { await (await fs.open(candidate, 'wx', 0o600)).close(); return candidate } catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  throw new FbError('too_many', 'Trop de fichiers du même nom')
}
