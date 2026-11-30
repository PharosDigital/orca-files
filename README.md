# Files for Orca

![Files for Orca](docs/images/cover.png)

**Every drive in one panel, and the files you pick go straight to your agent's next message.**

Files is an [Orca](https://github.com/stablyai/orca) plugin. It adds a panel to Orca's right sidebar where
you browse your drives — the server your agents run on, Google Drive, kDrive, and anything
[rclone](https://rclone.org) can reach (OneDrive, Dropbox, Box, pCloud, Koofr, Nextcloud, WebDAV, SFTP,
SMB, S3 and 50+ more) — preview files, and tick the ones your agent should read. They are delivered with
the next message you send, once, to Claude Code or Antigravity. No more copying paths or downloading
briefs by hand.

![Browsing a drive and attaching files](docs/images/screenshot-browse.png)

## Features

- **Modular drives.** One tab per drive, each with its own name, icon (service logo or generic icon) and
  colour. Add, reorder, hide, rename or remove drives from the **+** tab.
- **Add any service from the panel.** The add-drive wizard lists every service rclone supports, asks
  only for the settings that matter, and handles sign-in for OAuth services (OneDrive, Dropbox, Google
  Drive, Box…): your browser opens the provider's page and the plugin catches the callback. Server
  folders, kDrive (Infomaniak API) and Google Drive (through Executor) have built-in connectors.
- **Preview** PDFs (zoom, page navigation), images, audio and video, Markdown, CSV and the text of Word,
  Excel and PowerPoint files. Download to your PC, open in the drive's website, share links (always
  after confirmation).
- **Search** by name everywhere, and by content where the drive supports it.
- **Attach to the next message.** Ticked files go with the next prompt sent from the focused workspace.
  Remote files are copied next to the agent first, so it reads them with its usual tools. A status-bar
  item shows what is attached, then "Sent to Claude Code".
- **Agent tools.** An MCP server (`fb_list`, `fb_search`, `fb_fetch`, `fb_read`, `fb_selection_*`) lets
  agents browse your drives themselves.
- **Connects itself.** "Connect automatically" finds the Files server on the machines Orca knows (this
  PC, your SSH hosts) and links to it locally, over HTTPS or over Tailscale. Nothing to copy.
- **English and French**, following your system language.

## Screenshots

| | |
| --- | --- |
| ![Preview a PDF](docs/images/screenshot-preview.png) | ![Your drives](docs/images/screenshot-drives.png) |
| Preview with zoom and page navigation | One tab per drive: reorder, hide, rename |
| ![Add a drive](docs/images/screenshot-add-drive.png) | ![Name and icon](docs/images/screenshot-appearance.png) |
| Add any service rclone supports | Service logo or generic icon, any colour |

![Connect automatically](docs/images/screenshot-connect.png)

## How it works

```
 Orca (your PC)                               Machine where your agents run
 ┌──────────────────────────┐                 ┌───────────────────────────────────────────┐
 │ Files panel  ─ worker ───┼── local, HTTPS ─┼─▶ Files server (Node, no dependencies)     │
 │ status bar               │   or Tailscale  │     drives: server folders, kDrive,        │
 └──────────────────────────┘                 │     Google Drive, rclone (50+ services)    │
                                              │   prompt hooks + MCP ─▶ Claude Code,       │
                                              │                          Antigravity       │
                                              └───────────────────────────────────────────┘
```

The server never listens on all interfaces: only on `127.0.0.1` and your Tailscale address. HTTPS is used
only if you already serve the port with `tailscale serve` (never Funnel) or set `web.publicUrl`.

## Universal search index (versions 1.5 to 1.7)

kDrive's search also matches file contents and returns results oldest first, so "kbis" surfaces invoices
before the actual Kbis. The server keeps, for every drive whatever its source, a list of its files (names,
paths, sizes, dates; never contents or credentials) and searches it: names first, then paths, accent- and
case-insensitive, newest first, with a few French synonyms. Without an index, or when it is off, too old or
finds nothing, search runs live.

Every source has an indexer behind a common interface: kDrive (activity feed), Google Drive (Changes API,
all linked accounts), rclone (`lsjson -R`), server folders (file walk), and a common folder-by-folder walker
through `list()` for any other source, including connectors added later. Same settings for every drive in
the panel (Drives tab, magnifier): on (default) / off (deletes the index), update every hour, 6 hours, day
(default) or week, update or rebuild now. A systemd user timer (`file-browser-index.timer`) checks hourly.

```sh
~/.local/share/file-browser/bin/drive-index search "kbis"                  # all drives at once
~/.local/share/file-browser/bin/drive-index search "kbis" --latest --json
~/.local/share/file-browser/bin/kdrive-index search "kbis" --latest --json # kDrive only
~/.local/share/file-browser/bin/drive-index status
```

## Install

On the machine where your agents run (Linux, Node 20+):

```sh
git clone https://github.com/PharosDigital/orca-files.git && cd orca-files
./install.sh          # server (systemd user service), rclone, Claude Code / Antigravity hooks and MCP
```

In Orca: install **Files** from Settings → Plugins, open the panel and click **Connect automatically**.
Orca asks you to approve what the plugin uses (its own worker, its secrets, reading your workspaces,
opening a background terminal once to pair with the server).

`node ~/.local/share/file-browser/core/fb.mjs doctor` checks every part; `./install.sh --remove` undoes
everything except your settings.

## Pairing and security

- Pairing: the plugin opens a terminal in the background on a host Orca knows and runs
  `web.mjs --pair`, which prints a one-time code (2 minutes, erased after 5 wrong tries) and the server's
  addresses. The plugin redeems the code for the access key, stores it in Orca's encrypted secrets (or, on
  a Linux desktop without a keyring, in the plugin's own storage, which Orca's log mentions) and closes the
  terminal. The key is never displayed, and it is only ever sent to `127.0.0.1`, over HTTPS, or to a Tailscale
  address while Tailscale is connected on the PC: never in clear text over another network.
- Drive credentials go to rclone's control API on `127.0.0.1` (never a command line) and are stored
  obscured in `~/.config/mod-file-browser/rclone.conf` (mode 600). rclone backends that expose the
  server's own disks, and options that run commands, are refused.
- Server folders refuse system directories, secret directories and the whole home directory.
- Secrets never leave the server: every server read (list, info, preview, download, copy, attach, local path,
  search, recent files, index) goes through one check that refuses any path with a segment starting with `.`
  (`.ssh`, `.config`, `.env`…), key and token files even without a dot (`*.pem`, `*.key`, `*.env`, `id_rsa*`,
  `id_ed25519*`, `kdrive-token`, `web-key`, `rclone.conf`, `config.env`…) and this browser's own folders, after
  resolving symbolic links. No setting turns this off. The VPS drive can therefore safely open on the home
  directory (`vpsRoots` in `config.json`).
- Public share links and removing a drive always ask for confirmation. Removing a drive never deletes
  files.

### Known limits

The access key is the trust boundary: anyone holding it can browse your drives. With the key, someone can
also test whether a given (non-secret) path exists on the server, and fill the import folder (no global quota). Keep the key private, and
rotate it by deleting `web-key` and restarting the service if in doubt.

## Drives, connectors and providers

A **drive** is an entry of `~/.config/mod-file-browser/drives.json`. A **connector** (`core/sources.mjs`)
builds the drive's **provider**, which implements one small contract (`core/providers.mjs`): `list`,
`info`, `open` (byte ranges), and optionally `search`, `recent`, `thumbnail`, `share` and `localPath`,
declared as capabilities. The panel only shows what a drive can do. Adding a connector means writing one
`make(drive)` function.

## Configuration

`~/.config/mod-file-browser/` (outside the repository):

| File | What it holds |
| --- | --- |
| `drives.json` | Your drives (name, icon, colour, connector, settings) |
| `rclone.conf` | rclone connections (credentials obscured), mode 600 |
| `config.json` | Optional: `vpsRoots`, `language` (`"fr"` for French agent messages), `web.port`, `web.publicUrl`, `prefetchMaxMb`, `cacheDays`… |
| `web-key` | The server's access key (delete it and restart the service to rotate) |
| `kdrive-token` | kDrive API token, if you use the kDrive connector |

## Development

```sh
node demo/start.mjs --base /tmp/files-demo   # real server on 127.0.0.1:8011 with demo data
node --test test/                            # server, drives (real rclone WebDAV), hooks, pairing
orca plugin test .                           # panel and worker (also runs the server tests)
claude plugin test adapters/claude-code/file-browser   # Claude Code adapter (needs Claude Code's harness;
                                             # Orca's runner reports this one file as failed)
```

## Licence

[MIT](LICENSE). Service logos come from [Simple Icons](https://simpleicons.org) (CC0) and remain
trademarks of their owners; they are only used to identify each service. This project is not affiliated
with or endorsed by any of them.

Documentation en français : [README.fr.md](README.fr.md).
