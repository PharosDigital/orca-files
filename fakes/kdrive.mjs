// Faux serveur de l'API kDrive (Infomaniak), pour les tests et le mode démo.
// Reprend les routes et les champs que le noyau utilise, avec les mêmes formes de réponse.
import http from 'node:http'

// tree : { id, name, type: 'dir' | 'file', size?, mime_type?, extension_type?, last_modified_at?, content?, children? }
export function indexTree(tree, rootPath) {
  const byId = new Map()
  const walk = (node, parentId, parentPath, depth) => {
    const p = parentPath ? `${parentPath}/${node.name}` : rootPath
    byId.set(node.id, { ...node, parent_id: parentId, path: p, depth })
    for (const c of node.children || []) walk(c, node.id, p, depth + 1)
  }
  walk(tree, 1, '', 1)
  return byId
}

const publicFields = n => {
  const out = {
    id: n.id, name: n.name, type: n.type, path: n.path, parent_id: n.parent_id, depth: n.depth,
    status: null, visibility: '', drive_id: 1, created_at: n.last_modified_at, added_at: n.last_modified_at,
    last_modified_at: n.last_modified_at, updated_at: n.last_modified_at,
  }
  if (n.type === 'file') Object.assign(out, { size: n.size ?? (n.content ? Buffer.byteLength(n.content) : 0), mime_type: n.mime_type, extension_type: n.extension_type })
  return out
}

export function startFakeKdrive({ tree, rootPath = '/Private/Démo', driveId = '1234567', token = 'jeton-de-test', favorites = [], recents = [], activities = [], host = '127.0.0.1', port = 0 } = {}) {
  const byId = indexTree(tree, rootPath)
  const links = new Map()
  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type })
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
  }
  const ok = (res, data, extra = {}) => send(res, 200, { result: 'success', data, response_at: Math.floor(Date.now() / 1000), ...extra })
  const paged = (res, items, url) => {
    const limit = Math.min(Number(url.searchParams.get('limit') || 10), 1000)
    const start = Number(url.searchParams.get('cursor') || 0)
    const slice = items.slice(start, start + limit)
    const more = start + limit < items.length
    ok(res, slice.map(publicFields), { has_more: more, cursor: more ? String(start + limit) : null })
  }
  const under = (dirId, n) => { for (let p = n; p; p = byId.get(p.parent_id)) if (p.parent_id === dirId) return true; return false }

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { result: 'error', error: { code: 'not_authorized' } })
    const url = new URL(req.url, 'http://x')
    const m = url.pathname.match(/^\/([23])\/drive\/(\d+)\/(.*)$/)
    if (!m || m[2] !== String(driveId)) return send(res, 404, { result: 'error', error: { code: 'not_found' } })
    const rest = m[3]
    let r
    if (req.method === 'GET' && rest === 'files/search') {
      const q = String(url.searchParams.get('query') || '').toLowerCase()
      const dir = Number(url.searchParams.get('directory_id') || 1)
      const hits = [...byId.values()].filter(n => n.id !== tree.id && under(dir, n) && (n.name.toLowerCase().includes(q) || String(n.content || '').toLowerCase().includes(q)))
      return paged(res, hits, url)
    }
    if (req.method === 'GET' && rest === 'activities') { // activité du drive (mise à jour de l'index), la plus ancienne d'abord
      const from = Number(url.searchParams.get('from_date') || 0)
      const limit = Math.min(Number(url.searchParams.get('limit') || 10), 1000)
      const start = Number(url.searchParams.get('cursor') || 0)
      const acts = activities.filter(a => a.created_at >= from)
      const more = start + limit < acts.length
      return ok(res, acts.slice(start, start + limit), { has_more: more, cursor: more ? String(start + limit) : null })
    }
    if ((r = rest.match(/^files\/(\d+)\/count$/)) && req.method === 'GET') {
      const id = Number(r[1])
      const all = [...byId.values()].filter(n => n.id !== tree.id && (id === 1 || under(id, n)))
      return ok(res, { count: all.length, files: all.filter(n => n.type === 'file').length, directories: all.filter(n => n.type === 'dir').length })
    }
    if (req.method === 'GET' && rest === 'files/recents') return paged(res, recents.map(id => byId.get(id)).filter(Boolean), url)
    if (req.method === 'GET' && rest === 'files/favorites') return paged(res, favorites.map(id => byId.get(id)).filter(Boolean), url)
    if ((r = rest.match(/^files\/(\d+)\/files$/)) && req.method === 'GET') {
      const n = byId.get(Number(r[1]))
      if (!n) return send(res, 404, { result: 'error', error: { code: 'object_not_found' } })
      const kids = (n.children || []).map(c => byId.get(c.id))
      kids.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
      return paged(res, kids, url)
    }
    if ((r = rest.match(/^files\/(\d+)$/)) && req.method === 'GET') {
      const n = byId.get(Number(r[1]))
      return n ? ok(res, publicFields(n)) : send(res, 404, { result: 'error', error: { code: 'object_not_found' } })
    }
    if ((r = rest.match(/^files\/(\d+)\/download$/)) && req.method === 'GET') {
      const n = byId.get(Number(r[1]))
      if (!n || n.type !== 'file') return send(res, 404, { result: 'error', error: { code: 'object_not_found' } })
      let body = Buffer.from(n.content ?? `Contenu de démonstration : ${n.name}\n`)
      const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '')
      if (range) body = body.subarray(Number(range[1]), Number(range[2]) + 1)
      return send(res, range ? 206 : 200, body, n.mime_type || 'application/octet-stream')
    }
    if ((r = rest.match(/^files\/(\d+)\/thumbnail$/)) && req.method === 'GET') {
      const n = byId.get(Number(r[1]))
      if (!n?.thumbnail) return send(res, 404, { result: 'error', error: { code: 'no_thumbnail' } })
      return send(res, 200, n.thumbnail, 'image/png')
    }
    if ((r = rest.match(/^files\/(\d+)\/link$/)) && (req.method === 'GET' || req.method === 'POST')) {
      const n = byId.get(Number(r[1]))
      if (!n) return send(res, 404, { result: 'error', error: { code: 'object_not_found' } })
      if (req.method === 'GET') return links.has(n.id) ? ok(res, links.get(n.id)) : send(res, 404, { result: 'error', error: { code: 'link_not_found' } })
      const link = { url: `https://kdrive.infomaniak.com/app/share/${driveId}/demo-${n.id}`, right: 'public', can_download: true }
      links.set(n.id, link)
      return ok(res, link)
    }
    send(res, 404, { result: 'error', error: { code: 'route_not_found' } })
  })
  return new Promise(resolve => server.listen(port, host, () => {
    const { port: p } = server.address()
    resolve({ url: `http://${host}:${p}`, links, byId, activities, close: () => new Promise(done => server.close(done)) })
  }))
}
