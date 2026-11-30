<!-- Brouillon de Discussion pour github.com/stablyai/orca (catégorie Ideas / Feature requests).
     À relire, compléter (captures, lien du dépôt public), puis publier par Hicham. Rien n'est envoyé d'ici. -->

# Proposal: let agents work with files from any drive (file providers + prompt attachments)

## The problem

Most of my agent work starts from files that don't live in the repository: a client brief on a cloud
drive, a PDF quote, a spreadsheet, a video on a shared server. Today I copy paths around or download files
by hand before I can say "read the brief". Orca already knows my machines (local and SSH) and runs my
agents there, so it is the natural place to bridge this.

## What I built (working today, as a plugin)

**Files** is an Orca panel (HTML panel + trusted worker) backed by a small server next to the agents:

- **One tab per drive**, each with its own name, icon (service logo or generic icon) and colour.
  A "+" tab adds, reorders, hides, renames or removes drives.
- **Any storage**: built-in connectors (server folders, kDrive API, Google Drive through Executor) plus a
  generic **rclone** connector, which covers 50+ services (OneDrive, Dropbox, Google Drive, Box, pCloud,
  Koofr, Nextcloud/WebDAV, SFTP, SMB, S3…). The add-drive wizard is generated from rclone's own option
  metadata; OAuth services open the login page in the user's browser and the worker relays the callback.
  Credentials go straight to rclone's control API (never on a command line) and are stored obscured.
- **Preview** (PDF with zoom and page navigation, images, audio/video, Markdown, CSV, Office text),
  search by name and content, download, share links (always after confirmation).
- **Attach to the next message**: tick files, and they reach the next prompt sent from the focused
  workspace — once — through each agent's prompt hook (Claude Code `UserPromptSubmit`, Antigravity
  `PreInvocation`). Remote files are copied next to the agent first, so it reads them with its usual tools.
  MCP tools (`fb_list`, `fb_search`, `fb_fetch`…) let agents browse drives themselves.
- **Zero-config connection**: the worker opens a background terminal on each host Orca knows
  (`terminal.create` / `terminal.read`), runs a pairing command that prints a one-time code (2 min,
  single use) and the server's addresses (local, Tailscale, HTTPS via `tailscale serve`), redeems the
  code from the PC and stores the key in plugin secrets. The key is never displayed.

Every drive implements one small contract: `list`, `info`, `open` (byte ranges), plus optional `search`,
`recent`, `thumbnail`, `share` and `localPath`, declared as capabilities; the UI only shows what a drive
can do.

Repository: `https://github.com/PharosDigital/orca-files` · Install: Orca → Settings → Plugins → **Files**

![Files for Orca](https://raw.githubusercontent.com/PharosDigital/orca-files/main/docs/images/cover.png)

| Browse and attach | Add any drive |
| --- | --- |
| ![Browse](https://raw.githubusercontent.com/PharosDigital/orca-files/main/docs/images/screenshot-browse.png) | ![Add a drive](https://raw.githubusercontent.com/PharosDigital/orca-files/main/docs/images/screenshot-add-drive.png) |

## What would make this first-class in Orca

1. **Prompt attachments for plugins** (`composer.attach` or similar): let a plugin add files to the next
   prompt of a workspace, shown as chips in the composer, delivered to whatever agent runs there.
   Today the plugin needs a different hook per agent and uses the status bar instead of a chip;
   agents without prompt hooks can't receive attachments at all.
2. **A file-provider contribution point** (`contributes.fileProviders`): a plugin registers a provider
   (list / read / search / capabilities) and Orca shows it in a shared Files view, the file picker and
   `@`-mentions. The contract above is a working starting point, and rclone shows one provider can cover
   most cloud services.
3. **Port forwarding or host-side fetch for plugins**: a worker can reach a server through Tailscale or
   HTTPS, but not one that is only reachable over the SSH connection Orca already holds. The Ports panel
   exists; exposing it (or `host.fetch` through the SSH host) would remove the last manual setup.

Smaller things we ran into: HTML panels can't show remote images (thumbnails go through the worker in
<1 MiB chunks) and have no clipboard write.

I'm happy to adapt the plugin to whatever shape you prefer, or to help with a PR for any of the above.
