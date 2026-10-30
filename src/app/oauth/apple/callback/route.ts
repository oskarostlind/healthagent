/** Sign in with Apple (webben) postar hit. Verifierar id-token och skickar tillbaka en auktoriseringskod till Claude. */
import { APPLE_SERVICES_ID, hash, randomToken, upsertUser, verifyAppleToken } from "@/lib/auth";
import { ensureSchema, sql } from "@/lib/db";
import { escapeHtml, htmlPage, issuer, LOGO_SVG } from "@/lib/oauth";

export const runtime = "nodejs";

function fail(message: string) {
  return htmlPage("Healthagent", `${LOGO_SVG}<h1>Inloggningen misslyckades</h1><p>${escapeHtml(message)}</p>`, 400);
}

export async function POST(req: Request) {
  const form = await req.formData();
  const state = String(form.get("state") ?? "");
  const idToken = form.get("id_token");
  const appleError = form.get("error");

  await ensureSchema();
  const q = sql();
  const [request] = await q.query(
    `DELETE FROM oauth_requests WHERE id = $1 AND created_at > now() - interval '1 hour' RETURNING *`,
    [state]
  );
  if (!request) return fail("Sessionen har gått ut. Försök koppla connectorn igen från Claude.");

  const back = new URL(request.redirect_uri as string);
  back.searchParams.delete("code");
  if (request.state) back.searchParams.set("state", request.state as string);
  back.searchParams.set("iss", issuer(req)); // RFC 9207 – ChatGPT kräver iss i varje svar

  if (appleError || typeof idToken !== "string") {
    back.searchParams.set("error", "access_denied");
    return Response.redirect(back.toString(), 303);
  }

  let identity;
  try {
    identity = await verifyAppleToken(idToken, APPLE_SERVICES_ID);
  } catch (e) {
    console.warn("apple web token rejected", e instanceof Error ? e.message : e);
    return fail("Apple-inloggningen kunde inte verifieras.");
  }
  if (identity.nonce !== request.nonce) return fail("Ogiltig inloggning (nonce).");

  const userId = await upsertUser(identity, new Date());
  const code = randomToken(32);
  await q.query(
    `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes')`,
    [hash(code), request.client_id, userId, request.redirect_uri, request.code_challenge, request.scope, request.resource]
  );
  back.searchParams.set("code", code);
  return Response.redirect(back.toString(), 303);
}
