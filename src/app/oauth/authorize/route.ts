/**
 * OAuth-auktorisering för AI-klienter (Claude, ChatGPT). Visar en samtyckessida; inloggningen sker med
 * Sign in with Apple (webben) och återkommer till /oauth/apple/callback.
 */
import { APPLE_SERVICES_ID, baseUrl, randomToken } from "@/lib/auth";
import { ensureSchema, sql } from "@/lib/db";
import { describeClient, escapeHtml, htmlPage, issuer, LOGO_SVG, resolveClient, SCOPE, validResource } from "@/lib/oauth";

export const runtime = "nodejs";

function fail(message: string) {
  return htmlPage("Healthagent", `${LOGO_SVG}<h1>Det gick inte att koppla</h1><p>${escapeHtml(message)}</p>`, 400);
}

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const clientId = p.get("client_id") ?? "";
  const redirectUri = p.get("redirect_uri") ?? "";
  const challenge = p.get("code_challenge") ?? "";
  const method = p.get("code_challenge_method") ?? "S256";
  const state = p.get("state");
  const scope = p.get("scope") || SCOPE;
  const resource = p.get("resource");

  await ensureSchema();
  const client = await resolveClient(clientId);
  if (!client) return fail("Okänd klient. Ta bort och lägg till kopplingen igen.");
  if (!client.redirectUris.includes(redirectUri)) return fail("Ogiltig redirect_uri.");

  // Från och med här är klient och redirect-URI betrodda: fel skickas tillbaka till klienten (med iss enligt RFC 9207).
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    if (state) u.searchParams.set("state", state);
    u.searchParams.set("iss", issuer(req));
    return Response.redirect(u.toString(), 302);
  };
  if (p.get("response_type") !== "code") return back("unsupported_response_type", "response_type måste vara code");
  if (!challenge || method !== "S256") return back("invalid_request", "PKCE (S256) krävs");
  if (!validResource(req, resource)) return back("invalid_target", "Okänd resource");

  const q = sql();
  await q.query(`DELETE FROM oauth_requests WHERE created_at < now() - interval '1 hour'`);
  const requestId = randomToken(24);
  const nonce = randomToken(16);
  await q.query(
    `INSERT INTO oauth_requests (id, client_id, redirect_uri, code_challenge, state, scope, nonce, resource)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [requestId, clientId, redirectUri, challenge, state, scope, nonce, resource]
  );

  const apple = new URL("https://appleid.apple.com/auth/authorize");
  apple.searchParams.set("client_id", APPLE_SERVICES_ID);
  apple.searchParams.set("redirect_uri", `${baseUrl(req)}/oauth/apple/callback`);
  apple.searchParams.set("response_type", "code id_token");
  apple.searchParams.set("response_mode", "form_post");
  apple.searchParams.set("state", requestId);
  apple.searchParams.set("nonce", nonce);
  // Apple vill ha "code id_token" med %20, inte +.
  const appleUrl = apple.toString().replace("response_type=code+id_token", "response_type=code%20id_token");

  const { app, vendor } = describeClient(client);
  const who = escapeHtml(app);
  return htmlPage(
    "Koppla Healthagent",
    `${LOGO_SVG}
<h1>${who} vill läsa din hälsodata</h1>
<p>Healthagent ger ${who} läsåtkomst till hälsodatan som appen synkat från din iPhone och Apple Watch:</p>
<ul><li>Dagliga mått: steg, aktivitet, puls, vilopuls, HRV, blodsyre, VO2max m.m.</li><li>Träningspass</li><li>Sömn</li></ul>
<p>Datan skickas till ${escapeHtml(vendor)} när ${who} använder den i dina konversationer. Du kan när som helst koppla från i ${who} eller radera allt i appen.</p>
<a class="apple" href="${escapeHtml(appleUrl)}"><svg width="17" height="20" viewBox="0 0 17 20" aria-hidden="true"><path fill="#000" d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.5 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.7-1-2.7-4zM11.6 3.1c.7-.9 1.2-2 1-3.1-1 0-2.2.7-2.9 1.5-.6.7-1.2 1.9-1 3 1.1.1 2.2-.6 2.9-1.4z"/></svg>Logga in med Apple</a>
<p class="small">Använd samma Apple-ID som i Healthagent-appen. <a class="link" href="/integritet">Integritetspolicy</a></p>`
  );
}
