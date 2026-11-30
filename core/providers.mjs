// Registre des fournisseurs de fichiers (« sources ») et leur contrat commun.
//
// Le panneau, les agents (MCP, hooks) et la CLI ne connaissent que ce contrat. Chaque drive de l'utilisateur
// (drives.mjs) devient un fournisseur fabriqué par son connecteur (sources.mjs ; rclone.mjs pour un exemple complet).
//
// Un fournisseur est un objet :
//
//   id      'onedrive' : identifiant court, en minuscules (sert dans les clés et les URL)
//   label   'OneDrive' : nom affiché (onglet, messages)
//   short   'OneDrive' : nom court dans les listes mêlant plusieurs sources (facultatif)
//   caps    ce qu'il sait faire ; le panneau n'affiche que les actions possibles :
//     bytes      lit le contenu (aperçu complet, téléchargement par le serveur, copie pour l'agent)
//     search     'content' (noms et contenu), 'name' (noms seulement) ou false
//     recent     fichiers récents (accueil)
//     thumbnail  miniatures
//     share      lien de partage public (toujours après confirmation de l'utilisateur)
//     editor     fichiers ouvrables dans l'éditeur d'Orca (fichiers locaux au serveur)
//
//   available(cfg)                       → bool : configuré et utilisable (sinon absent du panneau)
//   list(cfg, where, page, { fresh })    → { source, where, name, path, crumbs, parent, entries }
//   info(cfg, ref)                       → entrée (voir plus bas)
//   search(cfg, where, query, limit)     → { entries, truncated }             si caps.search
//   searchEverywhere(cfg, query, limit)  → { entries, truncated }             si caps.search
//   recent(cfg, limit)                   → entrées                            si caps.recent
//   open(cfg, entry, { start, end })     → { stream, length? } (Readable)     si caps.bytes
//   thumbnail(cfg, ref)                  → { mime, data (base64), duration }  si caps.thumbnail
//   downloadUrl(entry)                   → URL de téléchargement hors serveur (facultatif)
//   share(cfg, ref, { create, days })    → { url, validUntil }                si caps.share
//   checkRef(ref)                        → lève une FbError si la référence est invalide
//   localPath(cfg, item)                 → chemin sur le serveur, si le fichier y est déjà (lu sur place)
//   test(cfg)                            → essai de connexion (ajout d'un drive)
//
// Une entrée : { source, kind: 'file'|'dir', name, ref, size?, modified? (ms), mime?, type?, location?,
// link? (ouvrir dans le site du drive), virtual? (racine non joignable : compte, drive) }.
// La référence `ref` désigne l'élément pour ce fournisseur ; la clé d'un élément est « source:ref ».
//
// Les trois sources historiques (vps, kdrive, gdrive) gardent dans la sélection leurs champs d'origine
// (path, id, account) pour relire les sélections déjà enregistrées ; elles le déclarent avec `item`.
import { FbError } from './config.mjs'

const registry = new Map()
export const SOURCES = [] // ids, dans l'ordre d'enregistrement (tableau vivant)
export const SOURCE_NAME = {} // id → label (objet vivant)

// Les drives sont relus quand leur fichier change (drives.mjs installe cette fonction).
let refresher = null
export const setRefresher = fn => { refresher = fn }
const fresh = () => { try { refresher?.() } catch { /* garde le registre actuel */ } }
export function resetProviders() {
  registry.clear()
  SOURCES.splice(0)
  for (const k of Object.keys(SOURCE_NAME)) delete SOURCE_NAME[k]
}

const CAPS = ['bytes', 'search', 'recent', 'thumbnail', 'share', 'editor']

export function registerProvider(p) {
  if (!p || !/^[a-z][a-z0-9-]{1,30}$/.test(String(p.id))) throw new Error(`Fournisseur invalide : ${p?.id}`)
  if (registry.has(p.id)) throw new Error(`Fournisseur déjà enregistré : ${p.id}`)
  for (const fn of ['list', 'info']) if (typeof p[fn] !== 'function') throw new Error(`${p.id} : ${fn}() manquant`)
  const caps = Object.fromEntries(CAPS.map(c => [c, p.caps?.[c] ?? false]))
  if (caps.bytes && typeof p.open !== 'function') throw new Error(`${p.id} : caps.bytes demande open()`)
  if (caps.search && typeof p.search !== 'function') throw new Error(`${p.id} : caps.search demande search()`)
  registry.set(p.id, { ...p, caps })
  SOURCES.push(p.id)
  SOURCE_NAME[p.id] = p.label || p.id
}

export function checkSource(s) {
  fresh()
  if (!registry.has(s)) throw new FbError('bad_source', `Source inconnue : ${s} (attendu : ${SOURCES.join(', ')})`)
}

export function provider(id) {
  checkSource(id)
  return registry.get(id)
}

export const allProviders = () => { fresh(); return [...registry.values()] }

// Utilisable : pas masqué, et configuré (un drive masqué reste lisible pour les fichiers déjà joints).
export async function isAvailable(cfg, p) {
  if (p.hidden) return false
  try { return p.available ? Boolean(await p.available(cfg)) : true } catch { return false }
}

// Sources utilisables, pour le panneau : id, noms et capacités.
export async function sourcesInfo(cfg) {
  const out = []
  for (const p of allProviders()) {
    if (!(await isAvailable(cfg, p))) continue
    out.push({ id: p.id, label: p.label, short: p.short || p.label, caps: p.caps, icon: p.icon ?? null, color: p.color ?? null, connector: p.connector ?? null })
  }
  return out
}

// Clé et référence d'un élément de sélection.
export const keyOf = it => { fresh(); return registry.get(it.source)?.item?.key?.(it) ?? `${it.source}:${it.ref}` }
export const refOf = it => { fresh(); return registry.get(it.source)?.item?.ref?.(it) ?? String(it.ref) }
