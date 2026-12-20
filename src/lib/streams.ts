/**
 * Rådata per träningspass (serier från HealthKit). Lagras komprimerat per pass; analysen (km-tider, zoner, best efforts)
 * beräknas vid uppladdning och räknas om automatiskt när ANALYSIS_VERSION ändras.
 */
import { gunzipSync, gzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { z } from "zod";
import { ensureSchema, sql } from "./db";
import { analyze, ANALYSIS_VERSION, BEST_EFFORT_DISTANCES, geoOf, mergeStreams, type Streams, type WorkoutMeta } from "./analysis";

/** Id-prefix för pass som slagits ihop i appen (se merge.ts). */
export const MERGE_PREFIX = "m-";

const MAX = 400_000;
const nums = z.array(z.number().finite()).max(MAX);
const numsN = z.array(z.number().finite().nullable()).max(MAX);
const series = z.object({ t: nums, v: nums });
const iseries = z.object({ t0: nums, t1: nums, v: nums });
const event = z.object({ type: z.string().max(40), t0: z.number().finite(), t1: z.number().finite() });

export const StreamsSchema = z.object({
  v: z.literal(1),
  hr: series.optional(),
  distance: iseries.optional(),
  steps: iseries.optional(),
  speed: series.optional(),
  power: series.optional(),
  stride: series.optional(),
  gct: series.optional(),
  vo: series.optional(),
  route: z
    .object({ t: nums, lat: nums, lon: nums, alt: numsN.optional(), spd: numsN.optional(), hacc: numsN.optional() })
    .optional(),
  events: z.array(event).max(5000).optional(),
  activities: z
    .array(z.object({ type: z.string().max(60), t0: z.number().finite(), t1: z.number().finite(), events: z.array(event).max(2000).optional() }))
    .max(500)
    .optional(),
});

export const UploadSchema = z.object({
  clientVersion: z.number().int().nullish(),
  diag: z.record(z.string(), z.unknown()).nullish(),
  workoutId: z.string().min(1).max(100),
  activity: z.string().max(80),
  start: z.string(),
  end: z.string(),
  durationS: z.number().finite().positive(),
  distanceM: z.number().finite().nullish(),
  indoor: z.boolean().nullish(),
  streams: StreamsSchema,
});
export type Upload = z.infer<typeof UploadSchema>;

/** Läser kroppen: ren JSON eller deflate/gzip (header X-Payload-Encoding eller Content-Encoding). */
export async function readBody(req: Request): Promise<unknown> {
  const raw = Buffer.from(await req.arrayBuffer());
  const enc = (req.headers.get("x-payload-encoding") ?? req.headers.get("content-encoding") ?? "").toLowerCase();
  let buf = raw;
  if (enc.includes("deflate-raw") || enc === "deflate-raw") buf = inflateRawSync(raw, { maxOutputLength: 64 << 20 });
  else if (enc.includes("deflate")) {
    try {
      buf = inflateSync(raw, { maxOutputLength: 64 << 20 });
    } catch {
      buf = inflateRawSync(raw, { maxOutputLength: 64 << 20 });
    }
  } else if (enc.includes("gzip")) buf = gunzipSync(raw, { maxOutputLength: 64 << 20 });
  return JSON.parse(buf.toString("utf8"));
}

export function packStreams(s: Streams): string {
  return gzipSync(Buffer.from(JSON.stringify(s)), { level: 9 }).toString("base64");
}
export function unpackStreams(b64: string): Streams {
  return JSON.parse(gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
}

export async function storeStreams(userId: string, u: Upload) {
  await ensureSchema();
  const meta: WorkoutMeta = { start: u.start, end: u.end, activity: u.activity, durationS: u.durationS, distanceM: u.distanceM, indoor: u.indoor };
  const r = await persistStreams(userId, { workoutId: u.workoutId, meta, streams: u.streams as Streams, clientVersion: u.clientVersion ?? 1, diag: u.diag ?? null });
  // Passet ingår i ett sammanslaget pass: bygg om det med de nya serierna.
  try {
    const [m] = await sql().query(`SELECT merged_into FROM workouts WHERE user_id = $1 AND id = $2 AND merged_into IS NOT NULL`, [userId, u.workoutId]);
    if (m) await rebuildMergedStreams(userId, m.merged_into as string);
  } catch (e) {
    console.error("rebuild merged failed", e instanceof Error ? e.message : e);
  }
  return r;
}

export async function persistStreams(
  userId: string,
  a: { workoutId: string; meta: WorkoutMeta; streams: Streams; clientVersion: number; diag: unknown | null }
) {
  const q = sql();
  const { meta, streams } = a;
  const analysis = analyze(streams, meta);
  const packed = packStreams(streams);

  await q.query(
    `INSERT INTO workout_streams (user_id, workout_id, activity, start_at, end_at, duration_s, distance_m, indoor, data_gz, bytes, analysis, analysis_version, client_version, diag)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14::jsonb)
     ON CONFLICT (user_id, workout_id) DO UPDATE SET activity = EXCLUDED.activity, start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
       duration_s = EXCLUDED.duration_s, distance_m = EXCLUDED.distance_m, indoor = EXCLUDED.indoor, data_gz = EXCLUDED.data_gz,
       bytes = EXCLUDED.bytes, analysis = EXCLUDED.analysis, analysis_version = EXCLUDED.analysis_version,
       client_version = EXCLUDED.client_version, diag = EXCLUDED.diag, updated_at = now()`,
    [userId, a.workoutId, meta.activity, meta.start, meta.end, meta.durationS, meta.distanceM ?? null, meta.indoor ?? null, packed, packed.length, JSON.stringify(analysis), ANALYSIS_VERSION, a.clientVersion, a.diag ? JSON.stringify(a.diag) : null]
  );
  await saveEfforts(userId, a.workoutId, meta.start, analysis.best_efforts);
  const g = geoOf(streams);
  await q.query(
    `UPDATE workout_streams SET geo_done = true, start_lat = $3, start_lon = $4, end_lat = $5, end_lon = $6,
            min_lat = $7, max_lat = $8, min_lon = $9, max_lon = $10 WHERE user_id = $1 AND workout_id = $2`,
    [userId, a.workoutId, g?.start_lat ?? null, g?.start_lon ?? null, g?.end_lat ?? null, g?.end_lon ?? null, g?.min_lat ?? null, g?.max_lat ?? null, g?.min_lon ?? null, g?.max_lon ?? null]
  );
  return { workoutId: a.workoutId, bytes: packed.length, distance_m: analysis.summary.distance_m, splits: analysis.splits_km.length };
}

/**
 * Bygger serierna för ett sammanslaget pass från delarnas serier. Saknas serier för någon del tas det sammanslagna passets
 * serier bort (de byggs när delen laddas upp). Returnerar true om serierna finns efteråt.
 */
export async function rebuildMergedStreams(userId: string, mergedId: string): Promise<boolean> {
  const q = sql();
  const [w] = await q.query(`SELECT merged_from FROM workouts WHERE user_id = $1 AND id = $2 AND merged_from IS NOT NULL`, [userId, mergedId]);
  if (!w) return false;
  const ids = w.merged_from as string[];
  const rows = await q.query(
    `SELECT workout_id, activity, start_at, end_at, duration_s, distance_m, indoor, data_gz, client_version
       FROM workout_streams WHERE user_id = $1 AND workout_id = ANY($2) ORDER BY start_at`,
    [userId, ids]
  );
  if (rows.length !== ids.length) {
    await q.query(`DELETE FROM workout_best_efforts WHERE user_id = $1 AND workout_id = $2`, [userId, mergedId]);
    await q.query(`DELETE FROM workout_streams WHERE user_id = $1 AND workout_id = $2`, [userId, mergedId]);
    return false;
  }
  const merged = mergeStreams(
    rows.map((r) => ({
      streams: unpackStreams(r.data_gz as string),
      meta: {
        start: new Date(r.start_at as string).toISOString(),
        end: new Date(r.end_at as string).toISOString(),
        activity: r.activity as string,
        durationS: Number(r.duration_s),
        distanceM: r.distance_m == null ? null : Number(r.distance_m),
        indoor: r.indoor as boolean | null,
      },
    }))
  );
  await persistStreams(userId, {
    workoutId: mergedId,
    meta: merged.meta,
    streams: merged.streams,
    clientVersion: Math.min(...rows.map((r) => Number(r.client_version))),
    diag: { mergedFrom: ids },
  });
  return true;
}

async function saveEfforts(userId: string, workoutId: string, start: string, efforts: { key: string; distance_m: number; time_s: number; start_s: number; avg_hr: number | null }[]) {
  const q = sql();
  await q.query(`DELETE FROM workout_best_efforts WHERE user_id = $1 AND workout_id = $2`, [userId, workoutId]);
  if (!efforts.length) return;
  await q.query(
    `INSERT INTO workout_best_efforts (user_id, workout_id, effort, distance_m, time_s, start_s, avg_hr, workout_start)
     SELECT $1::uuid, $2, * FROM unnest($3::text[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::timestamptz[])`,
    [
      userId,
      workoutId,
      efforts.map((e) => e.key),
      efforts.map((e) => e.distance_m),
      efforts.map((e) => e.time_s),
      efforts.map((e) => e.start_s),
      efforts.map((e) => e.avg_hr),
      efforts.map(() => start),
    ]
  );
}

export type StoredWorkout = {
  meta: WorkoutMeta;
  streams: Streams;
  analysis: ReturnType<typeof analyze>;
  upload: { client_version: number; updated_at: string; bytes: number; diag: unknown };
};

/** Hämtar ett pass med serier; räknar om analysen om algoritmen har uppdaterats. */
export async function loadWorkout(userId: string, workoutId: string): Promise<StoredWorkout | null> {
  const q = sql();
  const [row] = await q.query(
    `SELECT activity, start_at, end_at, duration_s, distance_m, indoor, data_gz, analysis, analysis_version, client_version, updated_at, bytes, diag
       FROM workout_streams WHERE user_id = $1 AND workout_id = $2`,
    [userId, workoutId]
  );
  if (!row) return null;
  const meta: WorkoutMeta = {
    start: new Date(row.start_at as string).toISOString(),
    end: new Date(row.end_at as string).toISOString(),
    activity: row.activity as string,
    durationS: Number(row.duration_s),
    distanceM: row.distance_m == null ? null : Number(row.distance_m),
    indoor: row.indoor as boolean | null,
  };
  const streams = unpackStreams(row.data_gz as string);
  let analysis = row.analysis as ReturnType<typeof analyze>;
  if (Number(row.analysis_version) !== ANALYSIS_VERSION) {
    // Sammanslagna pass har förkalibrerad distans: bygg om från delarna i stället.
    if (workoutId.startsWith(MERGE_PREFIX) && (await rebuildMergedStreams(userId, workoutId))) return loadWorkout(userId, workoutId);
    analysis = analyze(streams, meta);
    await q.query(`UPDATE workout_streams SET analysis = $3::jsonb, analysis_version = $4 WHERE user_id = $1 AND workout_id = $2`, [
      userId,
      workoutId,
      JSON.stringify(analysis),
      ANALYSIS_VERSION,
    ]);
    await saveEfforts(userId, workoutId, meta.start, analysis.best_efforts);
  }
  const upload = {
    client_version: Number(row.client_version),
    updated_at: new Date(row.updated_at as string).toISOString(),
    bytes: Number(row.bytes),
    diag: row.diag ?? null,
  };
  return { meta, streams, analysis, upload };
}

/** Räknar om analysen för pass med gammal version (körs i bakgrunden från best efforts-verktyget, max n st). */
export async function refreshStale(userId: string, n = 25, budgetMs = 8000) {
  const deadline = Date.now() + budgetMs;
  const rows = await sql().query(
    `SELECT workout_id FROM workout_streams WHERE user_id = $1 AND analysis_version <> $2 ORDER BY start_at DESC LIMIT $3`,
    [userId, ANALYSIS_VERSION, n]
  );
  let done = 0;
  for (const r of rows) {
    if (Date.now() > deadline) break;
    await loadWorkout(userId, r.workout_id as string);
    done++;
  }
  return done;
}

export function effortKey(input: string): (typeof BEST_EFFORT_DISTANCES)[number] | null {
  const s = input.toLowerCase().replace(/\s+/g, "").replace(",", ".");
  const alias: Record<string, string> = {
    "400": "400m", "400m": "400m",
    "1000": "1k", "1000m": "1k", "1k": "1k", "1km": "1k",
    "1mile": "1mile", mile: "1mile", "1mi": "1mile", engelskmil: "1mile",
    "5000": "5k", "5k": "5k", "5km": "5k",
    "10000": "10k", "10k": "10k", "10km": "10k", mil: "10k",
    halfmarathon: "half_marathon", half_marathon: "half_marathon", halvmara: "half_marathon", halvmaraton: "half_marathon", "21k": "half_marathon", "21.1k": "half_marathon", "21km": "half_marathon",
    "30k": "30k", "30km": "30k", "30000": "30k",
    marathon: "marathon", maraton: "marathon", mara: "marathon", "42k": "marathon", "42.2k": "marathon", "42km": "marathon",
  };
  const key = alias[s];
  return BEST_EFFORT_DISTANCES.find((d) => d.key === key) ?? null;
}
