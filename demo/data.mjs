// Jeu de données de démonstration : un studio vidéo fictif, ses clients, ses devis et ses rushes.
// Sert au mode démo (demo/start.mjs) et aux tests. Aucun vrai fichier, aucun vrai client.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const DAY = 86400

// PNG minimal sans dépendance : rgb(x, y) → [r, g, b].
export function png(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgb(x, y)
      const o = y * (width * 3 + 1) + 1 + x * 3
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// PDF minimal sans dépendance (A4, Helvetica, encodage WinAnsi pour les accents) : de vrais PDF lisibles.
const WINANSI = { '•': 0x95, '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97, 'œ': 0x9c, 'Œ': 0x8c }
function pdfText(str) {
  const bytes = []
  for (const ch of str) {
    const c = WINANSI[ch] ?? (ch.codePointAt(0) < 256 ? ch.codePointAt(0) : 0x3f)
    if (c === 0x28 || c === 0x29 || c === 0x5c) bytes.push(0x5c)
    bytes.push(c)
  }
  return Buffer.from(bytes)
}
function wrap(text, width) {
  const out = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(' ')) {
      if ((line + ' ' + word).trim().length > width) { out.push(line); line = word } else line = (line + ' ' + word).trim()
    }
    out.push(line)
  }
  return out
}
export function pdf(markdown) {
  const parts = []
  let y = 790
  for (const raw of markdown.split('\n')) {
    const h1 = raw.startsWith('# '), h2 = raw.startsWith('## ')
    const text = raw.replace(/^#+\s*/, '').replace(/\*\*/g, '').replace(/^- /, '•  ')
    const size = h1 ? 18 : h2 ? 13 : 11
    const font = h1 || h2 ? 'F2' : 'F1'
    if (h2) y -= 8
    for (const line of wrap(text, h1 ? 50 : 88)) {
      if (y < 60) break
      parts.push(Buffer.from(`BT /${font} ${size} Tf 56 ${y} Td (`), pdfText(line), Buffer.from(') Tj ET\n'))
      y -= size + 5
    }
    if (h1) y -= 6
  }
  const content = Buffer.concat(parts)
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ]
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  const offsets = []
  let pos = chunks[0].length
  const push = b => { chunks.push(b); pos += b.length }
  objs.forEach((o, i) => { offsets.push(pos); push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`)) })
  offsets.push(pos)
  push(Buffer.concat([Buffer.from(`6 0 obj\n<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream\nendobj\n')]))
  const xref = pos
  push(Buffer.from(`xref\n0 7\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`))
  return Buffer.concat(chunks)
}

const PALETTE = [[233, 196, 106], [244, 162, 97], [231, 111, 81], [42, 157, 143], [38, 70, 83]]
const moodboard = () => png(320, 200, (x, y) => PALETTE[Math.min(4, Math.floor((x + (y > 100 ? 64 : 0)) / 64) % 5)])
const page = () => png(150, 200, (x, y) => (y > 24 && y < 180 && x > 18 && x < 132 && y % 12 < 3 && !(y > 40 && y < 60 && x > 90)) ? [200, 200, 205] : [252, 252, 250])
const frame = () => png(320, 180, (x, y) => {
  const inPlay = x > 140 && x < 186 && Math.abs(y - 90) < (186 - x) * 0.55
  return inPlay ? [255, 255, 255] : [20 + y / 6, 24 + y / 7, 34 + y / 5].map(Math.round)
})

const BRIEF_ARLO = `# Maison Arlo — Campagne printemps 2027

## Contexte
Maison Arlo lance sa collection de linge de maison en lin lavé. Marque française, ton chaleureux et artisanal.

## Objectif
Faire connaître la collection auprès des 28-45 ans, urbains, sensibles au fait-main.

## Livrables
- 1 film de marque de 45 s (16:9)
- 3 déclinaisons de 15 s en vertical (9:16) pour Instagram et TikTok
- 6 photos plateau

## Planning
- Tournage : 12 et 13 janvier 2027, atelier de Roubaix
- Première version : 27 janvier
- Livraison finale : 10 février

## Budget indicatif
24 000 € HT, hors achat d'espace.

## Points d'attention
- Lumière naturelle, pas d'effets appuyés.
- La voix-off est féminine, posée, sans musique envahissante.
`

const DEVIS_ARLO = `# Devis D-2026-118 — Maison Arlo

Objet : campagne printemps 2027, film de marque et déclinaisons réseaux.

## Prestations
- Préproduction (écriture, repérages, casting) : 3 200 € HT
- Tournage, 2 jours, équipe de 5 personnes : 9 800 € HT
- Montage, étalonnage et mixage du film de 45 s : 6 400 € HT
- Trois déclinaisons verticales de 15 s : 2 700 € HT
- Voix-off (comédienne, droits web 2 ans) : 1 400 € HT

## Total
23 500 € HT, soit 28 200 € TTC.

## Conditions
Acompte de 30 % à la commande, solde à la livraison. Devis valable 30 jours.
`

const SCRIPT_ARLO = `# Script voix-off — film 45 s (V2)

**Plan 1 — atelier, petit matin.**
VO : « Le lin se travaille lentement. »

**Plan 2 — mains, couture.**
VO : « Chaque pièce passe entre douze mains avant d'arriver chez vous. »

**Plan 3 — chambre baignée de lumière.**
VO : « Maison Arlo. Le temps de bien faire. »
`

const PLANNING_ARLO = `jour;heure;séquence;lieu;équipe
12/01;08:00;Installation lumière;Atelier;Chef op + électro
12/01;10:00;Plans mains et couture;Atelier;Équipe complète
12/01;15:00;Portraits artisans;Atelier;Équipe réduite
13/01;09:00;Chambre témoin;Appartement Lille;Équipe complète
13/01;14:00;Packshots;Studio;Chef op + assistant
`

const NOTES_MONTAGE = `Notes montage — Nova, film de marque
- Garder l'ouverture sur le quai, elle marche très bien.
- Raccourcir l'interview du CEO à 20 s maximum.
- Remplacer la musique du milieu : trop « pub télé ».
- Étalonnage plus chaud sur la partie atelier.
`

const RETOURS_NOVA = `Retours client du 26/11 — Nova Mobility (film de marque, V2)

1. Le logo doit apparaître dès les 5 premières secondes.
2. Mentionner « 100 % électrique » dans la voix-off.
3. La séquence de nuit est trop sombre sur mobile.
4. OK pour la musique, mais baisser son volume sous la voix.
5. Livraison V3 souhaitée avant le 6 décembre.
`

const NOTE_INTENTION = `# Note d'intention — Lumen Festival 2027

Le teaser doit donner envie sans tout montrer : des fragments de lumière, des visages, du son.
Format court (30 s), rythme qui accélère, fin sur la date et le lieu.
`

// Arborescence kDrive. Les dates sont relatives à maintenant : la démo garde un air récent.
export function demoKdrive(now = Math.floor(Date.now() / 1000)) {
  let id = 5000
  const ago = days => now - Math.round(days * DAY)
  const file = (name, ext, sizeKb, days, extra = {}) => {
    const types = { pdf: ['application/pdf', 'pdf'], png: ['image/png', 'image'], jpg: ['image/jpeg', 'image'], mp4: ['video/mp4', 'video'], mov: ['video/quicktime', 'video'], xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'spreadsheet'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text'], txt: ['text/plain', 'text'], md: ['text/markdown', 'text'], wav: ['audio/wav', 'audio'], mp3: ['audio/mpeg', 'audio'], zip: ['application/zip', 'archive'] }
    const [mime_type, extension_type] = types[ext]
    return { id: ++id, name, type: 'file', size: Math.round(sizeKb * 1024), mime_type, extension_type, last_modified_at: ago(days), ...extra }
  }
  const dir = (name, days, children) => ({ id: ++id, name, type: 'dir', last_modified_at: ago(days), children })

  const arlo = dir('Maison Arlo', 0.2, [
    file('Brief - Campagne printemps 2027.pdf', 'pdf', 412, 2, { thumbnail: page(), content: pdf(BRIEF_ARLO) }),
    file('Devis D-2026-118 - Maison Arlo.pdf', 'pdf', 96, 1, { thumbnail: page(), content: pdf(DEVIS_ARLO) }),
    file('Moodboard printemps.png', 'png', 1840, 3, { thumbnail: moodboard() }),
    file('Planning tournage.xlsx', 'xlsx', 38, 0.3),
    file('Script voix-off V2.md', 'md', 1, 0.2, { content: SCRIPT_ARLO }),
  ])
  const nova = dir('Nova Mobility', 1, [
    file('Brief - Film de marque.pdf', 'pdf', 530, 21, { thumbnail: page(), content: pdf('# Nova Mobility — film de marque\n\nFilm de 60 s sur la nouvelle navette électrique. Ton : optimiste, urbain, sans cliché technologique.\n\n## Livrables\n- Film 60 s (16:9)\n- Version 20 s pour les réseaux\n') }),
    file('Retours client 26-11.txt', 'txt', 1, 3, { content: RETOURS_NOVA }),
    file('Script voix-off V3.docx', 'docx', 64, 2),
    file('Interview CEO - montage V2.mp4', 'mp4', 1.8 * 1024 * 1024, 4, { thumbnail: frame() }),
    file('Notes montage.txt', 'txt', 1, 1, { content: NOTES_MONTAGE }),
  ])
  const lumen = dir('Lumen Festival', 9, [
    file('Note d\'intention.md', 'md', 1, 12, { content: NOTE_INTENTION }),
    file('Teaser 30s - V1.mp4', 'mp4', 412 * 1024, 9, { thumbnail: frame() }),
    file('Affiche finale.jpg', 'jpg', 2300, 10, { thumbnail: moodboard() }),
  ])
  const clients = dir('01 - Clients', 0.2, [arlo, nova, lumen, dir('Archives 2025', 200, [])])
  const devis = dir('02 - Devis', 1, Array.from({ length: 24 }, (_, i) => {
    const n = 118 - i
    const who = ['Maison Arlo', 'Nova Mobility', 'Lumen Festival', 'Atelier Brume', 'Ville de Lens', 'Cobalt Records'][i % 6]
    return file(`Devis D-2026-${n} - ${who}.pdf`, 'pdf', 80 + (i * 7) % 60, 1 + i * 3, { thumbnail: page() })
  }))
  const factures = dir('03 - Factures', 6, Array.from({ length: 9 }, (_, i) =>
    file(`Facture F-2026-0${71 - i}.pdf`, 'pdf', 70 + i * 3, 6 + i * 9, { thumbnail: page() })))
  const rushes = dir('04 - Rushes', 2, [
    dir('2026-11-21 - Tournage Nova', 8, Array.from({ length: 12 }, (_, i) =>
      file(`A001_C0${String(i + 1).padStart(2, '0')}.mov`, 'mov', (2.1 + (i % 4) * 0.7) * 1024 * 1024, 8, { thumbnail: frame() }))),
    dir('2026-11-27 - Repérages Arlo', 2, Array.from({ length: 6 }, (_, i) =>
      file(`IMG_40${12 + i}.jpg`, 'jpg', 4200 + i * 180, 2, { thumbnail: moodboard() }))),
  ])
  const sons = dir('05 - Musiques et voix', 5, [
    file('Voix-off FR - prise 2.wav', 'wav', 18 * 1024, 5),
    file('Musique libre - Horizon.mp3', 'mp3', 7.2 * 1024, 30),
  ])
  const root = dir('Studio (démo)', 0.2, [
    clients, devis, factures, rushes, sons,
    file('Charte graphique 2027.pdf', 'pdf', 3800, 40, { thumbnail: page() }),
    file('Code couleur.png', 'png', 25, 40, { thumbnail: moodboard() }),
  ])
  return {
    tree: root, rootPath: '/Private/Studio (démo)',
    favorites: [arlo.id, nova.id, rushes.id],
    recents: [nova.children[1].id, arlo.children[1].id, arlo.children[0].id, arlo.children[4].id, nova.children[3].id],
  }
}

// Deux comptes Google fictifs.
export function demoGdrive(now = Date.now()) {
  const iso = days => new Date(now - days * DAY * 1000).toISOString()
  const pro = 'acc_00000000-0000-4000-8000-000000000001'
  const perso = 'acc_00000000-0000-4000-8000-000000000002'
  const F = 'application/vnd.google-apps.folder', DOC = 'application/vnd.google-apps.document'
  const SHEET = 'application/vnd.google-apps.spreadsheet', SLIDES = 'application/vnd.google-apps.presentation'
  return {
    accounts: [{ id: pro, email: 'studio@exemple.fr' }, { id: perso, email: 'perso@exemple.fr' }],
    files: {
      [pro]: [
        { id: 'gClients27', name: 'Clients 2027', mimeType: F, parents: ['root'], modifiedTime: iso(1) },
        { id: 'gSuivi', name: 'Tableau de suivi des projets', mimeType: SHEET, parents: ['root'], modifiedTime: iso(0.1), text: 'projet,client,étape,échéance\nCampagne printemps,Maison Arlo,préproduction,12/01\nFilm de marque,Nova Mobility,V3,06/12\nTeaser,Lumen Festival,montage,20/12\n' },
        { id: 'gModele', name: 'Brief type — modèle', mimeType: DOC, parents: ['root'], modifiedTime: iso(30), text: '# Brief type\n\n1. Contexte\n2. Objectif\n3. Cible\n4. Livrables\n5. Planning\n6. Budget\n' },
        { id: 'gPres', name: 'Présentation agence 2027', mimeType: SLIDES, parents: ['root'], modifiedTime: iso(6), text: 'Diapo 1 : Qui sommes-nous\nDiapo 2 : Nos films\nDiapo 3 : Méthode\n' },
        { id: 'gArlo', name: 'Maison Arlo — échanges', mimeType: DOC, parents: ['gClients27'], modifiedTime: iso(1), text: '# Échanges Maison Arlo\n\n- 25/11 : validation du brief.\n- 27/11 : repérages faits, photos sur kDrive.\n' },
        { id: 'gNovaRetours', name: 'Retours Nova — commentaires', mimeType: DOC, parents: ['shared-x'], shared: true, modifiedTime: iso(3), text: '# Retours Nova\n\nLogo plus tôt, mention 100 % électrique, nuit trop sombre.\n' },
      ],
      [perso]: [
        { id: 'pPhotos', name: 'Photos famille', mimeType: F, parents: ['root'], modifiedTime: iso(90) },
        { id: 'pVacances', name: 'Vacances 2026.mp4', mimeType: 'video/mp4', parents: ['pPhotos'], size: 48000000, modifiedTime: iso(40) },
        { id: 'pBudget', name: 'Budget maison 2027', mimeType: SHEET, parents: ['root'], modifiedTime: iso(15), text: 'poste,montant\nloyer,1200\n' },
      ],
    },
  }
}

// Fichiers réels du VPS de démonstration.
export function writeDemoVps(root) {
  const files = {
    'clip-maison-arlo/brief.md': BRIEF_ARLO,
    'clip-maison-arlo/script-voix-off.md': SCRIPT_ARLO,
    'clip-maison-arlo/plan-de-tournage.csv': PLANNING_ARLO,
    'clip-maison-arlo/moodboard.png': moodboard(),
    'film-nova/retours-client-26-11.txt': RETOURS_NOVA,
    'film-nova/notes-montage.txt': NOTES_MONTAGE,
    'film-nova/exports/.gitkeep': '',
    'teaser-lumen/note-intention.md': NOTE_INTENTION,
    'README.md': '# Projets du studio (démo)\n\nUn dossier par film. Les exports partent dans `exports/`.\n',
  }
  const age = { 'clip-maison-arlo/brief.md': 2.1, 'clip-maison-arlo/script-voix-off.md': 0.4, 'clip-maison-arlo/plan-de-tournage.csv': 1.2, 'clip-maison-arlo/moodboard.png': 3, 'film-nova/retours-client-26-11.txt': 3.2, 'film-nova/notes-montage.txt': 1.1, 'teaser-lumen/note-intention.md': 12, 'README.md': 40 }
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, body)
    const when = new Date(Date.now() - (age[rel] ?? 20) * DAY * 1000)
    utimesSync(full, when, when)
  }
  mkdirSync(path.join(root, '_imports'), { recursive: true })
}
