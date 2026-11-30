#!/usr/bin/env node
// Hook d'agent : remet les fichiers joints dans le contexte, au format attendu par chaque agent.
//   node context.mjs --agent claude        (hook UserPromptSubmit : le texte de stdout rejoint le contexte)
//   node context.mjs --agent antigravity   (hook PreInvocation : JSON injectSteps sur stdout)
// Les fichiers partent une fois, avec le premier message envoyé depuis le workspace visé, puis la liste se vide.
// Ordre des opérations : copier ce qui manque (sans rien prendre), prendre la liste, écrire le texte ;
// si le texte n'a pas pu partir, la liste est remise en place. Ne bloque jamais l'agent : sortie neutre en cas d'erreur.
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import * as fb from './lib.mjs'

const agent = process.argv[process.argv.indexOf('--agent') + 1]
const NAMES = { claude: 'Claude Code', antigravity: 'Antigravity' }
const neutral = () => { if (agent === 'antigravity') process.stdout.write('{}\n') }

async function readStdin() {
  if (process.stdin.isTTY) return {}
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  try { return JSON.parse(raw) } catch { return {} }
}

// Antigravity appelle PreInvocation avant chaque appel du modèle, pas seulement quand l'utilisateur écrit :
// on ne remet les fichiers qu'au premier appel qui suit un message de l'utilisateur. invocationNum vaut 0
// à ce premier appel et repart à 0 à chaque nouveau message (vérifié sur agy). Sans ce champ : empreinte du message.
async function newAntigravityTurn(input) {
  if (typeof input.invocationNum === 'number') return input.invocationNum === 0
  const file = path.join(fb.STATE_DIR, 'agy-turns.json')
  const conv = String(input.conversationId || 'inconnue')
  const mark = crypto.createHash('sha256').update(String(input.lastUserInput ?? '')).digest('hex').slice(0, 16)
  let turns = {}
  try { turns = JSON.parse(await fs.readFile(file, 'utf8')) } catch { /* première fois */ }
  if (turns[conv]?.mark === mark) return false
  turns[conv] = { mark, at: Date.now() }
  const recent = Object.entries(turns).sort((a, b) => b[1].at - a[1].at).slice(0, 200)
  await fs.mkdir(fb.STATE_DIR, { recursive: true, mode: 0o700 })
  await fs.writeFile(file, JSON.stringify(Object.fromEntries(recent)), { mode: 0o600 })
  return true
}

let taken = null
let written = false
// Délai de garde : quoi qu'il arrive, le hook répond avant que l'agent ne l'abandonne (10 s).
const guard = setTimeout(async () => {
  if (taken && !written) await Promise.race([fb.undoTake(taken).catch(() => {}), new Promise(r => setTimeout(r, 900))])
  if (!written) neutral()
  process.exit(0)
}, 8000)

try {
  const input = await readStdin()
  const cfg = fb.loadConfig()
  if (!NAMES[agent]) {
    process.stderr.write(`file-browser : agent inconnu « ${agent} » (attendu : claude ou antigravity)\n`)
  } else {
    const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd()
    // Diagnostic (fichier hook-debug présent) : champs reçus, sans le texte du message.
    if (await fs.access(path.join(fb.STATE_DIR, 'hook-debug')).then(() => true, () => false)) {
      const { lastUserInput, prompt, transcriptPath, ...rest } = input
      await fs.appendFile(path.join(fb.STATE_DIR, 'hook-debug.log'), JSON.stringify({ t: new Date().toISOString(), agent, ...rest, lastUserInput: lastUserInput ? crypto.createHash('sha256').update(String(lastUserInput)).digest('hex').slice(0, 8) : null }) + '\n', { mode: 0o600 })
    }
    const session = input.session_id || input.conversationId || null
    const peek = await fb.peekDeliverable(cfg, { cwd })
    if (peek && (agent !== 'antigravity' || await newAntigravityTurn(input))) {
      // Les petits fichiers pas encore copiés le sont maintenant, avant de prendre la liste.
      await fb.contextFor(cfg, peek, { fetchBudgetMs: 4500 }).catch(() => {})
      taken = await fb.takeSelection(cfg, NAMES[agent], { cwd, session })
    }
    if (taken) {
      const text = await fb.contextFor(cfg, taken, { ack: agent === 'claude' })
      if (agent === 'antigravity') {
        // user_markdown : la ligne 📎 s'affiche telle quelle à l'utilisateur, sans dépendre du modèle.
        process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text, metadata: { user_markdown: fb.receipt(taken) } } }], terminationBehavior: '' }) + '\n')
      } else process.stdout.write(text + '\n')
      written = true
    }
  }
} catch (e) {
  if (taken && !written) await fb.undoTake(taken).catch(() => {})
  process.stderr.write(`file-browser : contexte non injecté (${e?.code || e?.message || e})\n`)
}
if (!written) neutral()
clearTimeout(guard)
process.exit(0)
