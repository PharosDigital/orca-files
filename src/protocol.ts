// Contrat entre le panneau (src/panel.tsx) et le worker (src/worker.ts), déclaré une seule fois.

/** Version de ce plugin ; le serveur du VPS annonce celle qu'il livre (/plugin.zip). Garder égale au manifeste. */
export const PLUGIN_VERSION = '1.7.2'

/** Identifiant d'une source : 'kdrive', 'vps', 'gdrive', 'rclone' ou tout fournisseur ajouté au serveur. */
export type Source = string
/** Ce que sait faire une source (le panneau n'affiche que les actions possibles). */
export type SourceCaps = { bytes: boolean; search: 'content' | 'name' | false; recent: boolean; thumbnail: boolean; share: boolean; editor: boolean }
export type DriveIcon = { type: 'icon' | 'logo'; name: string }
export type SourceInfo = { id: Source; label: string; short: string; caps: SourceCaps; icon?: DriveIcon | null; color?: string | null; connector?: string | null }
/** Un drive de l'utilisateur (drives.json sur le serveur). */
export type Drive = { id: string; name: string; icon: DriveIcon; color: string | null; connector: string; connectorLabel?: string; settings: { type?: string; roots?: string[] }; hidden: boolean }
export type Connector = { id: string; label: string; addable: boolean }
/** Question posée par rclone pendant la configuration d'un drive (oauth : connexion par compte). */
export type SetupQuestion = { name: string; help: string; type: string; default: string; password: boolean; required: boolean; exclusive: boolean; examples: { value: string; help: string }[]; oauth: boolean }
export type SetupStep = { id: string; done: boolean; question?: SetupQuestion }
export type FileType = 'folder' | 'pdf' | 'image' | 'video' | 'audio' | 'doc' | 'sheet' | 'slides' | 'archive' | 'text' | 'code' | 'project' | 'other'
export type Entry = {
  source: Source
  kind: 'file' | 'dir' | 'other'
  name: string
  /** Référence de l'élément pour l'API : chemin VPS, id kDrive, « compte:id » Google, « drive:chemin » rclone. */
  ref: string
  path?: string
  id?: string | number
  account?: string
  accountEmail?: string
  driveId?: string
  size?: number
  /** Dernière modification, en millisecondes. */
  modified?: number
  type?: FileType
  mime?: string
  /** Page de l'élément dans kDrive ou Google Drive. */
  link?: string
  /** Dossier qui le contient, pour l'afficher dans les recherches et les récents. */
  location?: string
  /** « Mon Drive », « Partagés avec moi » : on y entre, on ne les joint pas. */
  virtual?: boolean
  /** Recherche : trouvé par son nom ou par son contenu. */
  match?: 'name' | 'content'
}
export type Crumb = { label: string; where: string }
export type Listing = {
  source: Source
  where: string
  name?: string
  path?: string
  crumbs?: Crumb[]
  parent: string | null
  roots?: Crumb[]
  entries: Entry[]
  truncated: boolean
  /** Google Drive : jeton de la page suivante, s'il y en a une. */
  next?: string | null
  query?: string
  /** kDrive : résultats tirés de l'index local du serveur, avec la date de sa dernière mise à jour (ms). */
  index?: { refreshedAt: number } | null
}
export type Preview = {
  name: string
  kind: 'text' | 'markdown' | 'image' | 'none'
  text?: string
  language?: string
  note?: string
  link?: string
  info?: { size?: number; mime?: string; modified?: number; type?: FileType; typeLabel?: string; location?: string }
}
export type Delivery = { at: string; agent: string; count: number; names: string[]; where?: string | null }
export type Target = { path: string; name: string } | null
export type Selection = {
  items: Entry[]
  state: 'empty' | 'active' | 'expired'
  lastDelivery: Delivery | null
  target?: Target
  updatedAt?: string | null
  revision?: string
}
export type SourceError = { source: Source; code: string; message: string }
export type Home = { favorites: Entry[]; recents: Entry[]; sent: Delivery[]; errors: SourceError[] }
export type SearchGroup = { source: Source; entries: Entry[]; error: { code: string; message: string } | null }
export type SearchAll = { query: string; groups: SearchGroup[] }
export type Status = {
  configured: boolean
  /** Le VPS a répondu avec ce lien. */
  ok: boolean
  reason: 'bad_key' | 'unreachable' | 'service_down' | 'slow' | 'not_configured' | null
  origin: string | null
  version?: string
  /** Version du plugin livrée par le VPS, quand elle diffère de celle-ci. */
  update?: string | null
  /** SHA-256 du zip du plugin livré par le serveur, vérifié par la commande de mise à jour. */
  updateSha?: string | null
}
export type RawChunk = { name: string; mime: string | null; type?: FileType; size: number; offset: number; length: number; data: string }
export type WorkspaceInfo = { name: string | null; path: string | null; onVps: boolean }
export type ShareLink = { url: string; validUntil: number | null; right?: string }

declare module 'orca' {
  interface PluginRequests {
    /** Le lien est-il enregistré, et le VPS répond-il ? */
    'fb.status': { output: Status }
    /** Enregistre le lien du serveur (avec sa clé) après l'avoir essayé. */
    'fb.configure': { input: { link: string }; output: { origin: string } }
    'fb.forget': { output: { ok: true } }
    'fb.list': { input: { source: Source; where?: string; page?: string; fresh?: boolean }; output: Listing }
    /** Aperçu d'un fichier : début du texte, détails et lien. */
    'fb.preview': { input: { source: Source; ref: string }; output: Preview }
    /** Recherche : dans une source (depuis sa racine), ou partout sans source. */
    'fb.search': { input: { q: string; source?: Source }; output: SearchAll | Listing }
    /** Un morceau du fichier (moins de 1 Mio), en base64 : aperçu des PDF, images et vidéos courtes. */
    'fb.raw': { input: { source: Source; ref: string; offset?: number; length?: number }; output: RawChunk }
    /** Miniature kDrive en base64, ou data null. */
    'fb.thumb': { input: { source: Source; ref: string }; output: { mime?: string; data: string | null } }
    /** Accueil : favoris kDrive, récents de toutes les sources, derniers envois. */
    'fb.home': { output: Home }
    'fb.selection': { output: Selection }
    'fb.change': { input: { op: 'add' | 'remove' | 'clear' | 'touch' | 'restore'; items?: Entry[]; at?: string }; output: Selection }
    /** Adresse de téléchargement à ouvrir dans le navigateur (ticket à usage unique, ou page Google Drive). */
    'fb.download': { input: { source: Source; ref: string }; output: { url: string | null } }
    /** Lien de partage kDrive : lu, ou créé quand create vaut true (l'utilisateur a confirmé). */
    /** Connexion automatique : cherche le serveur Fichiers sur les machines d'Orca (PC, SSH) et s'y relie. */
    'fb.autoConnect': { output: { origin: string; kind: string; host: string } }
    /** Drives de l'utilisateur et connecteurs disponibles. */
    'fb.drives': { output: { drives: Drive[]; connectors: Connector[] } }
    /** Services que rclone sait joindre (sans type : la liste ; avec : ses réglages). */
    'fb.catalog': { input: { type?: string }; output: any }
    /** Ajouter, configurer, modifier, réordonner ou retirer un drive (voir core/web.mjs, driveOp). */
    'fb.driveOp': { input: { op: string; [k: string]: unknown }; output: any }
    /** Connexion par compte : écoute le retour du service sur ce PC (127.0.0.1:53682), renvoie la page à ouvrir. */
    'fb.oauthBegin': { input: { id: string }; output: { loginUrl: string; listening: boolean } }
    /** Sources configurées sur le serveur, avec leurs capacités. */
    'fb.sources': { output: { sources: SourceInfo[] } }
    'fb.share': { input: { source?: Source; ref: string; create?: boolean }; output: { link: ShareLink | null; created?: boolean } }
    /** Workspace au premier plan dans Orca : c'est de lui que doit partir le prochain message. */
    'fb.workspace': { output: WorkspaceInfo }
    /** Dossiers des workspaces d'Orca sur le VPS : seuls leurs fichiers s'ouvrent dans l'éditeur. */
    'fb.editorRoots': { output: { roots: string[] } }
    /** Ouvre un fichier du VPS dans l'éditeur d'Orca, s'il appartient à un workspace. */
    'fb.openInOrca': { input: { path: string }; output: { opened: boolean; reason?: string } }
  }
  interface PluginPanelEvents {
    /** La sélection a changé ailleurs (envoi à un chat, autre appareil, agent). */
    'fb.selection': Selection
    /** Le VPS ne répond plus, ou refuse la clé. */
    'fb.connection': { ok: boolean; reason: Status['reason'] }
    /** Le workspace au premier plan a changé. */
    'fb.workspace': WorkspaceInfo
    /** Fin d'une connexion par compte : étape suivante de la configuration, ou erreur. */
    'fb.oauth': { id: string; ok: boolean; step?: SetupStep; error?: string }
  }
}
