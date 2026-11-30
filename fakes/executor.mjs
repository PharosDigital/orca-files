#!/usr/bin/env node
// Fausse CLI Executor (Google Drive), pour les tests et le mode démo.
// Données : le fichier JSON nommé par FB_FAKE_GDRIVE, de la forme
//   { accounts: [{ id, email }], files: { <accountId>: [{ id, name, mimeType, parents, size?, modifiedTime?, shared?, text?, trashed? }] },
//     changes?: { <accountId>: [{ fileId, removed? }] },  journal de la Changes API (le jeton est la position dans le journal)
//     paused?: true }                                      tout appel est mis en pause (approbation demandée)
// Répond comme la vraie CLI aux trois usages du noyau : `search`, `call --input` et `mcp` (JSON-RPC sur stdio).
import { readFileSync } from 'node:fs'
import readline from 'node:readline'

const data = JSON.parse(readFileSync(process.env.FB_FAKE_GDRIVE, 'utf8'))
const FOLDER = 'application/vnd.google-apps.folder'

function filesOf(accountId) {
  const files = data.files[accountId]
  if (!files) throw new Error(`compte inconnu ${accountId}`)
  return files
}

// Comprend les trois requêtes que le noyau envoie à files.list.
function list(accountId, q) {
  const files = filesOf(accountId).filter(f => !f.trashed)
  let m
  if ((m = /^'([^']+)' in parents and trashed = false$/.exec(q))) return files.filter(f => (f.parents || ['root']).includes(m[1]))
  if (q === 'sharedWithMe = true and trashed = false') return files.filter(f => f.shared)
  if (q === 'trashed = false') return files // exploration complète (index)
  if ((m = /^name contains '((?:[^'\\]|\\.)*)' and trashed = false$/.exec(q))) {
    const needle = m[1].replace(/\\(.)/g, '$1').toLowerCase()
    return files.filter(f => f.name.toLowerCase().includes(needle))
  }
  throw new Error(`requête non prise en charge : ${q}`)
}

const view = (f, accountId) => ({
  id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents || ['root'], modifiedTime: f.modifiedTime,
  ...(f.size != null ? { size: String(f.size) } : {}),
  webViewLink: `https://drive.google.com/${f.mimeType === FOLDER ? 'drive/folders' : 'file/d'}/${f.id}?compte=${accountId}`,
  ...(f.mimeType !== FOLDER && !f.mimeType?.startsWith('application/vnd.google-apps.') ? { webContentLink: `https://drive.google.com/uc?id=${f.id}&export=download` } : {}),
})

function run(call) {
  const { path, input } = call
  if (path === 'tools.google.api.drive.files.driveFilesList') {
    const { accountId } = input
    const query = input.input.query
    const all = list(accountId, query.q).sort((a, b) => (a.mimeType === FOLDER ? 0 : 1) - (b.mimeType === FOLDER ? 0 : 1) || a.name.localeCompare(b.name, 'fr'))
    const size = Math.min(Number(query.pageSize || 100), 1000)
    const start = Number(query.pageToken || 0)
    const page = all.slice(start, start + size)
    return { files: page.map(f => view(f, accountId)), ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}) }
  }
  if (path === 'tools.google.api.drive.changes.driveChangesGetStartPageToken') {
    return { kind: 'drive#startPageToken', startPageToken: String((data.changes?.[input.accountId] || []).length) }
  }
  if (path === 'tools.google.api.drive.changes.driveChangesList') {
    const { accountId } = input
    const query = input.input.query
    const log = data.changes?.[accountId] || []
    const start = Number(query.pageToken)
    if (!Number.isInteger(start) || start > log.length) throw new Error('Invalid pageToken')
    const size = Math.min(Number(query.pageSize || 100), 1000)
    const page = log.slice(start, start + size).map(c => {
      const f = filesOf(accountId).find(x => x.id === c.fileId)
      return { kind: 'drive#change', changeType: 'file', fileId: c.fileId, removed: Boolean(c.removed || !f), ...(f && !c.removed ? { file: { ...view(f, accountId), trashed: Boolean(f.trashed) } } : {}) }
    })
    return start + size < log.length ? { changes: page, nextPageToken: String(start + size) } : { changes: page, newStartPageToken: String(log.length) }
  }
  if (path === 'tools.google.api.drive.drives.driveDrivesList') return { kind: 'drive#driveList', drives: [] }
  if (path === 'tools.google.api.drive.files.driveFilesGet' && input.input.path.fileId === 'root') return { id: 'root', name: 'Mon Drive', parents: [] }
  if (path === 'tools.google.api.drive.files.driveFilesGet') {
    const { accountId } = input
    const f = filesOf(accountId).find(x => x.id === input.input.path.fileId)
    if (!f) throw new Error('File not found')
    return view(f, accountId)
  }
  if (path === 'tools.google.drive.search') {
    const q = String(input.query || '').toLowerCase()
    const kinds = { [FOLDER]: 'folder', 'application/vnd.google-apps.document': 'doc', 'application/vnd.google-apps.spreadsheet': 'sheet', 'application/vnd.google-apps.presentation': 'slides', 'application/pdf': 'pdf' }
    const all = data.accounts.flatMap(acc => filesOf(acc.id).filter(f => !f.trashed).map(f => ({ acc, f })))
      .filter(({ f }) => !q || f.name.toLowerCase().includes(q) || String(f.text || '').toLowerCase().includes(q))
      .sort((a, b) => String(b.f.modifiedTime).localeCompare(String(a.f.modifiedTime)))
      .slice(0, Number(input.max || 20))
    return { files: all.map(({ acc, f }) => ({ account: acc.email, fileId: f.id, name: f.name, type: kinds[f.mimeType] || 'file', modified: f.modifiedTime, owner: acc.email, ...(f.size != null ? { size: f.size } : {}), link: view(f, acc.id).webViewLink })), errors: [] }
  }
  if (path === 'tools.google.drive.read') {
    const acc = data.accounts.find(a => a.email === input.account)
    const f = acc && filesOf(acc.id).find(x => x.id === input.fileId)
    if (!f) throw new Error('File not found')
    return { text: String(f.text ?? '').slice(0, input.maxCharacters || 60000) }
  }
  throw new Error(`outil inconnu ${path}`)
}

function execute(calls) {
  if (data.paused) return { paused: true, approvalUrl: 'https://executor.example/approve/1' }
  return { execution: { ok: true, value: calls.map(c => { try { return { ok: true, value: run(c) } } catch (e) { return { ok: false, error: { message: e.message } } } }) } }
}

const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'search') {
  const accounts = data.accounts.map(a => `${a.id} (${a.email})`).join(', ')
  process.stdout.write(JSON.stringify({ namespaces: [{ namespace: 'google', accounts }] }) + '\n')
} else if (cmd === 'call') {
  const calls = JSON.parse(args[args.indexOf('--input') + 1])
  process.stdout.write(JSON.stringify(execute(calls)) + '\n')
} else if (cmd === 'mcp') {
  readline.createInterface({ input: process.stdin }).on('line', line => {
    let msg; try { msg = JSON.parse(line) } catch { return }
    if (msg.id == null) return
    let result
    if (msg.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'faux-executor', version: '0' } }
    else if (msg.method === 'tools/call') result = { content: [{ type: 'text', text: JSON.stringify(execute(msg.params.arguments.calls)) }] }
    else result = {}
    const delay = Number(process.env.FB_FAKE_LATENCY_MS || 0)
    setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n'), delay)
  })
} else {
  process.stderr.write(`faux executor : commande inconnue ${cmd}\n`)
  process.exit(2)
}
