/** Dynamic Client Registration (RFC 7591) — Claude registrerar sig själv första gången. */
import { randomToken } from "@/lib/auth";
import { ensureSchema, sql } from "@/lib/db";
import { CORS, validRedirectUri } from "@/lib/oauth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers: CORS });
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (uris.length === 0 || uris.length > 10 || !uris.every(validRedirectUri)) {
    return Response.json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris måste vara https" },
      { status: 400, headers: CORS }
    );
  }
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : null;
  await ensureSchema();
  const clientId = `ha_${randomToken(18)}`;
  await sql().query(`INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3)`, [clientId, name, uris]);
  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name ?? undefined,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    { status: 201, headers: CORS }
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
