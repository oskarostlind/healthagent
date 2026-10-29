import { bearer, safeEqual } from "@/lib/auth";
import { ingest, Payload } from "@/lib/ingest";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!safeEqual(bearer(req), process.env.INGEST_TOKEN)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const parsed = Payload.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "invalid payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
  }
  try {
    const counts = await ingest(parsed.data);
    return Response.json({ ok: true, ...counts });
  } catch (e) {
    console.error("ingest failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "ingest failed" }, { status: 500 });
  }
}
