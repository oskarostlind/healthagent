/** POST { ids }: slår ihop pass. DELETE ?id=m-…: delar upp ett sammanslaget pass. */
import { z } from "zod";
import { userFromAppSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { MergeError, mergeWorkouts, unmergeWorkout } from "@/lib/merge";

export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({ ids: z.array(z.string().min(1).max(100)).min(2).max(10) });

function fail(e: unknown) {
  if (e instanceof MergeError) return Response.json({ error: e.message }, { status: e.status });
  console.error("merge failed", e instanceof Error ? e.message : e);
  return Response.json({ error: "merge failed" }, { status: 500 });
}

export async function POST(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Välj minst två pass." }, { status: 400 });
  await ensureSchema();
  try {
    return Response.json({ ok: true, ...(await mergeWorkouts(userId, parsed.data.ids)) });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: Request) {
  const userId = await userFromAppSession(req);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return Response.json({ error: "id saknas" }, { status: 400 });
  await ensureSchema();
  try {
    return Response.json({ ok: true, ...(await unmergeWorkout(userId, id)) });
  } catch (e) {
    return fail(e);
  }
}
