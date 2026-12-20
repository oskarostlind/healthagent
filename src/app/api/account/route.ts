/**
 * GET: kontoinfo för appen. DELETE: raderar kontot och all data (krav i App Store, 5.1.1(v)).
 */
import { baseUrl, userFromAppSession } from "@/lib/auth";
import { sql } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const q = sql();
  const [u] = await q.query(`SELECT email, created_at, consented_at FROM users WHERE id = $1`, [userId]);
  const [c] = await q.query(
    `SELECT (SELECT count(DISTINCT day) FROM daily_metrics WHERE user_id = $1)::int AS days,
            (SELECT count(*) FROM workouts WHERE user_id = $1 AND merged_from IS NULL)::int AS workouts,
            (SELECT count(*) FROM sleep_nights WHERE user_id = $1)::int AS nights,
            (SELECT count(*) FROM oauth_tokens WHERE user_id = $1 AND kind = 'refresh' AND expires_at > now())::int AS connections`,
    [userId]
  );
  return Response.json({ email: u?.email ?? null, connectorUrl: `${baseUrl(req)}/api/mcp`, ...c });
}

export async function DELETE(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  // ON DELETE CASCADE tar all hälsodata, sessioner och OAuth-token.
  await sql().query(`DELETE FROM users WHERE id = $1`, [userId]);
  return Response.json({ ok: true });
}
