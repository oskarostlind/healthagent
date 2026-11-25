import { z } from "zod";
import { ensureSchema, sql } from "./db";
import { dedupeWorkouts } from "./dedupe";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const num = z.number().finite();
const opt = num.nullish();

export const Payload = z.object({
  device: z.string().max(200).nullish(),
  appBuild: z.string().max(50).nullish(),
  reason: z.string().max(50).nullish(),
  bgLog: z.array(z.string().max(400)).max(200).nullish(),
  metrics: z
    .array(z.object({ day, metric: z.string().min(1).max(80), value: num, unit: z.string().max(40) }))
    .max(50000)
    .default([]),
  workouts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        activity: z.string().max(80),
        start: z.string(),
        end: z.string(),
        durationS: num,
        distanceM: opt,
        activeKcal: opt,
        avgHr: opt,
        maxHr: opt,
        elevationM: opt,
        avgPowerW: opt,
        avgSpeedMps: opt,
        indoor: z.boolean().nullish(),
        source: z.string().max(200).nullish(),
      })
    )
    .max(5000)
    .default([]),
  sleep: z
    .array(
      z.object({
        night: day,
        start: z.string().nullish(),
        end: z.string().nullish(),
        inBedMin: opt,
        asleepMin: opt,
        coreMin: opt,
        deepMin: opt,
        remMin: opt,
        awakeMin: opt,
        source: z.string().max(200).nullish(),
      })
    )
    .max(5000)
    .default([]),
});
export type Payload = z.infer<typeof Payload>;

const n = (v: number | null | undefined) => (v === undefined ? null : v);

export async function ingest(userId: string, p: Payload) {
  await ensureSchema();
  const q = sql();

  // Dubbletter i samma anrop (samma dag+metric) ger fel i ON CONFLICT — sista värdet vinner.
  const metricMap = new Map<string, Payload["metrics"][number]>();
  for (const m of p.metrics) metricMap.set(`${m.day}|${m.metric}`, m);
  const metrics = [...metricMap.values()];

  for (let i = 0; i < metrics.length; i += 5000) {
    const chunk = metrics.slice(i, i + 5000);
    await q.query(
      `INSERT INTO daily_metrics (user_id, day, metric, value, unit)
       SELECT $5::uuid, * FROM unnest($1::date[], $2::text[], $3::float8[], $4::text[])
       ON CONFLICT (user_id, day, metric) DO UPDATE SET value = EXCLUDED.value, unit = EXCLUDED.unit, updated_at = now()`,
      [chunk.map((m) => m.day), chunk.map((m) => m.metric), chunk.map((m) => m.value), chunk.map((m) => m.unit), userId]
    );
  }

  const wMap = new Map(p.workouts.map((w) => [w.id, w]));
  const w = [...wMap.values()];
  if (w.length) {
    await q.query(
      `INSERT INTO workouts (user_id, id, activity, start_at, end_at, duration_s, distance_m, active_kcal, avg_hr, max_hr,
                             elevation_m, avg_power_w, avg_speed_mps, indoor, source)
       SELECT $15::uuid, * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::timestamptz[], $5::float8[], $6::float8[],
                            $7::float8[], $8::float8[], $9::float8[], $10::float8[], $11::float8[], $12::float8[],
                            $13::boolean[], $14::text[])
       ON CONFLICT (user_id, id) DO UPDATE SET activity = EXCLUDED.activity, start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
         duration_s = EXCLUDED.duration_s, distance_m = EXCLUDED.distance_m, active_kcal = EXCLUDED.active_kcal,
         avg_hr = EXCLUDED.avg_hr, max_hr = EXCLUDED.max_hr, elevation_m = EXCLUDED.elevation_m,
         avg_power_w = EXCLUDED.avg_power_w, avg_speed_mps = EXCLUDED.avg_speed_mps, indoor = EXCLUDED.indoor,
         source = EXCLUDED.source, updated_at = now()`,
      [
        w.map((x) => x.id),
        w.map((x) => x.activity),
        w.map((x) => x.start),
        w.map((x) => x.end),
        w.map((x) => x.durationS),
        w.map((x) => n(x.distanceM)),
        w.map((x) => n(x.activeKcal)),
        w.map((x) => n(x.avgHr)),
        w.map((x) => n(x.maxHr)),
        w.map((x) => n(x.elevationM)),
        w.map((x) => n(x.avgPowerW)),
        w.map((x) => n(x.avgSpeedMps)),
        w.map((x) => x.indoor ?? null),
        w.map((x) => x.source ?? null),
        userId,
      ]
    );
  }

  if (w.length) {
    try {
      await dedupeWorkouts(userId);
    } catch (e) {
      console.error("dedupe failed", e instanceof Error ? e.message : e);
    }
  }

  const sMap = new Map(p.sleep.map((s) => [s.night, s]));
  const s = [...sMap.values()];
  if (s.length) {
    await q.query(
      `INSERT INTO sleep_nights (user_id, night, start_at, end_at, in_bed_min, asleep_min, core_min, deep_min, rem_min, awake_min, source)
       SELECT $11::uuid, * FROM unnest($1::date[], $2::timestamptz[], $3::timestamptz[], $4::float8[], $5::float8[], $6::float8[],
                            $7::float8[], $8::float8[], $9::float8[], $10::text[])
       ON CONFLICT (user_id, night) DO UPDATE SET start_at = EXCLUDED.start_at, end_at = EXCLUDED.end_at,
         in_bed_min = EXCLUDED.in_bed_min, asleep_min = EXCLUDED.asleep_min, core_min = EXCLUDED.core_min,
         deep_min = EXCLUDED.deep_min, rem_min = EXCLUDED.rem_min, awake_min = EXCLUDED.awake_min,
         source = EXCLUDED.source, updated_at = now()`,
      [
        s.map((x) => x.night),
        s.map((x) => x.start ?? null),
        s.map((x) => x.end ?? null),
        s.map((x) => n(x.inBedMin)),
        s.map((x) => n(x.asleepMin)),
        s.map((x) => n(x.coreMin)),
        s.map((x) => n(x.deepMin)),
        s.map((x) => n(x.remMin)),
        s.map((x) => n(x.awakeMin)),
        s.map((x) => x.source ?? null),
        userId,
      ]
    );
  }

  if (p.bgLog?.length) {
    await q.query(`INSERT INTO bg_events (user_id, entry) SELECT $1::uuid, unnest($2::text[])`, [userId, p.bgLog]);
  }
  await q.query(
    `INSERT INTO sync_log (user_id, device, app_build, reason, metrics, workouts, nights) VALUES ($7, $1, $2, $3, $4, $5, $6)`,
    [p.device ?? null, p.appBuild ?? null, p.reason ?? null, metrics.length, w.length, s.length, userId]
  );

  return { metrics: metrics.length, workouts: w.length, nights: s.length };
}
