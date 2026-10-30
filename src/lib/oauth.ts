import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { baseUrl } from "./auth";
import { sql } from "./db";

export const SCOPE = "health:read";
export const ACCESS_TTL_S = 24 * 3600;
export const REFRESH_TTL_S = 180 * 24 * 3600;

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
};

/** Issuer = bas-URL utan avslutande snedstreck. Måste matcha exakt i metadata och i iss-parametern (RFC 9207). */
export function issuer(req: Request): string {
  return baseUrl(req);
}

export function mcpResource(req: Request): string {
  return `${baseUrl(req)}/api/mcp`;
}

/** resource-parametern (RFC 8707) som klienter (ChatGPT, Claude) skickar. Godkänn MCP-URL:en eller bas-URL:en. */
export function validResource(req: Request, resource: string | null | undefined): boolean {
  if (!resource) return true;
  const r = resource.replace(/\/$/, "");
  return r === baseUrl(req) || r === mcpResource(req);
}

export function authServerMetadata(req: Request) {
  const base = issuer(req);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt", "client_secret_post", "client_secret_basic"],
    token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256", "PS256", "EdDSA"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${base}/kom-igang`,
  };
}

export function protectedResourceMetadata(req: Request) {
  return {
    resource: mcpResource(req),
    authorization_servers: [issuer(req)],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Healthagent",
    resource_documentation: `${issuer(req)}/kom-igang`,
  };
}

/** Tillåtna redirect-URI:er: https, eller http mot localhost (utveckling). */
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

export type OAuthClient = { clientId: string; name: string | null; redirectUris: string[] };

/** Client ID Metadata Document: client_id är en https-URL till klientens metadata (ChatGPT föredrar detta). */
function isMetadataUrl(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    if (u.protocol !== "https:" || u.pathname === "/" || u.username || u.password) return false;
    // Inga IP-adresser eller interna namn (SSRF-skydd).
    if (/^[\d.]+$/.test(u.hostname) || u.hostname.includes(":") || !u.hostname.includes(".")) return false;
    return !/(^|\.)(localhost|local|internal)$/.test(u.hostname);
  } catch {
    return false;
  }
}

async function fetchClientMetadata(clientId: string): Promise<OAuthClient | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(clientId, { signal: ctrl.signal, redirect: "error", headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 20000) return null;
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.client_id !== clientId) return null;
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    if (!uris.length || !uris.every(validRedirectUri)) return null;
    const name = typeof doc.client_name === "string" ? doc.client_name.slice(0, 100) : new URL(clientId).hostname;
    return { clientId, name, redirectUris: uris };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Slår upp en klient: dynamiskt registrerad (DCR) i databasen, eller via metadata-URL (CIMD, cachas i databasen). */
export async function resolveClient(clientId: string): Promise<OAuthClient | null> {
  if (!clientId) return null;
  const q = sql();
  if (isMetadataUrl(clientId)) {
    const fresh = await fetchClientMetadata(clientId);
    if (fresh) {
      await q.query(
        `INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3)
         ON CONFLICT (client_id) DO UPDATE SET client_name = EXCLUDED.client_name, redirect_uris = EXCLUDED.redirect_uris`,
        [fresh.clientId, fresh.name, fresh.redirectUris]
      );
      return fresh;
    }
  }
  const [row] = await q.query(`SELECT client_name, redirect_uris FROM oauth_clients WHERE client_id = $1`, [clientId]);
  return row ? { clientId, name: row.client_name as string | null, redirectUris: row.redirect_uris as string[] } : null;
}

/** Visningsnamn och leverantör för samtyckessidan. */
export function describeClient(client: OAuthClient): { app: string; vendor: string } {
  const hay = `${client.name ?? ""} ${client.clientId} ${client.redirectUris.join(" ")}`.toLowerCase();
  if (hay.includes("chatgpt") || hay.includes("openai")) return { app: "ChatGPT", vendor: "OpenAI" };
  if (hay.includes("claude") || hay.includes("anthropic")) return { app: "Claude", vendor: "Anthropic" };
  return { app: client.name || "AI-tjänsten", vendor: "tjänstens leverantör" };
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

/**
 * private_key_jwt (RFC 7523): klienten (t.ex. ChatGPT via CIMD) autentiserar sig med en signerad JWT.
 * Returnerar client_id om signaturen stämmer mot klientens publicerade JWKS, annars null.
 */
export async function verifyClientAssertion(req: Request, assertion: string): Promise<string | null> {
  let clientId: string;
  try {
    const claims = decodeJwt(assertion);
    if (typeof claims.iss !== "string" || claims.iss !== claims.sub) return null;
    clientId = claims.iss;
  } catch {
    return null;
  }
  if (!isMetadataUrl(clientId)) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(clientId, { signal: ctrl.signal, redirect: "error" });
    clearTimeout(timer);
    const doc = (await res.json()) as { jwks_uri?: unknown };
    const jwksUri = typeof doc.jwks_uri === "string" ? doc.jwks_uri : new URL("/oauth/jwks.json", clientId).toString();
    if (new URL(jwksUri).origin !== new URL(clientId).origin) return null;
    const base = issuer(req);
    await jwtVerify(assertion, createRemoteJWKSet(new URL(jwksUri)), {
      issuer: clientId,
      subject: clientId,
      audience: [base, `${base}/oauth/token`],
    });
    return clientId;
  } catch (e) {
    console.warn("client assertion rejected", e instanceof Error ? e.message : e);
    return null;
  }
}
