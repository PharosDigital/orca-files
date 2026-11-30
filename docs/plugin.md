# Files — Orca plugin

The Orca side of [Files for Orca](../README.md): a panel in Orca's right sidebar to browse your drives,
preview files and attach them to your agent's next message, plus a status-bar item that shows what is
attached, then "Sent to Claude Code".

The panel talks to the Files server installed on the machine where your agents run (`./install.sh` at
the repository root). Requires Orca 1.4.248 or newer.

## Install

- **From Orca:** Settings → Plugins → search **Files**.
- **From a folder** (development, or a server you host yourself): download `http://<server>:8010/plugin.zip`,
  unzip it, then Settings → Plugins → Development folders → add the `file-browser` folder.

Then open the panel and click **Connect automatically**.

## What Orca asks you to approve

- Run its own code (the worker that talks to the Files server).
- Keep the server address and key in its encrypted secrets.
- Read your workspaces, so files go with the message of the focused workspace.
- Open a background terminal on a host you use in Orca, once, to pair with the server; read its output;
  close it.
- Open server files in Orca's editor and toggle the sidebar.
- Know which agent is working, to warn when an agent cannot receive attached files.

Licence: MIT. Documentation en français : [plugin.fr.md](plugin.fr.md).
