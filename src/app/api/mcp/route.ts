/**
 * MCP-endpoint för Claude och ChatGPT: https://<host>/api/mcp
 * Kräver OAuth-access-token (Bearer). Utan token: 401 med länk till protected-resource-metadata,
 * så att Claude startar inloggningen (Sign in with Apple) automatiskt.
 */
import { baseUrl, userFromAccessToken } from "@/lib/auth";
import { handleRpc, type Rpc } from "@/lib/mcp";

export const runtime = "nodejs";
export const maxDuration = 30;

function unauthorized(req: Request) {
  const meta = `${baseUrl(req)}/.well-known/oauth-protected-resource`;
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } },
    { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${meta}", scope="health:read"` } }
  );
}

export async function POST(req: Request) {
  const userId = await userFromAccessToken(req);
  if (!userId) return unauthorized(req);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const batch = Array.isArray(body);
  const msgs = (batch ? body : [body]) as Rpc[];
  const out = (await Promise.all(msgs.map((m) => handleRpc(m, userId)))).filter(Boolean);
  if (out.length === 0) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0], { headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  const userId = await userFromAccessToken(req);
  if (!userId) return unauthorized(req);
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE(req: Request) {
  const userId = await userFromAccessToken(req);
  if (!userId) return unauthorized(req);
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
