export type Source = 'vps' | 'kdrive' | 'gdrive'
export type Entry = {
  source: Source; kind: 'file' | 'dir' | 'other'; name: string; path?: string
  /** kDrive : nombre ; Google Drive : chaîne. */
  id?: number | string
  /** Google Drive : compte Executor (acc_…). */
  account?: string
  size?: number
  /** « Mon Drive », « Partagés avec moi » : on y entre, on ne les coche pas. */
  virtual?: boolean
}
export type View = {
  source: Source
  /** VPS : chemin absolu ; kDrive : id du dossier ; Google Drive : « compte:dossier ». */
  where: string
  /** Ce qui est affiché en tête : le chemin lisible. */
  label: string
  parent: string | null
  entries: Entry[]
  truncated: boolean
  /** Renseigné quand `entries` vient d'une recherche. */
  query?: string
  error?: string
  /** Clés des éléments de la sélection partagée (`vps:<chemin>`, `kdrive:<id>`, `gdrive:<compte>:<id>`). */
  selected: string[]
  page: number
}

declare module 'claude-code' {
  interface PluginState {
    'file-browser': { view: Shaped<View> }
  }
}
