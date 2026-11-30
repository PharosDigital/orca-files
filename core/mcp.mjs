#!/usr/bin/env node
// Serveur MCP (stdio, JSON-RPC une ligne par message) : mêmes outils pour tous les agents.
import readline from 'node:readline'
import * as fb from './lib.mjs'

process.env.FB_PERSIST = '1' // processus durable : connexion Executor gardée ouverte
process.on('unhandledRejection', () => { /* un échec d'Executor ne doit pas couper les outils de l'agent */ })
// Les drives changent sans redémarrer ce serveur : la liste est relue à chaque tools/list (pas d'enum figée).
const SOURCE = { type: 'string', description: 'Identifiant du drive' }
const sourcesText = () => fb.allProviders().map(p => `${p.id} = ${p.label}${p.hidden ? ' (masqué)' : ''}`).join(' ; ')
const ITEM = {
  type: 'object',
  properties: {
    source: SOURCE,
    path: { type: 'string', description: 'VPS : chemin absolu' },
    id: { type: ['integer', 'string'], description: 'kDrive ou Google Drive : identifiant du fichier ou du dossier' },
    account: { type: 'string', description: 'Google Drive : identifiant du compte (acc_…), donné par fb_list' },
    ref: { type: 'string', description: 'Autres drives (et dossiers du serveur ajoutés) : la référence « ref » donnée par fb_list ou fb_search' },
    name: { type: 'string' },
    kind: { type: 'string', enum: ['file', 'dir'] },
  },
  required: ['source'],
}

const REF = { type: 'string', description: 'VPS : chemin absolu ; kDrive : id ; Google Drive : « <compte>:<id> » ; autres drives : la « ref » donnée par fb_list ou fb_search' }

const TOOLS = [
  {
    name: 'fb_list',
    description: 'Liste un dossier du VPS, du kDrive ou de Google Drive. Sans "where" : dossier de départ de la source (dossier par défaut du drive). Chaque entrée a une "ref" à passer à fb_fetch, fb_read ou fb_list.',
    inputSchema: { type: 'object', properties: { source: SOURCE, where: { type: 'string', description: 'VPS : chemin absolu ; kDrive : id du dossier ; Google Drive : « <compte>:<id du dossier> » (ou <compte>:root, <compte>:shared) ; autres drives : chemin dans le drive (vide : racine)' } }, required: ['source'] },
    run: (cfg, a) => fb.list(cfg, a.source, a.where),
  },
  {
    name: 'fb_search',
    description: 'Cherche un fichier par nom (et par contenu sur kDrive et Google Drive). Sans "source" : dans toutes les sources à la fois, résultats groupés par source.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, source: SOURCE, where: { type: 'string', description: 'Dossier de départ (défaut : dossier de départ de la source)' } }, required: ['query'] },
    run: (cfg, a) => a.source ? fb.search(cfg, a.source, a.where, a.query, 100) : fb.searchAll(cfg, a.query),
  },
  {
    name: 'fb_fetch',
    description: 'Copie un fichier kDrive ou Google Drive (Docs, Sheets, Slides en texte) sur le VPS et renvoie le chemin local, à lire ensuite avec les outils de fichiers habituels (PDF et images compris). Pour Word, Excel et PowerPoint, renvoie aussi un .txt du texte extrait. Les fichiers déjà joints par l\'utilisateur sont souvent déjà copiés : leur chemin figure dans le message.',
    inputSchema: { type: 'object', properties: { source: SOURCE, ref: REF }, required: ['source', 'ref'] },
    run: async (cfg, a) => fb.fetchToCache(cfg, await fb.info(cfg, a.source, a.ref)),
  },
  {
    name: 'fb_read',
    description: 'Lit un fichier Google Drive en texte : Docs en Markdown, Sheets en CSV (première feuille), Slides en texte, fichiers texte tels quels. Les autres types renvoient leurs détails et leur lien.',
    inputSchema: { type: 'object', properties: { account: { type: 'string', description: 'Identifiant du compte (acc_…)' }, id: { type: 'string', description: 'Identifiant du fichier' }, maxCharacters: { type: 'integer' } }, required: ['account', 'id'] },
    run: (cfg, a) => fb.readGdrive(cfg, a.account, a.id, a.maxCharacters),
  },
  {
    name: 'fb_selection_get',
    description: 'Renvoie les fichiers que l\'utilisateur a joints dans son panneau Fichiers et qui ne sont pas encore partis. À appeler quand il parle de « la sélection » ou de « ces fichiers » sans qu\'ils figurent dans son message.',
    inputSchema: { type: 'object', properties: {} },
    run: async cfg => { const sel = await fb.readSelection(); return { state: fb.selectionState(cfg, sel), ...sel, lastDelivery: await fb.lastDelivery() } },
  },
  {
    name: 'fb_delivered',
    description: 'Renvoie la liste complète des fichiers joints aux derniers messages (le message lui-même n\'en détaille que 40). Sans argument : le dernier envoi.',
    inputSchema: { type: 'object', properties: { index: { type: 'integer', description: '0 = dernier envoi, 1 = celui d\'avant, etc.' } } },
    run: async (cfg, a) => (await fb.deliveries())[Number(a.index) || 0] ?? null,
  },
  {
    name: 'fb_selection_add',
    description: 'Joint des éléments au prochain message (visible dans le panneau Fichiers). À n\'utiliser que si l\'utilisateur le demande.',
    inputSchema: { type: 'object', properties: { items: { type: 'array', items: ITEM, minItems: 1 } }, required: ['items'] },
    run: async (cfg, a) => { const sel = await fb.addToSelection(cfg, a.items || []); fb.prefetch(cfg, sel.added); return sel },
  },
  {
    name: 'fb_selection_remove',
    description: 'Retire des éléments joints. À n\'utiliser que si l\'utilisateur le demande.',
    inputSchema: { type: 'object', properties: { items: { type: 'array', items: ITEM, minItems: 1 } }, required: ['items'] },
    run: (cfg, a) => fb.removeFromSelection((a.items || []).map(it => fb.keyOf(fb.normalizeItem(it)))),
  },
  {
    name: 'fb_selection_clear',
    description: 'Retire tous les éléments joints. À n\'utiliser que si l\'utilisateur le demande.',
    inputSchema: { type: 'object', properties: {} },
    run: () => fb.clearSelection(),
  },
]

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')

async function handle(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'file-browser', version: fb.VERSION },
    } })
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'tools/list') {
    const src = { ...SOURCE, description: `Identifiant du drive : ${sourcesText()}` }
    const withSources = schema => JSON.parse(JSON.stringify(schema), (k, v) => (v && typeof v === 'object' && v.description === SOURCE.description && v.type === 'string' ? src : v))
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ run, ...t }) => ({ ...t, inputSchema: withSources(t.inputSchema) })) } })
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find(t => t.name === params?.name)
    if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Outil inconnu : ${params?.name}` } })
    try {
      const out = await tool.run(fb.loadConfig(), params.arguments || {})
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] } })
    } catch (e) {
      // Erreur lisible par l'agent, jamais d'échec silencieux.
      const text = e instanceof fb.FbError ? `${e.code} : ${e.message}` : `erreur interne : ${e?.message || e}`
      return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text }] } })
    }
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Méthode inconnue : ${method}` } })
}

let pending = 0
let closing = false
const maybeExit = () => { if (closing && pending === 0) process.exit(0) }

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } }) }
  pending++
  handle(msg).catch(() => {}).finally(() => { pending--; maybeExit() })
})
rl.on('close', () => { closing = true; maybeExit() })
