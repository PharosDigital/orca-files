// Hooks d'agents : core/context.mjs lancé comme le font Claude Code et Antigravity, puis les commandes
// exactes des fichiers hooks.json, passées à /bin/sh avec un HOME temporaire qui imite l'installation.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const REPO = path.join(HERE, '..')
const CONTEXT = path.join(REPO, 'core', 'context.mjs')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-hooks-'))
const root = path.join(tmp, 'projets')
mkdirSync(root)
const file = name => { const f = path.join(root, name); writeFileSync(f, name); return f }
const [brief, devis, planning, notes] = ['brief.md', 'devis.pdf', 'planning.csv', 'notes.txt'].map(file)

// HOME temporaire : ~/.local/share/file-browser/core pointe vers le noyau du dépôt, comme après install.sh.
const home = path.join(tmp, 'home')
mkdirSync(path.join(home, '.local', 'share', 'file-browser'), { recursive: true })
symlinkSync(path.join(REPO, 'core'), path.join(home, '.local', 'share', 'file-browser', 'core'))

process.env.FB_CONFIG_DIR = path.join(tmp, 'config')
process.env.FB_STATE_DIR = path.join(tmp, 'state')
process.env.FB_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.FB_PERSIST
mkdirSync(process.env.FB_CONFIG_DIR)
writeFileSync(path.join(process.env.FB_CONFIG_DIR, 'config.json'), JSON.stringify({
  vpsRoots: [root], vpsDefault: root, importDir: path.join(root, '_imports'), executorBin: path.join(tmp, 'pas-de-cli'),
}))
process.env.FB_LANG = 'fr' // textes remis aux agents vérifiés en français
const env = {
  PATH: process.env.PATH, HOME: home, FB_LANG: 'fr',
  FB_CONFIG_DIR: process.env.FB_CONFIG_DIR, FB_STATE_DIR: process.env.FB_STATE_DIR, FB_CACHE_DIR: process.env.FB_CACHE_DIR,
}

let fb, cfg
before(async () => { fb = await import('../core/lib.mjs'); cfg = fb.loadConfig() })
after(() => rmSync(tmp, { recursive: true, force: true }))

const hook = (agent, input) => spawnSync(process.execPath, [CONTEXT, '--agent', agent],
  { input: JSON.stringify(input), env, cwd: root, encoding: 'utf8', timeout: 15000 })
const shell = (command, input, e = env) => spawnSync('/bin/sh', ['-c', command],
  { input: JSON.stringify(input), env: e, cwd: root, encoding: 'utf8', timeout: 15000 })
const add = (...files) => fb.addToSelection(cfg, files.map(f => ({ source: 'vps', path: f })))
const pending = async () => (await fb.readSelection()).items.map(it => it.path).sort()
const injected = r => {
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.injectSteps.length, 1)
  return out.injectSteps[0].systemMessage
}

test('Claude : le contexte part au premier message, puis plus rien', async () => {
  await fb.clearSelection()
  await add(brief, devis)
  const first = hook('claude', { session_id: 's1', cwd: root, prompt: 'résume ces fichiers' })
  assert.equal(first.status, 0, first.stderr)
  assert.equal(first.stderr, '')
  assert.match(first.stdout, /^\[file-browser\] L'utilisateur a joint 2 élément\(s\)/)
  assert.match(first.stdout, /\n<fichiers-joints nombre="2">\n/)
  assert.ok(first.stdout.includes(`"chemin":"${realpathSync(brief)}"`))
  assert.match(first.stdout, /commence ta réponse par une seule ligne « 📎 »/, 'Claude reçoit la consigne d\'accusé')
  assert.deepEqual(await pending(), [])
  assert.equal(existsSync(fb.PENDING_MARK), false)
  const d = await fb.lastDelivery()
  assert.deepEqual([d.agent, d.count], ['Claude Code', 2])

  const second = hook('claude', { session_id: 's1', cwd: root, prompt: 'et maintenant ?' })
  assert.equal(second.status, 0)
  assert.equal(second.stdout, '')
})

test('Claude : une sélection expirée ne part pas et reste en place', async () => {
  await fb.clearSelection()
  await add(notes)
  const raw = JSON.parse(readFileSync(fb.SELECTION_FILE, 'utf8'))
  raw.updatedAt = new Date(Date.now() - 48 * 3600e3).toISOString()
  writeFileSync(fb.SELECTION_FILE, JSON.stringify(raw))
  const r = hook('claude', { session_id: 's1', cwd: root })
  assert.deepEqual([r.status, r.stdout], [0, ''])
  assert.deepEqual(await pending(), [realpathSync(notes)])
  await fb.clearSelection()
})

test('Antigravity : {} sans rien en attente, injectSteps avec une ligne 📎 sinon', async () => {
  await fb.clearSelection()
  const empty = hook('antigravity', { conversationId: 'c1', lastUserInput: 'bonjour' })
  assert.equal(empty.status, 0)
  assert.equal(empty.stdout, '{}\n')

  await add(brief, devis)
  const step = injected(hook('antigravity', { conversationId: 'c1', lastUserInput: 'lis le brief' }))
  assert.match(step.systemMessage, /^\[file-browser\] L'utilisateur a joint 2 élément\(s\)/)
  assert.doesNotMatch(step.systemMessage, /commence ta réponse/, 'Antigravity affiche lui-même la ligne 📎')
  assert.ok(step.metadata.user_markdown.startsWith('📎'))
  assert.equal(step.metadata.user_markdown, '📎 brief.md · devis.pdf')
  assert.deepEqual(await pending(), [])
})

test('Antigravity : au milieu d\'une tâche (invocationNum > 0), rien ; au message suivant (invocationNum 0), les fichiers partent', async () => {
  await fb.clearSelection()
  await add(planning)
  injected(hook('antigravity', { conversationId: 'c2', invocationNum: 0, lastUserInput: 'prépare le tournage' }))
  // Pendant que le modèle travaille sur ce message, l'utilisateur joint un autre fichier.
  await add(notes)
  const mid = hook('antigravity', { conversationId: 'c2', invocationNum: 3, lastUserInput: 'prépare le tournage' })
  assert.equal(mid.status, 0)
  assert.equal(mid.stdout, '{}\n')
  assert.deepEqual(await pending(), [realpathSync(notes)], 'toujours en attente')
  assert.ok(existsSync(fb.PENDING_MARK))
  // Un message identique au précédent (« ok », « continue ») reste un nouveau message : invocationNum repart à 0.
  const next = injected(hook('antigravity', { conversationId: 'c2', invocationNum: 0, lastUserInput: 'prépare le tournage' }))
  assert.equal(next.metadata.user_markdown, '📎 notes.txt')
  assert.match(next.systemMessage, /nombre="1"/)
  assert.deepEqual(await pending(), [])
})

test('Antigravity sans invocationNum : repli sur l\'empreinte du message', async () => {
  await fb.clearSelection()
  await add(planning)
  injected(hook('antigravity', { conversationId: 'c3', lastUserInput: 'prépare le tournage' }))
  await add(notes)
  assert.equal(hook('antigravity', { conversationId: 'c3', lastUserInput: 'prépare le tournage' }).stdout, '{}\n')
  assert.equal(injected(hook('antigravity', { conversationId: 'c3', lastUserInput: 'et les notes ?' })).metadata.user_markdown, '📎 notes.txt')
})

// Les commandes telles qu'elles sont écrites dans les adaptateurs.
const claudeCommand = JSON.parse(readFileSync(path.join(REPO, 'adapters', 'claude-code', 'file-browser', 'hooks', 'hooks.json'), 'utf8'))
  .hooks.UserPromptSubmit[0].hooks[0].command
const agyCommand = JSON.parse(readFileSync(path.join(REPO, 'adapters', 'antigravity', 'file-browser', 'hooks.json'), 'utf8'))
  ['file-browser-context'].PreInvocation[0].command

test('hooks.json : sans marqueur, Claude n\'écrit rien (code 0) et Antigravity écrit {}', async () => {
  await fb.clearSelection()
  assert.equal(existsSync(fb.PENDING_MARK), false)
  const c = shell(claudeCommand, { session_id: 's9', cwd: root })
  assert.deepEqual([c.status, c.stdout, c.stderr], [0, '', ''])
  const a = shell(agyCommand, { conversationId: 'c9', lastUserInput: 'salut' })
  assert.deepEqual([a.status, a.stdout, a.stderr], [0, '{}\n', ''])
})

test('hooks.json : avec une sélection en attente, les deux commandes la remettent', async () => {
  await fb.clearSelection()
  await add(brief)
  const c = shell(claudeCommand, { session_id: 's9', cwd: root })
  assert.equal(c.status, 0, c.stderr)
  assert.match(c.stdout, /^\[file-browser\] L'utilisateur a joint 1 élément\(s\)/)
  assert.equal(existsSync(fb.PENDING_MARK), false)

  await add(devis)
  const a = injected(shell(agyCommand, { conversationId: 'c9', invocationNum: 0, lastUserInput: 'regarde le devis' }))
  assert.equal(a.metadata.user_markdown, '📎 devis.pdf')
  assert.deepEqual(await pending(), [])
})

test('hooks.json : sans FB_STATE_DIR, le shell et Node lisent le même dossier sous $HOME', async () => {
  // Installation « réelle » dans le HOME temporaire : config, état et projets par défaut.
  const h = path.join(tmp, 'home2')
  mkdirSync(path.join(h, '.local', 'share', 'file-browser'), { recursive: true })
  symlinkSync(path.join(REPO, 'core'), path.join(h, '.local', 'share', 'file-browser', 'core'))
  mkdirSync(path.join(h, 'projets'))
  const f = path.join(h, 'projets', 'contrat.pdf')
  writeFileSync(f, 'x')
  const e = { PATH: process.env.PATH, HOME: h, FB_LANG: 'fr' }
  assert.deepEqual([shell(claudeCommand, {}, e).stdout, shell(agyCommand, {}, e).stdout], ['', '{}\n'])
  const addRun = spawnSync(process.execPath, [path.join(h, '.local', 'share', 'file-browser', 'core', 'fb.mjs'), 'add', 'vps', f],
    { env: e, encoding: 'utf8', timeout: 15000 })
  assert.equal(addRun.status, 0, addRun.stderr)
  assert.ok(existsSync(path.join(h, '.local', 'state', 'file-browser', 'pending')))
  const c = shell(claudeCommand, { session_id: 'h2', cwd: h }, e)
  assert.equal(c.status, 0, c.stderr)
  assert.match(c.stdout, /^\[file-browser\] L'utilisateur a joint 1 élément\(s\)/)
  assert.equal(existsSync(path.join(h, '.local', 'state', 'file-browser', 'pending')), false)
})
