/**
 * Sammanslagning av pass i appen, t.ex. ett långpass på löpband som delats i två när bandet stängts av.
 * Det sammanslagna passet är en egen rad (id "m-<första delens id>") med merged_from = delarna. Delarna ligger kvar med
 * merged_into och duplicate_of = det sammanslagna passet, så alla befintliga filter på duplicate_of räknar det som ett pass.
 * Synk från appen rör inte kolumnerna, och dedupe.ts behåller dem. Apple Hälsa påverkas inte.
 */
import { sql } from "./db";
import { dedupeWorkouts } from "./dedupe";
import { MERGE_PREFIX, rebuildMergedStreams } from "./streams";

export class MergeError extends Error {
  constructor(msg: string, public status = 400) {
    super(msg);
  }
}

const MAX_GAP_S = 3600;
const MAX_OVERLAP_S = 5;

export async function recentWorkouts(userId: string, limit = 40) {
  const rows = await sql().query(
    `SELECT w.id, activity, extract(epoch FROM start_at) AS start, extract(epoch FROM end_at) AS "end",
            duration_s, distance_m, indoor, source, merged_from,
            EXISTS (SELECT 1 FROM workout_streams s WHERE s.user_id = w.user_id AND s.workout_id = w.id) AS has_streams
       FROM workouts w WHERE user_id = $1 AND duplicate_of IS NULL ORDER BY start_at DESC LIMIT $2`,
    [userId, limit]
  );
  return rows.map((r) => ({
    id: r.id as string,
    activity: r.activity as string,
    start: Number(r.start),
    end: Number(r.end),
    durationS: Number(r.duration_s),
    distanceM: r.distance_m == null ? null : Number(r.distance_m),
    indoor: (r.indoor as boolean | null) ?? null,
    source: (r.source as string | null) ?? null,
    mergedFrom: (r.merged_from as string[] | null) ?? null,
    hasStreams: Boolean(r.has_streams),
  }));
}

async function deleteMerged(userId: string, id: string) {
  const q = sql();
  await q.query(`DELETE FROM workout_best_efforts WHERE user_id = $1 AND workout_id = $2`, [userId, id]);
  await q.query(`DELETE FROM workout_streams WHERE user_id = $1 AND workout_id = $2`, [userId, id]);
  await q.query(`DELETE FROM workouts WHERE user_id = $1 AND id = $2 AND merged_from IS NOT NULL`, [userId, id]);
}

/** Slår ihop valda pass (två eller fler, ett redan sammanslaget pass plattas ut till sina delar). */
export async function mergeWorkouts(userId: string, ids: string[]): Promise<{ id: string; parts: string[]; streams: boolean }> {
  const q = sql();
  const uniq = [...new Set(ids)];
  if (uniq.length < 2 || uniq.length > 10) throw new MergeError("Välj minst två pass.");
  const sel = await q.query(`SELECT id, merged_from FROM workouts WHERE user_id = $1 AND id = ANY($2) AND duplicate_of IS NULL`, [userId, uniq]);
  if (sel.length !== uniq.length) throw new MergeError("Okänt pass.", 404);
  const partIds = [...new Set(sel.flatMap((r) => (r.merged_from as string[] | null) ?? [r.id as string]))];
  const oldMerged = sel.filter((r) => r.merged_from).map((r) => r.id as string);

  const parts = await q.query(
    `SELECT id, activity, extract(epoch FROM start_at) AS s, extract(epoch FROM end_at) AS e
       FROM workouts WHERE user_id = $1 AND id = ANY($2) ORDER BY start_at, id`,
    [userId, partIds]
  );
  if (parts.length < 2 || parts.length > 10) throw new MergeError("Välj minst två pass.");
  if (new Set(parts.map((p) => p.activity)).size > 1) throw new MergeError("Passen måste vara av samma typ.");
  for (let i = 1; i < parts.length; i++) {
    const gap = Number(parts[i].s) - Number(parts[i - 1].e);
    if (gap < -MAX_OVERLAP_S) throw new MergeError("Passen överlappar i tid.");
    if (gap > MAX_GAP_S) throw new MergeError("Det är mer än 60 minuter mellan passen.");
  }
  const ordered = parts.map((p) => p.id as string);
  const mergedId = MERGE_PREFIX + ordered[0];

  await q.query(
    `INSERT INTO workouts (user_id, id, activity, start_at, end_at, duration_s, distance_m, active_kcal, avg_hr, max_hr,
                           elevation_m, avg_power_w, avg_speed_mps, indoor, source, merged_from)
     SELECT $1::uuid, $2, (array_agg(activity ORDER BY start_at))[1], min(start_at), max(end_at), sum(duration_s),
            sum(distance_m), sum(active_kcal),
            sum(avg_hr * duration_s) / NULLIF(sum(duration_s) FILTER (WHERE avg_hr IS NOT NULL), 0),
            max(max_hr), sum(elevation_m),
            sum(avg_power_w * duration_s) / NULLIF(sum(duration_s) FILTER (WHERE avg_power_w IS NOT NULL), 0),
            sum(avg_speed_mps * duration_s) / NULLIF(sum(duration_s) FILTER (WHERE avg_speed_mps IS NOT NULL), 0),
            bool_and(indoor), (array_agg(source ORDER BY start_at))[1], $3::text[]
       FROM workouts WHERE user_id = $1 AND id = ANY($3)
     ON CONFLICT (user_id, id) DO UPDATE SET activity = EXCLUDED.activity, start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
       duration_s = EXCLUDED.duration_s, distance_m = EXCLUDED.distance_m, active_kcal = EXCLUDED.active_kcal, avg_hr = EXCLUDED.avg_hr,
       max_hr = EXCLUDED.max_hr, elevation_m = EXCLUDED.elevation_m, avg_power_w = EXCLUDED.avg_power_w, avg_speed_mps = EXCLUDED.avg_speed_mps,
       indoor = EXCLUDED.indoor, source = EXCLUDED.source, merged_from = EXCLUDED.merged_from, merged_into = NULL, duplicate_of = NULL, updated_at = now()`,
    [userId, mergedId, ordered]
  );
  await q.query(`UPDATE workouts SET merged_into = $2, duplicate_of = $2 WHERE user_id = $1 AND id = ANY($3)`, [userId, mergedId, ordered]);
  for (const id of oldMerged) if (id !== mergedId) await deleteMerged(userId, id);

  let streams = false;
  try {
    streams = await rebuildMergedStreams(userId, mergedId);
  } catch (e) {
    console.error("merge streams failed", e instanceof Error ? e.message : e);
  }
  return { id: mergedId, parts: ordered, streams };
}

/** Delar upp ett sammanslaget pass i sina delar igen. */
export async function unmergeWorkout(userId: string, mergedId: string): Promise<{ parts: string[] }> {
  const q = sql();
  const [w] = await q.query(`SELECT merged_from FROM workouts WHERE user_id = $1 AND id = $2 AND merged_from IS NOT NULL`, [userId, mergedId]);
  if (!w) throw new MergeError("Passet är inte sammanslaget.", 404);
  // Delarna görs synliga först, så att ett avbrott lämnar allt synligt i stället för dolt.
  await q.query(`UPDATE workouts SET merged_into = NULL, duplicate_of = NULL WHERE user_id = $1 AND merged_into = $2`, [userId, mergedId]);
  await deleteMerged(userId, mergedId);
  await dedupeWorkouts(userId);
  return { parts: w.merged_from as string[] };
}
