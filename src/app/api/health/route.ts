import { ensureSchema, sql } from "@/lib/db";

export const runtime = "nodejs";

/** Publik hälsokoll — avslöjar ingen data, bara om databasen svarar. */
export async function GET() {
  try {
    await ensureSchema();
    await sql().query("SELECT 1");
    return Response.json({ ok: true, db: true });
  } catch {
    return Response.json({ ok: false, db: false }, { status: 503 });
  }
}
