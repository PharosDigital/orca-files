// Où le serveur écoute et par quelles adresses le plugin Orca peut le joindre, selon la machine :
//   local      Orca et le serveur sur la même machine : http://127.0.0.1:<port> (toujours)
//   https      `tailscale serve` qui sert ce port en https dans le réseau Tailscale (jamais Funnel, ouvert à
//              Internet), ou une adresse https réglée à la main (config.json : web.publicUrl, derrière un proxy)
//   tailscale  le nom MagicDNS de la machine, puis son adresse 100.x : http://<nom>:<port>
// Le serveur n'écoute jamais sur toutes les interfaces : 127.0.0.1, plus l'adresse Tailscale si elle existe.
import { execFileSync } from 'node:child_process'

const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
const json = s => { try { return JSON.parse(s) } catch { return null } }

// `tailscale serve` qui renvoie vers ce port, sans Funnel : https://<nom>[:port]/
function serveUrl(serve, port) {
  if (!serve?.Web) return null
  for (const [hostPort, conf] of Object.entries(serve.Web)) {
    if (serve.AllowFunnel?.[hostPort]) continue // ouvert à Internet : jamais proposé
    for (const h of Object.values(conf?.Handlers || {})) {
      const proxy = String(h?.Proxy || '')
      if (new RegExp(`^(https?://)?(127\\.0\\.0\\.1|localhost|100\\.[0-9.]+):${port}/?$`).test(proxy)) {
        const [host, p] = hostPort.split(':')
        return `https://${host}${p && p !== '443' ? `:${p}` : ''}`
      }
    }
  }
  return null
}

export function detectNetwork(cfg, port) {
  const forced = process.env.FB_WEB_BIND || cfg.web.bind || ''
  const status = json(run('tailscale', ['status', '--json']))
  const tsIp = (status?.Self?.TailscaleIPs || []).find(ip => /^100\./.test(ip)) || run('tailscale', ['ip', '-4'])?.trim().split('\n')[0] || null
  const tsName = String(status?.Self?.DNSName || '').replace(/\.$/, '') || null
  const https = (cfg.web.publicUrl && /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(cfg.web.publicUrl) ? cfg.web.publicUrl.replace(/\/$/, '') : null)
    || serveUrl(json(run('tailscale', ['serve', 'status', '--json'])), port)

  const binds = forced ? [forced] : ['127.0.0.1', ...(tsIp ? [tsIp] : [])]
  const addresses = []
  const add = (kind, url) => { if (url && !addresses.some(a => a.url === url)) addresses.push({ kind, url }) }
  if (binds.includes('127.0.0.1')) add('local', `http://127.0.0.1:${port}`)
  add('https', https)
  if (binds.includes(tsIp) && tsName) add('tailscale', `http://${tsName}:${port}`)
  if (binds.includes(tsIp)) add('tailscale', `http://${tsIp}:${port}`)
  for (const b of binds) if (b !== '127.0.0.1' && b !== tsIp) add('other', `http://${b}:${port}`)

  // En-têtes Host acceptés (protection contre le DNS rebinding) : seulement nos propres noms.
  const hosts = new Set(binds.map(b => `${b}:${port}`)) // pas « localhost » : 127.0.0.1 suffit
  for (const a of addresses) { const u = new URL(a.url); hosts.add(u.host); if (!u.port) hosts.add(`${u.hostname}:${u.protocol === 'https:' ? 443 : 80}`) }
  for (const h of cfg.web.hostnames || []) hosts.add(`${h}:${port}`)
  return { binds, addresses, hosts, tailscale: { ip: tsIp, name: tsName } }
}
