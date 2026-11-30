import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'file-browser',
  component: 'Pane',
  requestId: 'file-browser',
  props: { title: 'Fichiers', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// Ce qu'une commande tapée dans le champ de saisie porte avec elle.
const typed = (args = '') => ({
  command: 'files', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
} as const)

const typedAs = (command: string) => ({ ...typed(), command })

// Un faux noyau : répond à la CLI `fb` comme le vrai, en mémoire.
function fakeCore() {
  const tree: Record<string, any> = {
    '': { where: '/p', parent: null, entries: [
      { source: 'vps', kind: 'dir', name: 'alpha', path: '/p/alpha' },
      { source: 'vps', kind: 'file', name: 'notes.txt', path: '/p/notes.txt' },
    ] },
    '/p/alpha': { where: '/p/alpha', parent: '/p', entries: [{ source: 'vps', kind: 'file', name: 'devis.pdf', path: '/p/alpha/devis.pdf' }] },
  }
  let items: any[] = []
  const calls: string[][] = []
  const ok = (value: unknown) => ({ value: { exitCode: 0, stdout: JSON.stringify(value), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  const run = (_: unknown, e0: { argv: readonly string[] }) => {
    const e = { argv: cli(e0.argv) }
    const [, , cmd, a, b] = e.argv
    calls.push(e.argv.slice(2))
    if (cmd === 'ls' && a === 'kdrive') return { value: { exitCode: 1, stdout: '', stderr: 'Erreur (token_invalid) : kDrive refuse le token (401).', isStdoutTruncated: false, isStderrTruncated: false } }
    if (cmd === 'ls') return ok({ source: 'vps', truncated: false, ...tree[b === '--json' || !b ? '' : b === '/p' ? '' : b] })
    if (cmd === 'add') items.push({ source: a, path: b })
    if (cmd === 'rm') items = items.filter(i => i.path !== b)
    if (cmd === 'clear') items = []
    return ok({ items })
  }
  return { run, calls, selection: () => items }
}

// La CLI est lancée par « sh -c 'exec node "$HOME/…/fb.mjs" "$@"' fb … » : ramenée ici à « node fb.mjs … ».
const cli = (argv: readonly string[]) => (argv[0] === 'sh' && argv[1] === '-c' ? ['node', 'fb.mjs', ...argv.slice(4)] : [...argv])

test('/files liste le VPS, ouvre un dossier, coche puis vide', async ($, on) => {
  const core = fakeCore()
  on('process.run', core.run)
  on('command.register', () => ({ value: { command: 'files' } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'aucune surface' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  let out = await $.command.run(typed())
  expect(out.text).toContain(' 1. [ ] ▸ alpha')
  expect(out.text).toContain(' 2. [ ]   notes.txt')

  out = await $.command.run(typed('add 2'))
  expect(out.text).toContain(' 2. [x]   notes.txt')
  expect(core.selection()).toEqual([{ source: 'vps', path: '/p/notes.txt' }])

  out = await $.command.run(typed('open 1'))
  expect(out.text).toContain('VPS : /p/alpha')
  expect(out.text).toContain('devis.pdf')

  out = await $.command.run(typed('up'))
  expect(out.text).toContain('VPS : /p')

  out = await $.command.run(typed('clear'))
  expect(out.text).toContain('Sélection : 0 élément(s)')
  expect(core.selection()).toEqual([])
})

test('une erreur de token s\'affiche, sans rien casser', async ($, on) => {
  const core = fakeCore()
  on('process.run', core.run)
  on('command.register', () => ({ value: { command: 'files' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const out = await $.command.run(typed('kdrive'))
  expect(out.text).toContain('Erreur : Erreur (token_invalid) : kDrive refuse le token (401).')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /token_invalid/ })).toBeDefined()
  await ui.unmount()
})

test('le panneau : clic sur un dossier, clic sur une case', async ($, on) => {
  const core = fakeCore()
  on('process.run', core.run)
  on('command.register', () => ({ value: { command: 'files' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'open-vps:/p/alpha' })).toBeDefined()
    await ui.unmount()
  }

  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'pick-vps:/p/notes.txt' })
  expect((await ui.find({ key: 'pick-vps:/p/notes.txt' }))?.text).toBe('[x]')
  expect(core.selection()).toEqual([{ source: 'vps', path: '/p/notes.txt' }])

  await ui.press({ key: 'open-vps:/p/alpha' })
  expect(await ui.find({ type: 'Text', text: /devis\.pdf/ })).toBeDefined()
  await ui.press({ key: 'up' })
  expect(await ui.find({ key: 'open-vps:/p/alpha' })).toBeDefined()
  await ui.unmount()
})

test('/explorer indique où est le panneau Fichiers, sans lancer de commande ni montrer de clé', async ($, on) => {
  const calls: string[][] = []
  let tabs: { browserPageId: string; url: string }[] = []
  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    calls.push(cli(e.argv))
    if (cli(e.argv)[0] === 'node' && e.argv[2] === '--url') return ok('http://100.64.0.1:8010/?k=secret\n')
    if (e.argv[0] === 'orca' && e.argv[2] === 'list') return ok(JSON.stringify({ result: { tabs } }))
    if (e.argv[0] === 'orca' && e.argv[2] === 'create') { tabs = [{ browserPageId: 'p1', url: 'http://100.64.0.1:8010/' }]; return ok('{}') }
    if (e.argv[0] === 'orca') return ok('{}')
    return ok(JSON.stringify({ where: '/p', parent: null, entries: [], items: [] }))
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'aucune surface' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const before = calls.length
  const out = await $.command.run(typedAs('explorer'))
  expect(out.text).toContain('barre latérale droite')
  expect(out.text).not.toContain('secret')
  expect(calls.slice(before).filter(c => c[0] === 'orca')).toHaveLength(0)
})
