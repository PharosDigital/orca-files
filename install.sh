#!/bin/sh
# Installe le navigateur de fichiers hors du dépôt, puis branche chaque agent présent.
# Relançable sans risque : chaque étape remplace ce qu'elle avait posé la fois d'avant.
#   ./install.sh            installe ou met à jour
#   ./install.sh --remove   débranche les agents et retire les fichiers installés
set -eu

SRC="$(cd "$(dirname "$0")" && pwd)"
FB_HOME="${FB_HOME:-$HOME/.local/share/file-browser}"
AGY_PLUGIN="$HOME/.gemini/config/plugins/file-browser"
MARKET="file-browser-local"

say() { printf '%s\n' "$*"; }
has() { command -v "$1" >/dev/null 2>&1; }

remove_claude() {
  has claude || return 0
  claude plugin uninstall "file-browser@$MARKET" >/dev/null 2>&1 || true
  claude plugin marketplace remove "$MARKET" >/dev/null 2>&1 || true
}

if [ "${1:-}" = "--remove" ]; then
  remove_claude
  [ -d "$AGY_PLUGIN" ] && rm -r "$AGY_PLUGIN"
  [ -d "$FB_HOME" ] && rm -r "$FB_HOME"
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  systemctl --user disable --now file-browser-panel file-browser-index.timer file-browser-kdrive-index.timer >/dev/null 2>&1 || true
  rm -f "$HOME/.config/systemd/user/file-browser-panel.service" \
        "$HOME/.config/systemd/user/file-browser-index.service" "$HOME/.config/systemd/user/file-browser-index.timer" \
        "$HOME/.config/systemd/user/file-browser-kdrive-index.service" "$HOME/.config/systemd/user/file-browser-kdrive-index.timer"
  say "Retiré. Le token, la clé du panneau et la sélection restent en place (~/.config/mod-file-browser, ~/.local/state/file-browser)."
  exit 0
fi

has node || { say "Node.js est requis (introuvable)."; exit 1; }
has python3 || { say "python3 est requis pour préparer le plugin Orca (introuvable)."; exit 1; }
TOOLS="${FB_TOOLS:-$HOME/.local/share/file-browser-tools}"
KDRIVE_MCP_VERSION="1.2.0"
warn() { say "  ⚠ $*"; }

# 1. Copie du noyau et des adaptateurs dans un dossier stable : rien ne pointe vers le dépôt.
mkdir -p "$FB_HOME"
# Les index de recherche (index/) ne sont pas touchés : ils sont gardés d'une mise à jour à l'autre.
for part in core adapters bin; do
  rm -rf "$FB_HOME/$part.new"
  cp -R "$SRC/$part" "$FB_HOME/$part.new"
  rm -rf "$FB_HOME/$part"
  mv "$FB_HOME/$part.new" "$FB_HOME/$part"
done
# Le plugin Orca est à la racine du dépôt (le catalogue d'Orca l'y attend) : copié à part dans plugin/.
rm -rf "$FB_HOME/plugin.new" && mkdir -p "$FB_HOME/plugin.new"
cp -R "$SRC/orca-plugin.json" "$SRC/src" "$SRC/assets" "$SRC/tsconfig.json" "$SRC/LICENSE" "$FB_HOME/plugin.new/"
mkdir -p "$FB_HOME/plugin.new/docs" && cp -R "$SRC/docs/images" "$FB_HOME/plugin.new/docs/" # couverture et captures citées par le manifeste
rm -rf "$FB_HOME/plugin" && mv "$FB_HOME/plugin.new" "$FB_HOME/plugin"
chmod +x "$FB_HOME/core/"*.mjs "$FB_HOME/core/kdrive-mcp.sh" "$FB_HOME/bin/"*
say "Noyau installé dans $FB_HOME"

# rclone : connecteur des drives en ligne (Koofr, OneDrive, Dropbox, Nextcloud, SFTP, S3…). Binaire officiel,
# empreinte SHA-256 vérifiée contre celle que publie rclone. Facultatif : sans lui, seuls kDrive, Google Drive
# et les dossiers du serveur sont proposés. FB_NO_RCLONE=1 pour sauter cette étape.
RCLONE="$TOOLS/rclone/rclone"
if [ -x "$RCLONE" ]; then
  say "rclone : $("$RCLONE" version 2>/dev/null | head -1)"
elif [ "${FB_NO_RCLONE:-}" = "1" ]; then
  say "rclone : non installé (FB_NO_RCLONE=1)"
elif has curl; then
  # Version figée et empreintes recopiées de https://downloads.rclone.org/v1.76.0/SHA256SUMS : un téléchargement
  # altéré, même depuis le site de rclone, est refusé. Mettre à jour version et empreintes ensemble.
  RVER="v1.76.0"
  case "$(uname -m)" in
    x86_64) RARCH=amd64; RSHA=b00f00b3266c3764413afe599d3ec316f6f43b3e0ea8a0bc1d186d2133e46df7 ;;
    aarch64|arm64) RARCH=arm64; RSHA=ee169016675e23a69d77240565133ff7dbc9b33d16fa8f7053d4af39f1eaeb78 ;;
    armv7l) RARCH=arm-v7; RSHA=090e1e2ce0f2a27c6c5ad5b2a2f7bbf7570933f3523e8bf83cb25ee50115f885 ;;
    *) RARCH=""; RSHA="" ;;
  esac
  RTMP="$(mktemp -d)"
  if [ -n "$RARCH" ] \
    && curl -fsSL -o "$RTMP/r.zip" "https://downloads.rclone.org/$RVER/rclone-$RVER-linux-$RARCH.zip" \
    && [ "$(sha256sum "$RTMP/r.zip" | cut -d' ' -f1)" = "$RSHA" ]; then
    mkdir -p "$TOOLS/rclone"
    python3 -I -c 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);n=[x for x in z.namelist() if x.endswith("/rclone")][0];open(sys.argv[2],"wb").write(z.read(n))' "$RTMP/r.zip" "$RCLONE.new"
    chmod 755 "$RCLONE.new" && mv "$RCLONE.new" "$RCLONE"
    say "rclone $RVER installé (empreinte vérifiée)"
  else
    warn "rclone : téléchargement ou vérification impossible ; les drives en ligne seront indisponibles."
  fi
  rm -rf "$RTMP"
else
  warn "rclone : curl introuvable ; les drives en ligne seront indisponibles."
fi

# Plugin Orca du PC, en zip : téléchargeable sur le panneau à l'adresse /plugin.zip.
python3 - "$FB_HOME" <<'PY'
import os, sys, zipfile
home = sys.argv[1]
src = os.path.join(home, 'plugin')
out = os.path.join(home, 'orca-plugin-file-browser.zip')
skip_dirs = {'.orca', 'node_modules', '.git'}
with zipfile.ZipFile(out + '.tmp', 'w', zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for f in files:
            # Le plugin livré : code et icône. Pas les tests, ni leurs données, ni les scénarios de vérification.
            if '.test.' in f or f.endswith('.check.ts') or f in ('fixtures.ts', 'node-http.d.ts'):
                continue
            full = os.path.join(root, f)
            z.write(full, os.path.join('file-browser', os.path.relpath(full, src)))
os.replace(out + '.tmp', out)
PY
say "Plugin Orca du PC : $FB_HOME/orca-plugin-file-browser.zip (sur le panneau : /plugin.zip)"

# Serveur MCP kDrive d'Infomaniak : version figée, installé sans scripts npm et sans le token dans l'environnement.
if has npm && [ ! -f "$TOOLS/kdrive-mcp/node_modules/@infomaniak/mcp-server-kdrive/package.json" ]; then
  mkdir -p "$TOOLS/kdrive-mcp"
  cp "$SRC/core/kdrive-mcp/package.json" "$SRC/core/kdrive-mcp/package-lock.json" "$TOOLS/kdrive-mcp/"
  # npm ci : exactement les versions et empreintes du fichier de verrouillage, sans scripts.
  if (cd "$TOOLS/kdrive-mcp" && env -u KDRIVE_TOKEN npm ci --ignore-scripts --no-audit --no-fund --silent >/dev/null 2>&1); then
    say "Serveur MCP kDrive $KDRIVE_MCP_VERSION installé dans $TOOLS/kdrive-mcp"
  else warn "serveur MCP kDrive non installé (npm) : les outils kdrive_* d'Antigravity seront indisponibles"; fi
fi

# 2. Claude Code : plugin (hook UserPromptSubmit + serveur MCP + skill), dans le profil courant.
if has claude; then
  remove_claude
  if claude plugin marketplace add "$FB_HOME/adapters/claude-code" >/dev/null && claude plugin install "file-browser@$MARKET" --scope user >/dev/null; then
    say "Claude Code : plugin file-browser installé (profil ${CLAUDE_CONFIG_DIR:-$HOME/.claude})"
  else warn "Claude Code : installation du plugin échouée (voir « claude plugin list »)"; fi
else
  say "Claude Code : absent, étape sautée"
fi

# 3. Antigravity : plugin découvert dans ~/.gemini/config/plugins (hook PreInvocation + MCP + skill).
if has agy; then
  rm -rf "$AGY_PLUGIN"
  mkdir -p "$AGY_PLUGIN"
  cp -R "$SRC/adapters/antigravity/file-browser/plugin.json" \
        "$SRC/adapters/antigravity/file-browser/hooks.json" \
        "$SRC/adapters/antigravity/file-browser/skills" "$AGY_PLUGIN/"
  # Antigravity ne remplace pas les variables d'environnement dans la config MCP d'un plugin : chemin absolu.
  node -e 'const fs=require("fs");const [tpl,out,home]=process.argv.slice(1);fs.writeFileSync(out,fs.readFileSync(tpl,"utf8").split("__FB_HOME__").join(JSON.stringify(home).slice(1,-1)))' \
    "$SRC/adapters/antigravity/file-browser/mcp_config.json.template" "$AGY_PLUGIN/mcp_config.json" "$FB_HOME"
  say "Antigravity : plugin file-browser installé ($AGY_PLUGIN)"
else
  say "Antigravity : absent, étape sautée"
fi

# 4. Serveur du panneau : service utilisateur systemd. Il écoute sur 127.0.0.1 et sur l'adresse Tailscale
#    (détectée à son démarrage, puis toutes les 30 s tant qu'elle manque) ; jamais sur l'adresse publique.
#    Activé au démarrage du VPS : sans lui, le plugin Orca du PC n'affiche plus rien après un redémarrage.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
TS_IP="$(tailscale ip -4 2>/dev/null | head -1 || true)"
if has systemctl && systemctl --user show-environment >/dev/null 2>&1; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/file-browser-panel.service" <<UNIT
[Unit]
Description=Panneau Fichiers (drives, sélection pour les agents) : 127.0.0.1 et Tailscale
StartLimitIntervalSec=0

[Service]
ExecStart="$(command -v node)" "$FB_HOME/core/web.mjs"
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
UNIT
  # Index de recherche des drives : le minuteur passe toutes les heures et ne met à jour que les index activés
  # dont la fréquence est atteinte (réglée drive par drive dans le panneau, onglet Drives › loupe ; défaut : tous les drives, une fois par jour).
  systemctl --user disable --now file-browser-kdrive-index.timer >/dev/null 2>&1 || true # minuteur de la version 1.5.0
  rm -f "$UNIT_DIR/file-browser-kdrive-index.service" "$UNIT_DIR/file-browser-kdrive-index.timer"
  cat > "$UNIT_DIR/file-browser-index.service" <<UNIT
[Unit]
Description=Index de recherche des drives : mises à jour dues

[Service]
Type=oneshot
ExecStart="$(command -v node)" "$FB_HOME/core/index-cli.mjs" refresh --due
Nice=10
TimeoutStartSec=3h
UNIT
  cat > "$UNIT_DIR/file-browser-index.timer" <<UNIT
[Unit]
Description=Index de recherche des drives : vérification toutes les heures

[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable file-browser-panel >/dev/null 2>&1 || warn "activation au démarrage refusée par systemd"
  systemctl --user restart file-browser-panel
  say "Serveur du panneau : service file-browser-panel démarré et activé au démarrage du VPS"
  systemctl --user enable --now file-browser-index.timer >/dev/null 2>&1 && say "Index de recherche : minuteur file-browser-index.timer activé (vérification toutes les heures)" \
    || warn "Index de recherche : minuteur non activé"
  case "$(loginctl show-user "$(id -un)" -p Linger 2>/dev/null)" in
    Linger=yes) ;;
    *) warn "pour qu'il démarre sans session ouverte : sudo loginctl enable-linger $(id -un)" ;;
  esac
  say "          Adresse à coller dans le plugin (avec sa clé) : node $FB_HOME/core/web.mjs --url"
else
  say "Panneau : systemd utilisateur ou Tailscale indisponible ; lancer à la main : node $FB_HOME/core/web.mjs"
fi

say ""
say "Les chats déjà ouverts gardent les anciens outils fb_* jusqu'à leur redémarrage."
node "$FB_HOME/core/fb.mjs" doctor || true
