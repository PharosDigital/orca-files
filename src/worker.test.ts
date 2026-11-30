// Tests du worker : un vrai serveur HTTP local joue le serveur Fichiers du VPS.
import { assert, hostError, mockHost, mountWorker, test, type MockHost, type TestWorker } from 'orca/testing'
import { createServer } from 'node:http'
import * as main from './worker'
import { PLUGIN_VERSION, type Delivery, type Entry, type Selection } from './protocol'
import { setLang } from './i18n.js'

// Textes attendus en français (barre d'état, erreurs), quelle que soit la langue de la machine de test.
setLang('fr')

const KEY = 'a'.repeat(48)
const OTHER_KEY = 'b'.repeat(48)

const devis: Entry = { source: 'kdrive', kind: 'file', name: 'Devis D-2026-118 - Maison Arlo.pdf', ref: '5003', id: 5003, size: 98304, type: 'pdf', location: '/Studio/01 - Clients/Maison Arlo' }
const script: Entry = { source: 'vps', kind: 'file', name: 'Script voix-off V2.md', ref: '/srv/studio/Script voix-off V2.md', path: '/srv/studio/Script voix-off V2.md', size: 900, type: 'text' }

type Seen = { method: string; url: string; key: string | undefined; body: any }

// Faux serveur Fichiers : il exige la clé dans X-FB-Key, comme le vrai, et tient la sélection.
async function fakeServer(opts: { pluginVersion?: string; items?: Entry[] } = {}) {
  const seen: Seen[] = []
  let n = 1
  const state: { items: Entry[]; lastDelivery: Delivery | null; target: Selection['target']; revision: string } =
    { items: opts.items ?? [], lastDelivery: null, target: null, revision: 'r1' }
  const waiters = new Set<() => void>()
  const view = (): Selection => ({ items: state.items, state: state.items.length ? 'active' : 'empty', lastDelivery: state.lastDelivery, target: state.target, revision: state.revision })
  const changed = () => { state.revision = `r${++n}`; for (const w of [...waiters]) w() }

  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk.toString() })
    req.on('end', () => {
      const url = new URL(String(req.url), 'http://vps')
      const key = typeof req.headers['x-fb-key'] === 'string' ? req.headers['x-fb-key'] : undefined
      const body = raw ? JSON.parse(raw) : undefined
      seen.push({ method: String(req.method), url: String(req.url), key, body })
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        return body?.code === 'PAIRCODE2345' ? send(200, { key: KEY, addresses: [] }) : send(403, { error: 'pair_refused', message: 'Code de couplage refusé.' })
      }
      if (key !== KEY) return send(401, { error: 'bad_key', message: 'Accès refusé : clé absente ou périmée.' })
      if (req.method === 'GET' && url.pathname === '/api/meta') return send(200, { version: '1.0.0', pluginVersion: opts.pluginVersion ?? PLUGIN_VERSION })
      if (req.method === 'GET' && url.pathname === '/api/selection') return send(200, view())
      if (req.method === 'GET' && url.pathname === '/api/selection/wait') {
        // Répond tout de suite si la révision a changé, sinon attend un changement (au plus 200 ms).
        if (url.searchParams.get('since') !== state.revision) return send(200, view())
        const done = () => { clearTimeout(timer); waiters.delete(done); send(200, view()) }
        const timer = setTimeout(done, 200)
        waiters.add(done)
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/list') {
        return send(200, { source: url.searchParams.get('source'), where: url.searchParams.get('where') ?? '/srv', parent: null, truncated: false, entries: [script] })
      }
      if (req.method === 'POST' && url.pathname === '/api/selection') {
        if (body.op === 'add') state.items = [...state.items, ...body.items]
        if (body.op === 'remove') state.items = state.items.filter(i => !body.items.some((x: Entry) => x.ref === i.ref))
        if (body.op === 'clear') state.items = []
        if (body.target !== undefined) state.target = body.target
        changed()
        return send(200, view())
      }
      send(404, { error: 'not_found', message: 'Route inconnue' })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  return {
    origin,
    link: `${origin}/?k=${KEY}`,
    seen,
    state,
    posts: () => seen.filter(r => r.method === 'POST'),
    /** Un envoi à un agent : la sélection se vide et la livraison est notée. */
    deliver(d: Delivery) { state.items = []; state.lastDelivery = d; changed() },
    close: () => new Promise<void>(resolve => {
      for (const w of [...waiters]) w()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}

// Un port où rien n'écoute : la connexion est refusée (ECONNREFUSED).
async function closedPort(): Promise<number> {
  const s = createServer(() => {})
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))
  const address = s.address()
  await new Promise<void>(resolve => s.close(() => resolve()))
  return typeof address === 'object' && address ? address.port : 0
}

// Attend une condition remplie par la boucle d'attente du worker, qui tourne en fond.
async function until(what: string, cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) assert.fail(`délai dépassé : ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

type Bar = { id: string; text?: string; tone?: string; icon?: string; visible?: boolean; tooltip?: string }
const bars = (host: MockHost) => host.callsOf('statusBar.update') as Bar[]
const lastBar = (host: MockHost) => bars(host).at(-1)
const postsOf = (worker: TestWorker, event: string) => worker.posts.filter(p => p.event === event)

// Démarre le worker sur un faux serveur, et arrête tout à la fin, même si le test échoue.
// link : adresse déjà enregistrée (« ok »), aucune, ou une ancienne dont la clé a changé (« stale »).
async function withWorker(
  opts: { server?: Parameters<typeof fakeServer>[0]; host?: Parameters<typeof mockHost>[0]; link?: 'ok' | 'none' | 'stale' },
  fn: (ctx: { worker: TestWorker; host: MockHost; vps: Awaited<ReturnType<typeof fakeServer>> }) => Promise<void>,
): Promise<void> {
  const vps = await fakeServer(opts.server)
  const link = opts.link ?? 'ok'
  const secrets: Record<string, string> = link === 'none' ? {} : { 'server-link': link === 'ok' ? vps.link : `${vps.origin}/?k=${OTHER_KEY}` }
  const host = mockHost({ secrets, ...opts.host })
  const worker = await mountWorker(main, { host })
  try {
    await fn({ worker, host, vps })
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await vps.close()
  }
}

test('parseLink : origine et clé, refus clairs', () => {
  assert.deepEqual(main.parseLink(`  http://100.64.0.7:8010/?k=${KEY}  `), { origin: 'http://100.64.0.7:8010', key: KEY })
  assert.deepEqual(main.parseLink(`https://vps.exemple.ts.net/?k=${KEY}`), { origin: 'https://vps.exemple.ts.net', key: KEY })
  assert.throws(() => main.parseLink('pas une adresse'), /Ce n'est pas une adresse/)
  assert.throws(() => main.parseLink('http://vps:8010/'), /clé valide/)
  assert.throws(() => main.parseLink('http://vps:8010/?k=1234'), /clé valide/)
  assert.throws(() => main.parseLink(`http://vps:8010/?k=${'A'.repeat(48)}`), /clé valide/)
  assert.throws(() => main.parseLink(`ftp://vps:8010/?k=${KEY}`), /http:\/\//)
  assert.throws(() => main.parseLink(`ftp://vps/?k=${KEY}`), (err: unknown) => (err as { code?: string }).code === 'bad_link')
})

test('fb.configure : essaie l\'adresse, la garde dans les secrets, jamais la clé dans les journaux', async () => {
  await withWorker({ link: 'none' }, async ({ worker, host, vps }) => {
    assert.deepEqual(await worker.request('fb.status'), { configured: false, ok: false, reason: 'not_configured', origin: null })
    await assert.rejects(worker.request('fb.configure', { link: `${vps.origin}/?k=${OTHER_KEY}` }), /refuse la clé/)
    assert.equal(host.data().secrets['server-link'], undefined, 'une adresse refusée n\'est pas gardée')

    assert.deepEqual(await worker.request('fb.configure', { link: ` ${vps.link} ` }), { origin: vps.origin })
    assert.equal(host.data().secrets['server-link'], vps.link)
    assert.equal(host.data().storage['server-link'], undefined)
    const list = await worker.request('fb.list', { source: 'vps', where: '/srv/studio' })
    assert.equal(list.where, '/srv/studio')
    assert.ok(vps.seen.length >= 3)
    assert.ok(vps.seen.every(r => !r.url.includes(KEY)), 'la clé passe en en-tête, jamais dans l\'adresse')
    assert.ok(vps.seen.filter(r => r.key === KEY).length >= 2)
    assert.ok(worker.logs.length > 0)
    assert.ok(worker.logs.every(l => !l.includes(KEY)), 'jamais la clé dans les journaux')
  })
})

test('fb.configure : sans trousseau (secrets indisponibles), l\'adresse va dans le stockage', async () => {
  await withWorker({ link: 'none', host: { results: { 'secrets.set': () => { throw hostError('unavailable', 'Pas de trousseau système') } } } }, async ({ worker, host, vps }) => {
    assert.deepEqual(await worker.request('fb.configure', { link: vps.link }), { origin: vps.origin })
    assert.equal(host.data().secrets['server-link'], undefined)
    assert.equal(host.data().storage['server-link'], vps.link)
    const status = await worker.request('fb.status')
    assert.equal(status.ok, true)
    assert.equal(status.origin, vps.origin)
  })
})

test('fb.status : relié et à jour, version du serveur', async () => {
  await withWorker({}, async ({ worker, vps }) => {
    assert.deepEqual(await worker.request('fb.status'), { configured: true, ok: true, reason: null, origin: vps.origin, version: '1.0.0', update: null, updateSha: null })
    assert.ok(vps.seen.some(r => r.url === '/api/meta' && r.key === KEY))
  })
})

test('fb.status : mise à jour du plugin annoncée quand le VPS livre une autre version', async () => {
  await withWorker({ server: { pluginVersion: '9.9.9' } }, async ({ worker }) => {
    const status = await worker.request('fb.status')
    assert.equal(status.ok, true)
    assert.equal(status.update, '9.9.9')
    assert.notEqual(PLUGIN_VERSION, '9.9.9')
  })
})

test('fb.status : clé refusée (401) → bad_key, et le panneau est prévenu', async () => {
  // La clé a changé sur le VPS : l'adresse enregistrée n'est plus bonne.
  await withWorker({ link: 'stale' }, async ({ worker, vps }) => {
    const status = await worker.request('fb.status')
    assert.deepEqual(status, { configured: true, ok: false, reason: 'bad_key', origin: vps.origin })
    assert.deepEqual(postsOf(worker, 'fb.connection').at(-1)?.payload, { ok: false, reason: 'bad_key' })
    await assert.rejects(worker.request('fb.list', { source: 'kdrive' }), /refuse la clé/)
  })
})

test('fb.status : connexion refusée → service_down (serveur Fichiers arrêté)', async () => {
  const port = await closedPort()
  const host = mockHost({ secrets: { 'server-link': `http://127.0.0.1:${port}/?k=${KEY}` } })
  const worker = await mountWorker(main, { host })
  try {
    const status = await worker.request('fb.status')
    assert.deepEqual(status, { configured: true, ok: false, reason: 'service_down', origin: `http://127.0.0.1:${port}` })
    assert.deepEqual(postsOf(worker, 'fb.connection').at(-1)?.payload, { ok: false, reason: 'service_down' })
    await assert.rejects(worker.request('fb.home'), /arrêté/)
  } finally {
    await worker.deactivate()
  }
})

test('attente : la barre d\'état montre les fichiers joints, puis « Envoyé à Claude Code »', async () => {
  await withWorker({ server: { items: [devis, script] } }, async ({ worker, host, vps }) => {
    await until('première sélection reçue', () => postsOf(worker, 'fb.selection').length > 0)
    const first = postsOf(worker, 'fb.selection')[0].payload as Selection
    assert.equal(first.items.length, 2)
    assert.equal(first.revision, 'r1')
    await until('barre d\'état à jour', () => lastBar(host)?.text === '2 fichiers joints')
    const bar = lastBar(host)!
    assert.equal(bar.id, 'selection')
    assert.equal(bar.visible, true)
    assert.equal(bar.icon, 'file')
    assert.match(String(bar.tooltip), /Maison Arlo/)

    vps.deliver({ at: new Date().toISOString(), agent: 'Claude Code', count: 2, names: [devis.name, script.name], where: 'studio' })
    await until('envoi signalé', () => lastBar(host)?.text === 'Envoyé à Claude Code')
    assert.equal(lastBar(host)?.visible, true)
    assert.equal(lastBar(host)?.tone, 'success')
    const sent = postsOf(worker, 'fb.selection').at(-1)?.payload as Selection
    assert.deepEqual(sent.items, [])
    assert.equal(sent.lastDelivery?.agent, 'Claude Code')
    // Une seule annonce par révision : pas de doublon pendant l'attente.
    const revisions = postsOf(worker, 'fb.selection').map(p => (p.payload as Selection).revision)
    assert.deepEqual(revisions, [...new Set(revisions)])
  })
})

test('fb.change add : la cible est le workspace au premier plan (workspace.changed)', async () => {
  const results = {
    'workspace.list': {
      truncated: false,
      workspaces: [
        { id: 'ws-local', kind: 'folder', name: 'Notes', path: 'C:\\Users\\moi\\notes', branch: null, hostId: 'local' },
        { id: 'ws-studio', kind: 'worktree', name: 'studio', path: '/srv/studio', branch: 'main', hostId: 'ssh:vps' },
      ],
    },
  }
  await withWorker({ host: { results } }, async ({ worker, vps }) => {
    await worker.emit('workspace.changed', { context: { workspaceId: 'ws-studio', branch: 'main', displayName: 'Studio vidéo', terminals: [] } })
    assert.deepEqual(postsOf(worker, 'fb.workspace').at(-1)?.payload, { name: 'Studio vidéo', path: '/srv/studio', onVps: true })
    assert.deepEqual(await worker.request('fb.workspace'), { name: 'Studio vidéo', path: '/srv/studio', onVps: true })

    const sel = await worker.request('fb.change', { op: 'add', items: [devis] })
    assert.equal(sel.items.length, 1)
    const add = vps.posts().at(-1)!
    assert.deepEqual(add.body, { op: 'add', items: [devis], target: { path: '/srv/studio', name: 'Studio vidéo' } })
    assert.equal(add.key, KEY)

    // Changer de workspace avec des fichiers joints : la cible suit.
    await worker.emit('workspace.changed', { context: { workspaceId: 'ws-local', branch: '', displayName: 'Notes', terminals: [] } })
    assert.deepEqual(vps.posts().at(-1)?.body, { op: 'target', target: { path: 'C:\\Users\\moi\\notes', name: 'Notes' } })
    assert.deepEqual(postsOf(worker, 'fb.workspace').at(-1)?.payload, { name: 'Notes', path: 'C:\\Users\\moi\\notes', onVps: false })

    // Retirer n'envoie pas de cible.
    await worker.request('fb.change', { op: 'remove', items: [devis] })
    assert.deepEqual(vps.posts().at(-1)?.body, { op: 'remove', items: [devis] })
  })
})

test('fb.editorRoots et fb.openInOrca : seuls les fichiers d\'un workspace du VPS s\'ouvrent', async () => {
  const results = {
    'workspace.list': {
      truncated: false,
      workspaces: [
        { id: 'ws-local', kind: 'folder', name: 'Notes', path: 'C:\\Users\\moi\\notes', branch: null, hostId: 'local' },
        { id: 'ws-studio', kind: 'worktree', name: 'studio', path: '/srv/studio', branch: 'main', hostId: 'ssh:vps' },
      ],
    },
    'workspace.open': { opened: true },
    'editor.open': { opened: true },
  }
  await withWorker({ host: { results } }, async ({ worker }) => {
    // Serveur joint en local (127.0.0.1) : les workspaces du PC comptent aussi ; un fichier hors workspace reste refusé.
    assert.deepEqual((await worker.request('fb.editorRoots')).roots.sort(), ['/srv/studio', 'C:\\Users\\moi\\notes'].sort())
    const out = await worker.request('fb.openInOrca', { path: '/home/moi/projets/logo.png' })
    assert.equal(out.opened, false)
    assert.match(String(out.reason), /workspace/)
    assert.deepEqual(await worker.request('fb.openInOrca', { path: '/srv/studio/brief.md' }), { opened: true })
  })
})

// Terminal simulé : lit le nonce dans la commande lancée et rend le bloc de couplage du serveur (ou un faux).
function pairingTerminal(addresses: { kind: string; url: string }[], opts: { wrongNonce?: boolean } = {}) {
  let nonce = ''
  return {
    'terminal.create': (p: { command: string }) => { nonce = /FB_PAIR_NONCE=([0-9a-f]+)/.exec(p.command)?.[1] ?? ''; return { terminalId: 't1' } },
    'terminal.read': () => {
      const payload = btoa(JSON.stringify({ v: 1, code: 'PAIRCODE2345', addresses, nonce: opts.wrongNonce ? 'f'.repeat(32) : nonce }))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      return { lines: ['$ FB_PAIR_NONCE=… node "$HOME/.local/share/file-browser/core/web.mjs" --pair', 'FB-PAIR-BEGIN', ...payload.match(/.{1,48}/g)!, 'FB-PAIR-END'], truncated: false }
    },
    'terminal.close': { closed: true },
  }
}
const pcWorkspaces = (host: string) => ({
  'workspace.list': { truncated: false, workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'studio', path: '/srv/studio', branch: 'main', hostId: host }] },
  'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'studio', terminals: [] },
})

test('fb.autoConnect : couplage par un terminal (nonce secret, code à usage unique), la clé n\'est jamais affichée', async () => {
  const srv = await fakeServer()
  try {
    await withWorker({ link: 'none', host: { results: { ...pcWorkspaces('local'), ...pairingTerminal([{ kind: 'local', url: srv.origin }]) } } }, async ({ worker, host }) => {
      const out = await worker.request('fb.autoConnect')
      assert.deepEqual(out, { origin: srv.origin, kind: 'local', host: 'ce PC' })
      const created = host.callsOf('terminal.create') as { command: string }[]
      assert.match(created[0].command, /^FB_PAIR_NONCE=[0-9a-f]{32} node "\$HOME\/\.local\/share\/file-browser\/core\/web\.mjs" --pair$/)
      assert.equal(host.callsOf('terminal.close').length, 1)
      assert.ok(srv.seen.some(r => r.url === '/api/pair' && r.body.code === 'PAIRCODE2345'))
      assert.equal((await worker.request('fb.status')).ok, true)
    })
  } finally { await srv.close() }
})

test('fb.autoConnect : serveur SSH qui n\'annonce que 127.0.0.1, ou faux bloc sans le bon nonce : rien n\'est envoyé', async () => {
  const srv = await fakeServer()
  try {
    await withWorker({ link: 'none', host: { results: { ...pcWorkspaces('ssh:vps'), ...pairingTerminal([{ kind: 'tailscale', url: srv.origin }]) } } }, async ({ worker }) => {
      await assert.rejects(worker.request('fb.autoConnect'))
    })
    await withWorker({ link: 'none', host: { results: { ...pcWorkspaces('local'), ...pairingTerminal([{ kind: 'local', url: srv.origin }], { wrongNonce: true }) } } }, async ({ worker }) => {
      await assert.rejects(worker.request('fb.autoConnect'))
    })
    assert.ok(!srv.seen.some(r => r.url === '/api/pair'), 'aucun code envoyé')
  } finally { await srv.close() }
})

test('checkOrigin et cleanAddresses : la clé ne part en http que vers 127.0.0.1 ou Tailscale connecté', async () => {
  await main.checkOrigin('http://127.0.0.1:8010')
  await main.checkOrigin('https://vps.example.ts.net')
  await assert.rejects(main.checkOrigin('http://192.168.1.20:8010'), /Tailscale|https/)
  await assert.rejects(main.checkOrigin('http://evil.example.com:8010'), /Tailscale|https/)
  assert.deepEqual(main.cleanAddresses([{ kind: 'local', url: 'http://127.0.0.1:8010' }, { kind: 'tailscale', url: 'http://100.70.1.2:8010' }, { kind: 'x', url: 'javascript:alert(1)' }], false),
    [{ kind: 'tailscale', url: 'http://100.70.1.2:8010' }])
})

test('fb.driveOp : seules les opérations connues partent au serveur, avec leur corps', async () => {
  await withWorker({}, async ({ worker, vps }) => {
    await assert.rejects(worker.request('fb.driveOp', { op: 'rm -rf' }), /inconnue/)
    await assert.rejects(worker.request('fb.driveOp', { op: 'update', id: 'koofr', patch: { name: 'Koofr' } }))
    const post = vps.posts().find(r => r.url === '/api/drives')
    assert.deepEqual(post?.body, { op: 'update', id: 'koofr', patch: { name: 'Koofr' } })
    assert.equal(vps.posts().filter(r => r.url === '/api/drives').length, 1)
  })
})

test('commande file-browser.clear : vide la sélection et cache l\'indicateur', async () => {
  await withWorker({ server: { items: [devis] } }, async ({ worker, host, vps }) => {
    await until('fichier joint affiché', () => lastBar(host)?.text === '1 fichier joint')
    assert.equal(await worker.command('file-browser.clear'), 'Fichiers joints retirés.')
    assert.deepEqual(vps.posts().at(-1)?.body, { op: 'clear' })
    assert.deepEqual(vps.state.items, [])
    assert.equal(lastBar(host)?.visible, false)
  })
})

test('commande file-browser.clear sans adresse : refus clair', async () => {
  const worker = await mountWorker(main, { host: mockHost() })
  try {
    await assert.rejects(worker.command('file-browser.clear'), /adresse du serveur/)
  } finally {
    await worker.deactivate()
  }
})

test('fb.forget : oublie l\'adresse', async () => {
  await withWorker({}, async ({ worker, host }) => {
    assert.deepEqual(await worker.request('fb.forget'), { ok: true })
    assert.equal(host.data().secrets['server-link'], undefined)
    assert.equal((await worker.request('fb.status')).reason, 'not_configured')
  })
})

test('deactivate arrête la boucle d\'attente : plus aucune requête, même si le worker redémarre', async () => {
  const vps = await fakeServer({ items: [devis] })
  const worker = await mountWorker(main, { host: mockHost({ secrets: { 'server-link': vps.link } }) })
  try {
    await until('la boucle tourne', () => vps.seen.filter(r => r.url.startsWith('/api/selection/wait')).length >= 2)
  } finally {
    await worker.deactivate()
  }
  const seen = vps.seen.length
  const posts = worker.posts.length
  const updates = worker.host.calls.length
  // Une nouvelle activation (sans adresse) ne doit pas relancer l'ancienne boucle.
  const next = await mountWorker(main, { host: mockHost() })
  try {
    await new Promise(resolve => setTimeout(resolve, 500)) // plus de deux attentes du faux serveur
    assert.equal(vps.seen.length, seen, 'aucune requête après deactivate')
    assert.equal(worker.posts.length, posts)
    assert.equal(worker.host.calls.length, updates)
  } finally {
    await next.deactivate()
    await vps.close()
  }
})
