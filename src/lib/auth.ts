import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ensureSchema, sql } from "./db";

/** iOS-appens bundle-id (aud i id-token från appen). */
export const APP_BUNDLE_ID = process.env.APPLE_BUNDLE_ID ?? "se.oskarostlind.healthagent";
/** Services ID för Sign in with Apple på webben (aud i id-token från OAuth-flödet). */
export const APPLE_SERVICES_ID = process.env.APPLE_SERVICES_ID ?? "se.oskarostlind.healthagent.web";

const appleJwks = createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys"));

export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Publik bas-URL (utan avslutande /). */
export function baseUrl(req: Request): string {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const u = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? u.host;
  const proto = req.headers.get("x-forwarded-proto") ?? u.protocol.replace(":", "");
  return `${proto}://${host}`;
}

export type AppleIdentity = { sub: string; email?: string; nonce?: string };

/** Verifierar ett id-token från Sign in with Apple (signatur, utgivare, mottagare, giltighet). */
export async function verifyAppleToken(idToken: string, audience: string | string[]): Promise<AppleIdentity> {
  const { payload } = await jwtVerify(idToken, appleJwks, {
    issuer: "https://appleid.apple.com",
    audience,
  });
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("id-token saknar sub");
  return {
    sub: payload.sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
    nonce: typeof payload.nonce === "string" ? payload.nonce : undefined,
  };
}

/** Hittar eller skapar användaren för ett Apple-sub. */
export async function upsertUser(identity: AppleIdentity, consentedAt?: Date | null): Promise<string> {
  await ensureSchema();
  const rows = await sql().query(
    `INSERT INTO users (apple_sub, email, consented_at, last_seen_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (apple_sub) DO UPDATE SET
       email = COALESCE(EXCLUDED.email, users.email),
       consented_at = COALESCE(users.consented_at, EXCLUDED.consented_at),
       last_seen_at = now()
     RETURNING id`,
    [identity.sub, identity.email ?? null, consentedAt ?? null]
  );
  return rows[0].id as string;
}

/** Appens sessionstoken → user_id. */
export async function userFromAppSession(req: Request): Promise<string | null> {
  const token = bearer(req);
  if (!token) return null;
  await ensureSchema();
  const rows = await sql().query(
    `UPDATE app_sessions SET last_used_at = now() WHERE token_hash = $1 RETURNING user_id`,
    [hash(token)]
  );
  return (rows[0]?.user_id as string | undefined) ?? null;
}

/** OAuth-access-token (Claude, ChatGPT) → user_id. Token bundet till en annan resource avvisas. */
export async function userFromAccessToken(req: Request): Promise<string | null> {
  const token = bearer(req);
  if (!token) return null;
  await ensureSchema();
  const rows = await sql().query(
    `SELECT user_id, resource FROM oauth_tokens WHERE token_hash = $1 AND kind = 'access' AND expires_at > now()`,
    [hash(token)]
  );
  const row = rows[0];
  if (!row) return null;
  if (row.resource) {
    const base = baseUrl(req);
    const r = String(row.resource).replace(/\/$/, "");
    if (r !== base && r !== `${base}/api/mcp`) return null;
  }
  return row.user_id as string;
}
