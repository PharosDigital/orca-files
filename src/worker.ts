// Le worker tourne dans l'application Orca du PC, tant que le plugin est activé. Il parle au serveur
// du panneau sur le VPS, par Tailscale, avec la clé gardée dans les secrets du plugin (jamais dans le panneau).
// Il attend les changements de la sélection (envoi à un chat, ajout par un agent) et tient à jour
// l'indicateur de la barre d'état : c'est le témoin visible pendant qu'on écrit son message.
import type { OrcaWorkerApi } from 'orca/worker'
import { PLUGIN_VERSION, type Entry, type Selection, type Status, type WorkspaceInfo } from './protocol'
import { t } from './i18n.js'

const LINK = 'server-link'
const ADDRESSES = 'server-addresses' // adresses du serveur (sans clé), pour basculer de l'une à l'autre
type Address = { kind: string; url: string }
const STATUS_ID = 'selection'
const SENT_VISIBLE_MS = 2 * 60e3 // « Envoyé à … » reste affiché deux minutes dans la barre d'état
const WAIT_MS = 25000

type Server = { origin: string; key: string }
type Conn = { ok: boolean; reason: Status['reason'] }

export function parseLink(link: string): Server {
  let url: URL
  try { url = new URL(String(link).trim()) } catch { throw coded('bad_link', t('Ce n\'est pas une adresse. Collez l\'adresse complète, qui contient « ?k= ».')) }
  const key = url.searchParams.get('k') ?? ''
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw coded('bad_link', t('L\'adresse doit commencer par http://'))
  if (!/^[0-9a-f]{32,128}$/.test(key)) throw coded('bad_link', t('L\'adresse ne contient pas de clé valide (« ?k=… »).'))
  return { origin: url.origin, key }
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

async function loadServer(orca: OrcaWorkerApi): Promise<Server | null> {
  let link: string | null = null
  try { link = await orca.secrets.get(LINK) } catch { /* pas de trousseau */ }
  if (!link) {
    const stored = await orca.storage.get(LINK)
    link = typeof stored === 'string' ? stored : null
  }
  if (!link) return null
  try { return parseLink(link) } catch { return null }
}

// L'adresse et sa clé vont dans les secrets chiffrés d'Orca. Sans trousseau système (certains Linux), elles vont
// dans le stockage du plugin, et le journal le dit ; le README le signale.
async function saveServer(orca: OrcaWorkerApi, link: string): Promise<void> {
  let saved = false
  try { await orca.secrets.set(LINK, link); saved = true } catch { /* pas de trousseau */ }
  if (saved) { await orca.storage.delete(LINK).catch(() => {}); return }
  orca.log('trousseau indisponible : adresse du serveur gardée dans le stockage du plugin (non chiffré)')
  await orca.storage.set(LINK, link)
}

// ---------- Retour de connexion OAuth, reçu sur ce PC ----------
let oauthServer: { close(cb?: () => void): unknown } | null = null
// « state » attendu (celui de la page de connexion du service) : toute autre requête est ignorée, l'écoute continue.
let oauthState: string | null = null
export const setOAuthState = (loginUrl: string) => { try { oauthState = new URL(loginUrl).searchParams.get('state') } catch { oauthState = null } }
let oauthTimer: ReturnType<typeof setTimeout> | null = null
function stopOAuth() {
  oauthState = null
  if (oauthTimer) clearTimeout(oauthTimer)
  oauthTimer = null
  try { oauthServer?.close() } catch { /* déjà fermé */ }
  oauthServer = null
}
const OAUTH_PAGE = (ok: boolean) => `<!doctype html><meta charset="utf-8"><title>${t('Fichiers')}</title><body style="font:15px system-ui;padding:40px;max-width:520px">`
  + (ok ? `<h2>${t('Connexion reçue')}</h2><p>${t('Vous pouvez fermer cet onglet et revenir dans Orca : le drive termine sa configuration.')}</p>`
    : `<h2>${t('Adresse inattendue')}</h2><p>${t('Revenez dans Orca pour recommencer.')}</p>`)
// Écoute 127.0.0.1:53682 (le port de rclone) pendant 10 minutes. false si le port est pris : l'utilisateur
// collera alors l'adresse affichée par son navigateur.
async function listenOAuth(id: string): Promise<boolean> {
  stopOAuth()
  let http: typeof import('node:http')
  try { http = await import('node:http') } catch { return false }
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const url = String(req.url ?? '')
      let q: URLSearchParams | null = null
      try { const u = new URL(url, 'http://127.0.0.1'); if (u.pathname === '/' && req.method === 'GET') q = u.searchParams } catch { /* requête illisible */ }
      const ok = !!q && !!oauthState && q.get('state') === oauthState && (q.has('code') || q.has('error'))
      res.writeHead(ok ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(OAUTH_PAGE(ok))
      if (!ok) return
      stopOAuth()
      void (async () => {
        try {
          const s = await currentServer()
          if (!s) throw new Error(t('Serveur Fichiers non relié'))
          const step = await call(s, '/api/drives', { method: 'POST', body: { op: 'oauth-finish', id, redirect: `http://127.0.0.1:53682${url}` }, timeoutMs: 90000 })
          postOAuth({ id, ok: true, step })
        } catch (err) { postOAuth({ id, ok: false, error: err instanceof Error ? err.message : String(err) }) }
      })()
    }) as unknown as { listen(p: number, h: string, cb: () => void): unknown; on(e: string, cb: (err: Error) => void): unknown; close(cb?: () => void): unknown }
    srv.on('error', () => resolve(false))
    srv.listen(53682, '127.0.0.1', () => {
      oauthServer = srv
      oauthTimer = setTimeout(stopOAuth, 10 * 60e3)
      resolve(true)
    })
  })
}
let postOAuth: (e: { id: string; ok: boolean; step?: unknown; error?: string }) => void = () => {}
let currentServer: () => Promise<Server | null> = async () => null

// ---------- La clé ne voyage jamais en clair hors de la machine ----------
// http n'est accepté que vers cette machine (127.0.0.1) ou vers une adresse Tailscale (chiffrée par WireGuard),
// et seulement si Tailscale est connecté sur ce PC : sinon, sur un Wi-Fi public, un nom *.ts.net ou une adresse
// 100.x pourraient désigner la machine de quelqu'un d'autre. https est toujours accepté.
const inTailnetRange = (ip: string) => { const m = /^100\.(\d+)\.\d+\.\d+$/.exec(ip); return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127 }
export const isLoopback = (url: string) => { try { return /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(new URL(url).hostname) } catch { return false } }
// Adresses annoncées par le serveur : http(s)://hôte[:port] seulement ; 127.0.0.1 seulement si autorisé
// (serveur sur ce PC). Le caractère « local » se juge sur le nom d'hôte, pas sur l'étiquette envoyée.
export function cleanAddresses(list: unknown, allowLoopback: boolean): { kind: string; url: string }[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((a: any) => /^https?:\/\/[A-Za-z0-9.\-[\]:]+$/.test(String(a?.url)) && (allowLoopback || !isLoopback(String(a.url))))
    .slice(0, 10).map((a: any) => ({ kind: String(a.kind ?? '').slice(0, 20), url: String(a.url) }))
}
async function tailscaleUp(): Promise<boolean> {
  try {
    const os = await import('node:os')
    return Object.values(os.networkInterfaces()).flat().some(a => !!a && a.family === 'IPv4' && inTailnetRange(a.address))
  } catch { return false }
}
export async function checkOrigin(origin: string): Promise<void> {
  const u = new URL(origin)
  if (u.protocol === 'https:' || isLoopback(origin)) return
  if (u.protocol !== 'http:') throw coded('bad_link', t('L\'adresse doit commencer par http:// ou https://'))
  if (!(u.hostname.endsWith('.ts.net') || inTailnetRange(u.hostname))) {
    throw coded('insecure', t('Adresse http hors Tailscale : la clé passerait en clair. Utilisez l\'adresse Tailscale ou https.'))
  }
  if (!(await tailscaleUp())) throw coded('unreachable', t('Tailscale n\'est pas connecté sur ce PC : rien n\'est envoyé tant qu\'il ne l\'est pas.'))
}

export async function call(server: Server, route: string, init?: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal }): Promise<any> {
  let res: Response
  await checkOrigin(server.origin)
  try {
    const timeout = AbortSignal.timeout(init?.timeoutMs ?? 60000)
    res = await fetch(server.origin + route, {
      method: init?.method ?? 'GET',
      headers: {
        'X-FB-Key': server.key,
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json', 'X-FB': '1' } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    })
  } catch (err: any) {
    // Refus de connexion : le VPS répond mais le service est arrêté. Délai dépassé : réseau lent ou Tailscale coupé.
    const cause = err?.cause?.code
    if (cause === 'ECONNREFUSED') throw coded('service_down', t('Le serveur Fichiers est arrêté sur le VPS (systemctl --user start file-browser-panel).'))
    if (err?.name === 'TimeoutError') throw coded('slow', t('Le VPS met trop de temps à répondre (Google Drive est parfois lent) : réessayez.'))
    throw coded('unreachable', t('Le VPS ne répond pas. Vérifiez que Tailscale est connecté sur ce PC.'))
  }
  let data: any = null
  try { data = await res.json() } catch { /* pas du JSON */ }
  if (res.status === 401) throw coded('bad_key', t('Le VPS refuse la clé de cette adresse : collez la nouvelle adresse du serveur.'))
  if (!res.ok) throw coded(String(data?.error ?? 'server_error'), String(data?.message ?? t('Erreur {status} du VPS', { status: res.status })))
  return data
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`

// Une activation : deactivate arrête sa boucle, ses minuteries et la requête en attente.
// Propre à chaque activation, pour qu'une boucle arrêtée ne reparte pas avec la suivante.
type Life = { stopped: boolean; wake: (() => void) | null; timers: Set<ReturnType<typeof setTimeout>>; abort: AbortController }
let life: Life | null = null

export default function activate(orca: OrcaWorkerApi): void {
  if (life) deactivate()
  const me: Life = { stopped: false, wake: null, timers: new Set(), abort: new AbortController() }
  life = me
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => { me.timers.delete(t); fn() }, ms)
    me.timers.add(t)
    return t
  }
  const cancel = (t: ReturnType<typeof setTimeout> | null) => { if (t) { clearTimeout(t); me.timers.delete(t) } }
  // Attente interrompue par wake (nouvelle adresse, arrêt du plugin).
  const pause = (ms: number) => new Promise<void>(resolve => {
    const done = () => { cancel(t); if (me.wake === done) me.wake = null; resolve() }
    const t = later(done, ms)
    me.wake = done
  })
  let repaintTimer: ReturnType<typeof setTimeout> | null = null
  let server: Server | null = null
  let sel: Selection | null = null
  let rev = ''
  let conn: Conn = { ok: true, reason: null }
  let workspace: WorkspaceInfo = { name: null, path: null, onVps: false }
  let warning: { text: string; tooltip: string; until: number } | null = null

  const need = async (): Promise<Server> => {
    server ??= await loadServer(orca)
    if (!server) throw coded('not_configured', t('Collez d\'abord l\'adresse du serveur.'))
    return server
  }
  currentServer = async () => { try { return await need() } catch { return null } }
  postOAuth = e => { if (!me.stopped) orca.panels.post('fb.oauth', e as never) }

  // ---------- Barre d'état : le témoin des fichiers joints ----------
  const bar = (params: { text?: string; tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; tooltip?: string; visible?: boolean; icon?: 'file' | 'check' | 'warning' | 'link' }) => {
    if (!orca.host.has('statusBar.update')) return
    orca.host.call('statusBar.update', { id: STATUS_ID, ...params }).catch(() => { /* Orca sans barre d'état */ })
  }
  function paint(): void {
    if (me.stopped) return
    cancel(repaintTimer)
    repaintTimer = null
    const n = sel?.items.length ?? 0
    if (!server || (!n && !sel?.lastDelivery)) return bar({ visible: false })
    if (!conn.ok && n) {
      return bar({ visible: true, icon: 'warning', tone: 'warning', text: conn.reason === 'bad_key' ? t('Fichiers : clé refusée') : conn.reason === 'service_down' ? t('Fichiers : serveur arrêté') : t('Fichiers : VPS injoignable'),
        tooltip: t('Les fichiers joints ne peuvent pas partir tant que le VPS ne répond pas. Ouvrir le panneau Fichiers pour en savoir plus.') })
    }
    if (n && warning && warning.until > Date.now()) {
      return bar({ visible: true, icon: 'warning', tone: 'warning', text: warning.text, tooltip: warning.tooltip })
    }
    if (n) {
      const where = sel?.target?.name ? t(' depuis « {name} »', { name: sel.target.name }) : ''
      const names = sel!.items.slice(0, 6).map(i => `• ${i.name}`).join('\n') + (n > 6 ? t('\n… et {n} autres', { n: n - 6 }) : '')
      const files = plural(n, t('fichier joint'), t('fichiers joints'))
      if (sel!.state === 'expired') {
        return bar({ visible: true, icon: 'warning', tone: 'warning', text: t('{files} · expiré', { files }),
          tooltip: `${t('Sélection de plus de 24 h : elle ne part plus. Ouvrez le panneau Fichiers pour la garder ou la vider.')}\n${names}` })
      }
      return bar({ visible: true, icon: 'file', tone: 'accent', text: files,
        tooltip: `${t('Partiront avec votre prochain message à Claude Code ou Antigravity{where}.', { where })}\n${names}\n${t('Cliquer pour afficher ou masquer le panneau.')}` })
    }
    const d = sel!.lastDelivery!
    const age = Date.now() - Date.parse(d.at)
    if (age >= 0 && age < SENT_VISIBLE_MS) {
      bar({ visible: true, icon: 'check', tone: 'success', text: t('Envoyé à {agent}', { agent: d.agent }),
        tooltip: `${plural(d.count, t('élément'), t('éléments'))}${d.where ? t(' dans « {where} »', { where: d.where }) : ''}${t(' : ')}${d.names.join(' · ')}${d.count > d.names.length ? ' …' : ''}` })
      repaintTimer = later(paint, SENT_VISIBLE_MS - age + 50)
      return
    }
    bar({ visible: false })
  }

  function setConn(next: Conn): void {
    if (next.ok === conn.ok && next.reason === conn.reason) return
    orca.log(next.ok ? 'VPS de nouveau joignable' : `VPS : ${next.reason}`)
    const recovered = next.ok && !conn.ok
    conn = next
    orca.panels.post('fb.connection', conn)
    paint()
    if (recovered) me.wake?.() // la boucle d'attente sortait d'une pause : elle repart tout de suite
  }
  // Appel au VPS pour le panneau : une réponse prouve que le VPS répond.
  const api = async (route: string, init?: { method?: string; body?: unknown; timeoutMs?: number }) => {
    const out = await call(await need(), route, init)
    setConn({ ok: true, reason: null })
    return out
  }

  function take(next: Selection): Selection {
    sel = next
    if (next.revision) rev = next.revision
    paint()
    return next
  }

  // ---------- Attente des changements (envoi à un chat, ajout par un agent) ----------
  async function loop(): Promise<void> {
    let failures = 0
    let legacy = false // serveur d'avant la version 1.0 : pas d'attente, on relit toutes les 5 s
    while (!me.stopped) {
      if (!server) {
        server = await loadServer(orca).catch(() => null)
        if (!server) { await pause(30000); continue }
      }
      try {
        const s = server
        const next = legacy
          ? await call(s, '/api/selection', { timeoutMs: 15000, signal: me.abort.signal }) as Selection
          : await call(s, `/api/selection/wait?since=${encodeURIComponent(rev)}&timeout=${WAIT_MS}`, { timeoutMs: WAIT_MS + 15000, signal: me.abort.signal }) as Selection
        if (me.stopped || s !== server) continue
        if (legacy) next.revision ??= JSON.stringify([next.items.map(i => i.name), next.lastDelivery?.at ?? null])
        failures = 0
        setConn({ ok: true, reason: null })
        if (next.revision !== rev) { take(next); orca.panels.post('fb.selection', next) }
        if (legacy) await pause(5000)
      } catch (err: any) {
        if (me.stopped) break
        if (!legacy && err?.code === 'not_found') { legacy = true; orca.log('serveur sans attente des changements : relecture toutes les 5 s'); continue }
        failures++
        // Adresse muette (réseau changé, Tailscale coupé) : une autre adresse connue du serveur répond peut-être.
        if (err?.code === 'unreachable' && failures % 3 === 1 && await failover()) { failures = 0; continue }
        setConn({ ok: false, reason: err?.code === 'bad_key' ? 'bad_key' : err?.code === 'service_down' ? 'service_down' : 'unreachable' })
        await pause(Math.min(30000, 1000 * 2 ** Math.min(failures, 5)))
      }
    }
  }
  const restartLoop = () => { rev = ''; me.wake?.() }

  // ---------- Workspace au premier plan : c'est de lui que partira le prochain message ----------
  async function describeWorkspace(context: { workspaceId?: string; displayName: string; branch: string } | null): Promise<WorkspaceInfo> {
    if (!context) return { name: null, path: null, onVps: false }
    try {
      const { workspaces } = await orca.host.call('workspace.list', {})
      const row = workspaces.find(w => w.id === context.workspaceId)
        ?? workspaces.find(w => w.name === context.displayName && (w.branch ?? '') === (context.branch ?? ''))
      if (row) return { name: context.displayName || row.name, path: row.path, onVps: row.hostId !== 'local' && row.hostId !== null }
    } catch { /* capacité refusée ou Orca ancien */ }
    return { name: context.displayName || null, path: null, onVps: false }
  }
  // Le serveur ignore une cible absente du VPS (workspace sur ce PC) : la sélection part alors avec n'importe quel message.
  const targetOf = (): { path: string; name: string } | null =>
    workspace.path ? { path: workspace.path, name: workspace.name ?? workspace.path } : null

  async function followWorkspace(context: Parameters<typeof describeWorkspace>[0]): Promise<void> {
    workspace = await describeWorkspace(context)
    orca.panels.post('fb.workspace', workspace)
    if (server && sel?.items.length) {
      try { take(await call(server, '/api/selection', { method: 'POST', body: { op: 'target', target: targetOf() } })) } catch { /* réessayé au prochain ajout */ }
    }
  }
  try {
    orca.events.on('workspace.changed', ({ context }) => followWorkspace(context))
  } catch { /* Orca sans cet événement : la sélection part avec le premier message, où qu'il soit */ }

  // Un agent qui ne reçoit pas les fichiers joints (Codex, OpenCode…) se met au travail : on le dit, au lieu de se taire.
  const SUPPORTED = new Set(['claude', 'antigravity'])
  try {
    orca.events.on('agent.status.changed', async ev => {
      if (ev.state !== 'working' || !sel?.items.length || !server) return
      try {
        const { agents } = await orca.host.call('agents.list', {})
        const a = agents.find(x => ev.terminalId && x.terminalId === ev.terminalId)
        const kind = (a?.agent ?? '').toLowerCase()
        if (!kind || SUPPORTED.has(kind)) return
        const name = a?.title || kind
        warning = { text: t('{agents} ne reçoit pas les fichiers joints', { agents: name }), tooltip: t('Seuls Claude Code et Antigravity reçoivent les fichiers joints. Ils attendent toujours le prochain message de l\'un d\'eux.'), until: Date.now() + 60e3 }
        orca.log(`agent non pris en charge au travail : ${kind}`)
        paint()
        later(paint, 60e3 + 50)
      } catch { /* sans agent:read : rien à dire */ }
    })
  } catch { /* Orca sans cet événement */ }

  // ---------- Commandes (palette et barre d'état) ----------
  orca.commands.register('file-browser.toggle', async () => {
    try { await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }) } catch { /* rien à faire */ }
  })
  orca.commands.register('file-browser.clear', async () => {
    const s = await need()
    take(await call(s, '/api/selection', { method: 'POST', body: { op: 'clear' } }))
    return t('Fichiers joints retirés.')
  })

  // ---------- Requêtes du panneau ----------
  // ---------- Connexion automatique ----------
  // Orca connaît les machines de l'utilisateur (le PC, ses serveurs SSH). Sur chacune, le plugin ouvre un
  // terminal en arrière-plan et y lance « web.mjs --pair » : un code à usage unique (2 min) et les adresses du
  // serveur (local, https, Tailscale). Le plugin essaie ces adresses depuis le PC, échange le code contre la
  // clé, puis ferme le terminal. La clé n'est jamais affichée.
  // Le nonce passe par l'environnement de la commande (illisible pour les autres utilisateurs de la machine) et
  // revient dans la réponse : un faux bloc écrit dans ce terminal par quelqu'un d'autre est refusé.
  const pairCmd = (nonce: string) => `FB_PAIR_NONCE=${nonce} node "$HOME/.local/share/file-browser/core/web.mjs" --pair`
  const NOT_INSTALLED = /Cannot find module|MODULE_NOT_FOUND|command not found|not recognized|n'est pas reconnu|introuvable|No such file|not found/i
  async function pairOn(workspaceId: string): Promise<{ code: string; addresses: Address[] }> {
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
    const { terminalId } = await orca.host.call('terminal.create', { workspaceId, title: t('Fichiers : connexion'), command: pairCmd(nonce) })
    try {
      const end = Date.now() + 25000
      while (Date.now() < end && !me.stopped) {
        await new Promise(r => setTimeout(r, 400))
        const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: 300 })
        const text = lines.map(l => l.trim())
        const begins = text.filter(l => l === 'FB-PAIR-BEGIN').length
        const a = text.indexOf('FB-PAIR-BEGIN'), b = text.indexOf('FB-PAIR-END')
        if (begins > 1) throw coded('bad_pair', t('Réponse de couplage illisible'))
        if (a >= 0 && b > a) {
          const body = text.slice(a + 1, b)
          if (!body.length || body.some(l => !/^[A-Za-z0-9_-]+$/.test(l))) throw coded('bad_pair', t('Réponse de couplage illisible'))
          const b64 = body.join('').replace(/-/g, '+').replace(/_/g, '/')
          const data = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))
          if (typeof data?.code !== 'string' || !Array.isArray(data.addresses) || data.nonce !== nonce) throw coded('bad_pair', t('Réponse de couplage illisible'))
          return { code: data.code, addresses: cleanAddresses(data.addresses, true) }
        }
        if (text.some(l => NOT_INSTALLED.test(l) && !l.includes('--pair'))) throw coded('not_installed', t('Fichiers n\'est pas installé sur cette machine'))
      }
      throw coded('timeout', t('Pas de réponse de cette machine'))
    } finally {
      if (orca.host.has('terminal.close')) orca.host.call('terminal.close', { terminalId }).catch(() => { /* déjà fermé */ })
    }
  }
  async function redeem(url: string, code: string): Promise<{ key: string; addresses?: Address[] }> {
    await checkOrigin(url)
    const res = await fetch(`${url}/api/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FB': '1' }, body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(5000),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok || typeof out?.key !== 'string') throw coded(out?.error ?? 'pair_failed', out?.message ?? `HTTP ${res.status}`)
    return out
  }
  async function useServer(origin: string, key: string, addresses?: Address[]): Promise<void> {
    const link = `${origin}/?k=${key}`
    const next = parseLink(link)
    await saveServer(orca, link)
    if (addresses?.length) await orca.storage.set(ADDRESSES, addresses).catch(() => {})
    server = next
    setConn({ ok: true, reason: null })
    restartLoop()
  }
  // Une autre adresse connue du même serveur (même clé) : bascule silencieuse.
  let failingOver = false
  async function failover(): Promise<boolean> {
    if (failingOver || !server) return false
    failingOver = true
    try {
      const known = await orca.storage.get(ADDRESSES)
      const list = cleanAddresses(known, isLoopback(server.origin)).filter(a => a.url !== server!.origin)
      for (const a of list) {
        try {
          await call({ origin: a.url, key: server.key }, '/api/meta', { timeoutMs: 4000 })
          orca.log(`bascule vers ${a.url} (${a.kind})`)
          await useServer(a.url, server.key)
          return true
        } catch { /* suivante */ }
      }
      return false
    } finally { failingOver = false }
  }
  orca.panels.handle('fb.autoConnect', async () => {
    if (!orca.host.has('terminal.create') || !orca.host.has('terminal.read')) throw coded('not_supported', t('Cette version d\'Orca ne permet pas la connexion automatique : collez l\'adresse.'))
    const { workspaces } = await orca.host.call('workspace.list', {})
    const ctx = await orca.host.call('workspace.readContext', {}).catch(() => null)
    // Une machine = un workspace pour y ouvrir le terminal : celle au premier plan d'abord, puis les serveurs SSH, puis le PC.
    const byHost = new Map<string, { id: string; name: string }>()
    for (const w of workspaces) {
      const host = w.hostId ?? 'local'
      if (!byHost.has(host) || w.id === ctx?.workspaceId) byHost.set(host, { id: w.id, name: w.name })
    }
    const ctxHost = workspaces.find(w => w.id === ctx?.workspaceId)?.hostId ?? null
    const order = (h: string) => (h === ctxHost ? 0 : h.startsWith('ssh:') ? 1 : h === 'local' ? 3 : 2)
    const hosts = [...byHost.entries()].sort((a, b) => order(a[0]) - order(b[0])).slice(0, 6)
    if (!hosts.length) throw coded('not_found', t('Aucun workspace dans Orca : ouvrez-en un sur la machine où Fichiers est installé.'))
    const notes: string[] = []
    for (const [host, w] of hosts) {
      const where = host === 'local' ? t('ce PC') : host.replace(/^ssh:/, '')
      const note = (text: string) => t('{source} : {error}', { source: where, error: text })
      let pair: { code: string; addresses: Address[] }
      try { pair = await pairOn(w.id) } catch (err: any) { notes.push(note(String(err?.message ?? err))); continue }
      // 127.0.0.1 n'est la bonne machine que si le serveur tourne sur ce PC : sinon, jamais de code ni de clé vers lui.
      pair.addresses = cleanAddresses(pair.addresses, host === 'local')
      for (const a of pair.addresses) {
        try {
          const out = await redeem(a.url, pair.code)
          await useServer(a.url, out.key, cleanAddresses(out.addresses ?? pair.addresses, host === 'local'))
          orca.log(`relié automatiquement à ${a.url} (${a.kind}, ${where})`) // jamais la clé
          return { origin: a.url, kind: String(a.kind), host: where }
        } catch (err: any) {
          if (err?.code === 'pair_refused' || err?.code === 'expired') { notes.push(note(err.message)); break }
        }
      }
      if (!notes.some(n => n.startsWith(note('')))) notes.push(note(t('serveur installé mais injoignable depuis ce PC ({kinds})', { kinds: pair.addresses.map(a => a.kind).join(', ') || t('aucune adresse') })))
    }
    throw coded('not_found', t('Serveur Fichiers introuvable. {notes}', { notes: notes.join(t(' ; ')) }))
  })

  orca.panels.handle('fb.status', async (): Promise<Status> => {
    server ??= await loadServer(orca)
    if (!server) return { configured: false, ok: false, reason: 'not_configured', origin: null }
    try {
      const meta = await call(server, '/api/meta', { timeoutMs: 15000 })
      // Adresses connues pour basculer ; 127.0.0.1 seulement si l'on y est déjà relié (serveur sur ce PC).
      const local = /^http:\/\/127\.0\.0\.1:/.test(server.origin)
      if (Array.isArray(meta.addresses)) orca.storage.set(ADDRESSES, cleanAddresses(meta.addresses, local)).catch(() => {})
      setConn({ ok: true, reason: null })
      const update = typeof meta.pluginVersion === 'string' && meta.pluginVersion !== PLUGIN_VERSION ? meta.pluginVersion : null
      const updateSha = update && /^[0-9a-f]{64}$/.test(String(meta.pluginSha256 ?? '')) ? String(meta.pluginSha256) : null
      return { configured: true, ok: true, reason: null, origin: server.origin, version: meta.version, update, updateSha }
    } catch (err: any) {
      const reason: Status['reason'] = err?.code === 'bad_key' ? 'bad_key' : err?.code === 'service_down' ? 'service_down' : err?.code === 'slow' ? 'slow' : 'unreachable'
      if (reason === 'unreachable' && await failover()) return { configured: true, ok: true, reason: null, origin: server!.origin }
      setConn({ ok: false, reason })
      return { configured: true, ok: false, reason, origin: server.origin }
    }
  })
  orca.panels.handle('fb.configure', async ({ link }) => {
    const next = parseLink(link)
    await call(next, '/api/meta', { timeoutMs: 15000 }) // essaie l'adresse avant de l'enregistrer
    await saveServer(orca, link.trim())
    server = next
    setConn({ ok: true, reason: null })
    orca.log(`adresse enregistrée pour ${next.origin}`) // jamais la clé
    restartLoop()
    return { origin: next.origin }
  })
  orca.panels.handle('fb.forget', async () => {
    try { await orca.secrets.delete(LINK) } catch { /* rien à effacer */ }
    await orca.storage.delete(LINK)
    server = null
    sel = null
    paint()
    return { ok: true as const }
  })
  const q = (v: string) => encodeURIComponent(v)
  orca.panels.handle('fb.list', async ({ source, where, page, fresh }) =>
    api(`/api/list?source=${q(source)}${where ? `&where=${q(where)}` : ''}${page ? `&page=${q(page)}` : ''}${fresh ? '&fresh=1' : ''}`, { timeoutMs: 90000 }))
  orca.panels.handle('fb.preview', async ({ source, ref }) =>
    api(`/api/preview?source=${q(source)}&ref=${q(ref)}`, { timeoutMs: 90000 }))
  orca.panels.handle('fb.search', async ({ q: text, source }) =>
    api(`/api/search?source=${q(source ?? 'all')}&q=${q(text)}`, { timeoutMs: 90000 }))
  orca.panels.handle('fb.raw', async ({ source, ref, offset, length }) =>
    api(`/api/raw?source=${q(source)}&ref=${q(ref)}&offset=${offset ?? 0}${length ? `&length=${length}` : ''}`, { timeoutMs: 60000 }))
  orca.panels.handle('fb.thumb', async ({ source, ref }) => api(`/api/thumb?source=${q(source)}&ref=${q(ref)}`, { timeoutMs: 30000 }))
  orca.panels.handle('fb.home', async () => api('/api/home', { timeoutMs: 90000 }))
  orca.panels.handle('fb.selection', async () => take(await api('/api/selection')))
  orca.panels.handle('fb.change', async ({ op, items, at }) => {
    const body: Record<string, unknown> = { op }
    if (items) body.items = items as Entry[]
    if (at) body.at = at
    if (op === 'add' || op === 'restore') body.target = targetOf()
    return take(await api('/api/selection', { method: 'POST', body, timeoutMs: 60000 }))
  })
  orca.panels.handle('fb.download', async ({ source, ref }) => {
    const out = await api('/api/download', { method: 'POST', body: { source, ref } })
    if (typeof out.path === 'string' && /^\/dl\/[0-9a-f]{48}\//.test(out.path)) return { url: `${(await need()).origin}${out.path}` }
    return { url: typeof out.url === 'string' && /^https:\/\//.test(out.url) ? out.url : null } // lien d'un drive (Google…)
  })
  orca.panels.handle('fb.share', async ({ source, ref, create }) => {
    const s = await need()
    const src = source ?? 'kdrive'
    if (!create) return call(s, `/api/share?source=${q(src)}&ref=${q(ref)}`)
    return call(s, '/api/share', { method: 'POST', body: { source: src, ref, confirm: true, days: 30 } })
  })
  orca.panels.handle('fb.drives', async () => api('/api/drives'))
  orca.panels.handle('fb.catalog', async ({ type }) => api(`/api/drives/catalog${type ? `?type=${q(type)}` : ''}`, { timeoutMs: 30000 }))
  const DRIVE_OPS = new Set(['setup-start', 'setup-answer', 'oauth-finish', 'setup-cancel', 'add', 'update', 'reorder', 'remove', 'index-set', 'index-refresh'])
  orca.panels.handle('fb.driveOp', async input => {
    if (!DRIVE_OPS.has(String(input.op))) throw new Error(t('Opération inconnue'))
    return api('/api/drives', { method: 'POST', body: input, timeoutMs: 120000 })
  })
  // Connexion par compte (OAuth) : le service renvoie le navigateur du PC vers 127.0.0.1:53682 ; on y écoute,
  // puis on transmet l'adresse reçue au serveur, qui la rejoue vers rclone sur le VPS.
  orca.panels.handle('fb.oauthBegin', async ({ id }) => {
    const listening = await listenOAuth(String(id))
    try {
      const r = await api('/api/drives', { method: 'POST', body: { op: 'oauth-start', id }, timeoutMs: 60000 })
      setOAuthState(String(r.loginUrl))
      return { loginUrl: String(r.loginUrl), listening }
    } catch (err) { stopOAuth(); throw err }
  })
  // Ancien serveur (sans /api/sources) : les trois sources historiques.
  orca.panels.handle('fb.sources', async () => api('/api/sources').catch(() => ({ sources: [] })))
  orca.panels.handle('fb.workspace', async () => workspace)
  // Orca n'ouvre dans son éditeur que les fichiers d'un workspace (pas ~/projets, par exemple).
  // Workspaces de la machine du serveur : les SSH ; et aussi ceux du PC quand le serveur est joint en local (127.0.0.1).
  // Le fichier doit de toute façon être dans le dossier d'un workspace.
  const vpsWorkspaces = async () => {
    server ??= await loadServer(orca)
    const local = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(server?.origin ?? '')
    return (await orca.host.call('workspace.list', {})).workspaces.filter(w => local || w.hostId !== 'local')
  }
  const inside = (path: string, root: string) => path === root || path.startsWith(root.replace(/\/+$/, '') + '/')
  orca.panels.handle('fb.editorRoots', async () => {
    try { return { roots: (await vpsWorkspaces()).map(w => w.path) } } catch { return { roots: [] } }
  })
  orca.panels.handle('fb.openInOrca', async ({ path }) => {
    if (/(^|[\\/])\.\.([\\/]|$)/.test(String(path)) || /[\u0000-\u001f]/.test(String(path))) return { opened: false, reason: t('Chemin refusé.') }
    try {
      const row = (await vpsWorkspaces())
        .filter(w => inside(path, w.path))
        .sort((a, b) => b.path.length - a.path.length)[0]
      if (!row) return { opened: false, reason: t('Orca n\'ouvre dans son éditeur que les fichiers d\'un workspace. Ce dossier n\'en fait pas partie.') }
      await orca.host.call('workspace.open', { workspaceId: row.id })
      await orca.host.call('editor.open', { workspaceId: row.id, path: path.slice(row.path.replace(/\/+$/, '').length + 1) }) // relatif au workspace
      return { opened: true }
    } catch (err: any) {
      return { opened: false, reason: String(err?.message ?? t('Orca a refusé l\'ouverture.')) }
    }
  })

  void loop()
}

export function deactivate(): void {
  const me = life
  if (!me) return
  life = null
  me.stopped = true
  me.abort.abort()
  me.wake?.()
  for (const t of me.timers) clearTimeout(t)
  me.timers.clear()
  stopOAuth()
}
