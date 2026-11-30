# Fichiers : joindre ses fichiers à l'agent, sans copier de chemin

Un panneau dans la barre latérale droite d'Orca pour parcourir ses drives (kDrive, Google Drive, le VPS,
et tout service ajouté : Koofr, OneDrive, Dropbox, Nextcloud, SFTP, S3… plus de 50 services), et joindre
des fichiers au prochain message envoyé à l'agent. Fonctionne avec
Claude Code et Antigravity ; un autre agent qui se met au travail pendant que des fichiers attendent
est signalé dans la barre d'état d'Orca.

## Ce que fait la version 1.4

- **Drives modulaires** : chaque drive a son onglet, son nom, son icône (logo du service ou icône
  générique) et sa couleur. Onglet « + » : ajouter, réordonner, masquer, renommer, retirer (avec
  confirmation ; aucun fichier n'est touché). L'assistant d'ajout propose les services de rclone
  (grille des plus courants, puis la liste complète), affiche les réglages utiles en français, et gère
  la connexion par compte (OAuth : OneDrive, Dropbox, Google Drive, Box, pCloud…) : le navigateur du PC
  s'ouvre sur la page du service, le plugin reçoit le retour sur 127.0.0.1:53682 et le transmet au VPS
  (ou l'utilisateur colle l'adresse si ce port est pris). Un dossier du serveur peut aussi devenir un drive.

- **Accueil** : favoris kDrive, fichiers modifiés récemment dans les trois sources, derniers envois
  (avec « Joindre à nouveau » pour envoyer les mêmes fichiers à un autre chat).
- **Recherche unique** dans kDrive, le VPS et les deux comptes Google Drive, par nom et par contenu.
- **Liste avec cases à cocher** : une case pour joindre, un clic pour ouvrir le dossier ou l'aperçu,
  miniatures kDrive. Tri par nom, date ou taille ; filtre dossiers / fichiers. Clavier : flèches, Entrée,
  Espace pour joindre, Retour arrière pour remonter, « / » pour chercher.
- **Aperçu intégré** : pages des PDF (pdf.js, embarqué), images, vidéos et sons courts, texte (Markdown,
  CSV, Word, Excel, Google Docs ; pour les images, vidéos et PDF de Google Drive, une grande miniature et la
  durée, la lecture se faisant dans Drive). PDF et images se zooment (boutons, Ctrl + molette, pincement, double-clic,
  touches + − 0) et se déplacent en glissant ; un PDF se parcourt page par page (barre « 3 / 12 »,
  Page ↑ / Page ↓), ses pages étant dessinées à l'approche. « Joindre au message » reste en haut de l'aperçu, avec ouvrir dans kDrive
  ou Drive, télécharger sur le PC (Drive compris), ouvrir dans l'éditeur d'Orca (VPS) et lien de partage kDrive
  (toujours après confirmation, valable 30 jours).
- **Recherche dans l'onglet actif** par défaut (« Partout » d'un clic, et depuis l'accueil).
- **Témoin permanent** dans la barre d'état d'Orca : « 2 fichiers joints », puis « Envoyé à Claude Code ».
- **Fichiers lisibles par l'agent** : un fichier kDrive ou un Google Doc joint est copié sur le VPS au
  moment où on le joint ; l'agent reçoit le chemin de la copie (il lit les PDF directement) et, pour
  Word, Excel et PowerPoint, un fichier texte extrait.
- **Le bon chat** : les fichiers partent avec le premier message envoyé depuis le workspace au premier
  plan dans Orca, une seule fois, puis la liste se vide. Une liste de plus de 24 h ne part plus seule.

Ce qu'Orca ne permet pas (à la date de cette version) : un plugin ne peut pas ajouter de pastille dans
le champ de saisie. Le panneau est une page HTML isolée sans accès au réseau : les fichiers de l'aperçu
passent par le worker, par morceaux de moins de 1 Mio. La barre d'état tient lieu de pastille ; la ligne « 📎 » de l'agent confirme la réception.

## Index de recherche universel (versions 1.5 à 1.7)

La recherche de kDrive cherche aussi dans le contenu des fichiers et rend les résultats du plus ancien au
plus récent, 10 par page : « kbis » y rend d'abord des factures. Le serveur garde donc, **pour chaque drive,
quelle que soit sa source**, la liste de ses fichiers (noms, chemins, tailles, dates ; jamais le contenu ni les
identifiants) et cherche dedans :

- **noms d'abord, puis chemins**, sans accents ni casse (« societe » trouve « Société », « K-bis » = « kbis ») ;
  à rang égal, **le plus récent d'abord** ;
- **synonymes** : kbis = k-bis = extrait kbis = extrait d'immatriculation ; facture = invoice ; devis = quotation ;
- **repli** : sans index, s'il est désactivé, trop ancien (plus de deux fois sa fréquence, 24 h au moins) ou
  s'il ne trouve rien, la recherche se fait en direct dans le drive. Une note « Index du serveur, mis à jour
  il y a… » apparaît sous les résultats qui viennent de l'index.

**Mêmes réglages pour tous les drives**, dans le panneau (onglet Drives, bouton loupe d'un drive) :

| Réglage | Choix |
| --- | --- |
| Index | Activé (défaut) / Désactivé. Désactiver **efface** l'index (place rendue) ; réactiver le reconstruit tout de suite. |
| Mise à jour automatique | Toutes les heures, toutes les 6 heures, une fois par jour (défaut), une fois par semaine. |
| À la demande | « Mettre à jour maintenant », « Tout reconstruire ». |

**Un indexeur pour chaque source**, derrière une interface commune (`core/indexes.mjs`) : tout lister, puis
mettre à jour par les changements quand la source le permet, sinon tout relister.

| Source | Indexeur | Mise à jour |
| --- | --- | --- |
| kDrive (API) | API d'Infomaniak | par l'activité du drive : 1 requête s'il n'y a rien de neuf ; exploration complète chaque semaine |
| Google Drive (Executor) | `files.list` sur tous les comptes reliés, drives partagés compris | par la Changes API : 1 appel à Executor pour tous les comptes s'il n'y a rien de neuf ; exploration complète chaque semaine |
| Services rclone (OneDrive, Dropbox, S3, WebDAV, Koofr…) | `rclone lsjson -R` | re-listage complet |
| Dossiers du serveur | parcours des dossiers (cachés, secrets, `node_modules`, `.git`… exclus) | re-listage complet, local |
| **Toute autre source**, y compris un connecteur ajouté plus tard | indexeur commun : parcours dossier par dossier avec `list()`, le contrat de toute source | re-listage complet |

Aucune source sans index : une source sans indexeur propre prend l'indexeur commun, et une source sans recherche
en direct devient cherchable dès que son index existe. Un test vérifie que chaque type de source déclaré a un
indexeur. Google Drive : si Executor demande une approbation pour un appel, la mise à jour s'arrête (le panneau
l'affiche) et le minuteur n'insiste pas ; « Mettre à jour maintenant » réessaie.

Le minuteur systemd `file-browser-index.timer` passe toutes les heures et ne met à jour que les index dont
le tour est venu. En ligne de commande :

```sh
~/.local/share/file-browser/bin/drive-index search "kbis"                    # tous les drives à la fois, chaque résultat avec son drive
~/.local/share/file-browser/bin/drive-index search "kbis" --latest --json    # le plus récent, tous drives confondus
~/.local/share/file-browser/bin/drive-index search "brief" --drive gdrive    # un seul drive (--drive répétable)
~/.local/share/file-browser/bin/kdrive-index search "kbis" --latest --json   # le kDrive seul (inchangé)
~/.local/share/file-browser/bin/drive-index status                           # réglages, dates, taille de chaque index
~/.local/share/file-browser/bin/drive-index enable <drive> --every weekly    # activer, avec sa fréquence
~/.local/share/file-browser/bin/drive-index disable <drive>                  # désactiver et effacer
~/.local/share/file-browser/bin/drive-index refresh [--drive <id>] [--full]  # mettre à jour à la main
journalctl --user -u file-browser-index -n 20                                # dernières mises à jour
```

Les index sont dans `~/.local/share/file-browser/index/` (600, dossier 700) : `kdrive-<drive>.json.gz`
pour le kDrive, `drive-<id>.json.gz` pour les autres. `install.sh` les garde d'une mise à jour à l'autre ;
retirer un drive efface le sien. Les agents et les bots appellent la même commande par son
chemin absolu, sans réglage.

## Comment c'est construit

| Pièce | Rôle | Fichiers |
| --- | --- | --- |
| Noyau | Drives, aperçu, copies locales, liste de fichiers joints | `core/drives.mjs` (drives de l'utilisateur), `providers.mjs` (contrat et registre), `sources.mjs` (connecteurs), `rclone.mjs`, `vps.mjs`, `kdrive.mjs`, `gdrive.mjs`, `preview.mjs`, `cache.mjs`, `selection.mjs`, `lib.mjs` |
| Serveur | API pour le plugin Orca (et page web de secours), sur l'adresse Tailscale | `core/web.mjs`, `core/web.html` |
| Index de recherche | Liste locale des fichiers de chaque drive, recherche par nom et chemin dans tous les drives, réglée drive par drive | `core/index-engine.mjs` (moteur), `core/indexes.mjs` (interface, réglages, indexeur commun), `core/kdrive-index.mjs`, `core/gdrive-index.mjs`, `core/index-cli.mjs`, `bin/drive-index`, `bin/kdrive-index` |
| Serveur MCP | Outils `fb_search`, `fb_list`, `fb_fetch`, `fb_read`, `fb_delivered`, `fb_selection_*` | `core/mcp.mjs` |
| Hook | Remet les fichiers joints à l'agent, une fois | `core/context.mjs` |
| CLI | `fb ls`, `fb search all`, `fb fetch`, `fb delivered`, `fb doctor`… | `core/fb.mjs` |
| Plugin Orca | Panneau, barre d'état, commandes, gestion des drives | racine du dépôt : `orca-plugin.json`, `src/` (`app.js`, `drives-ui.js`, `worker.ts`…) |
| Claude Code | Hook `UserPromptSubmit`, MCP, skill, commande `/files` | `adapters/claude-code/` |
| Antigravity | Hook `PreInvocation` (une fois par message de l'utilisateur), MCP, skill | `adapters/antigravity/` |
| Démo et tests | Faux kDrive, faux Executor, studio fictif | `fakes/`, `demo/`, `test/` |

La liste des fichiers joints est `~/.local/state/file-browser/selection.json` (600). Toutes les
écritures passent par un verrou entre processus : panneau, agents et hooks ne s'écrasent jamais.
Les copies locales sont dans `~/.cache/file-browser/` (600, effacées après 7 jours).

## Relier le plugin au serveur : connexion automatique

Premier lancement : « Connexion automatique ». Le plugin parcourt les machines qu'Orca connaît (le PC et
les serveurs SSH des workspaces ouverts), ouvre sur chacune un terminal en arrière-plan et y lance
`node ~/.local/share/file-browser/core/web.mjs --pair`. Cette commande écrit un code à usage unique
(12 caractères, 2 minutes, effacé après cinq essais faux) et les adresses du serveur :

| Cas | Détection | Adresse |
| --- | --- | --- |
| Local (Orca sur la même machine) | workspace sur `local` | `http://127.0.0.1:8010` |
| HTTPS | `tailscale serve` qui sert ce port (jamais Funnel), ou `web.publicUrl` dans config.json | `https://<machine>.<tailnet>.ts.net` |
| Tailscale | `tailscale status` (nom MagicDNS, puis adresse 100.x) | `http://<machine>:8010` |

Le plugin essaie ces adresses depuis le PC, échange le code contre la clé (`POST /api/pair`), la range
dans les secrets d'Orca et ferme le terminal : la clé n'est jamais affichée. 127.0.0.1 n'est essayé que
si le serveur est sur le PC lui-même. Si l'adresse cesse de répondre, le plugin bascule seul sur une autre
adresse connue du serveur. Coller l'adresse à la main reste possible (`web.mjs --url`).

Le serveur écoute sur 127.0.0.1 et sur l'adresse Tailscale (guettée toutes les 30 s si elle manque au
démarrage), jamais sur toutes les interfaces. Ce que le plugin ne sait pas faire seul : joindre un serveur
accessible uniquement par SSH (Orca ne donne pas encore aux plugins de redirection de port).

## Drives, connecteurs et fournisseurs

- Un **drive** est une ligne de `~/.config/mod-file-browser/drives.json` (600) : `id` (stable, il sert
  dans les clés des fichiers joints), `name`, `icon` (`{ type: 'logo' | 'icon', name }`), `color`,
  `connector`, `settings`, `hidden`. Sans ce fichier : kDrive, VPS et Google Drive, comme en 1.1.
- Un **connecteur** (`core/sources.mjs`) fabrique le fournisseur d'un drive : `kdrive-api`,
  `google-executor`, `server-folder` (dossiers du serveur, lus sur place, dossiers système et secrets
  refusés) et `rclone` (tous les services de rclone).
- Un **fournisseur** suit le contrat décrit en tête de `core/providers.mjs` : `list`, `info`, `open`
  (octets, par plage), et selon ses capacités `search`, `recent`, `thumbnail`, `share`, `localPath`.
  Le panneau n'affiche que les actions que le drive sait faire. Écrire un connecteur : une fonction
  `make(drive)` qui rend ces méthodes, ajoutée à `CONNECTORS`.
- **rclone** (installé par `install.sh` dans `~/.local/share/file-browser-tools/rclone/`, empreinte
  vérifiée) : chaque drive est une section `fb-<id>` de `~/.config/mod-file-browser/rclone.conf` (600).
  Les identifiants passent par l'API de contrôle de rclone (`rclone rcd` sur 127.0.0.1, mot de passe
  aléatoire par l'environnement), jamais par la ligne de commande ; rclone les obscurcit avant de les
  écrire. Les types qui exposent les disques du serveur (`local`, `alias`…) et les options qui lancent une
  commande (`ssh`, `*_command`) ne sont ni proposés ni acceptés.
- Les agents voient les drives à jour (`fb_list`, `fb_search`, `fb_fetch` acceptent tout id de drive).

## Installer, mettre à jour, retirer

Sur le VPS :

```sh
./install.sh            # copie le noyau, branche les agents, démarre le serveur et l'active au démarrage
./install.sh --remove   # débranche tout ; token, clé et historique restent
node ~/.local/share/file-browser/core/web.mjs --url   # l'adresse à coller dans le plugin (avec sa clé)
node ~/.local/share/file-browser/core/fb.mjs doctor   # état de chaque source, du serveur et des agents
```

Les chats déjà ouverts gardent les anciens outils `fb_*` jusqu'à leur redémarrage ; le hook, lui,
prend la nouvelle version dès le message suivant.

Sur le PC : voir `docs/plugin.fr.md`. Quand le VPS a une version plus récente du plugin,
le panneau l'annonce et donne la commande PowerShell de mise à jour.

## Réglages et secrets

Tout est dans `~/.config/mod-file-browser/`, hors du dépôt :

- `kdrive-token` (600) : le token kDrive. Jamais dans le code, les journaux ou la config d'un agent.
- `web-key` (600) : la clé du serveur. La supprimer (puis redémarrer le service) en crée une nouvelle.
- `drives.json` (600) : les drives (voir plus haut) ; `rclone.conf` (600) : leurs connexions rclone.
- `config.json` (facultatif) : `vpsRoots`, `vpsDefault`, `kdriveRoot`, `driveId`,
  `selectionTtlHours`, `prefetchMaxMb` (25), `fetchMaxMb` (500), `cacheDays` (7), `web.port`.

Les secrets du serveur ne sortent jamais : toute lecture VPS (liste, infos, aperçu, téléchargement, copie,
jointure, chemin local, recherche, récents, index) passe par un seul contrôle qui refuse tout chemin dont un
segment commence par `.` (`.ssh`, `.config`, `.env`…), les fichiers de clés et de jetons même sans point
(`*.pem`, `*.key`, `*.env`, `id_rsa*`, `id_ed25519*`, `kdrive-token`, `web-key`, `rclone.conf`, `config.env`…)
et les dossiers de ce navigateur, liens symboliques résolus. Aucun réglage ne le désactive (`showHidden` n'existe
plus). Le drive VPS peut donc s'ouvrir sur le dossier personnel (`vpsRoots`, `vpsDefault`).

## Démo et tests

```sh
node demo/start.mjs --base /tmp/fichiers-demo   # serveur réel sur 127.0.0.1:8011, données fictives
node --test test/                                # noyau, serveur, hooks, concurrence
orca plugin test .                               # panneau et worker du plugin Orca (CLI d'Orca)
```
