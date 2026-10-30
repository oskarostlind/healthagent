/**
 * Inloggning från iOS-appen: Sign in with Apple-id-token → appsession (Bearer för /api/ingest och /api/account).
 * Body: { identityToken: string, consent: true }
 */
import { APP_BUNDLE_ID, hash, randomToken, upsertUser, verifyAppleToken } from "@/lib/auth";
import { sql } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: { identityToken?: unknown; consent?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  if (typeof body.identityToken !== "string") return Response.json({ error: "identityToken saknas" }, { status: 400 });
  if (body.consent !== true) return Response.json({ error: "samtycke krävs" }, { status: 400 });

  let identity;
  try {
    identity = await verifyAppleToken(body.identityToken, APP_BUNDLE_ID);
  } catch (e) {
    console.warn("apple token rejected", e instanceof Error ? e.message : e);
    return Response.json({ error: "ogiltig Apple-inloggning" }, { status: 401 });
  }

  const userId = await upsertUser(identity, new Date());
  const token = randomToken();
  await sql().query(`INSERT INTO app_sessions (token_hash, user_id) VALUES ($1, $2)`, [hash(token), userId]);
  return Response.json({ token, userId });
}
