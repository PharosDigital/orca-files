import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Entry, Source, View } from '../types'

// Ce mod n'est qu'une façade : listage, recherche et sélection passent par la CLI du noyau commun,
// la même que le panneau web et les autres agents. Il ne lit ni token ni fichier lui-même.
const PANE = 'file-browser'
// La CLI installée par install.sh, dans le dossier personnel de l'utilisateur ($HOME, résolu par le shell).
const FB_SH = 'exec node "$HOME/.local/share/file-browser/core/fb.mjs" "$@"'
const LISTED = 40 // entrées numérotées dans la réponse de /files

const EMPTY: View = { source: 'vps', where: '', label: '', parent: null, entries: [], truncated: false, selected: [], page: 0 }
const view = atom({ plugin: 'file-browser', key: 'view' } as const, EMPTY, { shape: 'view-2' })

const keyOf = (e: Entry) => (e.source === 'vps' ? `vps:${e.path}` : e.source === 'gdrive' ? `gdrive:${e.account}:${e.id}` : `kdrive:${e.id}`)
const target = (e: Entry) => (e.source === 'vps' ? String(e.path) : e.source === 'gdrive' ? `${e.account}:${e.id}` : String(e.id))
const SOURCE_NAME = { vps: 'VPS', kdrive: 'kDrive', gdrive: 'Google Drive' } as const

async function fb($: any, args: string[]): Promise<any> {
  const res = await $.process.run(['sh', '-c', FB_SH, 'fb', ...args, '--json'], { timeoutMs: 30000 })
  if (res.exitCode !== 0) {
    throw new Error(String(res.stderr || '').trim().split('\n').pop() || 'le noyau file-browser ne répond pas (install.sh lancé ?)')
  }
  return JSON.parse(res.stdout)
}

const selectedKeys = async ($: any): Promise<string[]> => (await fb($, ['selection'])).items.map(keyOf)

// Charge un dossier (ou une recherche) et l'écrit dans l'état. Une erreur s'affiche, elle ne bloque rien.
async function show($: any, source: Source, where?: string, query?: string): Promise<View> {
  let next: View
  try {
    const l = query
      ? await fb($, ['search', source, query, ...(where ? [where] : [])])
      : await fb($, ['ls', source, ...(where ? [where] : [])])
    const here = query ? await fb($, ['ls', source, ...(where ? [where] : [])]) : l
    next = {
      source, where: String(here.where), label: String(here.path || here.where), parent: here.parent ?? null,
      entries: l.entries.slice(0, 500), truncated: Boolean(l.truncated) || l.entries.length > 500,
      query, selected: await selectedKeys($), page: 0,
    }
  } catch (err) {
    const before = await read($, view)
    next = { ...before, source, error: err instanceof Error ? err.message : String(err) }
  }
  await update($, view, () => next)
  return next
}

async function toggle($: any, entry: Entry): Promise<View> {
  const before = await read($, view)
  let next: View
  try {
    const op = before.selected.includes(keyOf(entry)) ? 'rm' : 'add'
    const sel = await fb($, [op, entry.source, target(entry)])
    next = { ...before, error: undefined, selected: sel.items.map(keyOf) }
  } catch (err) {
    next = { ...before, error: err instanceof Error ? err.message : String(err) }
  }
  await update($, view, () => next)
  return next
}

// Le panneau Fichiers vit dans la barre latérale droite d'Orca (plugin « Fichiers ») : plus d'onglet de navigateur.
async function openExplorer(_$: any): Promise<string> {
  return 'Le panneau Fichiers est dans la barre latérale droite d\'Orca (icône dossier). Double-cliquez un fichier pour le joindre au prochain message ; la barre d\'état d\'Orca montre ce qui est joint.'
}

// Le texte rendu par /files : utilisable seul, là où aucun panneau n'est dessiné (chat Orca).
function describe(v: View): string {
  const lines = [`${SOURCE_NAME[v.source]} : ${v.label}${v.query ? ` — recherche « ${v.query} »` : ''}`]
  if (v.error) lines.push(`Erreur : ${v.error}`)
  if (!v.entries.length && !v.error) lines.push(v.query ? 'Aucun résultat.' : 'Dossier vide.')
  v.entries.slice(0, LISTED).forEach((e, i) => {
    lines.push(`${String(i + 1).padStart(2)}. ${v.selected.includes(keyOf(e)) ? '[x]' : '[ ]'} ${e.kind === 'dir' ? '▸ ' : '  '}${e.name}`)
  })
  if (v.entries.length > LISTED) lines.push(`… ${v.entries.length - LISTED} autres : /files search <texte>`)
  if (v.truncated) lines.push('Liste tronquée par la source.')
  lines.push(`Sélection : ${v.selected.length} élément(s). /files open <n> · add <n…> · rm <n…> · up · search <texte> · vps · kdrive · gdrive · clear`)
  return lines.join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'files',
      description: 'Parcourir kDrive, VPS et Google Drive : /files [vps|kdrive|gdrive] · open <n> · add <n…> · rm <n…> · up · search <texte> · clear',
    })
    await $.command.register({
      name: 'explorer',
      description: 'Où trouver le panneau Fichiers dans Orca',
    })
    void $.ui.open({ id: PANE, title: 'Fichiers' })
    await show($, 'vps')
    return next(e)
  })

  on('command.run', { command: 'explorer' }, async $ => ({ text: await openExplorer($) }))

  on('command.run', { command: 'files' }, async ($, e) => {
    const [verb = '', ...rest] = (e.args ?? '').trim().split(/\s+/)
    const now = await read($, view)
    const picked = (): Entry[] => rest.flatMap(n => now.entries[Number(n) - 1] ?? [])
    let v: View
    if (verb === 'kdrive' || verb === 'vps' || verb === 'gdrive') v = await show($, verb, rest.join(' ') || undefined)
    else if (verb === 'search') v = rest.length ? await show($, now.source, now.where || undefined, rest.join(' ')) : { ...now, error: 'Usage : /files search <texte>' }
    else if (verb === 'up') v = now.parent ? await show($, now.source, now.parent === 'accounts' ? undefined : now.parent) : { ...now, error: 'Déjà à la racine autorisée.' }
    else if (verb === 'open') {
      const dir = picked()[0]
      v = dir?.kind === 'dir' ? await show($, dir.source, target(dir)) : { ...now, error: 'Usage : /files open <n>, n étant le numéro d\'un dossier.' }
    } else if (verb === 'add' || verb === 'rm') {
      v = now
      if (!picked().length) v = { ...now, error: `Usage : /files ${verb} <n> [n…]` }
      for (const entry of picked().filter(x => !x.virtual)) {
        const isIn = v.selected.includes(keyOf(entry))
        if ((verb === 'add') !== isIn) v = await toggle($, entry)
      }
    } else if (verb === 'clear') {
      await fb($, ['clear'])
      v = { ...now, error: undefined, selected: [] }
      await update($, view, () => v)
    } else v = await show($, now.source, now.where || undefined) // /files seul : rafraîchit le dossier courant
    await $.ui.open({ id: PANE, title: 'Fichiers' })
    return { text: describe(v) }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    const room = Math.max(3, (e.viewport?.rows ?? 24) - 7)
    const pages = Math.max(1, Math.ceil(v.entries.length / room))
    const page = Math.min(v.page, pages - 1)
    const rows = v.entries.slice(page * room, (page + 1) * room)
    const turn = (by: number) => update($, view, s => ({ ...s, page: Math.max(0, Math.min(pages - 1, page + by)) }))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button key="src-vps" onPress={() => show($, 'vps')}>{v.source === 'vps' ? '● VPS' : 'VPS'}</Button>
          <Button key="src-kdrive" onPress={() => show($, 'kdrive')}>{v.source === 'kdrive' ? '● kDrive' : 'kDrive'}</Button>
          <Button key="src-gdrive" onPress={() => show($, 'gdrive')}>{v.source === 'gdrive' ? '● Google Drive' : 'Google Drive'}</Button>
          {v.parent && <Button key="up" onPress={() => show($, v.source, v.parent === 'accounts' ? undefined : v.parent ?? undefined)}>↑ Remonter</Button>}
          <Button key="home" onPress={() => show($, v.source)}>⌂ Racine</Button>
        </Box>
        <Text>{v.label}{v.query ? ` — « ${v.query} »` : ''}</Text>
        {v.error && <Text color="red">{v.error}</Text>}
        {v.entries.length === 0 && !v.error && <Text dimColor>{v.query ? 'Aucun résultat' : 'Dossier vide'}</Text>}
        {rows.map(x => (
          <Box flexDirection="row" gap={1}>
            {x.virtual
              ? <Text>{'   '}</Text>
              : <Button key={`pick-${keyOf(x)}`} plain onPress={() => toggle($, x)}>{v.selected.includes(keyOf(x)) ? '[x]' : '[ ]'}</Button>}
            {x.kind === 'dir'
              ? <Button key={`open-${keyOf(x)}`} plain onPress={() => show($, x.source, target(x))}>{`▸ ${x.name}`}</Button>
              : <Text>{`  ${x.name}`}</Text>}
          </Box>
        ))}
        {pages > 1 && (
          <Box flexDirection="row" gap={1}>
            <Button key="prev" onPress={() => turn(-1)}>‹</Button>
            <Text dimColor>{`${page + 1}/${pages}`}</Text>
            <Button key="next" onPress={() => turn(1)}>›</Button>
          </Box>
        )}
        <Text dimColor>{`Sélection : ${v.selected.length} · /files search <texte> · /files clear`}</Text>
      </Box>
    )
  })
}
