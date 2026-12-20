/**
 * Neon (Postgres över HTTP). Schemat skapas automatiskt vid första anropet per instans.
 * DATABASE_URL sätts av Vercels Neon-integration.
 *
 * All hälsodata ligger per användare (user_id). Allt som läses i MCP-verktygen filtreras på user_id.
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
  // v1 (en användare) saknade user_id. Datan kan synkas om från telefonen, så de gamla tabellerna tas bort.
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'daily_metrics')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'daily_metrics' AND column_name = 'user_id') THEN
       DROP TABLE IF EXISTS daily_metrics, workouts, sleep_nights, sync_log;
     END IF;
   END $$`,
  `CREATE TABLE IF NOT EXISTS users (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     apple_sub text UNIQUE NOT NULL,
     email text,
     consented_at timestamptz,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_seen_at timestamptz
   )`,
  `CREATE TABLE IF NOT EXISTS app_sessions (
     token_hash text PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_used_at timestamptz
   )`,
  `CREATE TABLE IF NOT EXISTS oauth_clients (
     client_id text PRIMARY KEY,
     client_name text,
     redirect_uris text[] NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS oauth_requests (
     id text PRIMARY KEY,
     client_id text NOT NULL,
     redirect_uri text NOT NULL,
     code_challenge text NOT NULL,
     state text,
     scope text,
     nonce text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS oauth_codes (
     code_hash text PRIMARY KEY,
     client_id text NOT NULL,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     redirect_uri text NOT NULL,
     code_challenge text NOT NULL,
     scope text,
     expires_at timestamptz NOT NULL,
     used boolean NOT NULL DEFAULT false
   )`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (
     token_hash text PRIMARY KEY,
     kind text NOT NULL,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     client_id text NOT NULL,
     scope text,
     expires_at timestamptz NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `ALTER TABLE oauth_requests ADD COLUMN IF NOT EXISTS resource text`,
  `ALTER TABLE oauth_codes ADD COLUMN IF NOT EXISTS resource text`,
  `ALTER TABLE oauth_tokens ADD COLUMN IF NOT EXISTS resource text`,
  `CREATE TABLE IF NOT EXISTS daily_metrics (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     day date NOT NULL,
     metric text NOT NULL,
     value double precision NOT NULL,
     unit text NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, day, metric)
   )`,
  `CREATE INDEX IF NOT EXISTS daily_metrics_user_metric_day ON daily_metrics (user_id, metric, day)`,
  `CREATE TABLE IF NOT EXISTS workouts (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     id text NOT NULL,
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
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, id)
   )`,
  `CREATE INDEX IF NOT EXISTS workouts_user_start ON workouts (user_id, start_at)`,
  `ALTER TABLE workouts ADD COLUMN IF NOT EXISTS duplicate_of text`,
  // Pass som slagits ihop i appen: delarna pekar på det sammanslagna passet, som listar sina delar.
  `ALTER TABLE workouts ADD COLUMN IF NOT EXISTS merged_into text`,
  `ALTER TABLE workouts ADD COLUMN IF NOT EXISTS merged_from text[]`,
  `CREATE TABLE IF NOT EXISTS sleep_nights (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     night date NOT NULL,
     start_at timestamptz,
     end_at timestamptz,
     in_bed_min double precision,
     asleep_min double precision,
     core_min double precision,
     deep_min double precision,
     rem_min double precision,
     awake_min double precision,
     source text,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, night)
   )`,
  `CREATE TABLE IF NOT EXISTS sync_log (
     id bigserial PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at timestamptz NOT NULL DEFAULT now(),
     device text,
     app_build text,
     reason text,
     metrics int NOT NULL DEFAULT 0,
     workouts int NOT NULL DEFAULT 0,
     nights int NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS sync_log_user_at ON sync_log (user_id, at DESC)`,
  // Rådata per pass (komprimerad JSON) + beräknad analys
  `CREATE TABLE IF NOT EXISTS workout_streams (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     workout_id text NOT NULL,
     activity text NOT NULL,
     start_at timestamptz NOT NULL,
     end_at timestamptz NOT NULL,
     duration_s double precision NOT NULL,
     distance_m double precision,
     indoor boolean,
     data_gz text NOT NULL,
     bytes int NOT NULL,
     analysis jsonb,
     analysis_version int NOT NULL DEFAULT 0,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, workout_id)
   )`,
  `CREATE INDEX IF NOT EXISTS workout_streams_user_start ON workout_streams (user_id, start_at)`,
  `ALTER TABLE workout_streams ADD COLUMN IF NOT EXISTS client_version int NOT NULL DEFAULT 1`,
  `ALTER TABLE workout_streams ADD COLUMN IF NOT EXISTS diag jsonb`,
  `ALTER TABLE workout_streams ADD COLUMN IF NOT EXISTS geo_done boolean NOT NULL DEFAULT false`,
  ...["start_lat", "start_lon", "end_lat", "end_lon", "min_lat", "max_lat", "min_lon", "max_lon"].map(
    (c) => `ALTER TABLE workout_streams ADD COLUMN IF NOT EXISTS ${c} double precision`
  ),
  `CREATE TABLE IF NOT EXISTS segments (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name text NOT NULL,
     activity text NOT NULL,
     polyline jsonb NOT NULL,
     length_m double precision NOT NULL,
     min_lat double precision NOT NULL,
     max_lat double precision NOT NULL,
     min_lon double precision NOT NULL,
     max_lon double precision NOT NULL,
     source_workout_id text,
     source_start_m double precision,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS segments_user ON segments (user_id)`,
  `CREATE TABLE IF NOT EXISTS bg_events (
     id bigserial PRIMARY KEY,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at timestamptz NOT NULL DEFAULT now(),
     entry text NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS bg_events_user ON bg_events (user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS workout_best_efforts (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     workout_id text NOT NULL,
     effort text NOT NULL,
     distance_m double precision NOT NULL,
     time_s double precision NOT NULL,
     start_s double precision,
     avg_hr double precision,
     workout_start timestamptz NOT NULL,
     PRIMARY KEY (user_id, workout_id, effort)
   )`,
  `CREATE INDEX IF NOT EXISTS workout_best_efforts_rank ON workout_best_efforts (user_id, effort, time_s)`,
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
