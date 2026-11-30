// Sources : kDrive (faux serveur Infomaniak), Google Drive (fausse CLI Executor) et VPS, avec le jeu de démo.
// Aperçus, copies locales, texte des fichiers Office, recherche dans toutes les sources, accueil du panneau.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { startFakeKdrive } from '../fakes/kdrive.mjs'
import { demoGdrive, demoKdrive, writeDemoVps } from '../demo/data.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fb-sources-'))
const dirs = { config: path.join(tmp, 'config'), state: path.join(tmp, 'state'), cache: path.join(tmp, 'cache'), projets: path.join(tmp, 'projets') }
mkdirSync(dirs.config, { recursive: true })
writeDemoVps(dirs.projets)

// Zip minimal (deflate) pour fabriquer un .docx, .pptx ou .xlsx sans dépendance.
function zip(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content), packed = zlib.deflateRawSync(data), nameBuf = Buffer.from(name), crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, packed)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + packed.length
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22)
  const n = Object.keys(entries).length
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const DOCX = zip({
  '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>`
    + '<w:p><w:r><w:t>Script voix-off V3</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t xml:space="preserve">Plan 1 :</w:t></w:r><w:r><w:tab/><w:t>« Nova &amp; la ville »</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>100 % électrique</w:t></w:r></w:p></w:body></w:document>',
})

// Démo kDrive, avec un vrai .docx à la place du contenu factice.
const K = demoKdrive()
const nodes = []
const walk = n => { nodes.push(n); for (const c of n.children || []) walk(c) }
walk(K.tree)
const node = name => nodes.find(n => n.name === name) ?? assert.fail(`absent de la démo : ${name}`)
node('Script voix-off V3.docx').content = DOCX
const G = demoGdrive()
const [PRO, PERSO] = G.accounts.map(a => a.id)
const gdriveFile = path.join(tmp, 'gdrive.json')
writeFileSync(gdriveFile, JSON.stringify(G))

process.env.FB_CONFIG_DIR = dirs.config
process.env.FB_STATE_DIR = dirs.state
process.env.FB_CACHE_DIR = dirs.cache
process.env.FB_INDEX_DIR = path.join(tmp, 'index') // jamais l'index kDrive réel
process.env.FB_KDRIVE_FAKE = '1'
process.env.FB_FAKE_GDRIVE = gdriveFile
delete process.env.FB_PERSIST // un appel de CLI par requête : pas de processus Executor qui survit aux tests

let fb, cfg, kd
before(async () => {
  kd = await startFakeKdrive({ ...K, token: 'jeton-de-test' })
  writeFileSync(path.join(dirs.config, 'kdrive-token'), 'jeton-de-test\n', { mode: 0o600 })
  writeFileSync(path.join(dirs.config, 'config.json'), JSON.stringify({
    driveId: '1234567', kdriveRoot: K.tree.id, kdriveRootName: K.tree.name, kdriveApi: kd.url,
    vpsRoots: [dirs.projets], vpsDefault: dirs.projets, importDir: path.join(dirs.projets, '_imports'),
    executorBin: path.join(HERE, '..', 'fakes', 'executor.mjs'),
  }))
  fb = await import('../core/lib.mjs')
  cfg = fb.loadConfig()
})
after(async () => {
  await kd?.close()
  rmSync(tmp, { recursive: true, force: true })
})

const ref = name => String(node(name).id)
const cacheRoot = () => realpathSync(dirs.cache)

// ---------- kDrive ----------

test('kDrive : racine listée, dossiers d\'abord, entrées complètes', async () => {
  const l = await fb.list(cfg, 'kdrive')
  assert.equal(l.where, String(K.tree.id))
  assert.equal(l.name, 'Studio (démo)')
  assert.equal(l.path, '/Private/Studio (démo)')
  assert.equal(l.parent, null)
  assert.deepEqual(l.crumbs, [{ label: 'Studio (démo)', where: String(K.tree.id) }])
  assert.deepEqual(l.entries.map(e => e.name),
    ['01 - Clients', '02 - Devis', '03 - Factures', '04 - Rushes', '05 - Musiques et voix', 'Charte graphique 2027.pdf', 'Code couleur.png'])
  assert.deepEqual(l.entries.map(e => e.kind), ['dir', 'dir', 'dir', 'dir', 'dir', 'file', 'file'])
  assert.deepEqual(l.entries.map(e => e.type), ['folder', 'folder', 'folder', 'folder', 'folder', 'pdf', 'image'])
  for (const e of l.entries) {
    const n = node(e.name)
    assert.equal(e.ref, String(n.id))
    assert.equal(e.modified, n.last_modified_at * 1000)
    assert.equal(e.link, `https://kdrive.infomaniak.com/app/drive/1234567/redirect/${n.id}`)
    assert.equal(e.path, `/Private/Studio (démo)/${e.name}`)
  }
  assert.equal(l.entries[5].size, node('Charte graphique 2027.pdf').size)
})

test('kDrive : fil d\'Ariane après deux niveaux, parent, dossier vide, erreurs', async () => {
  const root = await fb.list(cfg, 'kdrive')
  const clients = await fb.list(cfg, 'kdrive', root.entries.find(e => e.name === '01 - Clients').ref)
  const arlo = await fb.list(cfg, 'kdrive', clients.entries.find(e => e.name === 'Maison Arlo').ref)
  assert.deepEqual(arlo.crumbs, [
    { label: 'Studio (démo)', where: String(K.tree.id) },
    { label: '01 - Clients', where: ref('01 - Clients') },
    { label: 'Maison Arlo', where: ref('Maison Arlo') },
  ])
  assert.equal(arlo.parent, ref('01 - Clients'))
  assert.deepEqual(arlo.entries.map(e => [e.name, e.type]), [
    ['Brief - Campagne printemps 2027.pdf', 'pdf'], ['Devis D-2026-118 - Maison Arlo.pdf', 'pdf'],
    ['Moodboard printemps.png', 'image'], ['Planning tournage.xlsx', 'sheet'], ['Script voix-off V2.md', 'text'],
  ])
  assert.deepEqual((await fb.list(cfg, 'kdrive', ref('Archives 2025'))).entries, [])
  await assert.rejects(fb.list(cfg, 'kdrive', ref('Code couleur.png')), { code: 'not_a_directory' })
  await assert.rejects(fb.list(cfg, 'kdrive', '999999'), { code: 'not_found' })
  await assert.rejects(fb.list(cfg, 'kdrive', '../etc'), { code: 'bad_id' })
})

test('kDrive : la recherche met les correspondances de nom avant celles de contenu', async () => {
  const r = await fb.search(cfg, 'kdrive', undefined, 'arlo')
  const matches = r.entries.map(e => e.match)
  assert.ok(matches.includes('name') && matches.includes('content'))
  assert.ok(matches.lastIndexOf('name') < matches.indexOf('content'), matches.join(','))
  // Le script ne parle d'Arlo que dans son texte ; le serveur le rend avant les devis du dossier « 02 - Devis ».
  assert.equal(r.entries.find(e => e.name === 'Script voix-off V2.md').match, 'content')
  assert.equal(r.entries.find(e => e.name === 'Devis D-2026-112 - Maison Arlo.pdf').match, 'name')
  await assert.rejects(fb.search(cfg, 'kdrive', undefined, '   '), { code: 'bad_query' })
})

test('kDrive : favoris et récents', async () => {
  const fav = await fb.favoritesKdrive(cfg)
  assert.deepEqual(fav.map(e => e.name), ['04 - Rushes', 'Maison Arlo', 'Nova Mobility'])
  assert.ok(fav.every(e => e.kind === 'dir' && e.ref && e.link))
  const rec = await fb.recentKdrive(cfg, 10)
  assert.deepEqual(rec.map(e => e.name), ['Retours client 26-11.txt', 'Devis D-2026-118 - Maison Arlo.pdf',
    'Brief - Campagne printemps 2027.pdf', 'Script voix-off V2.md', 'Interview CEO - montage V2.mp4'])
})

test('kDrive : aperçu d\'un .md (markdown), d\'un .txt (texte), d\'un .docx (texte extrait), d\'un PDF (rien)', async () => {
  const md = await fb.preview(cfg, 'kdrive', ref('Script voix-off V2.md'))
  assert.equal(md.kind, 'markdown')
  assert.equal(md.language, 'markdown')
  assert.match(md.text, /^# Script voix-off — film 45 s \(V2\)/)
  assert.equal(md.info.typeLabel, 'Markdown')
  assert.equal(md.link, `https://kdrive.infomaniak.com/app/drive/1234567/redirect/${ref('Script voix-off V2.md')}`)

  const txt = await fb.preview(cfg, 'kdrive', ref('Retours client 26-11.txt'))
  assert.equal(txt.kind, 'text')
  assert.equal(txt.language, 'text')
  assert.match(txt.text, /^Retours client du 26\/11 — Nova Mobility/)
  assert.match(txt.text, /Livraison V3 souhaitée avant le 6 décembre\./)

  const docx = await fb.preview(cfg, 'kdrive', ref('Script voix-off V3.docx'))
  assert.equal(docx.kind, 'text')
  assert.equal(docx.note, 'Texte extrait du document.')
  assert.equal(docx.text, 'Script voix-off V3\nPlan 1 :\t« Nova & la ville »\n100 % électrique')

  const pdf = await fb.preview(cfg, 'kdrive', ref('Charte graphique 2027.pdf'))
  assert.equal(pdf.kind, 'none')
  await assert.rejects(fb.preview(cfg, 'kdrive', ref('Maison Arlo')), { code: 'not_a_file' })
})

test('VPS : aperçu Markdown, CSV et image', async () => {
  const md = await fb.preview(cfg, 'vps', path.join(dirs.projets, 'clip-maison-arlo', 'brief.md'))
  assert.equal(md.kind, 'markdown')
  assert.match(md.text, /^# Maison Arlo — Campagne printemps 2027/)
  const csv = await fb.preview(cfg, 'vps', path.join(dirs.projets, 'clip-maison-arlo', 'plan-de-tournage.csv'))
  assert.deepEqual([csv.kind, csv.language], ['text', 'csv'])
  const img = await fb.preview(cfg, 'vps', path.join(dirs.projets, 'clip-maison-arlo', 'moodboard.png'), { images: true })
  assert.equal(img.kind, 'image')
  assert.match(img.image, /^data:image\/png;base64,iVBORw0KGgo/)
  await assert.rejects(fb.preview(cfg, 'vps', '/etc/hostname'), { code: 'outside_roots' })
})

test('kDrive : info d\'un fichier', async () => {
  const e = await fb.info(cfg, 'kdrive', ref('Script voix-off V2.md'))
  assert.equal(e.source, 'kdrive')
  assert.equal(e.kind, 'file')
  assert.equal(e.name, 'Script voix-off V2.md')
  assert.equal(e.path, '/Private/Studio (démo)/01 - Clients/Maison Arlo/Script voix-off V2.md')
  assert.equal(e.location, '/Private/Studio (démo)/01 - Clients/Maison Arlo')
  assert.equal(e.size, 1024)
  assert.equal(e.mime, 'text/markdown')
  assert.equal(e.type, 'text')
  assert.equal(e.driveId, '1234567')
})

test('kdriveApi : Infomaniak seulement ; un faux serveur local exige FB_KDRIVE_FAKE=1 et FB_CONFIG_DIR', async () => {
  assert.equal(fb.kdriveApi({}), 'https://api.infomaniak.com')
  assert.equal(fb.kdriveApi({ kdriveApi: 'https://api.infomaniak.com/' }), 'https://api.infomaniak.com')
  assert.equal(fb.kdriveApi({ kdriveApi: kd.url }), kd.url)
  for (const bad of ['https://api.infomaniak.com.evil.example', 'http://api.infomaniak.com', 'http://127.0.0.1.evil.example',
    'http://localhost:8080', 'https://evil.example', 'http://10.0.0.5:80']) {
    assert.throws(() => fb.kdriveApi({ kdriveApi: bad }), { code: 'config_invalid' }, bad)
  }
  const saved = { fake: process.env.FB_KDRIVE_FAKE, config: process.env.FB_CONFIG_DIR }
  try {
    delete process.env.FB_KDRIVE_FAKE
    assert.throws(() => fb.kdriveApi({ kdriveApi: kd.url }), { code: 'config_invalid' })
    // Le refus vient avant tout envoi du token.
    await assert.rejects(fb.listKdrive(cfg, undefined, { fresh: true }), { code: 'config_invalid' })
    process.env.FB_KDRIVE_FAKE = '1'
    delete process.env.FB_CONFIG_DIR
    assert.throws(() => fb.kdriveApi({ kdriveApi: kd.url }), { code: 'config_invalid' }, 'il faut aussi un dossier de configuration à part')
  } finally {
    process.env.FB_KDRIVE_FAKE = saved.fake
    process.env.FB_CONFIG_DIR = saved.config
  }
})

test('fetchToCache : copie kDrive dans FB_CACHE_DIR, en 600, retrouvée par localCopy', async () => {
  const item = await fb.info(cfg, 'kdrive', ref('Notes montage.txt'))
  assert.equal(await fb.localCopy(item), null)
  const [r, same] = await Promise.all([fb.fetchToCache(cfg, item), fb.fetchToCache(cfg, item)])
  assert.equal(r, same, 'deux demandes simultanées : un seul téléchargement')
  assert.ok(realpathSync(r.path).startsWith(cacheRoot() + path.sep), r.path)
  assert.equal(readFileSync(r.path, 'utf8'), node('Notes montage.txt').content)
  assert.equal(statSync(r.path).mode & 0o777, 0o600)
  assert.equal(await fb.localCopy(item), r.path)
  assert.equal((await fb.fetchToCache(cfg, item)).cached, true)
  assert.equal(await fb.localCopy({ ...item, modified: Date.now() + 3600e3 }), null, 'copie plus ancienne que l\'original : ignorée')
})

test('fetchToCache : too_large si la taille annoncée ou reçue dépasse maxBytes, sans fichier laissé', async () => {
  const big = await fb.info(cfg, 'kdrive', ref('Brief - Campagne printemps 2027.pdf'))
  await assert.rejects(fb.fetchToCache(cfg, big, { maxBytes: 100 * 1024 }), { code: 'too_large' })
  assert.equal(await fb.localCopy(big), null)
  // Taille annoncée fausse : la copie s'arrête en cours de route.
  const liar = { ...(await fb.info(cfg, 'kdrive', ref('Note d\'intention.md'))), size: 10 }
  await assert.rejects(fb.fetchToCache(cfg, liar, { maxBytes: 64 }), { code: 'too_large', message: /plus lourd qu'annoncé/ })
  assert.equal(await fb.localCopy(liar), null)
  const dir = path.join(dirs.cache, 'files', 'kdrive', String(liar.id))
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], [], 'pas de .part abandonné')
  await assert.rejects(fb.fetchToCache(cfg, await fb.info(cfg, 'kdrive', ref('Maison Arlo'))), { code: 'not_a_file' })
})

test('officeText : texte d\'un .docx, d\'un .pptx (diapositives dans l\'ordre) et d\'un .xlsx', async () => {
  const office = path.join(dirs.projets, 'office')
  mkdirSync(office, { recursive: true })
  const docx = path.join(office, 'script.docx')
  writeFileSync(docx, DOCX)
  const out = await fb.officeText(docx)
  assert.ok(realpathSync(out).startsWith(cacheRoot() + path.sep), out)
  assert.equal(readFileSync(out, 'utf8'), 'Script voix-off V3\nPlan 1 :\t« Nova & la ville »\n100 % électrique')
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.equal(await fb.officeText(docx), out, 'gardé en cache')

  const slide = t => `<p:sld xmlns:a="a" xmlns:p="p"><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sld>`
  const pptx = path.join(office, 'deck.pptx')
  writeFileSync(pptx, zip({ 'ppt/slides/slide10.xml': slide('Dix'), 'ppt/slides/slide2.xml': slide('Deux'), 'ppt/slides/slide1.xml': slide('Un') }))
  assert.equal(readFileSync(await fb.officeText(pptx), 'utf8'),
    '--- Diapositive 1 ---\nUn\n\n--- Diapositive 2 ---\nDeux\n\n--- Diapositive 3 ---\nDix')

  const xlsx = path.join(office, 'budget.xlsx')
  writeFileSync(xlsx, zip({
    'xl/sharedStrings.xml': '<sst><si><t>poste</t></si><si><t>montant</t></si><si><t>loyer; charges</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1200</v></c></row></sheetData></worksheet>',
  }))
  assert.equal(readFileSync(await fb.officeText(xlsx), 'utf8'), '--- sheet1 ---\nposte;montant\nloyer, charges;1200')

  const broken = path.join(office, 'abime.docx')
  writeFileSync(broken, 'pas un zip')
  assert.equal(await fb.officeText(broken), null)
  assert.equal(await fb.officeText(path.join(dirs.projets, 'README.md')), null)
})

// ---------- Google Drive ----------

test('Google Drive : liste des comptes (entrées virtuelles)', async () => {
  const l = await fb.list(cfg, 'gdrive')
  assert.equal(l.where, 'accounts')
  assert.deepEqual(l.crumbs, [{ label: 'Google Drive', where: 'accounts' }])
  assert.deepEqual(l.entries.map(e => [e.name, e.ref]), [
    ['Mon Drive · studio@exemple.fr', `${PRO}:root`], ['Partagés avec moi · studio@exemple.fr', `${PRO}:shared`],
    ['Mon Drive · perso@exemple.fr', `${PERSO}:root`], ['Partagés avec moi · perso@exemple.fr', `${PERSO}:shared`],
  ])
  assert.ok(l.entries.every(e => e.virtual === true && e.kind === 'dir' && e.type === 'folder'))
  assert.deepEqual((await fb.gdriveAccounts(cfg)).map(a => a.email), ['studio@exemple.fr', 'perso@exemple.fr'])
})

test('Google Drive : dossier listé, fil d\'Ariane, partagés avec moi, emplacements invalides', async () => {
  const root = await fb.list(cfg, 'gdrive', `${PRO}:root`)
  assert.deepEqual(root.entries.map(e => [e.name, e.kind, e.type]), [
    ['Clients 2027', 'dir', 'folder'], ['Brief type — modèle', 'file', 'doc'],
    ['Présentation agence 2027', 'file', 'slides'], ['Tableau de suivi des projets', 'file', 'sheet'],
  ])
  assert.deepEqual(root.crumbs, [{ label: 'Google Drive', where: 'accounts' }, { label: 'Mon Drive · studio@exemple.fr', where: `${PRO}:root` }])
  const e = root.entries[0]
  assert.equal(e.ref, `${PRO}:gClients27`)
  assert.equal(e.accountEmail, 'studio@exemple.fr')
  assert.match(e.link, /^https:\/\/drive\.google\.com\//)

  const sub = await fb.list(cfg, 'gdrive', e.ref)
  assert.deepEqual(sub.crumbs, [
    { label: 'Google Drive', where: 'accounts' },
    { label: 'Mon Drive · studio@exemple.fr', where: `${PRO}:root` },
    { label: 'Clients 2027', where: `${PRO}:gClients27` },
  ])
  assert.equal(sub.parent, `${PRO}:root`)
  assert.deepEqual(sub.entries.map(x => x.name), ['Maison Arlo — échanges'])

  const shared = await fb.list(cfg, 'gdrive', `${PRO}:shared`)
  assert.deepEqual(shared.entries.map(x => x.name), ['Retours Nova — commentaires'])
  assert.equal(shared.crumbs[1].label, 'Partagés avec moi · studio@exemple.fr')

  await assert.rejects(fb.list(cfg, 'gdrive', 'nimporte:quoi'), { code: 'bad_id' })
  await assert.rejects(fb.list(cfg, 'gdrive', 'acc_99999999-0000-4000-8000-000000000009:root'), { code: 'not_found' })
})

test('Google Drive : une vidéo se télécharge par son lien Drive ; pas de miniature sans lien Google', async () => {
  const v = await fb.info(cfg, 'gdrive', `${PERSO}:pVacances`)
  assert.equal(v.downloadLink, 'https://drive.google.com/uc?id=pVacances&export=download')
  const doc = await fb.info(cfg, 'gdrive', `${PRO}:gModele`)
  assert.equal(doc.downloadLink, undefined)
  assert.deepEqual(await fb.thumbnail(cfg, 'gdrive', `${PERSO}:pVacances`), { mime: null, data: null, duration: null })
  assert.deepEqual(await fb.thumbnail(cfg, 'gdrive', 'nimporte:quoi'), { data: null })
})

test('searchAll : trois groupes (kdrive, vps, gdrive), noms d\'abord dans chacun', async () => {
  const r = await fb.searchAll(cfg, 'arlo')
  assert.equal(r.query, 'arlo')
  assert.deepEqual(r.groups.map(g => [g.source, g.error]), [['kdrive', null], ['vps', null], ['gdrive', null]])
  for (const g of r.groups) {
    assert.ok(g.entries.length > 0, g.source)
    const m = g.entries.map(e => e.match)
    assert.ok(m.indexOf('content') === -1 || m.lastIndexOf('name') < m.indexOf('content'), `${g.source} : ${m}`)
  }
  assert.ok(r.groups[1].entries.some(e => e.name === 'clip-maison-arlo' && e.kind === 'dir'))
  const gd = r.groups[2].entries
  assert.equal(gd[0].name, 'Maison Arlo — échanges')
  assert.equal(gd.find(e => e.name === 'Tableau de suivi des projets').match, 'content')
  await assert.rejects(fb.searchAll(cfg, '  '), { code: 'bad_query' })
})

test('searchAll : une source en panne donne une erreur dans son groupe, les autres répondent', async () => {
  const noCli = await fb.searchAll({ ...cfg, executorBin: path.join(tmp, 'pas-de-cli') }, 'arlo')
  const [k, v, g] = noCli.groups
  assert.equal(g.error.code, 'not_connected')
  assert.deepEqual(g.entries, [])
  assert.ok(k.error === null && k.entries.length > 0)
  assert.ok(v.error === null && v.entries.length > 0)

  const noDrive = await fb.searchAll({ ...cfg, driveId: '999' }, 'arlo')
  assert.equal(noDrive.groups[0].error.code, 'not_found')
  assert.ok(noDrive.groups[1].entries.length > 0 && noDrive.groups[2].entries.length > 0)
})

test('home : favoris, récents de toutes les sources (du plus récent au plus ancien), derniers envois', async () => {
  await fb.clearSelection()
  await fb.addToSelection(cfg, [{ source: 'vps', path: path.join(dirs.projets, 'README.md') }])
  const taken = await fb.takeSelection(cfg, 'Claude Code')
  const h = await fb.home(cfg)
  assert.deepEqual(h.errors, [])
  assert.deepEqual(h.favorites.map(e => e.name), ['04 - Rushes', 'Maison Arlo', 'Nova Mobility'])
  assert.ok(h.recents.length > 0 && h.recents.length <= 16)
  assert.deepEqual([...new Set(h.recents.map(e => e.source))].sort(), ['gdrive', 'kdrive', 'vps'])
  for (let i = 1; i < h.recents.length; i++) assert.ok(h.recents[i - 1].modified >= h.recents[i].modified)
  assert.deepEqual(h.sent[0], { at: taken.delivery.at, agent: 'Claude Code', count: 1, names: ['README.md'], where: taken.delivery.where })
  assert.equal(h.sent[0].items, undefined, 'l\'accueil ne renvoie pas le détail des envois')

  const down = await fb.home({ ...cfg, executorBin: path.join(tmp, 'pas-de-cli') })
  assert.deepEqual(down.errors.map(e => e.source), ['gdrive'])
  assert.ok(down.favorites.length === 3 && down.recents.length > 0)
})

test('fetchToCache : un Google Doc devient un .md, un Sheet un .csv, un PDF est refusé', async () => {
  const doc = await fb.info(cfg, 'gdrive', `${PRO}:gModele`)
  const r = await fb.fetchToCache(cfg, doc)
  assert.ok(r.path.endsWith('.md'), r.path)
  assert.ok(realpathSync(r.path).startsWith(cacheRoot() + path.sep))
  assert.equal(readFileSync(r.path, 'utf8'), G.files[PRO].find(f => f.id === 'gModele').text)
  assert.equal(statSync(r.path).mode & 0o777, 0o600)
  assert.equal(await fb.localCopy(doc), r.path)

  const sheet = await fb.fetchToCache(cfg, await fb.info(cfg, 'gdrive', `${PERSO}:pBudget`))
  assert.ok(sheet.path.endsWith('.csv'))
  assert.equal(readFileSync(sheet.path, 'utf8'), 'poste,montant\nloyer,1200\n')

  const pdf = { source: 'gdrive', kind: 'file', account: PRO, id: 'unPdf', name: 'contrat.pdf', mime: 'application/pdf' }
  await assert.rejects(fb.fetchToCache(cfg, pdf), { code: 'not_supported' })
})

test('recherche dans une seule source, depuis sa racine (onglet actif du panneau)', async () => {
  const k = await fb.searchSource(cfg, 'kdrive', 'devis')
  assert.ok(k.entries.length > 5)
  assert.ok(k.entries.every(e => e.source === 'kdrive'))
  const v = await fb.searchSource(cfg, 'vps', 'brief')
  assert.ok(v.entries.some(e => e.name === 'brief.md'))
  assert.ok(v.entries.every(e => e.source === 'vps'))
  await assert.rejects(fb.searchSource(cfg, 'kdrive', '  '), { code: 'bad_query' })
})

test('aperçu par morceaux : un PDF kDrive se relit à l\'octet près, une image du VPS aussi', async () => {
  const pdf = node('Brief - Campagne printemps 2027.pdf')
  const want = Buffer.from(pdf.content)
  const parts = []
  for (let off = 0; ; ) {
    const c = await fb.readRange(cfg, 'kdrive', String(pdf.id), off, 1000)
    assert.equal(c.size, pdf.size)
    parts.push(Buffer.from(c.data, 'base64'))
    off += c.length
    if (!c.length || off >= want.length) break
  }
  assert.ok(Buffer.concat(parts).subarray(0, want.length).equals(want), 'octets identiques')
  const img = path.join(realpathSync(dirs.projets), 'clip-maison-arlo', 'moodboard.png')
  const c = await fb.readRange(cfg, 'vps', img, 0)
  assert.ok(Buffer.from(c.data, 'base64').equals(readFileSync(img)))
  await assert.rejects(fb.readRange(cfg, 'vps', path.join(realpathSync(dirs.projets), 'clip-maison-arlo')), { code: 'not_a_file' })
  await assert.rejects(fb.readRange(cfg, 'gdrive', `${PRO}:gModele`), { code: 'not_supported' })
})

test('miniature kDrive en base64, rien pour les autres sources', async () => {
  const t = await fb.thumbnail(cfg, 'kdrive', String(node('Moodboard printemps.png').id))
  assert.equal(t.mime, 'image/png')
  assert.ok(Buffer.from(t.data, 'base64').subarray(1, 4).toString() === 'PNG')
  assert.deepEqual(await fb.thumbnail(cfg, 'vps', '/x'), { data: null })
})
