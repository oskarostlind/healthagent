/** Token-endpoint: authorization_code (med PKCE) och refresh_token (roterande). */
import { hash, randomToken, s256, safeEqual } from "@/lib/auth";
import { ensureSchema, sql } from "@/lib/db";
import { ACCESS_TTL_S, CORS, REFRESH_TTL_S, SCOPE, validResource, verifyClientAssertion } from "@/lib/oauth";

export const runtime = "nodejs";

function error(code: string, description?: string, status = 400) {
  return Response.json({ error: code, error_description: description }, { status, headers: { ...CORS, "Cache-Control": "no-store" } });
}

async function params(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const j = (await req.json()) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(j).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}

function clientIdFrom(req: Request, p: URLSearchParams): string | null {
  const basic = /^Basic\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (basic) {
    const [id] = Buffer.from(basic[1], "base64").toString().split(":");
    return decodeURIComponent(id);
  }
  return p.get("client_id");
}

async function issue(userId: string, clientId: string, scope: string | null, resource: string | null) {
  const access = randomToken(32);
  const refresh = randomToken(32);
  await sql().query(
    `INSERT INTO oauth_tokens (token_hash, kind, user_id, client_id, scope, resource, expires_at) VALUES
       ($1, 'access', $3, $4, $5, $8, now() + make_interval(secs => $6)),
       ($2, 'refresh', $3, $4, $5, $8, now() + make_interval(secs => $7))`,
    [hash(access), hash(refresh), userId, clientId, scope ?? SCOPE, ACCESS_TTL_S, REFRESH_TTL_S, resource]
  );
  return Response.json(
    { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scope ?? SCOPE },
    { headers: { ...CORS, "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const p = await params(req);
  let clientId = clientIdFrom(req, p);
  const assertion = p.get("client_assertion");
  if (assertion) {
    const verified = await verifyClientAssertion(req, assertion);
    if (!verified || (clientId && clientId !== verified)) return error("invalid_client", "Ogiltig client_assertion", 401);
    clientId = verified;
  }
  if (!clientId) return error("invalid_client", "client_id saknas", 401);
  const resource = p.get("resource");
  if (!validResource(req, resource)) return error("invalid_target", "Okänd resource");
  await ensureSchema();
  const q = sql();

  if (p.get("grant_type") === "authorization_code") {
    const code = p.get("code") ?? "";
    const verifier = p.get("code_verifier") ?? "";
    const [row] = await q.query(
      `UPDATE oauth_codes SET used = true WHERE code_hash = $1 AND used = false AND expires_at > now() RETURNING *`,
      [hash(code)]
    );
    if (!row) return error("invalid_grant", "Koden är ogiltig eller har redan använts");
    if (row.client_id !== clientId) return error("invalid_grant", "Fel klient");
    if (p.get("redirect_uri") && p.get("redirect_uri") !== row.redirect_uri) return error("invalid_grant", "Fel redirect_uri");
    if (!verifier || !safeEqual(s256(verifier), row.code_challenge as string)) return error("invalid_grant", "PKCE stämmer inte");
    return issue(row.user_id as string, clientId, row.scope as string | null, resource ?? (row.resource as string | null));
  }

  if (p.get("grant_type") === "refresh_token") {
    const [row] = await q.query(
      `DELETE FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh' AND expires_at > now() RETURNING *`,
      [hash(p.get("refresh_token") ?? "")]
    );
    if (!row) return error("invalid_grant", "Ogiltigt refresh_token");
    if (row.client_id !== clientId) return error("invalid_grant", "Fel klient");
    await q.query(`DELETE FROM oauth_tokens WHERE kind = 'access' AND expires_at < now()`);
    return issue(row.user_id as string, clientId, row.scope as string | null, resource ?? (row.resource as string | null));
  }

  return error("unsupported_grant_type");
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
