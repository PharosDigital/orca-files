#!/usr/bin/env node
// CLI des index de recherche des drives (lancée par bin/kdrive-index et bin/drive-index) : recherche rapide par nom
// et chemin, plus récent d'abord ; réglages et mises à jour drive par drive. Voir indexes.mjs et index-engine.mjs.
import path from 'node:path'
import { FbError, loadConfig } from './config.mjs'
import { readDrives } from './drives.mjs'
import { EVERY, indexStatus, refreshDrive, refreshDue, searchIndexes, setIndex } from './indexes.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const ME = process.env.FB_INDEX_BIN || path.join(HERE, '..', 'bin', 'drive-index')
// bin/kdrive-index : le kDrive seulement (comme en 1.5) ; bin/drive-index : tous les drives indexés à la fois.
const KDRIVE_ONLY = path.basename(ME) === 'kdrive-index'

const USAGE = KDRIVE_ONLY
  ? `Usage : ${ME} search "<requête>" [--latest] [--limit N] [--ext pdf] [--json]   (cherche par nom et chemin dans l'index local du kDrive, plus récent d'abord ; tous les drives : drive-index)`
  : `Usage : ${ME} search "<requête>" [--latest] [--limit N] [--ext pdf] [--json] [--drive <id>]   (cherche par nom et chemin dans les index de tous les drives à la fois, plus récent d'abord)`
const HELP = `${USAGE}

Recherche
  search "<requête>"   Noms d'abord, puis chemins ; sans accents ni casse ; plus récent d'abord.
                       Synonymes : kbis = k-bis = extrait kbis = extrait d'immatriculation ; facture = invoice ; devis = quotation.
      --drive <id>     Un seul drive (répétable : --drive kdrive --drive gdrive). Par défaut : ${KDRIVE_ONLY ? 'le kDrive' : 'tous les drives indexés'}.
      --latest         Le fichier le plus récent qui correspond le mieux (un seul résultat).
      --limit N        Nombre de résultats (20 par défaut).
      --ext pdf[,docx] Seulement ces extensions.
      --files | --dirs Seulement les fichiers, ou seulement les dossiers.
      --in <dossier>   Seulement sous ce dossier (avec un seul drive ; kDrive : identifiant, autres : référence ou chemin).
      --json           Sortie JSON (objet unique avec --latest, null si rien).

Index, drive par drive
  status [--json]                 Drives, réglages, date de mise à jour, nombre d'éléments, place occupée.
  refresh [--drive <id>] [--full] Met à jour un drive (ou tous les drives indexés) ; --full : tout relire.
  refresh --due                   Seulement ceux dont la fréquence est atteinte (le minuteur, toutes les heures).
  enable <id> [--every F]         Active l'index d'un drive. F : hourly, 6h, daily (défaut), weekly.
  set <id> --every F              Change la fréquence.
  disable <id>                    Désactive l'index et l'efface (place rendue ; recherche en direct).

Codes de sortie : 0 succès (même sans résultat), 2 index absent, désactivé ou erreur d'utilisation, 75 mise à jour déjà en cours, 1 autre erreur.`

const args = process.argv.slice(2)
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true }
const opt = name => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); if (v == null || v.startsWith('--')) usage(`${name} attend une valeur`); return v }
function usage(msg) { if (msg) process.stderr.write(`${msg}\n`); process.stderr.write(`${USAGE}\n`); process.exit(2) }

const human = n => (n == null ? '' : n < 1024 ? `${n} o` : n < 1048576 ? `${(n / 1024).toFixed(0)} Ko` : n < 1073741824 ? `${(n / 1048576).toFixed(1).replace('.', ',')} Mo` : `${(n / 1073741824).toFixed(1).replace('.', ',')} Go`)
const age = ms => (ms < 3600e3 ? `${Math.round(ms / 60e3)} min` : ms < 86400e3 ? `${(ms / 3600e3).toFixed(1)} h` : `${(ms / 86400e3).toFixed(1)} j`)
const stamp = ms => new Date(ms).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })
const EVERY_FR = { hourly: 'toutes les heures', '6h': 'toutes les 6 h', daily: 'une fois par jour', weekly: 'une fois par semaine' }
const out = s => process.stdout.write(`${s}\n`)
process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exit(0); throw e }) // sortie coupée (| head) : arrêt sans bruit
const log = m => process.stderr.write(`${m}\n`)

// kdrive-index : le kDrive (API) indexé ; drive-index : tous les drives indexés (searchIndexes).
function kdriveDrive(cfg) {
  return readDrives().find(d => d.connector === 'kdrive-api' && indexStatus(cfg, d).enabled)?.id
}

function summary(r) {
  const extra = r.mode === 'incremental' ? ` ; ${r.touched} touchés : +${r.added} ajoutés, ${r.updated} mis à jour, -${r.removed} retirés` : (r.reason ? ` (${r.reason})` : '')
  return `${r.files} fichiers, ${r.dirs} dossiers en ${(r.durationMs / 1000).toFixed(1)} s${r.calls != null ? `, ${r.calls} requêtes` : ''} (${r.mode === 'full' ? 'exploration complète' : 'mise à jour'})${extra}`
}

async function main() {
  if (!args.length || flag('--help') || flag('-h')) { out(HELP); return }
  const cmd = args.shift()
  const cfg = loadConfig()

  if (cmd === 'search') {
    const json = flag('--json'), latest = flag('--latest'), files = flag('--files'), dirs = flag('--dirs')
    const limit = Number(opt('--limit') ?? 20), ext = opt('--ext'), under = opt('--in')
    const picked = []
    for (let d = opt('--drive'); d; d = opt('--drive')) picked.push(d)
    if (KDRIVE_ONLY && !picked.length) { const k = kdriveDrive(cfg); if (k) picked.push(k); else { log(`Aucun kDrive indexé. Voir : ${ME} status`); process.exit(2) } }
    if (!Number.isInteger(limit) || limit < 1) usage('--limit attend un nombre entier positif')
    if (under != null && picked.length !== 1) usage('--in demande un seul --drive')
    const query = args.join(' ').trim()
    if (!query) usage('Requête manquante')
    const r = searchIndexes(cfg, query, { drives: picked, limit, ext, latest, kind: files ? 'file' : dirs ? 'dir' : undefined, underWhere: under })
    for (const s of r.skipped) log(`${s.message} ${s.code === 'index_missing' ? `Le créer : ${ME} refresh --drive ${s.drive}` : `Voir : ${ME} status`}`)
    if (!r.searched) { if (!r.skipped.length) log(`Aucun index construit. Le créer : ${ME} refresh`); process.exit(2) }
    const stale = [...new Map(r.results.filter(x => !x.status.usable).map(x => [x.drive.id, x])).values()]
    for (const x of stale) log(`Attention : index de ${x.drive.name} mis à jour il y a ${age(x.status.ageMs)} (${ME} refresh --drive ${x.drive.id})`)
    const rows = r.results.map(({ hit: h, entry: e, drive: d }) => ({
      path: h.path, name: h.name, date: h.modified, size: h.size, id: e.id ?? e.ref, type: h.type, ext: h.ext, match: h.match,
      drive: d.id, driveName: d.name, ...(e.link ? { link: e.link } : {}),
    }))
    if (json) { out(JSON.stringify(latest ? rows[0] ?? null : rows, null, 2)); return }
    if (!rows.length) { out(`Aucun résultat pour « ${query} ».`); return }
    const single = KDRIVE_ONLY || picked.length === 1
    const width = Math.max(...rows.map(x => x.driveName.length))
    for (const h of rows) {
      const where = single ? '' : `${h.driveName.padEnd(width)}  `
      const id = KDRIVE_ONLY ? `id ${String(h.id).padEnd(7)}  ` : ''
      out(`${h.date ?? '????-??-??'}  ${human(h.size).padStart(8)}  ${where}${id}${h.path}${h.type === 'dir' ? '/' : ''}`)
    }
    if (!latest && r.total > rows.length) out(`… ${r.total - rows.length} autres résultats (--limit)`)
    return
  }

  if (cmd === 'refresh') {
    const full = flag('--full'), due = flag('--due'), driveId = opt('--drive')
    if (due) {
      const done = await refreshDue(cfg, { log })
      for (const r of done) out(r.error ? `${r.drive} : échec (${r.error})` : `${r.drive} : ${summary(r)}`)
      if (!done.length) out('Aucun index à mettre à jour pour l\'instant.')
      if (done.some(r => r.error)) process.exitCode = 1
      return
    }
    const ids = driveId ? [driveId] : readDrives().filter(d => indexStatus(cfg, d).enabled && indexStatus(cfg, d).available).map(d => d.id)
    if (!ids.length) { out(`Aucun drive indexé. Activer : ${ME} enable <drive>`); return }
    for (const id of ids) {
      log(`${id} : ${full ? 'exploration complète' : 'mise à jour'}…`)
      out(`${id} : ${summary(await refreshDrive(cfg, id, { full, log }))}`)
    }
    return
  }

  if (cmd === 'status') {
    const list = readDrives().map(d => ({ id: d.id, name: d.name, connector: d.connector, ...indexStatus(cfg, d) }))
    if (flag('--json')) { out(JSON.stringify(list, null, 2)); return }
    for (const s of list) {
      if (!s.supported) { out(`${s.id} (${s.name}) : pas d'index pour ce type de drive (recherche en direct)`); continue }
      if (!s.available) { out(`${s.id} (${s.name}) : drive non configuré`); continue }
      if (!s.enabled) { out(`${s.id} (${s.name}) : index désactivé`); continue }
      const head = `${s.id} (${s.name}) : index activé, ${EVERY_FR[s.every]}${s.running ? ', mise à jour en cours' : ''}`
      if (!s.exists) { out(`${head} ; pas encore construit`); continue }
      if (s.error) { out(`${head} ; ${s.error}`); continue }
      out(`${head}\n  ${s.stats?.files ?? '?'} fichiers, ${s.stats?.dirs ?? '?'} dossiers, ${human(s.bytes)} ; mis à jour le ${stamp(s.refreshedAt)} (il y a ${age(s.ageMs)})${s.usable ? '' : ' : PÉRIMÉ, la recherche passe en direct'}`)
    }
    return
  }

  if (cmd === 'enable' || cmd === 'set' || cmd === 'disable') {
    const every = opt('--every')
    const id = args.shift()
    if (!id) usage(`${cmd} attend l'identifiant d'un drive (liste : ${ME} status)`)
    if (every && !EVERY[every]) usage('--every : hourly, 6h, daily ou weekly')
    const s = await setIndex(cfg, id, cmd === 'disable' ? { enabled: false } : { ...(cmd === 'enable' ? { enabled: true } : {}), ...(every ? { every } : {}) })
    out(s.enabled ? `${id} : index activé, ${EVERY_FR[s.every]}${s.exists ? '' : ` (premier passage : ${ME} refresh --drive ${id}, ou au prochain passage du minuteur)`}` : `${id} : index désactivé et effacé`)
    return
  }
  usage(`Commande inconnue : ${cmd}`)
}

main().catch(e => {
  log(e instanceof FbError || e?.code ? e.message : `Erreur : ${e?.message || e}`)
  process.exit(e?.code === 'busy' ? 75 : ['disabled', 'not_supported', 'not_found', 'bad_request'].includes(e?.code) ? 2 : 1)
})
