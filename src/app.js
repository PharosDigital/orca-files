// Panneau « Fichiers » (HTML) : parcourir kDrive, le VPS et Google Drive, voir un aperçu, joindre au prochain message.
// Tout passe par le worker (src/worker.ts) via orca.plugin.request : ce cadre n'a pas accès au réseau.
import {
  SOURCE_IDS, SOURCE_NAME, SOURCE_SHORT, SORTS, capsOf, setSources, ago, csvRows, escapeHtml, filterEntries, fullDate, keyOf, markdownToHtml, mimeOf,
  duration, previewKind, refOf, shortLocation, size, sortEntries, typeLabel, typeOf,
  SOURCE_LOOK,
} from './model.js'
import { createDrivesUI, driveIcon, EXTRA_ICONS, setIconPaths } from './drives-ui.js'
import { LANG, t } from './i18n.js'

const orca = window.orca
const SOURCES = SOURCE_IDS // tableau vivant : complété par fb.sources (drives ajoutés sur le serveur)
const tabLabel = x => (x === 'home' ? t('Accueil') : x === 'drives' ? t('Drives') : SOURCE_SHORT[x] ?? x)
const tabIcon = t => (t === 'home' ? icon('home') : t === 'drives' ? icon('plus') : driveIcon(SOURCE_LOOK[t]?.icon, SOURCE_LOOK[t]?.color))
const SUPPORTED_AGENTS = new Set(['claude', 'antigravity'])
const CHUNK = 680 * 1024
document.documentElement.lang = LANG
document.title = t('Fichiers')

// ---------- Icônes (tracés type Lucide) ----------
const P = {
  folder: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
  file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4',
  filetext: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4 M10 9H8 M16 13H8 M16 17H8',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M21 15l-3.1-3.1a2 2 0 0 0-2.8 0L6 21',
  video: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M7 3v18 M17 3v18 M3 12h18 M3 7.5h4 M3 16.5h4 M17 7.5h4 M17 16.5h4',
  audio: 'M9 18V5l12-2v13 M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  sheet: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M3 9h18 M3 15h18 M9 3v18',
  slides: 'M2 3h20 M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3 M7 21l5-5 5 5',
  archive: 'M21 8v13H3V8 M1 3h22v5H1z M10 12h4',
  code: 'M16 18l6-6-6-6 M8 6l-6 6 6 6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  x: 'M18 6 6 18 M6 6l12 12',
  right: 'm9 18 6-6-6-6', left: 'm15 18-6-6 6-6', up: 'm18 15-6-6-6 6', down: 'm6 9 6 6 6-6',
  arrowUp: 'M12 19V5 M5 12l7-7 7 7',
  check: 'M20 6 9 17l-5-5',
  play: 'M7 4v16l13-8z',
  stack: 'M12 2 2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5',
  clip: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
  external: 'M15 3h6v6 M10 14 21 3 M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  sort: 'm21 16-4 4-4-4 M17 20V4 m3 8 4-4 4 4 M7 4v16',
  refresh: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16 M8 16H3v5',
  home: 'M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8',
  cloud: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z',
  server: 'M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z M6 6h.01 M6 18h.01',
  drive: 'M8 3h8l6 11-4 7H6l-4-7z M8 3l8 18 M16 3 8 21 M2 14h20',
  warn: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3 M12 9v4 M12 17h.01',
  undo: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5',
  plus: 'M5 12h14 M12 5v14',
  minus: 'M5 12h14',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  spinner: 'M21 12a9 9 0 1 1-6.22-8.56',
}
Object.assign(P, EXTRA_ICONS)
setIconPaths(P)
const TYPE_ICON = { folder: 'folder', pdf: 'filetext', doc: 'filetext', text: 'filetext', image: 'image', video: 'video', audio: 'audio', sheet: 'sheet', slides: 'slides', archive: 'archive', code: 'code', project: 'video', other: 'file' }
const svg = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[name]}"/></svg>`

// ---------- Petits outils DOM ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k === 'html') el.innerHTML = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)))
  return el
}
const icon = (name, cls) => { const s = document.createElement('span'); s.style.display = 'contents'; s.innerHTML = svg(name, cls); return s.firstChild }
const $ = id => document.getElementById(id)
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`
const message = err => (err instanceof Error ? err.message : String(err?.message ?? err))
const sleep = ms => new Promise(r => setTimeout(r, ms))

// Les requêtes refusent les clés à undefined : on n'envoie que ce qui a une valeur.
const cleanInput = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null))
const req = (name, input, timeoutMs = 60000) => orca.plugin.request(name, input === undefined ? undefined : cleanInput(input), { timeoutMs })
const forServer = e => { const { match, ...rest } = e; return cleanInput(rest) }

// ---------- État ----------
const S = {
  status: null, link: '', linkError: null, busyLink: false,
  tab: 'home', where: { kdrive: '', vps: '', gdrive: '' }, listings: {}, loading: {}, errors: {},
  sortList: 'name', sortSearch: 'relevance', filter: 'all', contentMatches: false,
  home: null, homeError: null,
  query: '', scope: 'tab', results: null, searching: false, searchError: null,
  selection: { items: [], state: 'empty', lastDelivery: null },
  preview: null, focus: -1, menu: null, trayOpen: false, undo: null,
  conn: { ok: true, reason: null }, auto: { busy: false, error: null }, agents: { supported: [], others: [] }, loadingMore: false,
}
const thumbs = new Map() // clé → dataURL ou null
const durations = new Map() // clé → durée d'une vidéo Drive (ms)
const scrolls = new Map()

async function loadPrefs() {
  try {
    const p = await orca.storage.get('ui')
    if (p && typeof p === 'object') {
      if (typeof p.tab === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(p.tab)) S.tab = p.tab // vérifié quand les sources arrivent
      if (p.where) S.where = { ...S.where, ...p.where }
      if (SORTS[p.sortList]) S.sortList = p.sortList
      if (SORTS[p.sortSearch]) S.sortSearch = p.sortSearch
      if (['all', 'dirs', 'files'].includes(p.filter)) S.filter = p.filter
      if (typeof p.contentMatches === 'boolean') S.contentMatches = p.contentMatches
    }
  } catch { /* pas de stockage : réglages par défaut */ }
}
const savePrefs = () => orca.storage.set('ui', { tab: S.tab, where: S.where, sortList: S.sortList, sortSearch: S.sortSearch, filter: S.filter, contentMatches: S.contentMatches }).catch(() => {})

let toastTimer = null
function toast(text, bad = false) {
  const t = $('toast')
  t.textContent = text
  t.className = bad ? 'on bad' : 'on'
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.className = '' }, bad ? 6000 : 3500)
}

// ---------- Sélection (ce qui est joint) ----------
const attached = () => new Set(S.selection.items.map(keyOf))
let lastDeliveryAt
function takeSelection(sel) {
  const d = sel.lastDelivery
  if (lastDeliveryAt !== undefined && d && d.at !== lastDeliveryAt) { S.undo = null; S.trayOpen = false }
  lastDeliveryAt = d?.at ?? null
  S.selection = sel
  refreshAttachState()
  renderTray()
}

let queue = Promise.resolve()
function change(op, items, at) {
  const before = S.selection
  if (op === 'add' && items) {
    const have = new Set(before.items.map(keyOf))
    S.selection = { ...before, state: 'active', items: [...before.items, ...items.filter(i => !have.has(keyOf(i)))] }
  } else if (op === 'remove' && items) {
    const drop = new Set(items.map(keyOf))
    const left = before.items.filter(i => !drop.has(keyOf(i)))
    S.selection = { ...before, items: left, state: left.length ? before.state : 'empty' }
  } else if (op === 'clear') S.selection = { ...before, items: [], state: 'empty' }
  refreshAttachState()
  renderTray()
  const run = queue.then(async () => {
    try { takeSelection(await req('fb.change', { op, items: items?.map(forServer), at })) }
    catch (err) { toast(message(err), true); req('fb.selection').then(takeSelection).catch(() => {}) }
  })
  queue = run
  return run
}
function toggleAttach(e) {
  if (e.virtual) return
  const on = attached().has(keyOf(e))
  change(on ? 'remove' : 'add', [e])
}
function clearAll() {
  const items = S.selection.items
  if (!items.length) return
  S.undo = { items, until: Date.now() + 15000 }
  S.trayOpen = false
  change('clear')
  setTimeout(() => { if (S.undo && S.undo.until <= Date.now()) { S.undo = null; renderTray() } }, 15500)
}

// Met à jour cases et bouton « Joindre » sans redessiner (garde le défilement et l'aperçu en cours).
function refreshAttachState() {
  const on = attached()
  for (const row of document.querySelectorAll('.row[data-key]')) {
    const yes = on.has(row.dataset.key)
    row.classList.toggle('on', yes)
    const box = row.querySelector('.box')
    if (box) { box.setAttribute('aria-checked', String(yes)); box.firstChild.innerHTML = yes ? svg('check') : '' }
  }
  if (S.preview) renderPreviewHead()
}

// ---------- Connexion ----------
async function refreshStatus() {
  try {
    const s = await req('fb.status', undefined, 20000)
    S.status = s
    S.conn = { ok: s.ok, reason: s.reason }
    render()
    if (s.configured && s.ok) await afterConnect()
  } catch (err) {
    S.status = { configured: true, ok: false, reason: 'unreachable', origin: null }
    render()
  }
}
async function afterConnect() {
  req('fb.selection').then(takeSelection).catch(() => {})
  await loadSources()
  refreshAgents()
  if (S.tab === 'home') loadHome()
  else if (S.tab === 'drives') drivesUI.open()
  else openFolder(S.tab, S.where[S.tab] || undefined)
}
// Sources du serveur (avec leurs capacités) : un drive ajouté sur le VPS apparaît comme onglet.
async function loadSources() {
  try {
    const r = await req('fb.sources', undefined, 20000)
    if (setSources(r.sources)) renderTop()
  } catch { /* ancien serveur : les trois sources historiques */ }
  if (!['home', 'drives'].includes(S.tab) && !SOURCES.includes(S.tab)) S.tab = 'home'
}
// Drives ajoutés, renommés, masqués ou retirés : onglets à jour, et le nouveau drive ouvert.
async function afterDrivesChange(openId) {
  await loadSources()
  renderTop()
  if (openId && SOURCES.includes(openId)) { delete S.listings[openId]; switchTab(openId) }
  else renderMain()
}
// Connexion automatique : le plugin cherche le serveur Fichiers sur les machines d'Orca (ce PC, serveurs SSH)
// et s'y relie, en local, en https ou par Tailscale. Rien à copier.
const KIND = { local: 'en local', https: 'en https', tailscale: 'par Tailscale', other: '' }
async function autoConnect() {
  S.auto = { busy: true, error: null }
  render()
  try {
    const r = await req('fb.autoConnect', undefined, 180000)
    S.auto = { busy: false, error: null }
    toast(t('Relié {kind} au serveur de {host}.', { kind: KIND[r.kind] ? t(KIND[r.kind]) : '', host: r.host }))
    await refreshStatus()
  } catch (err) {
    S.auto = { busy: false, error: message(err) }
    render()
  }
}
async function connect() {
  S.linkError = null
  S.busyLink = true
  render()
  try {
    await req('fb.configure', { link: S.link.trim() }, 30000)
    S.link = ''
    toast(t('Relié au VPS.'))
    await refreshStatus()
  } catch (err) { S.linkError = message(err) }
  finally { S.busyLink = false; render() }
}
async function forget() {
  await req('fb.forget').catch(() => {})
  S.status = { configured: false, ok: false, reason: 'not_configured', origin: null }
  render()
}
async function refreshAgents() {
  try {
    const { agents } = await orca.host.call('agents.list', {})
    const kinds = [...new Set(agents.map(a => (a.agent ?? '').toLowerCase()).filter(Boolean))]
    S.agents = { supported: kinds.filter(k => SUPPORTED_AGENTS.has(k)), others: kinds.filter(k => !SUPPORTED_AGENTS.has(k)) }
  } catch { /* sans agent:read */ }
}

// ---------- Navigation ----------
async function openFolder(source, at, { fresh = false } = {}) {
  S.tab = source
  S.preview = null
  S.errors[source] = null
  S.loading[source] = true
  S.focus = -1
  savePrefs()
  render()
  try {
    const l = await req('fb.list', { source, where: at, fresh: fresh || undefined }, 90000)
    S.listings[source] = l
    S.where[source] = l.where === 'accounts' ? '' : l.where
    scrolls.delete(`list:${source}`)
    savePrefs()
  } catch (err) { S.errors[source] = message(err) }
  finally { S.loading[source] = false; if (S.tab === source && !S.preview && !inSearch()) renderMain() }
}
async function loadMore(source) {
  const l = S.listings[source]
  if (!l?.next || S.loadingMore) return
  S.loadingMore = true
  renderMain()
  try {
    const more = await req('fb.list', { source, where: l.where, page: l.next }, 90000)
    if (S.listings[source]?.where === l.where) S.listings[source] = { ...l, entries: [...l.entries, ...more.entries], next: more.next ?? null }
  } catch (err) { toast(message(err), true) }
  finally { S.loadingMore = false; renderMain() }
}
async function loadHome() {
  S.homeError = null
  try { S.home = await req('fb.home', undefined, 90000) } catch (err) { S.homeError = message(err) }
  if (S.tab === 'home' && !S.preview && !inSearch()) renderMain()
}
function switchTab(t) {
  if (S.tab === t && !S.preview && !inSearch()) return
  S.tab = t
  S.preview = null
  S.focus = -1
  if (S.scope === 'tab' && S.query.trim() && t !== 'home') { savePrefs(); runSearch(); return }
  clearSearch(false)
  savePrefs()
  if (t === 'home') { if (!S.home) loadHome() }
  else if (t === 'drives') drivesUI.open()
  else if (!S.listings[t]) { openFolder(t, S.where[t] || undefined); return }
  render()
}

// ---------- Recherche ----------
const inSearch = () => Boolean(S.results || S.searching || S.searchError)
const searchScope = () => (S.scope === 'all' || S.tab === 'home' || S.tab === 'drives' ? 'all' : S.tab)
let searchSeq = 0
async function runSearch() {
  const q = S.query.trim()
  if (!q) { clearSearch(); return }
  const seq = ++searchSeq
  S.searching = true
  S.searchError = null
  S.preview = null
  S.focus = -1
  render()
  try {
    const scope = searchScope()
    const r = await req('fb.search', { q, source: scope === 'all' ? undefined : scope }, 90000)
    if (seq !== searchSeq) return
    S.results = r.groups
      ? { scope, entries: r.groups.flatMap(g => g.entries), errors: r.groups.filter(g => g.error).map(g => t('{source} : {error}', { source: SOURCE_NAME[g.source], error: g.error.message })), query: q }
      : { scope, entries: r.entries, errors: [], query: q, truncated: r.truncated, index: r.index ?? null }
  } catch (err) { if (seq === searchSeq) S.searchError = message(err) }
  finally { if (seq === searchSeq) { S.searching = false; render() } }
}
function clearSearch(redraw = true) {
  searchSeq++
  S.query = ''
  S.results = null
  S.searching = false
  S.searchError = null
  const input = $('q')
  if (input) input.value = ''
  if (redraw) render()
}

// ---------- Aperçu ----------
function openPreview(e) {
  e = { ...e, ref: refOf(e) }
  const key = keyOf(e)
  saveScroll()
  S.preview?.cleanup?.()
  S.preview = { entry: e, key, kind: previewKind(e), share: null, dl: null }
  $('main').dataset.view = '' // nouvel aperçu : toujours reconstruit
  renderMain()
  $('main').scrollTop = 0
  loadPreviewBody(S.preview)
  if (capsOf(e.source).editor) loadEditorRoots()
  if (e.kind === 'file' && capsOf(e.source).bytes) {
    req('fb.download', { source: e.source, ref: e.ref }).then(r => { if (S.preview?.key === key) S.preview.dl = r.url }).catch(() => {})
  }
}
function closePreview() {
  S.preview?.cleanup?.()
  S.preview = null
  renderMain()
}

const bytesCache = new Map() // clé → Uint8Array (3 derniers fichiers)
async function loadBytes(e, onProgress) {
  const key = keyOf(e)
  if (bytesCache.has(key)) return bytesCache.get(key)
  const first = await req('fb.raw', { source: e.source, ref: e.ref, offset: 0, length: CHUNK }, 60000)
  const total = first.size
  const out = new Uint8Array(total)
  const put = c => { const b = Uint8Array.from(atob(c.data), x => x.charCodeAt(0)); out.set(b, c.offset) }
  put(first)
  let done = first.length
  onProgress?.(done / total)
  const offsets = []
  for (let o = first.length; o < total; o += CHUNK) offsets.push(o)
  const worker = async () => {
    for (let o = offsets.shift(); o !== undefined; o = offsets.shift()) {
      const c = await req('fb.raw', { source: e.source, ref: e.ref, offset: o, length: CHUNK }, 60000)
      put(c); done += c.length; onProgress?.(done / total)
    }
  }
  await Promise.all([worker(), worker(), worker()])
  bytesCache.set(key, out)
  if (bytesCache.size > 3) bytesCache.delete(bytesCache.keys().next().value)
  return out
}

let pdfjs = null
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const clampZoom = (z, min, max) => Math.min(max, Math.max(min, Math.round(z * 100) / 100))
const stepZoom = (z, dir, min, max) => clampZoom(dir > 0 ? ZOOM_STEPS.find(s => s > z + 0.01) ?? max : [...ZOOM_STEPS].reverse().find(s => s < z - 0.01) ?? min, min, max)

// Barre flottante en bas de l'aperçu : zoom (− 100 % +) et, pour un PDF, page précédente / suivante.
function viewerBar(view) {
  const bar = h('div', { class: 'zoombar', role: 'toolbar', 'aria-label': t('Zoom et pages') })
  view.paintBar = () => {
    const pct = t('{n} %', { n: Math.round(view.zoom * 100) })
    const btn = (label, name, on, disabled) => h('button', { class: 'icon-btn', title: label, 'aria-label': label, disabled, onclick: on }, icon(name))
    bar.replaceChildren(...[
      btn(t('Zoom arrière (−)'), 'minus', () => view.setZoom(stepZoom(view.zoom, -1, view.min, view.max)), view.zoom <= view.min),
      h('button', { class: 'zoom-val', title: t('Ajuster à la largeur (0)'), onclick: () => view.setZoom(1) }, pct),
      btn(t('Zoom avant (+)'), 'plus', () => view.setZoom(stepZoom(view.zoom, 1, view.min, view.max)), view.zoom >= view.max),
      view.pages > 1 ? [
        h('span', { class: 'sep' }),
        btn(t('Page précédente (Page ↑)'), 'up', () => view.goTo(view.page - 1), view.page <= 1),
        h('span', { class: 'page-val' }, `${view.page} / ${view.pages}`),
        btn(t('Page suivante (Page ↓)'), 'down', () => view.goTo(view.page + 1), view.page >= view.pages),
      ] : null].flat().filter(Boolean))
  }
  view.paintBar()
  return bar
}

// Ctrl + molette (et pincement du pavé tactile) : zoom autour du pointeur.
function wheelZoom(el, view) {
  el.addEventListener('wheel', ev => {
    if (!ev.ctrlKey && !ev.metaKey) return
    ev.preventDefault()
    view.setZoom(clampZoom(view.zoom * Math.exp(-ev.deltaY * 0.0025), view.min, view.max), ev)
  }, { passive: false })
}

async function renderPdf(bytes, box, pv) {
  pdfjs ??= await import('./vendor/pdf.min.mjs')
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise // pas de code généré à partir du PDF
  if (S.preview !== pv) return
  const main = $('main')
  const first = (await doc.getPage(1)).getViewport({ scale: 1 })
  const ratio0 = first.height / first.width
  const stack = h('div', { class: 'pdf-stack' })
  const scroller = h('div', { class: 'pdf-scroll' }, stack)
  box.className = 'viewer pages'
  box.replaceChildren(scroller)
  const fitWidth = () => Math.max(200, box.clientWidth || 300)
  const slots = []
  for (let i = 1; i <= doc.numPages; i++) {
    const slot = h('div', { class: 'pdf-page', 'data-page': i, 'aria-label': t('Page {n}', { n: i }) })
    slot.ratio = ratio0
    slots.push(slot)
  }
  stack.append(...slots)
  const view = { kind: 'pdf', zoom: 1, min: 0.5, max: 4, page: 1, pages: doc.numPages }
  pv.view = view
  const visible = new Set()
  let generation = 0
  const layout = () => {
    const w = Math.round(fitWidth() * view.zoom)
    stack.style.width = `${w}px`
    for (const s of slots) s.style.height = `${Math.round(w * s.ratio)}px`
  }
  async function draw(slot) {
    const i = Number(slot.dataset.page)
    const gen = generation
    if (slot.drawn === gen) return
    slot.drawn = gen
    const page = await doc.getPage(i)
    if (gen !== generation || S.preview !== pv || !visible.has(slot)) { if (slot.drawn === gen) slot.drawn = -1; return }
    const base = page.getViewport({ scale: 1 })
    if (Math.abs(base.height / base.width - slot.ratio) > 0.001) { slot.ratio = base.height / base.width; layout() }
    const cssW = Math.round(fitWidth() * view.zoom)
    let scale = (cssW / base.width) * (window.devicePixelRatio || 1)
    const maxPx = 16e6 // plafond mémoire par page
    if (base.width * base.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (base.width * base.height))
    const vp = page.getViewport({ scale })
    const c = h('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height) })
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.catch(() => {})
    if (gen !== generation || S.preview !== pv) return
    slot.replaceChildren(c)
  }
  // Pages dessinées à l'approche, effacées quand elles s'éloignent (mémoire bornée).
  const io = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (en.isIntersecting) { visible.add(en.target); draw(en.target) }
      else { visible.delete(en.target); en.target.replaceChildren(); en.target.drawn = -1 }
    }
  }, { root: main, rootMargin: '900px 300px' })
  slots.forEach(s => io.observe(s))
  let redrawTimer
  const redraw = () => { clearTimeout(redrawTimer); redrawTimer = setTimeout(() => { generation++; visible.forEach(draw) }, 140) }
  const headH = () => $('pv-head')?.offsetHeight ?? 0
  const trackPage = () => {
    const top = main.getBoundingClientRect().top + headH() + main.clientHeight * 0.3
    let cur = 1
    for (const s of slots) { if (s.getBoundingClientRect().top <= top) cur = Number(s.dataset.page); else break }
    if (cur !== view.page) { view.page = cur; view.paintBar() }
  }
  let raf = 0
  const onScroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; trackPage() }) }
  main.addEventListener('scroll', onScroll)
  view.goTo = n => {
    const s = slots[Math.min(slots.length, Math.max(1, n)) - 1]
    main.scrollTop += s.getBoundingClientRect().top - main.getBoundingClientRect().top - headH() - 8
  }
  view.setZoom = (z, at) => {
    if (z === view.zoom) return
    // Garde sous le pointeur (ou au centre) le même point du document.
    const mr = main.getBoundingClientRect(), sr = scroller.getBoundingClientRect(), st = stack.getBoundingClientRect()
    const ax = at ? at.clientX : sr.left + sr.width / 2
    const ay = at ? at.clientY : mr.top + headH() + (mr.height - headH()) / 2
    const fx = (ax - st.left) / st.width, fy = (ay - st.top) / st.height
    view.zoom = z
    stack.classList.toggle('zoomed', z > 1)
    layout()
    const st2 = stack.getBoundingClientRect()
    scroller.scrollLeft += st2.left + fx * st2.width - ax
    main.scrollTop += st2.top + fy * st2.height - ay
    view.paintBar()
    redraw()
  }
  wheelZoom(scroller, view)
  stack.addEventListener('dblclick', ev => view.setZoom(view.zoom > 1 ? 1 : 2, ev))
  // Zoomé : on déplace la page en la faisant glisser (les deux axes).
  let drag = null
  stack.addEventListener('pointerdown', ev => {
    if (view.zoom <= 1 || ev.button !== 0 || ev.pointerType === 'touch') return
    drag = { x: ev.clientX, y: ev.clientY, l: scroller.scrollLeft, t: main.scrollTop }
    stack.setPointerCapture(ev.pointerId); stack.classList.add('grabbing')
  })
  stack.addEventListener('pointermove', ev => { if (drag) { scroller.scrollLeft = drag.l - (ev.clientX - drag.x); main.scrollTop = drag.t - (ev.clientY - drag.y) } })
  const endDrag = () => { drag = null; stack.classList.remove('grabbing') }
  stack.addEventListener('pointerup', endDrag); stack.addEventListener('pointercancel', endDrag)
  let lastW = 0
  const ro = new ResizeObserver(() => { const w = fitWidth(); if (w !== lastW) { lastW = w; layout(); redraw() } })
  ro.observe(box)
  pv.cleanup = () => { io.disconnect(); ro.disconnect(); main.removeEventListener('scroll', onScroll); clearTimeout(redrawTimer); doc.destroy() }
  layout()
  box.after(viewerBar(view))
  pv.pages = doc.numPages
  renderPreviewHead()
}

// Image : ajustée par défaut, zoom jusqu'à 600 %, déplacement à la souris quand elle dépasse.
function renderImage(url, box, pv) {
  const img = h('img', { src: url, alt: pv.entry.name, draggable: 'false' })
  img.addEventListener('error', () => {
    if (S.preview !== pv) return
    box.className = 'viewer'
    box.replaceChildren(h('div', { class: 'pv-big' }, icon('image'), h('span', {}, t('Ce format d\'image ne s\'affiche pas ici. Téléchargez-la ou joignez-la au message.'))))
    box.nextElementSibling?.classList.contains('zoombar') && box.nextElementSibling.remove()
    pv.view = null
  })
  const pane = h('div', { class: 'img-pane' }, img)
  box.className = 'viewer zoomable'
  box.replaceChildren(pane)
  const view = { kind: 'image', zoom: 1, min: 1, max: 6, page: 1, pages: 1 }
  pv.view = view
  view.setZoom = (z, at) => {
    if (z === view.zoom) return
    const r = pane.getBoundingClientRect(), ir = img.getBoundingClientRect()
    const ax = at ? at.clientX : r.left + r.width / 2, ay = at ? at.clientY : r.top + r.height / 2
    const fx = (ax - ir.left) / ir.width, fy = (ay - ir.top) / ir.height
    view.zoom = z
    box.classList.toggle('zoomed', z > 1)
    img.style.width = z > 1 ? `${z * 100}%` : ''
    const ir2 = img.getBoundingClientRect()
    pane.scrollLeft += ir2.left + fx * ir2.width - ax
    pane.scrollTop += ir2.top + fy * ir2.height - ay
    view.paintBar()
  }
  view.goTo = () => {}
  wheelZoom(pane, view)
  img.addEventListener('dblclick', ev => view.setZoom(view.zoom > 1 ? 1 : 2.5, ev))
  let drag = null
  pane.addEventListener('pointerdown', ev => {
    if (view.zoom <= 1 || ev.button !== 0) return
    drag = { x: ev.clientX, y: ev.clientY, l: pane.scrollLeft, t: pane.scrollTop }
    pane.setPointerCapture(ev.pointerId); pane.classList.add('grabbing')
  })
  pane.addEventListener('pointermove', ev => { if (drag) { pane.scrollLeft = drag.l - (ev.clientX - drag.x); pane.scrollTop = drag.t - (ev.clientY - drag.y) } })
  const end = () => { drag = null; pane.classList.remove('grabbing') }
  pane.addEventListener('pointerup', end); pane.addEventListener('pointercancel', end)
  box.after(viewerBar(view))
}

async function loadPreviewBody(pv) {
  const e = pv.entry
  const box = $('viewer')
  if (!box) return
  const progress = h('div', { class: 'progress' }, h('div', { style: 'width:0%' }))
  const loading = (label, withBar) => box.replaceChildren(h('div', { class: 'loading' }, h('span', {}, label), withBar ? progress : null))
  const setP = f => { progress.firstChild.style.width = `${Math.round(f * 100)}%` }
  try {
    if (pv.kind === 'pdf') {
      loading(t('Chargement du PDF…'), true)
      const bytes = await loadBytes(e, setP)
      if (S.preview !== pv) return
      await renderPdf(bytes, box, pv)
    } else if (pv.kind === 'image' || pv.kind === 'video' || pv.kind === 'audio') {
      loading(pv.kind === 'image' ? t('Chargement de l\'image…') : t('Chargement du média…'), true)
      const bytes = await loadBytes(e, setP)
      if (S.preview !== pv) return
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(e) }))
      pv.url = url
      if (pv.kind === 'image') { renderImage(url, box, pv); return }
      box.className = 'viewer'
      box.replaceChildren(pv.kind === 'video' ? h('video', { src: url, controls: true, playsinline: true }) : h('audio', { src: url, controls: true }))
    } else if (pv.kind === 'text') {
      loading(t('Chargement de l\'aperçu…'))
      const d = await req('fb.preview', { source: e.source, ref: e.ref }, 60000)
      if (S.preview !== pv) return
      box.className = 'viewer text'
      if (d.kind === 'markdown') box.replaceChildren(h('div', { class: 'md', html: markdownToHtml(d.text) }))
      else if (d.language === 'csv') {
        const rows = csvRows(d.text)
        box.replaceChildren(h('div', { class: 'viewer-wrap' }, h('table', { class: 'csv' }, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))))
      } else box.replaceChildren(h('pre', {}, d.text ?? ''))
      if (d.note) box.append(h('div', { class: 'note' }, d.note))
    } else if (pv.kind === 'thumb') {
      loading(t('Chargement de la miniature…'))
      const thumb = await getThumb(e)
      if (S.preview !== pv) return
      box.className = 'viewer'
      if (e.source === 'gdrive') { renderDriveThumb(e, thumb, box); return }
      box.replaceChildren(thumb ? h('img', { src: thumb, alt: t('Miniature de {name}', { name: e.name }) }) : bigIcon(e, t('Pas d\'aperçu disponible.')))
      box.append(h('div', { class: 'note' }, t('{type} trop lourd pour l\'aperçu complet ({size}) : {action}.', {
        type: typeLabel(e), size: size(e.size), action: e.link ? t('ouvrez-le dans {source}', { source: SOURCE_NAME[e.source] }) : t('téléchargez-le'),
      })))
    } else {
      box.className = 'viewer'
      box.replaceChildren(bigIcon(e, e.kind === 'dir' ? t('Dossier') : t('Pas d\'aperçu pour ce type de fichier.')))
    }
  } catch (err) {
    if (S.preview !== pv) return
    box.className = 'viewer'
    box.replaceChildren(bigIcon(e, t('Aperçu impossible : {error}', { error: message(err) })))
  }
}
// Google Drive : grande miniature ; une vidéo se lit dans Drive (le contenu ne passe pas par Executor).
function renderDriveThumb(e, thumb, box) {
  const t0 = typeOf(e)
  const dur = duration(durations.get(keyOf(e)))
  const open = () => e.link && openExternal(e.link)
  if (thumb && t0 === 'image') { renderImage(thumb, box, S.preview); return }
  box.replaceChildren(thumb
    ? h('button', { class: 'drive-thumb', title: t0 === 'video' ? t('Lire dans Google Drive') : t('Ouvrir dans Google Drive'), onclick: open },
      h('img', { src: thumb, alt: t('Image de {name}', { name: e.name }) }),
      t0 === 'video' ? h('span', { class: 'play' }, icon('play')) : null,
      dur ? h('span', { class: 'dur' }, dur) : null)
    : bigIcon(e, t('Pas d\'aperçu disponible.')))
  box.append(h('div', { class: 'note' },
    t0 === 'video' ? (dur ? t('Vidéo de {dur} : la lecture se fait dans Google Drive. « Télécharger » l\'enregistre sur ce PC.', { dur })
      : t('Vidéo : la lecture se fait dans Google Drive. « Télécharger » l\'enregistre sur ce PC.'))
      : t('Aperçu réduit : le fichier complet s\'ouvre dans Google Drive.')))
}
const bigIcon = (e, text) => h('div', { class: 'pv-big' }, icon(TYPE_ICON[typeOf(e)] ?? 'file', `t-${typeOf(e)}`), h('span', {}, text))

// Miniatures kDrive : à la demande, trois à la fois, gardées en mémoire.
const thumbQueue = []
let thumbRunning = 0
function getThumb(e) {
  const key = keyOf(e)
  if (thumbs.has(key)) return Promise.resolve(thumbs.get(key))
  return new Promise(resolve => { thumbQueue.push({ e, key, resolve }); pumpThumbs() })
}
function pumpThumbs() {
  while (thumbRunning < 3 && thumbQueue.length) {
    const { e, key, resolve } = thumbQueue.shift()
    if (thumbs.has(key)) { resolve(thumbs.get(key)); continue }
    thumbRunning++
    req('fb.thumb', { source: e.source, ref: e.ref }, 30000)
      .then(t => {
        const url = t.data ? `data:${t.mime};base64,${t.data}` : null
        if (t.duration) durations.set(key, t.duration)
        thumbs.set(key, url); resolve(url)
      })
      .catch(() => { thumbs.set(key, null); resolve(null) })
      .finally(() => { thumbRunning--; pumpThumbs() })
  }
}
const thumbObserver = new IntersectionObserver(items => {
  for (const it of items) {
    if (!it.isIntersecting) continue
    thumbObserver.unobserve(it.target)
    const e = it.target.__entry
    getThumb(e).then(url => { if (url && it.target.isConnected) it.target.replaceChildren(h('img', { src: url, alt: '' })) })
  }
}, { rootMargin: '120px' })

// ---------- Actions ----------
const drivesUI = createDrivesUI({
  h, icon, req, toast, message, openExternal: url => openExternal(url),
  afterChange: id => afterDrivesChange(id),
  rerender: () => { if (S.tab === 'drives' && !S.preview && !inSearch()) renderMain() },
})
async function openExternal(url) {
  try {
    const r = await orca.shell.openExternal(url)
    if (r && r.opened === false) toast(t('Ouverture annulée.'))
  } catch (err) { toast(message(err), true) }
}
async function download(e) {
  const pv = S.preview
  let url = pv?.key === keyOf(e) ? pv.dl : null
  if (e.source === 'gdrive') url = e.downloadLink ?? null
  if (!url) {
    try { url = (await req('fb.download', { source: e.source, ref: e.ref })).url } catch (err) { toast(message(err), true); return }
  }
  if (!url) { toast(t('Pas d\'adresse de téléchargement pour ce fichier.'), true); return }
  await openExternal(url)
  toast(t('Téléchargement de « {name} » lancé dans votre navigateur.', { name: e.name }))
}
async function share(e, create = false) {
  const pv = S.preview
  pv.share = { step: 'working' }
  renderPreviewHead()
  try {
    const r = await req('fb.share', { source: e.source, ref: e.ref, create: create || undefined })
    pv.share = r.link ? { step: 'done', link: r.link } : { step: 'ask' }
  } catch (err) { pv.share = { step: 'ask', error: message(err) } }
  if (S.preview === pv) renderPreviewHead()
}
// Dossiers des workspaces d'Orca : le bouton « éditeur » n'apparaît que pour leurs fichiers.
function inWorkspace(path) {
  if (!path || /(^|[\\/])\.\.([\\/]|$)/.test(path)) return false
  return (S.editorRoots ?? []).some(r => path === r || path.startsWith(r.replace(/\/+$/, '') + '/'))
}
async function loadEditorRoots() {
  try { S.editorRoots = (await req('fb.editorRoots')).roots } catch { S.editorRoots = [] }
  if (S.preview) renderPreviewHead()
}
async function openInOrca(e) {
  const r = await req('fb.openInOrca', { path: e.path ?? e.ref }).catch(err => ({ opened: false, reason: message(err) }))
  toast(r.opened ? t('« {name} » ouvert dans Orca.', { name: e.name }) : r.reason ?? t('Impossible d\'ouvrir ce fichier dans Orca.'), !r.opened)
}

// =====================================================================================
// Dessin
// =====================================================================================

function render() {
  renderTop()
  renderMain()
  renderTray()
}

function renderTop() {
  const top = $('top')
  if (!S.status?.configured) { top.replaceChildren(); top.style.display = 'none'; return }
  top.style.display = ''
  let input = $('q')
  if (!input) {
    input = h('input', { id: 'q', type: 'search', placeholder: t('Rechercher'), 'aria-label': t('Rechercher'), autocomplete: 'off', spellcheck: 'false' })
    let timer = null
    input.addEventListener('input', () => {
      S.query = input.value
      clearTimeout(timer)
      if (!S.query.trim()) { clearSearch(); return }
      if (S.query.trim().length >= 2) timer = setTimeout(runSearch, 450)
    })
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { clearTimeout(timer); runSearch() }
      if (ev.key === 'Escape') { clearSearch(); $('main').focus() }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(1, true) }
    })
  }
  const scope = searchScope()
  const scopeBtn = h('button', {
    class: 'scope', title: S.tab === 'home' ? t('Depuis l\'accueil, la recherche couvre toutes les sources') : t('Changer la portée de la recherche'),
    onclick: () => { if (S.tab === 'home') return; S.scope = S.scope === 'all' ? 'tab' : 'all'; renderTop(); if (S.query.trim()) runSearch() },
  }, h('span', { class: 'scope-label' }, scope === 'all' ? t('Partout') : t('Dans {name}', { name: SOURCE_SHORT[scope] ?? scope })), S.tab === 'home' ? null : icon('down'))
  const names = SOURCES.filter(x => capsOf(x).search).map(x => SOURCE_SHORT[x])
  input.placeholder = scope === 'all'
    ? t('Rechercher dans {where}', { where: names.length > 1 ? t('{list} et {last}', { list: names.slice(0, -1).join(', '), last: names.at(-1) }) : names[0] ?? t('les fichiers') })
    : t('Rechercher dans {where}', { where: SOURCE_NAME[scope] })
  const clear = S.query ? h('button', { class: 'icon-btn', 'aria-label': t('Effacer la recherche'), title: t('Effacer'), style: 'width:22px;height:22px', onclick: () => clearSearch() }, icon('x')) : null
  const search = h('div', { class: 'search' }, icon('search'), input, clear, scopeBtn)
  const all = ['home', ...SOURCES]
  const tab = x => h('button', {
      class: `tab${x === 'drives' ? ' tab-drives' : ''}`, role: 'tab', 'aria-selected': String(S.tab === x),
      title: x === 'home' ? t('Accueil') : x === 'drives' ? t('Drives : ajouter, organiser') : SOURCE_NAME[x] ?? x,
      onclick: () => switchTab(x),
    }, tabIcon(x), x === 'drives' ? null : h('span', { class: 'tab-label' }, tabLabel(x)))
  // Le bouton « Drives » reste visible à droite, même quand les onglets défilent.
  const tabs = h('div', { class: 'tabs-row' },
    h('div', { class: `tabs${all.length > 4 ? ' many' : ''}`, role: 'tablist', 'aria-label': t('Source') }, all.map(tab)),
    tab('drives'))
  // Redessiner déplace le champ : on lui rend le focus et la position du curseur.
  const focused = document.activeElement === input
  const caret = focused ? [input.selectionStart, input.selectionEnd] : null
  top.replaceChildren(search, tabs)
  if (focused) { input.focus(); try { input.setSelectionRange(...caret) } catch { /* type search */ } }
}

function saveScroll() {
  const k = mainKey()
  if (k) scrolls.set(k, $('main').scrollTop)
}
const mainKey = () => (S.preview ? null : inSearch() ? 'search' : `list:${S.tab}`)

function renderMain() {
  const main = $('main')
  if (!S.status) { main.replaceChildren(skeleton(6)); return }
  if (!S.status.configured) { main.replaceChildren(setupView()); return }
  if (S.preview) { renderPreview(); return }
  const k = mainKey()
  const keep = k && main.dataset.view === k ? main.scrollTop : scrolls.get(k) ?? 0
  main.dataset.view = k
  const parts = [...banners()]
  if (inSearch()) parts.push(...searchView())
  else if (S.tab === 'home') parts.push(...homeView())
  else if (S.tab === 'drives') parts.push(...drivesUI.view())
  else parts.push(...sourceView(S.tab))
  main.replaceChildren(...parts)
  main.scrollTop = keep
  if (S.focus >= 0) highlightFocus()
}

const skeleton = n => h('div', { class: 'skeleton', 'aria-label': t('Chargement') }, Array.from({ length: n }, () => h('div')))

function banners() {
  const out = []
  const s = S.status
  if (!s.ok || !S.conn.ok) {
    const reason = !s.ok ? s.reason : S.conn.reason
    const [title, body] = {
      bad_key: [t('Clé refusée par le VPS'), t('L\'adresse enregistrée n\'est plus valable : collez la nouvelle.')],
      service_down: [t('Serveur Fichiers arrêté'), t('Sur le VPS : systemctl --user start file-browser-panel')],
      slow: [t('Le VPS répond lentement'), t('Réessayez dans un instant.')],
    }[reason] ?? [t('VPS injoignable'), t('Vérifiez que Tailscale est connecté sur ce PC.')]
    out.push(h('div', { class: `banner ${reason === 'bad_key' ? 'bad' : 'warn'}` }, h('b', {}, title), h('span', {}, body),
      h('div', { class: 'acts' }, h('button', { class: 'btn small', onclick: refreshStatus }, icon('refresh'), t('Réessayer')),
        h('button', { class: 'btn small', disabled: S.auto.busy, onclick: autoConnect }, icon('link'), S.auto.busy ? t('Recherche…') : t('Reconnecter automatiquement')),
        h('button', { class: 'btn small ghost', onclick: forget }, t('Changer d\'adresse'))),
      S.auto.error ? h('span', { class: 'err' }, S.auto.error) : null))
  }
  if (s.ok && s.update) {
    // L'empreinte vient du serveur (par 127.0.0.1, https ou Tailscale) : le zip téléchargé est vérifié avant d'être installé.
    const sha = /^[0-9a-f]{64}$/.test(String(s.updateSha ?? '')) ? s.updateSha : null
    const cmd = sha
      ? `$d = "$env:USERPROFILE\\orca-plugins"; $z = "$d\\fichiers.zip"; Invoke-WebRequest -UseBasicParsing ${s.origin}/plugin.zip -OutFile $z; if ((Get-FileHash $z -Algorithm SHA256).Hash -ne '${sha.toUpperCase()}') { Remove-Item $z; throw 'Empreinte incorrecte' }; Expand-Archive -Force $z $d; Remove-Item $z; orca plugin update local.file-browser`
      : null
    out.push(h('details', { class: 'banner info' }, h('summary', {}, h('b', {}, t('Mise à jour du plugin disponible ({version})', { version: s.update }))),
      cmd ? [h('span', {}, t('Dans PowerShell sur ce PC :')), h('div', { class: 'cmd' }, cmd)] : h('span', {}, t('Mettez le plugin à jour depuis Orca (Réglages › Plugins).'))))
  }
  if (S.selection.items.length && S.agents.others.length && !S.agents.supported.length) {
    out.push(h('div', { class: 'banner warn' }, h('b', {}, t('{agents} ne reçoit pas les fichiers joints', { agents: S.agents.others.join(', ') })),
      h('span', {}, t('Seuls Claude Code et Antigravity les reçoivent.'))))
  }
  return out
}

// Une ligne de fichier : case pour joindre, icône ou miniature, nom et détails.
function rowEl(e, { showSource = false, index = -1 } = {}) {
  const key = keyOf(e)
  const on = attached().has(key)
  const ty = typeOf(e)
  const meta = []
  if (showSource) meta.push(SOURCE_SHORT[e.source] ?? e.source)
  if (showSource || e.match) { const loc = e.match === 'content' ? t('trouvé dans le contenu') : shortLocation(e); if (loc) meta.push(loc) }
  if (e.kind === 'file' && e.size != null) meta.push(size(e.size))
  if (e.modified && !e.virtual) meta.push(ago(e.modified))
  const ico = h('span', { class: `ico t-${ty}` }, icon(e.virtual ? (e.ref.endsWith(':shared') ? 'link' : 'drive') : TYPE_ICON[ty] ?? 'file'))
  if (e.source === 'kdrive' && ['image', 'video', 'pdf'].includes(ty)) {
    const known = thumbs.get(key)
    if (known) ico.replaceChildren(h('img', { src: known, alt: '' }))
    else if (known === undefined) { ico.__entry = e; queueMicrotask(() => thumbObserver.observe(ico)) }
  }
  const box = h('button', {
    class: 'box', role: 'checkbox', 'aria-checked': String(on), 'aria-label': t('Joindre {name}', { name: e.name }), title: on ? t('Retirer du message') : t('Joindre au message'),
    onclick: ev => { ev.stopPropagation(); toggleAttach(e) },
  }, h('span', { html: on ? svg('check') : '' }))
  const row = h('div', {
    class: `row${on ? ' on' : ''}${e.virtual ? ' virtual' : ''}`, 'data-key': key, 'data-index': index, role: 'option', 'aria-selected': 'false',
    title: e.kind === 'dir' ? t('Ouvrir le dossier') : t('Aperçu'),
    onclick: () => activate(e),
    ondblclick: ev => { if (e.kind !== 'dir') { ev.preventDefault(); toggleAttach(e) } },
  }, box, ico, h('div', { class: 'txt' }, h('div', { class: 'name' }, e.name), meta.length ? h('div', { class: 'meta' }, meta.join(' · ')) : null),
  e.kind === 'dir' || e.virtual ? icon('right', 'go') : h('span'))
  row.__entry = e
  return row
}
function activate(e) {
  if (e.kind === 'dir' || e.virtual) { clearSearch(false); openFolder(e.source, e.ref) }
  else openPreview(e)
}

function sortMenu(kind) {
  const current = kind === 'search' ? S.sortSearch : S.sortList
  const wrap = h('div', { class: 'menu-wrap' })
  const btn = h('button', { class: 'icon-btn', 'aria-label': t('Trier et filtrer'), title: t('Trier : {label}', { label: SORTS[current].label }), 'aria-haspopup': 'menu',
    onclick: ev => { ev.stopPropagation(); S.menu = S.menu === kind ? null : kind; renderMain() } }, icon('sort'))
  wrap.append(btn)
  if (S.menu === kind) {
    const choose = fn => ev => { ev.stopPropagation(); fn(); S.menu = null; savePrefs(); renderMain() }
    const opt = (label, active, fn) => h('button', { role: 'menuitemradio', 'aria-checked': String(active), onclick: choose(fn) },
      h('span', { class: 'tick', html: active ? svg('check') : '' }), label)
    const menu = h('div', { class: 'menu', role: 'menu' }, h('h6', {}, t('Trier')),
      Object.entries(SORTS).filter(([k, v]) => kind === 'search' || !v.searchOnly).map(([k, v]) =>
        opt(v.label, current === k, () => { if (kind === 'search') S.sortSearch = k; else S.sortList = k })),
      h('hr'), h('h6', {}, t('Afficher')),
      [['all', t('Tout')], ['dirs', t('Dossiers seulement')], ['files', t('Fichiers seulement')]].map(([k, label]) => opt(label, S.filter === k, () => { S.filter = k })),
      kind === 'search' ? [h('hr'), h('h6', {}, t('Chercher dans')), opt(t('Les noms seulement'), !S.contentMatches, () => { S.contentMatches = false }),
        opt(t('Les noms et le contenu des fichiers'), S.contentMatches, () => { S.contentMatches = true })] : null)
    wrap.append(menu)
  }
  return wrap
}
document.addEventListener('click', () => { if (S.menu) { S.menu = null; renderMain() } })

function sourceView(source) {
  const l = S.listings[source]
  const err = S.errors[source]
  const out = []
  const crumbs = l?.crumbs?.length ? l.crumbs : l ? [{ label: l.name ?? SOURCE_NAME[source], where: l.where }] : []
  // Étroit : « … » (remonte d'un cran de plus), le dossier parent, puis le dossier courant.
  const shown = crumbs.length > 2 ? [{ label: '…', where: crumbs[crumbs.length - 3].where, title: crumbs.slice(0, -2).map(c => c.label).join(' › ') }, ...crumbs.slice(-2)] : crumbs
  const crumbEls = []
  shown.forEach((c, i) => {
    if (i) crumbEls.push(h('span', { class: 'sep' }, '›'))
    crumbEls.push(i === shown.length - 1 ? h('span', { class: 'here', title: c.label }, c.label)
      : h('button', { title: c.title ?? c.label, onclick: () => openFolder(source, c.where === 'accounts' ? undefined : c.where) }, c.label))
  })
  const entries = l ? sortEntries(filterEntries(l.entries, S.filter), S.sortList) : []
  out.push(h('div', { class: 'bar' },
    h('button', { class: 'icon-btn', 'aria-label': t('Dossier parent'), title: t('Dossier parent'), disabled: !l?.parent,
      onclick: () => openFolder(source, l.parent === 'accounts' ? undefined : l.parent) }, icon('arrowUp')),
    h('div', { class: 'crumbs' }, crumbEls.length ? crumbEls : h('span', { class: 'here' }, SOURCE_NAME[source])),
    sortMenu('list'),
    h('button', { class: 'icon-btn', 'aria-label': t('Actualiser'), title: t('Actualiser'), onclick: () => openFolder(source, S.where[source] || undefined, { fresh: true }) },
      icon('refresh', S.loading[source] ? 'spin' : ''))))
  if (err) out.push(h('div', { class: 'banner bad' }, h('b', {}, t('{source} indisponible', { source: SOURCE_NAME[source] })), h('span', {}, err),
    h('div', { class: 'acts' }, h('button', { class: 'btn small', onclick: () => openFolder(source, S.where[source] || undefined) }, icon('refresh'), t('Réessayer')))))
  if (!l && S.loading[source]) { out.push(skeleton(8)); return out }
  if (!l) return out
  if (!entries.length) {
    out.push(h('div', { class: 'empty' }, icon('folder'), h('b', {}, l.entries.length ? t('Rien avec ce filtre') : t('Dossier vide')),
      l.entries.length ? h('button', { class: 'btn small', onclick: () => { S.filter = 'all'; savePrefs(); renderMain() } }, t('Tout afficher')) : null))
    return out
  }
  out.push(h('div', { class: 'rows', role: 'listbox', 'aria-label': t('Contenu de {name}', { name: l.name ?? SOURCE_NAME[source] }) }, entries.map((e, i) => rowEl(e, { index: i }))))
  if (l.next) out.push(h('div', { class: 'note' }, h('button', { class: 'btn small', onclick: () => loadMore(source), disabled: S.loadingMore }, S.loadingMore ? t('Chargement…') : t('Charger la suite du dossier'))))
  if (l.truncated) out.push(h('div', { class: 'note' }, t('Dossier très grand : seuls les 5 000 premiers éléments sont listés. Utilisez la recherche.')))
  return out
}

function searchView() {
  const out = []
  if (S.searching && !S.results) { out.push(skeleton(6)); return out }
  if (S.searchError) { out.push(h('div', { class: 'banner bad' }, h('b', {}, t('Recherche impossible')), h('span', {}, S.searchError))); return out }
  const r = S.results
  // kDrive et Drive cherchent aussi dans le texte des fichiers : ces résultats-là sont masqués par défaut.
  const byContent = r.entries.filter(e => e.match === 'content')
  const pool = S.contentMatches ? r.entries : r.entries.filter(e => e.match !== 'content')
  const entries = sortEntries(filterEntries(pool, S.filter), S.sortSearch, { dirsFirst: S.sortSearch !== 'relevance' })
  out.push(h('div', { class: 'bar' },
    h('div', { class: 'crumbs' }, h('span', { class: 'here' }, `${plural(entries.length, t('résultat'), t('résultats'))} ${r.scope === 'all' ? t('partout') : t('dans {source}', { source: SOURCE_NAME[r.scope] })}`)),
    S.searching ? icon('spinner', 'spin') : null,
    sortMenu('search'),
    h('button', { class: 'icon-btn', 'aria-label': t('Fermer la recherche'), title: t('Fermer la recherche'), onclick: () => clearSearch() }, icon('x'))))
  for (const e of r.errors) out.push(h('div', { class: 'note' }, e))
  if (byContent.length) {
    out.push(h('div', { class: 'note' }, S.contentMatches
      ? h('span', {}, t('Dont {n} trouvés dans le contenu. ', { n: byContent.length }), h('button', { class: 'btn small ghost', onclick: () => { S.contentMatches = false; savePrefs(); renderMain() } }, t('Noms seulement')))
      : h('span', {}, t('Recherche dans les noms. {count} « {query} » dans leur texte. ', { count: plural(byContent.length, t('autre fichier contient'), t('autres fichiers contiennent')), query: r.query }),
        h('button', { class: 'btn small ghost', onclick: () => { S.contentMatches = true; savePrefs(); renderMain() } }, t('Les afficher')))))
  }
  if (!entries.length) {
    out.push(h('div', { class: 'empty' }, icon('search'), h('b', {}, t('Aucun résultat pour « {query} »', { query: r.query })),
      r.scope !== 'all' ? h('button', { class: 'btn small', onclick: () => { S.scope = 'all'; renderTop(); runSearch() } }, t('Chercher partout')) : null))
    return out
  }
  out.push(h('div', { class: 'rows', role: 'listbox', 'aria-label': t('Résultats') }, entries.map((e, i) => rowEl(e, { showSource: r.scope === 'all', index: i }))))
  if (r.truncated) out.push(h('div', { class: 'note' }, t('Premiers résultats seulement : précisez la recherche.')))
  // Résultats tirés de l'index du drive sur le serveur (noms et chemins, plus récents d'abord).
  if (r.index?.refreshedAt) out.push(h('div', { class: 'note' }, t('Index du serveur, mis à jour {ago}.', { ago: ago(r.index.refreshedAt) })))
  if (r.scope !== 'all') out.push(h('div', { class: 'note' }, h('button', { class: 'btn small ghost', onclick: () => { S.scope = 'all'; renderTop(); runSearch() } }, icon('search'), t('Chercher aussi dans les autres sources'))))
  return out
}

function homeView() {
  const out = []
  if (S.homeError) {
    out.push(h('div', { class: 'banner bad' }, h('b', {}, t('Accueil indisponible')), h('span', {}, S.homeError),
      h('div', { class: 'acts' }, h('button', { class: 'btn small', onclick: loadHome }, icon('refresh'), t('Réessayer')))))
    return out
  }
  if (!S.home) { out.push(skeleton(7)); return out }
  const hm = S.home
  if (hm.favorites.length) out.push(h('div', { class: 'section' }, t('Favoris kDrive')), h('div', { class: 'rows' }, hm.favorites.map(e => rowEl(e, { showSource: true }))))
  out.push(h('div', { class: 'section' }, t('Modifiés récemment')))
  out.push(hm.recents.length ? h('div', { class: 'rows' }, hm.recents.map(e => rowEl(e, { showSource: true }))) : h('div', { class: 'note' }, t('Rien de récent.')))
  if (hm.sent.length) {
    out.push(h('div', { class: 'section' }, t('Derniers envois')), h('div', { class: 'rows' }, hm.sent.map(d => h('div', { class: 'row', style: 'grid-template-columns: 30px minmax(0,1fr) auto' },
      h('span', { class: 'ico', style: 'color: var(--ok)' }, icon('check')),
      h('div', { class: 'txt' }, h('div', { class: 'name' }, d.names.join(' · ') + (d.count > d.names.length ? ` +${d.count - d.names.length}` : '')),
        h('div', { class: 'meta' }, `${d.agent}${d.where ? ` · ${d.where}` : ''} · ${ago(Date.parse(d.at))}`)),
      h('button', { class: 'btn small ghost', title: t('Joindre à nouveau ces fichiers'), onclick: () => change('restore', undefined, d.at) }, icon('plus'), t('Rejoindre'))))))
  }
  for (const e of hm.errors) out.push(h('div', { class: 'note' }, t('{source} : {error}', { source: SOURCE_NAME[e.source], error: e.message })))
  out.push(h('details', { class: 'help' }, h('summary', {}, t('Comment ça marche ?')),
    h('ol', {}, h('li', {}, t('Cochez un fichier pour le joindre, ou ouvrez-le pour voir son aperçu.')),
      h('li', {}, t('Écrivez votre message à Claude Code ou Antigravity : les fichiers cochés partent avec lui, une seule fois.')),
      h('li', {}, t('La barre d\'état d\'Orca rappelle ce qui est joint. Les fichiers kDrive et Google Docs sont copiés sur le VPS dès qu\'on les joint : l\'agent les lit directement.')))))
  out.push(h('div', { class: 'foot' }, h('span', {}, `${t('Fichiers')} ${S.status.version ?? ''} · ${(S.status.origin ?? '').replace(/^https?:\/\//, '')}`),
    h('button', { class: 'btn small ghost', onclick: forget }, icon('settings'), t('Changer d\'adresse'))))
  return out
}

function setupView() {
  const s = S.status
  const input = h('input', { id: 'link', type: 'password', placeholder: 'http://…:8010/?k=…', value: S.link, autocomplete: 'off',
    oninput: ev => { S.link = ev.target.value; S.linkError = null }, onkeydown: ev => { if (ev.key === 'Enter') connect() } })
  return h('div', { class: 'setup' },
    h('h1', {}, t('Relier Fichiers à votre serveur')),
    h('p', {}, t('Le panneau affiche vos drives (kDrive, Google Drive, Koofr, OneDrive, dossiers du serveur…). Ce que vous joignez part avec votre prochain message à Claude Code ou Antigravity.')),
    s?.reason === 'bad_key' ? h('div', { class: 'banner warn' }, h('b', {}, t('L\'adresse enregistrée ne fonctionne plus')), h('span', {}, t('La clé a changé sur le serveur : reliez-vous à nouveau.'))) : null,
    h('div', { class: 'auto' },
      h('button', { class: 'btn primary', disabled: S.auto.busy, onclick: autoConnect }, icon(S.auto.busy ? 'spinner' : 'link', S.auto.busy ? 'spin' : ''), S.auto.busy ? t('Recherche du serveur…') : t('Connexion automatique')),
      h('p', { style: 'font-size:12px' }, t('Cherche le serveur Fichiers sur ce PC et sur vos serveurs SSH ouverts dans Orca, puis s\'y relie en local, en https ou par Tailscale. Un terminal s\'ouvre un instant en arrière-plan ; la clé n\'est jamais affichée.')),
      S.auto.error ? h('div', { class: 'banner bad' }, h('b', {}, t('Connexion automatique impossible')), h('span', {}, S.auto.error)) : null),
    h('details', { class: 'manual', open: S.auto.error ? true : undefined }, h('summary', {}, t('Ou coller l\'adresse à la main')),
    h('label', { class: 'field' }, h('span', {}, t('Adresse du serveur')), input),
    h('p', { style: 'font-size:12px' }, t('Sur le serveur : node ~/.local/share/file-browser/core/web.mjs --url')),
    h('div', {}, h('button', { class: 'btn', disabled: S.busyLink, onclick: connect }, icon('link'), S.busyLink ? t('Connexion…') : t('Relier'))),
    S.linkError ? h('div', { class: 'err' }, S.linkError) : null))
}

// « Où » : nom du drive puis chemin, sans le répéter quand l'emplacement commence déjà par lui.
function whereText(e) {
  const name = SOURCE_NAME[e.source] ?? e.source
  const loc = e.source === 'vps' ? e.path : (e.location ?? e.path)
  if (!loc) return name
  return String(loc).startsWith(name) ? String(loc) : `${name} · ${loc}`
}

// Aperçu : en-tête collant (retour, nom, Joindre et actions), puis le visualiseur et les détails.
function renderPreview() {
  const main = $('main')
  const pv = S.preview
  const e = pv.entry
  // Déjà affiché : ne pas reconstruire (le visualiseur, son zoom et sa position resteraient perdus).
  if (main.dataset.view === `preview:${pv.key}` && $('viewer')) { renderPreviewHead(); return }
  main.dataset.view = `preview:${pv.key}`
  const head = h('div', { class: 'pv-head', id: 'pv-head' })
  const body = h('div', { class: 'pv-body' }, h('div', { class: 'viewer', id: 'viewer' }))
  const info = h('dl', { class: 'pv-info' },
    h('dt', {}, t('Type')), h('dd', {}, typeLabel(e)),
    e.size != null ? [h('dt', {}, t('Taille')), h('dd', {}, size(e.size))] : null,
    e.modified ? [h('dt', {}, t('Modifié')), h('dd', {}, `${fullDate(e.modified)} (${ago(e.modified)})`)] : null,
    h('dt', {}, t('Où')), h('dd', {}, e.source === 'gdrive' ? `Google Drive · ${e.accountEmail ?? ''}` : whereText(e)))
  main.replaceChildren(head, body, info)
  renderPreviewHead()
}
function renderPreviewHead() {
  const head = $('pv-head')
  const pv = S.preview
  if (!head || !pv) return
  const e = pv.entry
  const on = attached().has(pv.key)
  const where = SOURCE_NAME[e.source] ?? t('le drive')
  const caps = capsOf(e.source)
  const canDownload = caps.bytes || (e.source === 'gdrive' && !e.mime?.startsWith('application/vnd.google-apps.'))
  const acts = h('div', { class: 'pv-acts' },
    h('button', { class: on ? 'btn' : 'btn clip', onclick: () => toggleAttach(e) }, icon(on ? 'x' : 'clip'), on ? t('Retirer du message') : t('Joindre au message')),
    h('span', { class: 'grow' }),
    e.link ? h('button', { class: 'icon-btn', title: t('Ouvrir dans {where}', { where }), 'aria-label': t('Ouvrir dans {where}', { where }), onclick: () => openExternal(e.link) }, icon('external')) : null,
    canDownload ? h('button', { class: 'icon-btn', title: t('Télécharger sur ce PC (ouvre le navigateur)'), 'aria-label': t('Télécharger sur ce PC'), onclick: () => download(e) }, icon('download')) : null,
    caps.bytes ? h('button', { class: 'icon-btn', title: t('Copier le lien de téléchargement'), 'aria-label': t('Copier le lien de téléchargement'), onclick: () => copyDownloadLink(e) }, icon('copy')) : null,
    caps.share ? h('button', { class: 'icon-btn', title: t('Lien de partage public ({where})', { where }), 'aria-label': t('Lien de partage public'), onclick: () => { pv.dlOpen = false; share(e) } }, icon('link')) : null,
    caps.editor && inWorkspace(e.path ?? e.ref) ? h('button', { class: 'icon-btn', title: t('Ouvrir dans l\'éditeur d\'Orca'), 'aria-label': t('Ouvrir dans l\'éditeur d\'Orca'), onclick: () => openInOrca(e) }, icon('code')) : null)
  const meta = [typeLabel(e), e.size != null ? size(e.size) : null, e.modified ? t('modifié {when}', { when: ago(e.modified) }) : null, pv.pages ? plural(pv.pages, t('page'), t('pages')) : null].filter(Boolean).join(' · ')
  const parts = [
    h('div', { class: 'pv-title' },
      h('button', { class: 'icon-btn', 'aria-label': t('Retour'), title: t('Retour (Échap)'), onclick: closePreview }, icon('left')),
      h('span', { class: 'name', title: e.name }, e.name)),
    acts,
    h('div', { class: 'pv-meta' }, meta),
  ]
  if (pv.dlOpen) {
    const url = pv.dl
    parts.push(h('div', { class: 'banner info', style: 'margin:0' }, h('b', {}, t('Télécharger sur ce PC')),
      url ? h('div', { class: 'cmd', id: 'dl-url' }, url) : h('span', {}, t('Préparation du lien…')),
      h('span', {}, t('Lien valable 30 minutes, depuis un appareil relié à Tailscale. Collez-le dans un autre navigateur si le vôtre bloque.')),
      h('div', { class: 'acts' },
        h('button', { class: 'btn small', disabled: !url, onclick: () => copyText(url, 'dl-url', t('Lien de téléchargement copié.')) }, icon('copy'), t('Copier')),
        h('button', { class: 'btn small ghost', disabled: !url, onclick: () => download(e) }, icon('download'), t('Ouvrir dans le navigateur')),
        h('button', { class: 'btn small ghost', onclick: () => { pv.dlOpen = false; renderPreviewHead() } }, t('Fermer')))))
    if (!url) req('fb.download', { source: e.source, ref: e.ref }).then(r => { if (S.preview === pv) { pv.dl = r.url; renderPreviewHead() } }).catch(err => toast(message(err), true))
  }
  const sh = pv.share
  if (sh?.step === 'working') parts.push(h('div', { class: 'note', style: 'padding:0' }, t('Lien de partage…')))
  if (sh?.step === 'ask') {
    parts.push(h('div', { class: 'banner warn', style: 'margin:0' }, h('b', {}, t('Créer un lien public ?')),
      h('span', {}, t('Toute personne qui a le lien pourra voir et télécharger « {name} » pendant 30 jours.', { name: e.name })),
      sh.error ? h('span', { class: 'err' }, sh.error) : null,
      h('div', { class: 'acts' }, h('button', { class: 'btn small primary', onclick: () => share(e, true) }, icon('link'), t('Créer le lien')),
        h('button', { class: 'btn small ghost', onclick: () => { pv.share = null; renderPreviewHead() } }, t('Annuler')))))
  }
  if (sh?.step === 'done' && sh.link) {
    const copy = () => copyText(sh.link.url, 'share-url', t('Lien copié.'))
    parts.push(h('div', { class: 'banner info', style: 'margin:0' }, h('b', {}, t('Lien de partage {where}', { where })),
      h('div', { class: 'cmd', id: 'share-url' }, sh.link.url),
      h('span', {}, sh.link.validUntil ? t('Valable jusqu\'au {date}.', { date: fullDate(sh.link.validUntil) }) : t('Lien sans date de fin.')),
      h('div', { class: 'acts' }, h('button', { class: 'btn small', onclick: copy }, t('Copier')), h('button', { class: 'btn small ghost', onclick: () => openExternal(sh.link.url) }, icon('external'), t('Ouvrir')))))
  }
  head.replaceChildren(...parts)
}

// Copie le lien de téléchargement et l'affiche sous l'en-tête, pour le recopier à la main si besoin.
async function copyDownloadLink(e) {
  const pv = S.preview
  if (!pv.dl) {
    try { pv.dl = (await req('fb.download', { source: e.source, ref: e.ref })).url } catch (err) { toast(message(err), true); return }
  }
  pv.dlOpen = true
  pv.share = null
  renderPreviewHead()
  await copyText(pv.dl, 'dl-url', t('Lien de téléchargement copié (valable 30 minutes).'))
}

// Copie dans le presse-papiers ; si le cadre le refuse, le texte est sélectionné pour Ctrl+C.
async function copyText(text, elId, done) {
  try { await navigator.clipboard.writeText(text); toast(done) }
  catch {
    try {
      const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select()
      const ok = document.execCommand('copy'); ta.remove()
      if (ok) { toast(done); return }
    } catch { /* plus bas */ }
    const r = document.createRange(); r.selectNodeContents($(elId)); const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    toast(t('Lien sélectionné : Ctrl+C pour le copier.'))
  }
}

// Bas du panneau : ce qui part avec le prochain message, ou ce qui vient de partir.
function renderTray() {
  const tray = $('tray')
  if (!S.status?.configured) { tray.replaceChildren(); return }
  const sel = S.selection
  const n = sel.items.length
  const d = sel.lastDelivery
  if (n && sel.state === 'expired') {
    tray.replaceChildren(h('div', { class: 'tray-bar warn' }, h('span', { class: 'clipicon' }, icon('warn')),
      h('div', { class: 'what' }, h('b', {}, t('{files} depuis plus de 24 h', { files: plural(n, t('fichier joint'), t('fichiers joints')) })), h('span', {}, t('Par précaution, ils ne partent plus seuls.'))),
      h('button', { class: 'btn small', onclick: () => change('touch') }, t('Garder')), h('button', { class: 'btn small ghost', onclick: clearAll }, t('Retirer'))))
    return
  }
  if (n) {
    const dest = sel.target?.name ? t(' depuis « {name} »', { name: sel.target.name }) : ''
    const bar = h('div', { class: 'tray-bar', role: 'button', tabindex: '0', style: 'cursor:pointer', 'aria-expanded': String(S.trayOpen),
      onclick: () => { S.trayOpen = !S.trayOpen; renderTray() }, onkeydown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); S.trayOpen = !S.trayOpen; renderTray() } } },
    h('span', { class: 'clipicon' }, icon('clip')),
    h('div', { class: 'what', title: t('Partiront avec votre prochain message à l\'agent{dest}', { dest }) }, h('b', {}, plural(n, t('fichier joint'), t('fichiers joints'))), h('span', {}, sel.target?.name ? t('Prochain message · {name}', { name: sel.target.name }) : t('Partent avec le prochain message'))),
    S.conn.ok ? null : h('span', { title: t('Le VPS ne répond pas : ils partiront quand il répondra'), style: 'color:var(--warn)' }, icon('warn')),
    icon(S.trayOpen ? 'down' : 'up'))
    const parts = [bar]
    if (S.trayOpen) {
      parts.push(h('div', { class: 'tray-list' },
        sel.items.map(it => h('div', { class: 'row', style: 'cursor:pointer', title: it.kind === 'dir' ? t('Ouvrir le dossier') : t('Aperçu'),
          onclick: () => { const e = { ...it, ref: refOf(it) }; if (e.kind === 'dir') { clearSearch(false); openFolder(e.source, e.ref) } else openPreview(e) } },
          h('span', { class: `ico t-${typeOf(it)}` }, icon(TYPE_ICON[typeOf(it)] ?? 'file')),
          h('div', { class: 'txt' }, h('div', { class: 'name' }, it.name), h('div', { class: 'meta' }, [SOURCE_SHORT[it.source] ?? it.source, shortLocation(it)].filter(Boolean).join(' · '))),
          h('button', { class: 'icon-btn', 'aria-label': t('Retirer {name}', { name: it.name }), title: t('Retirer'), onclick: ev => { ev.stopPropagation(); change('remove', [it]) } }, icon('x')))),
        h('div', { class: 'note', style: 'display:flex;justify-content:flex-end' }, h('button', { class: 'btn small ghost danger', onclick: clearAll }, t('Tout retirer')))))
    }
    tray.replaceChildren(...parts)
    return
  }
  if (S.undo) {
    tray.replaceChildren(h('div', { class: 'tray-bar' }, h('span', { class: 'clipicon', style: 'background:var(--muted);color:var(--muted-fg)' }, icon('clip')),
      h('div', { class: 'what' }, h('b', {}, plural(S.undo.items.length, t('fichier retiré'), t('fichiers retirés')))),
      h('button', { class: 'btn small', onclick: () => { const it = S.undo.items; S.undo = null; change('add', it) } }, icon('undo'), t('Rétablir'))))
    return
  }
  if (d && Date.now() - Date.parse(d.at) < 15 * 60e3) {
    tray.replaceChildren(h('div', { class: 'tray-bar sent' }, h('span', { class: 'clipicon' }, icon('check')),
      h('div', { class: 'what' }, h('b', {}, `${t('Envoyé à {agent}', { agent: d.agent })}${d.where ? ` · ${d.where}` : ''}`),
        h('span', {}, `${d.names.join(' · ')}${d.count > d.names.length ? ` +${d.count - d.names.length}` : ''} — ${ago(Date.parse(d.at))}`)),
      h('button', { class: 'btn small ghost', title: t('Joindre les mêmes fichiers à un autre message'), onclick: () => change('restore', undefined, d.at) }, icon('plus'), t('Rejoindre'))))
    return
  }
  tray.replaceChildren()
}

// ---------- Clavier ----------
function rows() { return [...document.querySelectorAll('#main .rows .row[data-key]')] }
function highlightFocus() {
  const list = rows()
  list.forEach((r, i) => { r.classList.toggle('focus', i === S.focus); r.setAttribute('aria-selected', String(i === S.focus)) })
  list[S.focus]?.scrollIntoView({ block: 'nearest' })
}
function moveFocus(delta, fromSearch = false) {
  const list = rows()
  if (!list.length) return
  S.focus = fromSearch ? 0 : Math.max(0, Math.min(list.length - 1, S.focus + delta))
  $('main').focus()
  highlightFocus()
}
document.addEventListener('keydown', ev => {
  if (ev.target.closest?.('input')) return
  if (S.preview) {
    const v = S.preview.view
    if (ev.key === 'Escape' || ev.key === 'Backspace') { ev.preventDefault(); closePreview() }
    else if (v && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); v.setZoom(stepZoom(v.zoom, 1, v.min, v.max)) }
      else if (ev.key === '-') { ev.preventDefault(); v.setZoom(stepZoom(v.zoom, -1, v.min, v.max)) }
      else if (ev.key === '0') { ev.preventDefault(); v.setZoom(1) }
      else if (v.pages > 1 && (ev.key === 'PageDown' || ev.key === 'ArrowRight')) { ev.preventDefault(); v.goTo(v.page + 1) }
      else if (v.pages > 1 && (ev.key === 'PageUp' || ev.key === 'ArrowLeft')) { ev.preventDefault(); v.goTo(v.page - 1) }
    }
    return
  }
  const list = rows()
  if (ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(1) }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(-1) }
  else if (ev.key === 'Enter' && list[S.focus]) { ev.preventDefault(); activate(list[S.focus].__entry) }
  else if (ev.key === ' ' && list[S.focus]) { ev.preventDefault(); toggleAttach(list[S.focus].__entry) }
  else if (ev.key === 'Backspace' && !inSearch() && S.tab !== 'home') {
    const l = S.listings[S.tab]
    if (l?.parent) { ev.preventDefault(); openFolder(S.tab, l.parent === 'accounts' ? undefined : l.parent) }
  } else if (ev.key === '/' ) { ev.preventDefault(); $('q')?.focus() }
})

// ---------- Démarrage ----------
orca.plugin.on('fb.selection', takeSelection)
orca.plugin.on('fb.connection', c => {
  const was = S.conn.ok
  S.conn = c
  if (c.ok && S.status && !S.status.ok) refreshStatus()
  else if (was !== c.ok) { renderTray(); if (!S.preview) renderMain() }
})
orca.plugin.on('fb.workspace', () => refreshAgents())
orca.plugin.on('fb.oauth', e => drivesUI.onOAuth(e))
try { orca.on('agent.status.changed', () => refreshAgents()) } catch { /* sans agent:read */ }
setInterval(() => { if (S.selection.lastDelivery || S.undo) renderTray() }, 30000)

await loadPrefs()
render()
refreshStatus()
