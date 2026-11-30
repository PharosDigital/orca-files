#!/bin/sh
# Lance le serveur MCP kDrive d'Infomaniak sans écrire le token dans la configuration d'un agent :
# il est lu ici, dans son fichier en 600, et passé au seul processus du serveur, au tout dernier moment.
# Le serveur est installé une fois par install.sh, en version figée et sans scripts npm (pas de npx au lancement).
set -eu
TOKEN_FILE="${FB_CONFIG_DIR:-$HOME/.config/mod-file-browser}/kdrive-token"
SERVER="${FB_TOOLS:-$HOME/.local/share/file-browser-tools}/kdrive-mcp/node_modules/@infomaniak/mcp-server-kdrive/dist/index.js"
if [ ! -r "$TOKEN_FILE" ]; then
  echo "file-browser : token kDrive illisible ($TOKEN_FILE)" >&2
  exit 1
fi
if [ ! -f "$SERVER" ]; then
  echo "file-browser : serveur MCP kDrive absent ($SERVER) : relancer install.sh" >&2
  exit 1
fi
# Identifiant du drive : KDRIVE_ID, sinon « driveId » de config.json.
CONFIG="${FB_CONFIG_DIR:-$HOME/.config/mod-file-browser}/config.json"
KDRIVE_ID="${KDRIVE_ID:-$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(c.driveId??""))}catch{}' "$CONFIG")}"
if [ -z "$KDRIVE_ID" ]; then
  echo "file-browser : identifiant kDrive absent (driveId dans $CONFIG)" >&2
  exit 1
fi
exec env KDRIVE_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")" KDRIVE_ID="$KDRIVE_ID" node "$SERVER"
