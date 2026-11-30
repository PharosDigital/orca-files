# Fichiers : plugin Orca

Panneau « Fichiers » dans la barre latérale droite d'Orca : parcourir kDrive, le VPS et Google Drive,
et joindre des fichiers au prochain message envoyé à l'agent. La barre d'état d'Orca montre ce qui
est joint, puis « Envoyé à … ».

Le plugin parle au serveur Fichiers du VPS par Tailscale : Tailscale doit être connecté sur ce PC.
Il faut Orca 1.4.248 ou plus récent.

## Installer ou mettre à jour

Dans PowerShell (remplacer l'adresse par celle de votre VPS sur Tailscale) :

```powershell
$d = "$env:USERPROFILE\orca-plugins"; New-Item -ItemType Directory -Force $d | Out-Null
Invoke-WebRequest -UseBasicParsing http://<adresse-du-vps>:8010/plugin.zip -OutFile "$d\fichiers.zip"
Expand-Archive -Force "$d\fichiers.zip" $d; Remove-Item "$d\fichiers.zip"
```

Puis, la première fois : Orca → Réglages → Plugins → Development folders → ajouter
`C:\Users\<vous>\orca-plugins\file-browser`. Pour une mise à jour, recharger le plugin au même endroit.

Orca demande votre accord pour ce que le plugin utilise :

- exécuter son propre code (le worker qui parle au VPS) ;
- garder l'adresse du serveur dans ses secrets chiffrés ;
- lire vos workspaces (pour que les fichiers partent avec le message du workspace au premier plan) ;
- ouvrir un fichier du VPS dans l'éditeur d'Orca et afficher ou masquer la barre latérale ;
- savoir quel agent travaille (pour signaler un agent qui ne reçoit pas les fichiers).

## Premier lancement

Cliquez l'icône dossier « Fichiers » dans la barre de droite et collez l'adresse du serveur, celle
qui contient `?k=`. Sur le VPS : `node ~/.local/share/file-browser/core/web.mjs --url`.

## Au quotidien

- Double-clic sur un fichier (ou bouton « Joindre au message ») : il est joint.
- Écrivez votre message à Claude Code ou Antigravity : les fichiers partent avec lui, une fois.
- Palette de commandes : « Fichiers : retirer tous les fichiers joints ».
- Un clic sur « n fichiers joints » dans la barre d'état affiche ou masque la barre latérale.
