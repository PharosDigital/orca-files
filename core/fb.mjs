#!/usr/bin/env node
// CLI du navigateur de fichiers. `fb help` pour l'usage.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as fb from './lib.mjs'

const [cmd, ...rest] = process.argv.slice(2)
const json = rest.includes('--json')
const args = rest.filter(a => a !== '--json')

const HELP = `fb — navigateur de fichiers kDrive / VPS / Google Drive / autres drives (rclone), sélection partagée entre agents

  fb ls [source] [chemin|id|compte:id|drive:chemin]   lister un dossier (sources : vps, kdrive, gdrive, rclone)
  fb search <all|source> <texte> [dossier]
  fb add <source> <référence>         joindre au prochain message
  fb rm <source> <référence>          retirer
  fb fetch <source> <référence>       copier sur le VPS, afficher le chemin
  fb fetch-delivered <n>              copier le n-ième fichier joint (numéro « n » du bloc remis à l'agent)
  fb delivered [n]                    fichiers du dernier envoi (n = 1 : l'avant-dernier…)
  fb clear                            tout retirer
  fb selection                        afficher ce qui est joint
  fb context                          aperçu du texte remis à l'agent (sans rien envoyer)
  fb doctor                           état de chaque agent et de chaque source
  (--json sur ls, search, selection, doctor)`

const out = (obj, text) => console.log(json ? JSON.stringify(obj, null, 1) : text)
const mark = e => (e.kind === 'dir' ? '▸ ' : '  ')
const label = e => (e.source === 'kdrive' ? `${e.name}  [id ${e.id}]` : e.source === 'gdrive' ? `${e.name}  [${e.account}:${e.id}]` : e.source === 'vps' ? e.name : `${e.name}  [${e.ref}]`)

function tryRun(file, argv) {
  // systemctl --user a besoin de XDG_RUNTIME_DIR, absent des shells d'agents.
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}` }
  try { return execFileSync(file, argv, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], env }) }
  catch (e) { return typeof e?.stdout === 'string' && e.stdout.trim() ? e.stdout : null } // is-enabled répond « disabled » avec le code 1
}

async function doctor(cfg) {
  const here = path.dirname(new URL(import.meta.url).pathname)
  const checks = []
  const add = (name, ok, detail) => checks.push({ name, ok, detail })

  // Sources
  try { const l = await fb.list(cfg, 'vps'); add('source vps', true, `${l.where} (${l.entries.length} entrées)`) }
  catch (e) { add('source vps', false, e.message) }
  try { const l = await fb.list(cfg, 'kdrive'); add('source kdrive', true, `« ${l.name} » (${l.entries.length} entrées)`) }
  catch (e) { add('source kdrive', false, e.message) }
  try { const a = await fb.gdriveAccounts(cfg, { fresh: true }); add('source gdrive', true, `Executor : ${a.map(x => x.email).join(', ')}`) }
  catch (e) { add('source gdrive', false, e.message) }
  for (const d of fb.readDrives().filter(x => x.connector === 'rclone' || (x.connector === 'server-folder' && x.id !== 'vps'))) {
    try { const l = await fb.list(cfg, d.id); add(`drive ${d.name}`, true, `${l.entries.length} entrées à la racine${d.hidden ? ' (masqué)' : ''}`) }
    catch (e) { add(`drive ${d.name}`, false, e.message) }
  }
  const tokenFile = path.join(fb.CONFIG_DIR, 'kdrive-token')
  if (existsSync(tokenFile)) {
    const mode = (statSync(tokenFile).mode & 0o777).toString(8)
    add('token kdrive (droits)', mode === '600', `${tokenFile} en ${mode}${mode === '600' ? '' : ' — attendu 600'}`)
  }

  // Claude Code : hook UserPromptSubmit + serveur MCP, portés par le plugin installé.
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  if (tryRun('claude', ['--version']) === null) add('agent claude', false, 'non installé')
  else {
    let plugins = {}
    try { plugins = JSON.parse(readFileSync(path.join(claudeDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {} } catch { /* aucun */ }
    const key = Object.keys(plugins).find(k => k.startsWith('file-browser@'))
    add('agent claude', Boolean(key), key
      ? `plugin ${key} installé (profil ${claudeDir}) : fichiers remis une fois, au premier message envoyé ; outils fb_* via MCP`
      : `plugin file-browser absent du profil ${claudeDir} : lancer install.sh`)
  }

  // Antigravity : plugin dans ~/.gemini/config/plugins (hook PreInvocation + MCP).
  if (tryRun('agy', ['--version']) === null) add('agent antigravity', false, 'non installé')
  else {
    const dir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-browser')
    const ok = existsSync(path.join(dir, 'hooks.json')) && existsSync(path.join(dir, 'mcp_config.json'))
    add('agent antigravity', ok, ok
      ? `plugin ${dir} en place : fichiers remis une fois, au premier message envoyé ; outils fb_* via MCP`
      : `plugin absent (${dir}) : lancer install.sh`)
  }

  // Agents connus d'Orca mais sans adaptateur : signalés, jamais ignorés en silence.
  for (const [bin, why] of [
    ['codex', 'adaptateur non écrit (MCP possible via ~/.codex/config.toml)'],
    ['gemini', 'adaptateur non écrit (MCP possible via ~/.gemini/settings.json)'],
    ['opencode', 'adaptateur non écrit (MCP possible via opencode.json)'],
  ]) if (tryRun(bin, ['--version']) !== null) add(`agent ${bin}`, false, `installé mais non pris en charge : ${why}`)

  // Serveur du panneau : actif, relancé au démarrage du VPS, et joignable.
  const sys = args => (tryRun('systemctl', ['--user', ...args]) ?? '').trim()
  const active = sys(['is-active', 'file-browser-panel']), enabled = sys(['is-enabled', 'file-browser-panel'])
  add('serveur du panneau', active === 'active', active === 'active' ? 'service file-browser-panel actif' : `service ${active || 'absent'} : systemctl --user start file-browser-panel`)
  add('démarrage automatique', enabled === 'enabled', enabled === 'enabled' ? 'relancé au démarrage du VPS' : `non activé (${enabled || 'absent'}) : systemctl --user enable file-browser-panel`)
  const linger = (tryRun('loginctl', ['show-user', os.userInfo().username, '-p', 'Linger']) ?? '').trim()
  if (linger) add('session utilisateur persistante', linger === 'Linger=yes', linger === 'Linger=yes' ? 'les services démarrent sans connexion' : `${linger} : sudo loginctl enable-linger ${os.userInfo().username}`)
  try {
    const bind = (tryRun('tailscale', ['ip', '-4']) ?? '127.0.0.1').trim().split('\n')[0] || '127.0.0.1'
    const res = await fetch(`http://${bind}:${cfg.web.port}/api/meta`, { signal: AbortSignal.timeout(4000) })
    add('serveur joignable', res.status === 401, res.status === 401 ? `http://${bind}:${cfg.web.port} répond et exige la clé` : `réponse inattendue (HTTP ${res.status})`)
  } catch { add('serveur joignable', false, `rien n'écoute sur le port ${cfg.web.port}`) }
  const zip = path.join(here, '..', 'orca-plugin-file-browser.zip')
  add('plugin Orca (zip)', existsSync(zip), existsSync(zip) ? `${zip}, téléchargeable sur /plugin.zip` : 'absent : relancer install.sh')
  const sel = await fb.readSelection()
  add('sélection', true, `${sel.items.length} élément(s), état : ${fb.selectionState(cfg, sel)} (${fb.SELECTION_FILE})`)
  return checks
}

try {
  const cfg = fb.loadConfig()
  if (!cmd || cmd === 'help' || cmd === '--help') console.log(HELP)
  else if (cmd === 'ls') {
    const l = await fb.list(cfg, args[0] || 'vps', args[1])
    out(l, [`${l.source} : ${l.source === 'kdrive' ? `${l.path} [id ${l.where}]` : l.where}`,
      ...l.entries.map(e => mark(e) + label(e)), l.truncated ? '… liste tronquée' : ''].filter(Boolean).join('\n'))
  } else if (cmd === 'search' && args[0] === 'all') {
    const r = await fb.searchAll(cfg, args[1])
    out(r, r.groups.map(g => [`${fb.SOURCE_NAME[g.source]} : ${g.error ? 'indisponible — ' + g.error.message : `${g.entries.length} résultat(s)`}`,
      ...g.entries.map(e => '  ' + mark(e) + (e.path || e.name) + (e.source !== 'vps' ? `  [${e.ref}]` : ''))].join('\n')).join('\n'))
  } else if (cmd === 'search') {
    const r = await fb.search(cfg, args[0], args[2], args[1])
    out(r, [`${r.entries.length} résultat(s) pour « ${r.query} »`,
      ...r.entries.map(e => mark(e) + (e.path || e.name) + (e.id ? `  [id ${e.id}]` : '')), r.truncated ? '… résultats tronqués' : ''].filter(Boolean).join('\n'))
  } else if (cmd === 'add' || cmd === 'rm') {
    const [gAcc, gId] = String(args[1] || '').split(':')
    const item = args[0] === 'kdrive' ? { source: 'kdrive', id: args[1] }
      : args[0] === 'gdrive' ? { source: 'gdrive', account: gAcc, id: gId }
      : args[0] === 'vps' ? { source: 'vps', path: path.resolve(args[1] || '') }
      : { source: args[0], ref: args[1] }
    const sel = cmd === 'add' ? await fb.addToSelection(cfg, [item]) : await fb.removeFromSelection([fb.keyOf(fb.normalizeItem(item))])
    if (cmd === 'add') await Promise.race([fb.prefetch(cfg, sel.added), new Promise(r => setTimeout(r, 20000).unref())]) // copie locale prête avant l'envoi
    out(sel, `Sélection : ${sel.items.length} élément(s)`)
  } else if (cmd === 'fetch-delivered') {
    // Le n-ième élément joint (sélection en cours, sinon dernier envoi) : aucun nom ni chemin à recopier dans le shell.
    const n = Number(args[0])
    const sel = await fb.readSelection()
    const items = sel.items.length ? sel.items : ((await fb.deliveries())[0]?.items ?? [])
    const item = Number.isInteger(n) && n >= 1 ? items[n - 1] : undefined
    if (!item) throw new fb.FbError('not_found', `Aucun élément n°${args[0] ?? '?'} (${items.length} joint(s))`)
    const r = await fb.fetchToCache(cfg, item)
    out(r, r.text ? `${r.path}\n${r.text}` : r.path)
  } else if (cmd === 'fetch') {
    const r = await fb.fetchToCache(cfg, await fb.info(cfg, args[0], args[1]))
    out(r, r.text ? `${r.path}\n${r.text}` : r.path)
  } else if (cmd === 'delivered') {
    const d = (await fb.deliveries())[Number(args[0]) || 0]
    out(d ?? null, d ? [`Envoyé à ${d.agent} le ${new Date(d.at).toLocaleString('fr-FR')}${d.where ? ` (${d.where})` : ''} :`,
      ...(d.items || []).map(e => `${mark(e)}${e.source}  ${e.path || e.name}${e.id ? `  [${e.source === 'gdrive' ? `${e.account}:${e.id}` : e.id}]` : e.ref && e.source !== 'vps' ? `  [${e.ref}]` : ''}`)].join('\n') : 'Aucun envoi.')
  } else if (cmd === 'clear') { const sel = await fb.clearSelection(); out(sel, 'Sélection vidée') }
  else if (cmd === 'selection') {
    const sel = await fb.readSelection()
    out({ state: fb.selectionState(cfg, sel), ...sel }, sel.items.length
      ? [`${sel.items.length} élément(s), état ${fb.selectionState(cfg, sel)} :`, ...sel.items.map(e => `${mark(e)}${e.source}  ${e.path || e.name}${e.id ? `  [id ${e.id}]` : ''}`)].join('\n')
      : 'Sélection vide')
  } else if (cmd === 'context') {
    const sel = await fb.readSelection()
    console.log(fb.selectionState(cfg, sel) === 'active' ? await fb.contextFor(cfg, sel) : '(rien : sélection vide ou expirée)')
  }
  else if (cmd === 'doctor') {
    const checks = await doctor(cfg)
    out(checks, checks.map(c => `${c.ok ? 'OK ' : 'KO '} ${c.name} — ${c.detail}`).join('\n'))
    if (checks.some(c => !c.ok)) process.exitCode = 1
  } else { console.error(`Commande inconnue : ${cmd}\n\n${HELP}`); process.exitCode = 2 }
} catch (e) {
  console.error(e instanceof fb.FbError ? `Erreur (${e.code}) : ${e.message}` : `Erreur : ${e?.message || e}`)
  process.exitCode = 1
}
