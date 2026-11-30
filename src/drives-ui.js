// Drives : liste (ordre, masquer, modifier, retirer), assistant d'ajout (service, connexion, connexion par compte,
// apparence) et choix de l'icône (logo du service ou icône générique, couleur).
import { LOGOS } from './logos.js'
import { locale, t } from './i18n.js'
import { ago, size } from './model.js'

// Icônes génériques en plus de celles du panneau (tracés type Lucide).
export const EXTRA_ICONS = {
  briefcase: 'M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16 M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
  heart: 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M7 11V7a5 5 0 0 1 10 0v4',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
  box: 'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z M3.3 7 12 12l8.7-5 M12 22V12',
  camera: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z M12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  book: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20',
  eye: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeoff: 'M9.88 9.88a3 3 0 1 0 4.24 4.24 M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68 M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61 M2 2l20 20',
  trash: 'M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  pencil: 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
  grip: 'M9 5h.01 M9 12h.01 M9 19h.01 M15 5h.01 M15 12h.01 M15 19h.01',
}
const GENERIC = ['cloud', 'server', 'drive', 'folder', 'home', 'briefcase', 'users', 'star', 'heart', 'lock', 'globe', 'box', 'archive', 'image', 'camera', 'video', 'audio', 'book', 'code', 'stack']

// Services sans logo libre (ou retirés de Simple Icons à la demande de leur marque) : badge à initiales.
const MONOS = {
  onedrive: { text: 'O', color: '#0078d4', title: 'OneDrive' }, koofr: { text: 'K', color: '#2f9e44', title: 'Koofr' },
  pcloud: { text: 'p', color: '#17bed0', title: 'pCloud' }, jottacloud: { text: 'J', color: '#2c6bed', title: 'Jottacloud' },
  s3: { text: 'S3', color: '#e47911', title: 'Amazon S3' }, hidrive: { text: 'H', color: '#f60', title: 'HiDrive' },
  sharefile: { text: 'SF', color: '#05a5e3', title: 'ShareFile' }, putio: { text: 'p', color: '#fdce45', title: 'put.io' },
}

// Services mis en avant dans l'assistant (les autres sont dans « Tous les services »).
export const FEATURED = [
  { key: 'onedrive', type: 'onedrive', name: 'OneDrive', logo: 'mono-onedrive' },
  { key: 'dropbox', type: 'dropbox', name: 'Dropbox', logo: 'dropbox' },
  { key: 'gdrive', type: 'drive', name: 'Google Drive', logo: 'googledrive' },
  { key: 'koofr', type: 'koofr', name: 'Koofr', logo: 'mono-koofr', values: { provider: 'koofr' } },
  { key: 'kdrive', type: 'kdrive', name: 'kDrive', logo: 'infomaniak' },
  { key: 'nextcloud', type: 'webdav', name: 'Nextcloud', logo: 'nextcloud', values: { vendor: 'nextcloud' } },
  { key: 'pcloud', type: 'pcloud', name: 'pCloud', logo: 'mono-pcloud' },
  { key: 'box', type: 'box', name: 'Box', logo: 'box' },
  { key: 'mega', type: 'mega', name: 'MEGA', logo: 'mega' },
  { key: 'protondrive', type: 'protondrive', name: 'Proton Drive', logo: 'protondrive' },
  { key: 'icloud', type: 'iclouddrive', name: 'iCloud Drive', logo: 'icloud' },
  { key: 'owncloud', type: 'webdav', name: 'ownCloud', logo: 'owncloud', values: { vendor: 'owncloud' } },
  { key: 'yandex', type: 'yandex', name: 'Yandex Disk', logo: 'yandexcloud' },
  { key: 'seafile', type: 'seafile', name: 'Seafile', logo: 'seafile' },
  { key: 'jottacloud', type: 'jottacloud', name: 'Jottacloud', logo: 'mono-jottacloud' },
  { key: 's3', type: 's3', name: t('S3 (Amazon et compatibles)'), logo: 'mono-s3' },
  { key: 'b2', type: 'b2', name: 'Backblaze B2', logo: 'backblaze' },
  { key: 'sftp', type: 'sftp', name: t('Serveur SFTP'), generic: 'server' },
  { key: 'webdav', type: 'webdav', name: 'WebDAV', generic: 'globe' },
  { key: 'smb', type: 'smb', name: t('Partage réseau (SMB)'), generic: 'users' },
  { key: 'ftp', type: 'ftp', name: 'FTP', generic: 'server' },
]
const BY_TYPE = { onedrive: 'mono-onedrive', dropbox: 'dropbox', drive: 'googledrive', koofr: 'mono-koofr', kdrive: 'infomaniak', pcloud: 'mono-pcloud', box: 'box', mega: 'mega', protondrive: 'protondrive', iclouddrive: 'icloud', yandex: 'yandexcloud', seafile: 'seafile', jottacloud: 'mono-jottacloud', s3: 'mono-s3', b2: 'backblaze', 'google photos': 'googlephotos', zoho: 'zoho', hidrive: 'mono-hidrive', filen: 'filen', internetarchive: 'internetarchive', sharefile: 'mono-sharefile', putio: 'mono-putio' }
const COLORS = ['#2563eb', '#0891b2', '#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#475569']

const logoColor = name => (name.startsWith('mono-') ? MONOS[name.slice(5)]?.color : LOGOS[name]?.hex) || '#64748b'
const logoTitle = name => (name.startsWith('mono-') ? MONOS[name.slice(5)]?.title : LOGOS[name]?.title) || name
const logoExists = name => (name.startsWith('mono-') ? !!MONOS[name.slice(5)] : !!LOGOS[name])

// Icône d'un drive : logo (pastille à la couleur du service, ou à la sienne) ou icône générique teintée.
export function driveIcon(icon, color, { big = false } = {}) {
  if (color != null && !/^#[0-9a-f]{3,8}$/i.test(String(color))) color = null // jamais de texte libre dans style
  const el = document.createElement('span')
  el.className = `dicon${big ? ' big' : ''}`
  el.setAttribute('aria-hidden', 'true')
  const ns = 'http://www.w3.org/2000/svg'
  const svgEl = (d, fill) => {
    const s = document.createElementNS(ns, 'svg')
    s.setAttribute('viewBox', '0 0 24 24')
    for (const part of [d]) { const p = document.createElementNS(ns, 'path'); p.setAttribute('d', part); s.append(p) }
    s.setAttribute('class', fill ? 'fill' : 'stroke')
    return s
  }
  if (icon?.type === 'logo' && logoExists(icon.name)) {
    el.classList.add('badge')
    el.style.background = color || logoColor(icon.name)
    if (icon.name.startsWith('mono-')) { el.classList.add('mono'); el.textContent = MONOS[icon.name.slice(5)].text }
    else el.append(svgEl(LOGOS[icon.name].path, true))
    return el
  }
  const name = icon?.type === 'icon' ? icon.name : 'cloud'
  el.classList.add('generic')
  if (color) el.style.color = color
  el.append(svgEl(ICON_PATHS[name] ?? ICON_PATHS.cloud, false))
  return el
}
let ICON_PATHS = {}
export const setIconPaths = p => { ICON_PATHS = p }

// Libellés français des réglages courants de rclone (le texte d'aide d'origine reste dessous, en anglais).
const LABELS = {
  user: 'Identifiant', username: 'Identifiant', pass: 'Mot de passe', password: 'Mot de passe', url: 'Adresse (URL)',
  vendor: 'Type de serveur', provider: 'Fournisseur', host: 'Serveur', port: 'Port', endpoint: 'Adresse du service',
  region: 'Région', access_key_id: 'Clé d\'accès', secret_access_key: 'Clé secrète', bearer_token: 'Jeton d\'accès',
  key_file: 'Fichier de clé privée (sur le serveur)', key_pem: 'Clé privée (PEM)', key_file_pass: 'Phrase de passe de la clé',
  pubkey: 'Clé publique', pubkey_file: 'Fichier de clé publique', key_use_agent: 'Utiliser l\'agent SSH', use_insecure_cipher: 'Autoriser les anciens chiffrements',
  disable_hashcheck: 'Ne pas vérifier les empreintes', domain: 'Domaine', tenant: 'Locataire (tenant)', account: 'Compte', key: 'Clé',
  '2fa': 'Code de double authentification', apple_id: 'Identifiant Apple', api_key: 'Clé d\'API', library: 'Bibliothèque',
  root_folder_id: 'Dossier de départ (identifiant)', share: 'Partage', bucket: 'Bucket', location_constraint: 'Emplacement',
  acl: 'Droits par défaut', env_auth: 'Identifiants pris dans l\'environnement', mountid: 'Identifiant du point de montage',
}
const HINTS = {
  'koofr:password': 'Un mot de passe d\'application, pas votre mot de passe habituel : Koofr › Réglages › Mots de passe › Générer.',
  'koofr:user': 'L\'adresse e-mail de votre compte Koofr.',
  'webdav:url': 'L\'adresse WebDAV complète. Nextcloud : https://cloud.exemple.fr/remote.php/dav/files/VOTRE_IDENTIFIANT/',
  'webdav:pass': 'Pour Nextcloud, ownCloud ou kDrive : de préférence un mot de passe d\'application.',
  'sftp:host': 'Nom ou adresse du serveur, sans « sftp:// ».',
  'mega:pass': 'Le mot de passe de votre compte MEGA.',
  'protondrive:2fa': 'À remplir seulement si la double authentification est activée.',
}
const labelOf = o => (LABELS[o.name] ? t(LABELS[o.name]) : o.name.replace(/_/g, ' '))

// Une option de rclone s'applique-t-elle au fournisseur choisi (« AWS,Ceph », « !AWS », vide = tous) ?
function forProvider(spec, value) {
  if (!spec) return true
  const neg = spec.startsWith('!')
  const list = spec.replace(/^!/, '').split(',').map(s => s.trim())
  return neg ? !list.includes(value) : list.includes(value)
}

export function createDrivesUI(ctx) {
  const { h, icon, req, toast, message, openExternal, afterChange, rerender } = ctx
  const D = { mode: 'list', drives: null, connectors: [], error: null, busy: false, confirm: null, catalog: null, wiz: null, edit: null, ix: null }

  async function load() {
    try { const r = await req('fb.drives', undefined, 30000); D.drives = r.drives; D.connectors = r.connectors; D.error = null }
    catch (err) { D.error = message(err) }
    rerender()
  }
  function open() { D.mode = 'list'; D.wiz = null; D.edit = null; D.ix = null; D.confirm = null; load() }

  async function op(input, okText) {
    D.busy = true; rerender()
    try {
      const r = await req('fb.driveOp', input, 150000)
      if (r?.drives) D.drives = r.drives
      if (okText) toast(okText)
      return r
    } catch (err) { toast(message(err), true); throw err }
    finally { D.busy = false; rerender() }
  }

  // ---------- Liste des drives ----------
  function listView() {
    const out = [h('div', { class: 'bar' }, h('div', { class: 'crumbs' }, h('span', { class: 'here' }, t('Drives'))),
      h('button', { class: 'btn small primary', onclick: startWizard }, icon('plus'), t('Ajouter un drive')))]
    if (D.error) out.push(h('div', { class: 'banner bad' }, h('b', {}, t('Drives indisponibles')), h('span', {}, D.error)))
    if (!D.drives) { out.push(h('div', { class: 'note' }, t('Chargement…'))); return out }
    out.push(h('div', { class: 'note' }, t('Chaque drive a son onglet. Changez l\'ordre avec les flèches, masquez ceux que vous n\'utilisez pas.')))
    const rows = D.drives.map((d, i) => {
      const confirm = D.confirm === d.id
      return h('div', { class: `drive-row${d.hidden ? ' off' : ''}` },
        driveIcon(d.icon, d.color, { big: true }),
        h('div', { class: 'txt' }, h('div', { class: 'name' }, d.name, d.hidden ? h('span', { class: 'tag' }, t('masqué')) : null),
          h('div', { class: 'meta' }, [d.connectorLabel ? t(d.connectorLabel) : null, d.settings?.type && d.connector === 'rclone' ? d.settings.type : null, d.settings?.roots?.join(', '), indexBrief(d.index)].filter(Boolean).join(' · '))),
        h('div', { class: 'acts' },
          h('button', { class: 'icon-btn', title: t('Monter'), 'aria-label': t('Monter {name}', { name: d.name }), disabled: i === 0 || D.busy, onclick: () => move(i, -1) }, icon('up')),
          h('button', { class: 'icon-btn', title: t('Descendre'), 'aria-label': t('Descendre {name}', { name: d.name }), disabled: i === D.drives.length - 1 || D.busy, onclick: () => move(i, 1) }, icon('down')),
          h('button', { class: 'icon-btn', title: d.hidden ? t('Afficher l\'onglet') : t('Masquer l\'onglet'), 'aria-label': d.hidden ? t('Afficher {name}', { name: d.name }) : t('Masquer {name}', { name: d.name }), disabled: D.busy,
            onclick: async () => { await op({ op: 'update', id: d.id, patch: { hidden: !d.hidden } }).catch(() => {}); afterChange() } }, icon(d.hidden ? 'eye' : 'eyeoff')),
          h('button', { class: 'icon-btn', title: t('Nom et icône'), 'aria-label': t('Modifier {name}', { name: d.name }), onclick: () => startEdit(d) }, icon('pencil')),
          d.index ? h('button', { class: `icon-btn${d.index.enabled ? ' on' : ''}`, title: t('Index de recherche'), 'aria-label': t('Index de recherche de {name}', { name: d.name }), onclick: () => openIndex(d) }, icon('search')) : null,
          h('button', { class: 'icon-btn danger', title: t('Retirer ce drive'), 'aria-label': t('Retirer {name}', { name: d.name }), disabled: D.busy, onclick: () => { D.confirm = d.id; rerender() } }, icon('trash'))),
        confirm ? h('div', { class: 'banner warn confirm' }, h('b', {}, t('Retirer « {name} » ?', { name: d.name })),
          h('span', {}, d.connector === 'rclone' ? t('L\'onglet et la connexion enregistrée disparaissent. Aucun fichier n\'est supprimé du service.') : t('L\'onglet disparaît. Aucun fichier n\'est supprimé.')),
          h('div', { class: 'acts' },
            h('button', { class: 'btn small danger', disabled: D.busy, onclick: async () => { D.confirm = null; await op({ op: 'remove', id: d.id, confirm: true }, t('« {name} » retiré.', { name: d.name })).catch(() => {}); afterChange() } }, icon('trash'), t('Retirer')),
            h('button', { class: 'btn small ghost', onclick: () => { D.confirm = null; rerender() } }, t('Annuler')))) : null)
    })
    out.push(h('div', { class: 'drive-list' }, rows))
    return out
  }
  async function move(i, delta) {
    const ids = D.drives.map(d => d.id)
    const [x] = ids.splice(i, 1)
    ids.splice(i + delta, 0, x)
    await op({ op: 'reorder', ids }).catch(() => {})
    afterChange()
  }

  // ---------- Assistant d'ajout ----------
  async function startWizard() {
    D.mode = 'wizard'
    D.wiz = { step: 'service', filter: '', svc: null, detail: null, values: {}, name: '', advanced: false, id: null, question: null, answer: '', oauth: null, roots: '', icon: null, color: null, error: null }
    rerender()
    if (!D.catalog) {
      try { D.catalog = (await req('fb.catalog', {}, 30000)).services } catch (err) { D.wiz.error = message(err); D.catalog = [] }
      rerender()
    }
  }
  const wizHead = (title, back) => h('div', { class: 'bar' },
    h('button', { class: 'icon-btn', 'aria-label': t('Retour'), title: t('Retour'), onclick: back }, icon('left')),
    h('div', { class: 'crumbs' }, h('span', { class: 'here' }, title)))

  async function chooseService(svc) {
    const w = D.wiz
    w.svc = svc; w.error = null; w.name = svc.name; w.values = { ...(svc.values || {}) }
    w.icon = svc.logo ? { type: 'logo', name: svc.logo } : { type: 'icon', name: svc.generic || 'cloud' }
    w.color = null
    if (svc.connector) { w.step = svc.connector === 'server-folder' ? 'folder' : svc.connector === 'kdrive-api' ? 'kdrive' : 'look'; rerender(); return }
    w.step = 'connect'; w.detail = null; rerender()
    try { w.detail = await req('fb.catalog', { type: svc.type }, 30000) } catch (err) { w.error = message(err) }
    rerender()
  }

  function serviceView() {
    const w = D.wiz
    const f = w.filter.trim().toLowerCase()
    const types = new Set((D.catalog || []).map(s => s.type))
    const match = s => !f || s.name.toLowerCase().includes(f) || (s.type || '').includes(f)
    const featured = FEATURED.filter(s => types.has(s.type) && match(s))
    const card = s => h('button', { class: 'svc', onclick: () => chooseService(s) },
      driveIcon(s.logo ? { type: 'logo', name: s.logo } : { type: 'icon', name: s.generic || 'cloud' }, null, { big: true }), h('span', {}, s.name))
    const builtins = [
      { connector: 'server-folder', name: t('Dossier du serveur'), generic: 'folder', hint: t('Un dossier du VPS, lu sur place') },
      ...D.connectors.filter(c => c.addable && c.id === 'kdrive-api').map(() => ({ connector: 'kdrive-api', name: t('kDrive (API Infomaniak)'), logo: 'infomaniak' })),
      ...D.connectors.filter(c => c.addable && c.id === 'google-executor').map(() => ({ connector: 'google-executor', name: t('Google Drive (via Executor)'), logo: 'googledrive' })),
    ].filter(match)
    const others = (D.catalog || []).filter(s => !FEATURED.some(x => x.type === s.type && !x.values) && (!f || s.type.includes(f) || s.description.toLowerCase().includes(f)))
    const search = h('input', { type: 'search', class: 'input', placeholder: t('Chercher un service (Koofr, OneDrive, SFTP…)'), value: w.filter,
      oninput: ev => { w.filter = ev.target.value; rerender(); const i = document.querySelector('.wiz input[type=search]'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length) } })
    return [wizHead(t('Ajouter un drive'), open),
      h('div', { class: 'wiz' },
        search,
        w.error ? h('div', { class: 'err' }, w.error) : null,
        !D.catalog ? h('div', { class: 'note' }, t('Chargement des services…')) : null,
        featured.length ? [h('h3', {}, t('Services en ligne')), h('div', { class: 'svc-grid' }, featured.map(card))] : null,
        builtins.length ? [h('h3', {}, t('Sur ce serveur et connecteurs intégrés')), h('div', { class: 'svc-grid' }, builtins.map(card))] : null,
        others.length ? [h('h3', {}, t('Tous les services ({n})', { n: others.length })), h('div', { class: 'svc-list' }, others.map(s => h('button', { class: 'svc-line', onclick: () => chooseService({ type: s.type, name: s.description.split(/[,(]/)[0].trim() || s.type, logo: BY_TYPE[s.type], generic: 'cloud' }) },
          driveIcon(BY_TYPE[s.type] ? { type: 'logo', name: BY_TYPE[s.type] } : { type: 'icon', name: 'cloud' }, null), h('span', { class: 'name' }, s.description), h('span', { class: 'meta' }, s.type))))] : null)]
  }

  // Champ d'un réglage de rclone.
  function field(o, values, onChange, type = '') {
    const id = `opt-${o.name}`
    const cur = values[o.name] ?? ''
    const label = h('span', {}, labelOf(o), o.required ? h('b', { class: 'req' }, ' *') : null)
    const hint = HINTS[`${type}:${o.name}`] ? t(HINTS[`${type}:${o.name}`]) : null
    let input
    const provider = values.provider ?? ''
    const examples = o.examples.filter(x => forProvider(x.provider, provider))
    if (o.type === 'bool') {
      input = h('select', { id, class: 'input', onchange: ev => onChange(o.name, ev.target.value) },
        h('option', { value: '' }, t('Par défaut ({value})', { value: o.default === 'true' ? t('oui') : t('non') })), h('option', { value: 'true', selected: cur === 'true' }, t('Oui')), h('option', { value: 'false', selected: cur === 'false' }, t('Non')))
    } else if (examples.length && o.exclusive) {
      input = h('select', { id, class: 'input', onchange: ev => onChange(o.name, ev.target.value) },
        o.required ? null : h('option', { value: '' }, o.default ? t('Par défaut ({value})', { value: o.default }) : '—'),
        examples.map(x => h('option', { value: x.value, selected: cur === x.value }, x.help && x.help !== x.value ? `${x.value} — ${x.help}` : x.value)))
    } else {
      const list = examples.length ? `dl-${o.name}` : null
      input = h('input', { id, class: 'input', type: o.password ? 'password' : 'text', value: cur, placeholder: o.default || '', autocomplete: o.password ? 'new-password' : 'off', list, spellcheck: 'false',
        oninput: ev => onChange(o.name, ev.target.value, true) })
      if (list) input = [input, h('datalist', { id: list }, examples.map(x => h('option', { value: x.value }, x.help)))]
    }
    return h('label', { class: 'field', for: id }, label, input, hint ? h('small', { class: 'hint' }, hint) : null, o.help ? h('small', {}, o.help) : null)
  }

  function connectView() {
    const w = D.wiz
    const d = w.detail
    const out = [wizHead(t('Connexion : {name}', { name: w.svc.name }), () => { w.step = 'service'; rerender() })]
    const body = h('div', { class: 'wiz' })
    out.push(body)
    body.append(h('label', { class: 'field' }, h('span', {}, t('Nom du drive')),
      h('input', { class: 'input', value: w.name, oninput: ev => { w.name = ev.target.value } })))
    if (w.error) body.append(h('div', { class: 'banner bad' }, h('span', {}, w.error)))
    if (!d) { body.append(h('div', { class: 'note' }, t('Chargement des réglages…'))); return out }
    if (d.oauth) body.append(h('div', { class: 'banner info' }, h('b', {}, t('Connexion par compte')), h('span', {}, t('Vous vous connecterez à {name} dans votre navigateur à l\'étape suivante : aucun mot de passe n\'est saisi ici.', { name: w.svc.name }))))
    const provider = w.values.provider ?? ''
    const shown = d.options.filter(o => forProvider(o.provider, provider))
    const basic = shown.filter(o => !o.advanced)
    const adv = shown.filter(o => o.advanced)
    const set = (k, v, typing) => { if (v === '') delete w.values[k]; else w.values[k] = v; if (!typing || k === 'provider') rerender() }
    body.append(...basic.map(o => field(o, w.values, set, w.svc.type)))
    if (adv.length) {
      body.append(h('button', { class: 'btn small ghost', onclick: () => { w.advanced = !w.advanced; rerender() } }, icon(w.advanced ? 'up' : 'down'), t('Réglages avancés ({n})', { n: adv.length })))
      if (w.advanced) body.append(...adv.map(o => field(o, w.values, set, w.svc.type)))
    }
    body.append(h('div', { class: 'acts' },
      h('button', { class: 'btn primary', disabled: D.busy, onclick: submitConnect }, D.busy ? t('Connexion…') : t('Continuer')),
      h('button', { class: 'btn ghost', onclick: open }, t('Annuler'))))
    body.append(h('p', { class: 'fine' }, t('Les identifiants vont directement à rclone sur le serveur, qui les enregistre obscurcis dans son fichier de configuration (lisible par vous seul). Ils ne sont ni affichés ni journalisés.')))
    return out
  }
  async function submitConnect() {
    const w = D.wiz
    const missing = w.detail.options.filter(o => o.required && !o.advanced && forProvider(o.provider, w.values.provider ?? '') && !w.values[o.name] && !o.default)
    if (!w.name.trim()) { w.error = t('Donnez un nom au drive.'); rerender(); return }
    if (missing.length) { w.error = t('À remplir : {fields}', { fields: missing.map(o => o.name).join(', ') }); rerender(); return }
    w.error = null
    try { handleStep(await op({ op: 'setup-start', name: w.name, type: w.svc.type, values: w.values })) }
    catch (err) { w.error = message(err); rerender() }
  }
  function handleStep(r) {
    const w = D.wiz
    if (!w) return
    if (r.id) w.id = r.id
    if (r.done) { w.step = 'look'; w.question = null; w.oauth = null; rerender(); return }
    w.question = r.question; w.answer = r.question?.default ?? ''; w.oauth = null; w.step = 'question'
    rerender()
  }

  function questionView() {
    const w = D.wiz
    const q = w.question
    const out = [wizHead(t('Connexion : {name}', { name: w.svc.name }), cancelSetup)]
    const body = h('div', { class: 'wiz' })
    out.push(body)
    if (w.error) body.append(h('div', { class: 'banner bad' }, h('span', {}, w.error)))
    if (q.oauth) {
      const o = w.oauth
      body.append(h('h3', {}, t('Se connecter à {name}', { name: w.svc.name })),
        h('p', { class: 'fine' }, t('Votre navigateur s\'ouvre sur la page de connexion du service. Une fois connecté, revenez ici : la suite se fait seule.')),
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', disabled: D.busy || o?.waiting, onclick: beginOAuth }, icon('external'), o?.waiting ? t('En attente de la connexion…') : t('Se connecter à {name}', { name: w.svc.name }))))
      if (o?.waiting) {
        body.append(h('div', { class: 'banner info' }, h('b', {}, t('Le navigateur affiche une erreur après la connexion ?')),
          h('span', {}, t('Copiez l\'adresse de cette page (elle commence par http://127.0.0.1:53682/) et collez-la ici.')),
          h('input', { class: 'input', placeholder: 'http://127.0.0.1:53682/?state=…', value: o.paste || '', oninput: ev => { o.paste = ev.target.value } }),
          h('div', { class: 'acts' }, h('button', { class: 'btn small', disabled: D.busy, onclick: finishPasted }, t('Valider')),
            o.loginUrl ? h('button', { class: 'btn small ghost', onclick: () => openExternal(o.loginUrl) }, t('Rouvrir la page de connexion')) : null)))
      }
      return out
    }
    const help = q.help.split('\n').filter(Boolean)
    body.append(h('h3', {}, help[0] || q.name), help.length > 1 ? h('p', { class: 'fine pre' }, help.slice(1).join('\n')) : null)
    let input
    if (q.examples.length && (q.exclusive || q.type === 'bool')) {
      input = h('select', { class: 'input', onchange: ev => { w.answer = ev.target.value } },
        q.examples.map(x => h('option', { value: x.value, selected: w.answer === x.value }, x.help && x.help !== x.value ? `${x.help} (${x.value})` : x.value)))
      if (!w.answer) w.answer = q.examples[0].value
    } else input = h('input', { class: 'input', type: q.password ? 'password' : 'text', value: w.answer, oninput: ev => { w.answer = ev.target.value } })
    body.append(input, h('div', { class: 'acts' },
      h('button', { class: 'btn primary', disabled: D.busy, onclick: async () => { w.error = null; try { handleStep(await op({ op: 'setup-answer', id: w.id, result: w.answer })) } catch (err) { w.error = message(err); rerender() } } }, t('Continuer')),
      h('button', { class: 'btn ghost', onclick: cancelSetup }, t('Annuler'))))
    return out
  }
  async function beginOAuth() {
    const w = D.wiz
    w.error = null
    try {
      const r = await req('fb.oauthBegin', { id: w.id }, 90000)
      w.oauth = { waiting: true, loginUrl: r.loginUrl, listening: r.listening, paste: '' }
      rerender()
      openExternal(r.loginUrl)
    } catch (err) { w.error = message(err); rerender() }
  }
  async function finishPasted() {
    const w = D.wiz
    try { handleStep(await op({ op: 'oauth-finish', id: w.id, redirect: w.oauth.paste })) }
    catch (err) { w.error = message(err); rerender() }
  }
  // Retour du worker : la connexion par compte est arrivée sur ce PC.
  function onOAuth(e) {
    const w = D.wiz
    if (!w || e.id !== w.id) return
    if (e.ok) { toast(t('Connecté à {name}.', { name: w.svc.name })); handleStep(e.step) }
    else { w.error = e.error || t('Connexion refusée'); if (w.oauth) w.oauth.waiting = true; rerender() }
  }
  async function cancelSetup() {
    const w = D.wiz
    if (w?.id) req('fb.driveOp', { op: 'setup-cancel', id: w.id }).catch(() => {})
    startWizard()
  }

  function folderView() {
    const w = D.wiz
    return [wizHead(t('Dossier du serveur'), () => { w.step = 'service'; rerender() }),
      h('div', { class: 'wiz' },
        h('label', { class: 'field' }, h('span', {}, t('Nom du drive')), h('input', { class: 'input', value: w.name, oninput: ev => { w.name = ev.target.value } })),
        h('label', { class: 'field' }, h('span', {}, t('Dossiers (un chemin absolu par ligne)')),
          h('textarea', { class: 'input', rows: '3', placeholder: t('/home/vous/clients'), oninput: ev => { w.roots = ev.target.value } }, w.roots),
          h('small', {}, t('Le panneau ne sortira jamais de ces dossiers. Les dossiers système, les secrets et le dossier personnel entier sont refusés.'))),
        w.error ? h('div', { class: 'banner bad' }, h('span', {}, w.error)) : null,
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', onclick: () => { if (!w.roots.trim()) { w.error = t('Indiquez au moins un dossier.'); rerender(); return } w.error = null; w.step = 'look'; rerender() } }, t('Continuer'))))]
  }

  // kDrive par l'API d'Infomaniak : token, identifiant du drive, dossier de départ (facultatif).
  function kdriveView() {
    const w = D.wiz
    w.kd ??= { token: '', driveId: '', rootId: '' }
    const f = (key, label, hint, type = 'text') => h('label', { class: 'field' }, h('span', {}, label),
      h('input', { class: 'input', type, value: w.kd[key], autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: 'false', oninput: ev => { w.kd[key] = ev.target.value.trim() } }),
      hint ? h('small', { class: 'hint' }, hint) : null)
    return [wizHead(t('kDrive (API Infomaniak)'), () => { w.step = 'service'; rerender() }),
      h('div', { class: 'wiz' },
        h('label', { class: 'field' }, h('span', {}, t('Nom du drive')), h('input', { class: 'input', value: w.name, oninput: ev => { w.name = ev.target.value } })),
        f('token', t('Token d\'API'), t('Manager Infomaniak › Développeur › Tokens d\'API : créer un token avec le droit « kDrive ». Laisser vide pour garder celui déjà enregistré.'), 'password'),
        f('driveId', t('Identifiant du drive'), t('Le nombre dans l\'adresse de kDrive : kdrive.infomaniak.com/app/drive/<identifiant>/files')),
        f('rootId', t('Dossier de départ (facultatif)'), t('Identifiant d\'un dossier pour n\'afficher que lui ; vide : tout le drive.')),
        w.error ? h('div', { class: 'banner bad' }, h('span', {}, w.error)) : null,
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', onclick: () => {
          if (!/^\d+$/.test(w.kd.driveId)) { w.error = t('Indiquez l\'identifiant du drive (un nombre).'); rerender(); return }
          w.error = null; w.step = 'look'; rerender()
        } }, t('Continuer'))),
        h('p', { class: 'fine' }, t('Le token est essayé avant d\'être gardé, puis enregistré sur le serveur dans un fichier lisible par vous seul. Il n\'est ni affiché ni journalisé.')))]
  }

  // ---------- Apparence (ajout et modification) ----------
  function lookForm(state, { title, submitLabel, onSubmit, onBack }) {
    const tabs = state.pick ?? (state.icon?.type === 'logo' ? 'logo' : 'icon')
    const preview = h('div', { class: 'look-preview' }, driveIcon(state.icon, state.color, { big: true }), h('b', {}, state.name || t('Sans nom')))
    const logos = [...Object.keys(LOGOS), ...Object.keys(MONOS).map(k => `mono-${k}`)].sort((a, b) => logoTitle(a).localeCompare(logoTitle(b), 'fr'))
    const pickBtn = (ic, label) => h('button', { class: `pick${state.icon?.type === ic.type && state.icon?.name === ic.name ? ' on' : ''}`, title: label, 'aria-label': label,
      onclick: () => { if (ic.type === 'logo' && state.icon?.type !== 'logo') state.color = null; state.icon = ic; rerender() } }, driveIcon(ic, ic.type === 'icon' ? state.color : null))
    return [wizHead(title, onBack),
      h('div', { class: 'wiz' },
        preview,
        h('label', { class: 'field' }, h('span', {}, t('Nom')), h('input', { class: 'input', value: state.name, maxlength: '60', oninput: ev => { state.name = ev.target.value; preview.lastChild.textContent = ev.target.value || t('Sans nom') } })),
        h('div', { class: 'seg' },
          h('button', { class: tabs === 'logo' ? 'on' : '', onclick: () => { state.pick = 'logo'; rerender() } }, t('Logos de services')),
          h('button', { class: tabs === 'icon' ? 'on' : '', onclick: () => { state.pick = 'icon'; rerender() } }, t('Icônes'))),
        tabs === 'logo'
          ? h('div', { class: 'pick-grid' }, logos.map(n => pickBtn({ type: 'logo', name: n }, logoTitle(n))))
          : h('div', { class: 'pick-grid' }, GENERIC.map(n => pickBtn({ type: 'icon', name: n }, n))),
        h('div', { class: 'field' }, h('span', {}, state.icon?.type === 'logo' ? t('Couleur de la pastille') : t('Couleur')),
          h('div', { class: 'swatches' },
            h('button', { class: `sw auto${!state.color ? ' on' : ''}`, title: state.icon?.type === 'logo' ? t('Couleur du service') : t('Couleur du thème'), onclick: () => { state.color = null; rerender() } }, t('Auto')),
            COLORS.map(c => h('button', { class: `sw${state.color === c ? ' on' : ''}`, style: `background:${c}`, title: c, 'aria-label': t('Couleur {c}', { c }), onclick: () => { state.color = c; rerender() } })),
            h('label', { class: `sw sw-custom${state.color && !COLORS.includes(state.color) ? ' on' : ''}`, title: t('Autre couleur'), style: /^#[0-9a-f]{3,8}$/i.test(String(state.color ?? '')) && !COLORS.includes(state.color) ? `background:${state.color}` : null },
              h('input', { type: 'color', value: state.color || '#2563eb', 'aria-label': t('Autre couleur'), onchange: ev => { state.color = ev.target.value; rerender() } })))),
        state.error ? h('div', { class: 'banner bad' }, h('span', {}, state.error)) : null,
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', disabled: D.busy, onclick: onSubmit }, D.busy ? t('Un instant…') : submitLabel)))]
  }
  function lookView() {
    const w = D.wiz
    return lookForm(w, {
      title: t('Apparence'), submitLabel: t('Ajouter le drive'),
      onBack: () => { w.step = w.svc.connector === 'server-folder' ? 'folder' : w.svc.connector === 'kdrive-api' ? 'kdrive' : w.svc.connector ? 'service' : 'connect'; rerender() },
      onSubmit: async () => {
        w.error = null
        const drive = { name: w.name, icon: w.icon, color: w.color }
        if (w.svc.connector === 'server-folder') Object.assign(drive, { connector: 'server-folder', settings: { roots: w.roots.split('\n').map(s => s.trim()).filter(Boolean) } })
        else if (w.svc.connector === 'kdrive-api') Object.assign(drive, { connector: 'kdrive-api', settings: { token: w.kd?.token || undefined, driveId: w.kd?.driveId, rootId: w.kd?.rootId || undefined } })
        else if (w.svc.connector) Object.assign(drive, { connector: w.svc.connector })
        else Object.assign(drive, { connector: 'rclone', id: w.id, settings: { type: w.svc.type } })
        try {
          const r = await op({ op: 'add', drive }, t('« {name} » ajouté.', { name: w.name }))
          D.mode = 'list'; D.wiz = null
          afterChange(r.drive.id)
        } catch (err) { w.error = message(err); rerender() }
      },
    })
  }
  function startEdit(d) {
    D.mode = 'edit'
    D.edit = { id: d.id, name: d.name, icon: d.icon, color: d.color, error: null }
    rerender()
  }
  function editView() {
    const e = D.edit
    return lookForm(e, {
      title: t('Nom et icône'), submitLabel: t('Enregistrer'), onBack: open,
      onSubmit: async () => {
        try { await op({ op: 'update', id: e.id, patch: { name: e.name, icon: e.icon, color: e.color } }, t('Drive modifié.')); D.mode = 'list'; D.edit = null; afterChange() }
        catch (err) { e.error = message(err); rerender() }
      },
    })
  }

  // ---------- Index de recherche du drive ----------
  // Réglable drive par drive : activé ou non, fréquence de mise à jour, mise à jour à la demande. Désactiver efface l'index.
  const EVERY = [['hourly', 'Toutes les heures'], ['6h', 'Toutes les 6 heures'], ['daily', 'Une fois par jour'], ['weekly', 'Une fois par semaine']]
  function indexBrief(ix) {
    if (!ix?.available || !ix.enabled) return null
    if (ix.running) return t('index en cours de mise à jour')
    return ix.exists && ix.refreshedAt ? t('index mis à jour {ago}', { ago: ago(ix.refreshedAt) }) : t('index pas encore construit')
  }
  let poll = null
  function openIndex(d) { D.mode = 'index'; D.ix = { id: d.id, confirmOff: false }; rerender(); watchIndex() }
  // Pendant une mise à jour, l'état est relu toutes les 5 s (tant que la vue est ouverte).
  function watchIndex() {
    clearTimeout(poll)
    const d = D.drives?.find(x => x.id === D.ix?.id)
    if (D.mode === 'index' && d?.index?.running) poll = setTimeout(async () => { await load(); watchIndex() }, 5000)
  }
  async function indexOp(input, okText) {
    try { await op({ ...input, id: D.ix.id }, okText) } catch { /* toast déjà affiché */ }
    setTimeout(async () => { await load(); watchIndex() }, 1500) // la mise à jour démarre dans un processus à part
  }
  function indexView() {
    const d = D.drives?.find(x => x.id === D.ix?.id)
    if (!d) return listView()
    const ix = d.index || {}
    const out = [wizHead(t('Index de recherche : {name}', { name: d.name }), () => { clearTimeout(poll); open() })]
    const body = []
    body.push(h('div', { class: 'note' }, t('Le serveur garde la liste des fichiers du drive (noms, chemins, dates ; jamais leur contenu) pour chercher vite : noms d\'abord, puis chemins, sans accents, les plus récents en premier. Sans index, ou s\'il est trop ancien, la recherche se fait en direct dans le drive.')))
    if (!ix.available) { body.push(h('div', { class: 'banner warn' }, h('span', {}, t('Drive non configuré : l\'index sera possible une fois le drive relié.')))); return [...out, h('div', { class: 'wiz' }, body)] }
    body.push(h('div', { class: 'field' }, h('span', {}, t('Index')),
      h('div', { class: 'seg' },
        h('button', { class: ix.enabled ? 'on' : '', disabled: D.busy, onclick: () => { if (!ix.enabled) indexOp({ op: 'index-set', enabled: true }, t('Index activé : première construction lancée.')) } }, t('Activé')),
        h('button', { class: ix.enabled ? '' : 'on', disabled: D.busy, onclick: () => { if (ix.enabled) { D.ix.confirmOff = true; rerender() } } }, t('Désactivé')))))
    if (D.ix.confirmOff) {
      body.push(h('div', { class: 'banner warn confirm' }, h('b', {}, t('Désactiver l\'index ?')),
        h('span', {}, ix.exists ? t('L\'index ({size}) est effacé pour libérer la place. La recherche se fera en direct.', { size: size(ix.bytes) }) : t('La recherche se fera en direct.')),
        h('div', { class: 'acts' },
          h('button', { class: 'btn small danger', disabled: D.busy, onclick: () => { D.ix.confirmOff = false; indexOp({ op: 'index-set', enabled: false }, t('Index désactivé et effacé.')) } }, icon('trash'), t('Désactiver et effacer')),
          h('button', { class: 'btn small ghost', onclick: () => { D.ix.confirmOff = false; rerender() } }, t('Annuler')))))
    }
    if (ix.enabled) {
      body.push(h('div', { class: 'field' }, h('span', {}, t('Mise à jour automatique')),
        h('div', { class: 'seg' }, EVERY.map(([k, label]) => h('button', { class: ix.every === k ? 'on' : '', disabled: D.busy,
          onclick: () => { if (ix.every !== k) indexOp({ op: 'index-set', every: k }, t('Fréquence enregistrée.')) } }, t(label))))))
      if (ix.blocked) body.push(h('div', { class: 'banner warn' }, h('span', {}, ix.blocked.message)))
      const state = ix.running ? t('Mise à jour en cours…')
        : !ix.exists ? t('Pas encore construit.')
          : ix.error ? ix.error
            : t('{files} fichiers, {dirs} dossiers · {size} · mis à jour {ago}', { files: (ix.stats?.files ?? 0).toLocaleString(locale()), dirs: (ix.stats?.dirs ?? 0).toLocaleString(locale()), size: size(ix.bytes), ago: ago(ix.refreshedAt) })
      body.push(h('div', { class: `note${ix.exists && !ix.usable && !ix.running ? ' warn' : ''}` }, ix.running ? icon('spinner', 'spin') : null, state,
        ix.exists && !ix.usable && !ix.running ? t(' (trop ancien : la recherche se fait en direct)') : ''))
      if (ix.method) body.push(h('div', { class: 'note' }, t('Méthode : {m}.', { m: t(ix.method) })))
      body.push(h('div', { class: 'acts' },
        h('button', { class: 'btn small', disabled: D.busy || ix.running, onclick: () => indexOp({ op: 'index-refresh' }, t('Mise à jour lancée.')) }, icon('refresh'), t('Mettre à jour maintenant')),
        h('button', { class: 'btn small ghost', disabled: D.busy || ix.running, title: t('Tout relire depuis le drive (plus long)'), onclick: () => indexOp({ op: 'index-refresh', full: true }, t('Reconstruction lancée.')) }, t('Tout reconstruire'))))
    }
    return [...out, h('div', { class: 'wiz' }, body)]
  }

  let lastKey = ''
  function view() {
    const key = `${D.mode}:${D.wiz?.step ?? ''}:${D.edit?.id ?? D.ix?.id ?? ''}`
    if (key !== lastKey) { lastKey = key; queueMicrotask(() => { const m = document.getElementById('main'); if (m) m.scrollTop = 0 }) }
    return viewNow()
  }
  function viewNow() {
    if (D.mode === 'edit' && D.edit) return editView()
    if (D.mode === 'index' && D.ix) return indexView()
    if (D.mode === 'wizard' && D.wiz) {
      return { service: serviceView, connect: connectView, question: questionView, folder: folderView, kdrive: kdriveView, look: lookView }[D.wiz.step]()
    }
    return listView()
  }
  return { view, open, startWizard, onOAuth, load }
}
