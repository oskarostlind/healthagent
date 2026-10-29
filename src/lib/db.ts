/**
 * Neon (Postgres över HTTP). Schemat skapas automatiskt vid första anropet per instans.
 * DATABASE_URL sätts av Vercels Neon-integration.
 */
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

let client: NeonQueryFunction<false, false> | undefined;
let ready: Promise<void> | undefined;

export function sql(): NeonQueryFunction<false, false> {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) throw new Error("DATABASE_URL saknas");
  client ??= neon(url);
  return client;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS daily_metrics (
     day date NOT NULL,
     metric text NOT NULL,
     value double precision NOT NULL,
     unit text NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (day, metric)
   )`,
  `CREATE INDEX IF NOT EXISTS daily_metrics_metric_day ON daily_metrics (metric, day)`,
  `CREATE TABLE IF NOT EXISTS workouts (
     id text PRIMARY KEY,
     activity text NOT NULL,
     start_at timestamptz NOT NULL,
     end_at timestamptz NOT NULL,
     duration_s double precision NOT NULL,
     distance_m double precision,
     active_kcal double precision,
     avg_hr double precision,
     max_hr double precision,
     elevation_m double precision,
     avg_power_w double precision,
     avg_speed_mps double precision,
     indoor boolean,
     source text,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS workouts_start ON workouts (start_at)`,
  `CREATE TABLE IF NOT EXISTS sleep_nights (
     night date PRIMARY KEY,
     start_at timestamptz,
     end_at timestamptz,
     in_bed_min double precision,
     asleep_min double precision,
     core_min double precision,
     deep_min double precision,
     rem_min double precision,
     awake_min double precision,
     source text,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS sync_log (
     id bigserial PRIMARY KEY,
     at timestamptz NOT NULL DEFAULT now(),
     device text,
     app_build text,
     reason text,
     metrics int NOT NULL DEFAULT 0,
     workouts int NOT NULL DEFAULT 0,
     nights int NOT NULL DEFAULT 0
   )`,
];

export function ensureSchema(): Promise<void> {
  ready ??= (async () => {
    const q = sql();
    for (const stmt of SCHEMA) await q.query(stmt);
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}
