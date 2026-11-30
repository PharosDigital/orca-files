#!/usr/bin/env node
// Mode démo : le vrai serveur du panneau, branché sur un faux kDrive, un faux Google Drive
// et un dossier VPS d'exemple. Pour montrer le plugin sans montrer ses propres fichiers.
//   node demo/start.mjs [--base <dossier>] [--port 8011]
// Écoute sur 127.0.0.1 seulement. Ctrl-C arrête tout ; le dossier de base reste (supprimable).
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, lstatSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startFakeKdrive } from '../fakes/kdrive.mjs'
import { demoKdrive, demoGdrive, writeDemoVps } from './data.mjs'

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt }
const HERE = path.dirname(new URL(import.meta.url).pathname)
// Dossier de la démo : unique par défaut ; s'il est donné, il doit être à soi et fermé aux autres
// (un dossier préparé par un autre utilisateur pourrait réécrire la config et y désigner un programme).
const given = arg('--base', null)
const base = given ? path.resolve(given) : mkdtempSync(path.join(os.tmpdir(), 'file-browser-demo-'))
if (given && existsSync(base)) {
  const st = lstatSync(base)
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o022)) {
    console.error(`Refus : ${base} doit être un dossier à vous, non modifiable par d'autres.`)
    process.exit(1)
  }
}
const port = Number(arg('--port', 8011))

const dirs = { config: path.join(base, 'config'), state: path.join(base, 'state'), projets: path.join(base, 'vps', 'projets') }
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true, mode: 0o700 })
writeDemoVps(dirs.projets)

const k = demoKdrive()
const kdrive = await startFakeKdrive({ ...k, token: 'demo' })
const gdriveFile = path.join(base, 'gdrive.json')
writeFileSync(gdriveFile, JSON.stringify(demoGdrive()))
const executorBin = path.join(HERE, '..', 'fakes', 'executor.mjs')
chmodSync(executorBin, 0o755)

// « Autres drives » : un faux OneDrive, dossier local servi par rclone (si rclone est installé).
const onedrive = path.join(base, 'onedrive')
for (const d of ['Contrats', 'Photos tournage']) mkdirSync(path.join(onedrive, d), { recursive: true })
writeFileSync(path.join(onedrive, 'Contrats', 'Contrat Nova Mobility.md'), '# Contrat Nova Mobility\n\n- Film de marque, 90 s\n- Livraison : 6 décembre\n- Droits : 2 ans, web et salons\n')
writeFileSync(path.join(onedrive, 'Contrats', 'Planning tournage.csv'), 'jour;lieu;équipe\nlundi;Lyon;4\nmardi;Annecy;5\n')
writeFileSync(path.join(onedrive, 'Lisez-moi.txt'), 'Dossier partagé avec la production.\n')
// Le drive de démo est un dossier local servi par rclone (type alias, réservé à la démo : l'assistant ne le propose pas).
writeFileSync(path.join(dirs.config, 'rclone.conf'), `[fb-onedrive-studio]\ntype = alias\nremote = ${onedrive}\n`, { mode: 0o600 })
writeFileSync(path.join(dirs.config, 'drives.json'), JSON.stringify({ version: 1, drives: [
  { id: 'kdrive', name: 'kDrive', short: 'kDrive', icon: { type: 'icon', name: 'cloud' }, color: null, connector: 'kdrive-api', settings: {} },
  { id: 'vps', name: 'VPS', short: 'VPS', icon: { type: 'icon', name: 'server' }, color: null, connector: 'server-folder', settings: {} },
  { id: 'gdrive', name: 'Google Drive', short: 'Drive', icon: { type: 'icon', name: 'drive' }, color: null, connector: 'google-executor', settings: {} },
  { id: 'onedrive-studio', name: 'OneDrive Studio', icon: { type: 'logo', name: 'mono-onedrive' }, color: null, connector: 'rclone', settings: { type: 'onedrive' } },
] }, null, 2), { mode: 0o600 })

writeFileSync(path.join(dirs.config, 'kdrive-token'), 'demo\n', { mode: 0o600 })
writeFileSync(path.join(dirs.config, 'config.json'), JSON.stringify({
  driveId: '1234567', kdriveRoot: k.tree.id, kdriveRootName: k.tree.name, kdriveApi: kdrive.url,
  vpsRoots: [dirs.projets], vpsDefault: dirs.projets, importDir: path.join(dirs.projets, '_imports'),
  executorBin, web: { bind: '127.0.0.1', port },
}, null, 2))

const env = { ...process.env, FB_KDRIVE_FAKE: '1', FB_CONFIG_DIR: dirs.config, FB_STATE_DIR: dirs.state, FB_CACHE_DIR: path.join(base, 'cache'), FB_FAKE_GDRIVE: gdriveFile, FB_FAKE_LATENCY_MS: arg('--latency', '250') }
const web = path.join(HERE, '..', 'core', 'web.mjs')
const link = execFileSync(process.execPath, [web, '--url'], { env, encoding: 'utf8' }).trim()
const server = spawn(process.execPath, [web], { env, stdio: 'inherit' })
console.log(`Démo prête. Lien du panneau (à coller dans le plugin) : ${link}`)
console.log(`Variables pour un agent en démo : FB_CONFIG_DIR=${dirs.config} FB_STATE_DIR=${dirs.state} FB_CACHE_DIR=${env.FB_CACHE_DIR} FB_FAKE_GDRIVE=${gdriveFile}`)
const stop = async () => { server.kill(); await kdrive.close(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', code => { console.error(`serveur du panneau arrêté (${code})`); kdrive.close().then(() => process.exit(code ?? 1)) })
