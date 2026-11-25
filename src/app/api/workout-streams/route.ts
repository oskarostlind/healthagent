import { userFromAppSession } from "@/lib/auth";
import { ensureSchema, sql } from "@/lib/db";
import { readBody, storeStreams, UploadSchema } from "@/lib/streams";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Vilka pass som redan har serier på servern (appen laddar bara upp resten). */
export async function GET(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  await ensureSchema();
  // Pass från äldre app-versioner (t.ex. utan mätpunkter) räknas som saknade när appen anger min_client.
  const min = Number(new URL(req.url).searchParams.get("min_client") ?? "0") || 0;
  // Utomhuspass som laddades upp utan rutt för att telefonen var låst räknas som saknade i 3 dygn, så att appen kompletterar.
  const rows = await sql().query(
    `SELECT workout_id FROM workout_streams WHERE user_id = $1 AND client_version >= $2
        AND NOT (indoor IS NOT TRUE AND diag ? 'routeError' AND end_at > now() - interval '3 days'
                 AND coalesce((analysis -> 'summary' -> 'samples' ->> 'route')::int, 0) = 0)`,
    [userId, min]
  );
  return Response.json({ ids: rows.map((r) => r.workout_id) });
}

/** Ett pass per anrop. Kroppen kan vara deflate-komprimerad (X-Payload-Encoding: deflate-raw). */
export async function POST(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = await readBody(req);
  } catch (e) {
    return Response.json({ error: "invalid body", detail: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
  const parsed = UploadSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "invalid payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
  }
  try {
    const r = await storeStreams(userId, parsed.data);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    console.error("workout-streams failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "store failed" }, { status: 500 });
  }
}
