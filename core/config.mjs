// Configuration, dossiers d'état et erreurs du navigateur de fichiers.
import { readFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const VERSION = '1.0.0'
const HOME = os.homedir()
export const CONFIG_DIR = process.env.FB_CONFIG_DIR || path.join(HOME, '.config', 'mod-file-browser')
export const STATE_DIR = process.env.FB_STATE_DIR || path.join(HOME, '.local', 'state', 'file-browser')
export const CACHE_DIR = process.env.FB_CACHE_DIR || path.join(HOME, '.cache', 'file-browser')
export const SELECTION_FILE = path.join(STATE_DIR, 'selection.json')

// Dossiers de travail habituels : le premier qui existe sert de racine par défaut au drive « ce serveur ».
const WORK_DIRS = ['projects', 'projets', 'code', 'src', 'dev', 'workspace', 'Documents'].map(d => path.join(HOME, d))
const FIRST_WORK_DIR = WORK_DIRS.find(d => existsSync(d)) ?? WORK_DIRS[0]

export const DEFAULTS = {
  // kDrive par l'API : à régler dans le panneau (Drives › Ajouter › kDrive API) ou dans config.json.
  driveId: null,
  kdriveRoot: 1, // racine du drive
  kdriveRootName: 'kDrive',
  vpsDefault: FIRST_WORK_DIR,
  // Le panneau ne sort jamais de ces dossiers (chemins réels, liens symboliques résolus).
  vpsRoots: [FIRST_WORK_DIR],
  language: null, // 'fr' ou 'en' : langue des messages remis aux agents (défaut : anglais)
  showHidden: false,
  selectionTtlHours: 24, // au-delà, la sélection n'est plus envoyée aux agents (elle reste affichée)
  maxContextItems: 40, // éléments détaillés dans le message à l'agent (les autres : outil fb_delivered)
  // Copies locales des fichiers kDrive et Google Drive joints, pour que l'agent les lise avec ses outils.
  prefetchMaxMb: 25, // copiés dès qu'on les joint
  fetchMaxMb: 500, // copiés sur demande de l'agent (fb_fetch)
  cacheDays: 7,
  // Fichiers envoyés depuis le panneau web (onglet Importer). Doit rester sous une des racines VPS.
  importDir: path.join(FIRST_WORK_DIR, '_imports'),
  importMaxMb: 2048,
  // Google Drive passe par la CLI Executor, connectée une fois avec `executor login`.
  executorBin: path.join(HOME, '.local', 'share', 'file-browser-tools', 'executor', 'node_modules', '.bin', 'executor'),
  web: { bind: '', port: 8010 },
}

export class FbError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

export function loadConfig() {
  const file = path.join(CONFIG_DIR, 'config.json')
  let user = {}
  if (existsSync(file)) {
    try { user = JSON.parse(readFileSync(file, 'utf8')) }
    catch { throw new FbError('config_invalid', `Fichier de configuration illisible : ${file}`) }
  }
  return { ...DEFAULTS, ...user, web: { ...DEFAULTS.web, ...(user.web || {}) } }
}
