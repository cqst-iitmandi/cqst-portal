/**
 * The "how to reach the portal" block used in account and invitation emails.
 *
 * Campus routers block multicast DNS between VLANs, so `cqst.local` is not
 * discoverable from hostels. A one-line hosts entry fixes it, and the raw IP is
 * kept as the fallback that needs no setup.
 */

export const PORTAL_HOSTNAME = 'http://cqst.local'
export const PORTAL_FALLBACK = 'http://172.18.72.31:3000'
export const SERVER_IP = '172.18.72.31'

export function portalAccessText(): string {
  return [
    'How to open the portal',
    '',
    `Preferred: ${PORTAL_HOSTNAME}`,
    `Backup:    ${PORTAL_FALLBACK}`,
    '',
    'Campus routers do not pass the .local name between VLANs, so add one line',
    'to your laptop once:',
    '',
    'Windows (PowerShell as Administrator):',
    'Add-Content -Path "$env:windir\\System32\\drivers\\etc\\hosts" -Value "`n172.18.72.31`tcqst.local"',
    '',
    'macOS / Linux:',
    'echo "172.18.72.31 cqst.local" | sudo tee -a /etc/hosts',
    '',
    `If that is not possible, use the IP directly: ${PORTAL_FALLBACK}`,
  ].join('\n')
}

export function portalAccessHtml(): string {
  return `
  <div style="margin-top:24px;padding-top:16px;border-top:1px solid #E4E1D9">
    <p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#7E97B8">
      How to open the portal
    </p>
    <p style="margin:0 0 4px;font-family:Arial,sans-serif;font-size:13px;color:#0B2545">
      Preferred: <a href="${PORTAL_HOSTNAME}" style="color:#0B2545">${PORTAL_HOSTNAME}</a><br>
      Backup: <a href="${PORTAL_FALLBACK}" style="color:#0B2545">${PORTAL_FALLBACK}</a>
    </p>
    <p style="margin:8px 0 4px;font-family:Arial,sans-serif;font-size:12px;color:#2C4F7C">
      Campus routers do not pass the .local name between VLANs. Add one line to your
      laptop once:
    </p>
    <p style="margin:0 0 2px;font-family:Arial,sans-serif;font-size:11px;color:#2C4F7C">Windows (PowerShell as Administrator):</p>
    <pre style="margin:0 0 8px;padding:8px;background:#FBFAF7;border:1px solid #E4E1D9;font-size:11px;color:#0B2545;white-space:pre-wrap">Add-Content -Path "$env:windir\\System32\\drivers\\etc\\hosts" -Value "&#96;n172.18.72.31&#96;tcqst.local"</pre>
    <p style="margin:0 0 2px;font-family:Arial,sans-serif;font-size:11px;color:#2C4F7C">macOS / Linux:</p>
    <pre style="margin:0 0 8px;padding:8px;background:#FBFAF7;border:1px solid #E4E1D9;font-size:11px;color:#0B2545;white-space:pre-wrap">echo "172.18.72.31 cqst.local" | sudo tee -a /etc/hosts</pre>
    <p style="margin:0;font-family:Arial,sans-serif;font-size:12px;color:#2C4F7C">
      If that is not possible, use the IP directly: ${PORTAL_FALLBACK}
    </p>
  </div>`
}
