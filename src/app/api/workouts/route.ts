/** Senaste passen för appens passlista (dubbletter och sammanslagna delar döljs). */
import { userFromAppSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { recentWorkouts } from "@/lib/merge";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  await ensureSchema();
  const n = Number(new URL(req.url).searchParams.get("limit") ?? "40") || 40;
  return Response.json({ workouts: await recentWorkouts(userId, Math.max(1, Math.min(100, Math.round(n)))) });
}
