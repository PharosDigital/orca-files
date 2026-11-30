import { assert, test } from 'orca/testing'
// @ts-ignore module JS sans déclarations
import * as m from './model.js'
import { setLang } from './i18n.js'

// Les assertions ci-dessous sont en français ; l'anglais est vérifié dans son propre test.
setLang('fr')

const e = (name: string, extra: Record<string, unknown> = {}) => ({ source: 'kdrive', kind: 'file', name, ref: name, id: 1, ...extra })

test('tri : nom, date, taille, dossiers d\'abord sauf pour la taille', () => {
  const list = [e('b.pdf', { size: 10, modified: 3 }), e('a.pdf', { size: 30, modified: 1 }), { ...e('Z'), kind: 'dir', modified: 2 }]
  assert.deepEqual(m.sortEntries(list, 'name').map((x: any) => x.name), ['Z', 'a.pdf', 'b.pdf'])
  assert.deepEqual(m.sortEntries(list, 'recent').map((x: any) => x.name), ['Z', 'b.pdf', 'a.pdf'])
  assert.deepEqual(m.sortEntries(list, 'big').map((x: any) => x.name), ['a.pdf', 'b.pdf', 'Z'])
  assert.deepEqual(m.sortEntries([e('x', { match: 'content' }), e('y', { match: 'name' })], 'relevance', { dirsFirst: false }).map((x: any) => x.name), ['y', 'x'])
})

test('filtres dossiers / fichiers', () => {
  const list = [e('a'), { ...e('d'), kind: 'dir' }]
  assert.deepEqual(m.filterEntries(list, 'dirs').map((x: any) => x.name), ['d'])
  assert.deepEqual(m.filterEntries(list, 'files').map((x: any) => x.name), ['a'])
})

test('aperçu : PDF, image, vidéo lourde en miniature, texte, Google', () => {
  assert.equal(m.previewKind(e('brief.pdf', { size: 400e3 })), 'pdf')
  assert.equal(m.previewKind(e('photo.jpg', { size: 2e6 })), 'image')
  assert.equal(m.previewKind(e('rush.mov', { size: 2e9 })), 'thumb')
  assert.equal(m.previewKind(e('court.mp4', { size: 5e6 })), 'video')
  assert.equal(m.previewKind(e('notes.md', { size: 100 })), 'text')
  assert.equal(m.previewKind(e('devis.docx', { size: 100 })), 'text')
  assert.equal(m.previewKind({ ...e('Doc'), source: 'gdrive', mime: 'application/vnd.google-apps.document' }), 'text')
  assert.equal(m.previewKind({ ...e('scan.pdf'), source: 'gdrive', mime: 'application/pdf' }), 'thumb')
  assert.equal(m.previewKind({ ...e('rush.mp4', { size: 2e6 }), source: 'gdrive', mime: 'video/mp4' }), 'thumb')
  assert.equal(m.previewKind({ ...e('devis.zip'), source: 'gdrive', mime: 'application/zip' }), 'none')
  assert.equal(m.duration(105533), '1 min 46')
  assert.equal(m.duration(12000), '12 s')
  assert.equal(m.duration(3725000), '1 h 02')
  assert.equal(m.duration(undefined), '')
})

test('Markdown échappé : pas de HTML injecté', () => {
  const html = m.markdownToHtml('# Titre\n- **gras** <img src=x onerror=alert(1)>')
  assert.match(html, /<h2>Titre<\/h2>/)
  assert.match(html, /<strong>gras<\/strong>/)
  assert.ok(!html.includes('<img'))
})

test('formats : taille, date relative, type', () => {
  assert.equal(m.size(1536), '1,5 Ko')
  assert.equal(m.ago(Date.now() - 3 * 3600e3), 'il y a 3 h')
  assert.equal(m.typeLabel(e('a.docx')), 'Word')
  assert.equal(m.typeLabel({ ...e('Doc'), mime: 'application/vnd.google-apps.document', type: 'doc' }), 'Google Docs')
})

test('anglais : taille, date relative, type, tri', () => {
  setLang('en')
  try {
    assert.equal(m.size(1536), '1.5 KB')
    assert.equal(m.size(500), '500 B')
    assert.equal(m.ago(Date.now() - 3 * 3600e3), '3 h ago')
    assert.equal(m.ago(Date.now() - 10e3), 'just now')
    assert.equal(m.ago(Date.now() - 30 * 3600e3), 'yesterday')
    assert.equal(m.typeLabel(e('a.docx')), 'Word')
    assert.equal(m.typeLabel(e('photo.png')), 'PNG Image')
    assert.equal(m.typeLabel({ ...e('Dossier'), kind: 'dir' }), 'Folder')
    assert.equal(m.SORTS.recent.label, 'Newest')
  } finally { setLang('fr') }
  assert.equal(m.SORTS.recent.label, 'Plus récents')
})

test('sources annoncées par le serveur : noms, capacités, apparence ; clés génériques « drive:chemin »', () => {
  m.setSources([
    { id: 'vps', label: 'VPS', short: 'VPS', caps: { bytes: true, search: 'content', recent: true, thumbnail: false, share: false, editor: true } },
    { id: 'koofr', label: 'Koofr perso', short: 'Koofr perso', caps: { bytes: true, search: 'name', recent: false, thumbnail: false, share: true, editor: false }, icon: { type: 'logo', name: 'mono-koofr' }, color: '#2f9e44' },
  ])
  assert.deepEqual([...m.SOURCE_IDS], ['vps', 'koofr'])
  assert.equal(m.SOURCE_NAME.koofr, 'Koofr perso')
  assert.deepEqual(m.SOURCE_LOOK.koofr, { icon: { type: 'logo', name: 'mono-koofr' }, color: '#2f9e44' })
  const f = { source: 'koofr', kind: 'file', name: 'brief.pdf', ref: 'Clients/brief.pdf', size: 1000 }
  assert.equal(m.keyOf(f), 'koofr:Clients/brief.pdf')
  assert.equal(m.previewKind(f), 'pdf')
  assert.equal(m.capsOf('inconnu').bytes, false)
  assert.equal(m.previewKind({ ...f, source: 'inconnu' }), 'none')
})
