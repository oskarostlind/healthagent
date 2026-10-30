import { baseUrl } from "./auth";

export const SCOPE = "health:read";
export const ACCESS_TTL_S = 24 * 3600;
export const REFRESH_TTL_S = 180 * 24 * 3600;

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
};

export function authServerMetadata(req: Request) {
  const base = baseUrl(req);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    service_documentation: `${base}/support`,
  };
}

export function protectedResourceMetadata(req: Request) {
  const base = baseUrl(req);
  return {
    resource: `${base}/api/mcp`,
    authorization_servers: [base],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Healthagent",
    resource_documentation: `${base}/support`,
  };
}

/** Tillåtna redirect-URI:er vid dynamisk registrering: https, eller http mot localhost (utveckling). */
export function validRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function htmlPage(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><meta name="robots" content="noindex">
<style>
:root{--bg:#0b0f14;--card:#121821;--fg:#e6edf3;--muted:#9aa7b4;--accent:#ff5c6c;--line:#223041}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:440px;margin:0 auto;padding:48px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:28px 24px}
h1{font-size:22px;margin:12px 0 8px}p{color:var(--muted);margin:8px 0}
ul{color:var(--muted);padding-left:20px;margin:12px 0}li{margin:4px 0}
.logo{width:48px;height:48px;border-radius:12px;background:linear-gradient(180deg,#14202e,#1d2c44);display:grid;place-items:center}
.apple{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;margin-top:20px;padding:14px;border-radius:12px;background:#fff;color:#000;font-weight:600;text-decoration:none;font-size:17px}
.small{font-size:13px;color:var(--muted);margin-top:16px}a.link{color:var(--fg)}
</style></head><body><main><div class="card">${body}</div></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export const LOGO_SVG = `<div class="logo"><svg width="30" height="30" viewBox="0 0 30 30"><polyline points="2,16 9,16 11.5,10 14,21 17,6 20,18 22,16 28,16" fill="none" stroke="#ff5c6c" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/></svg></div>`;
