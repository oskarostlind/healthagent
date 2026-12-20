/**
 * MCP-verktygen som Claude ser. Allt är läsande och filtreras på den inloggade användarens user_id.
 * Datum är lokala dagar (Europe/Stockholm) som YYYY-MM-DD.
 */
import { ensureSchema, sql } from "./db";
import { buildGrid, DEFAULT_ZONES, downsample, fmtDuration, fmtPace, STREAM_FIELDS, zones } from "./analysis";
import { effortKey, loadWorkout, refreshStale } from "./streams";
import { createSegment, segmentEfforts, similarWorkouts } from "./routes";
import { hrParams, trainingLoad, trimpFromHist } from "./load";

type Args = Record<string, unknown>;
type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Skrivande verktyg (t.ex. skapa segment). Standard: läsande. */
  write?: "create" | "delete";
  run: (args: Args, userId: string) => Promise<unknown>;
};

const TZ = "Europe/Stockholm";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function today(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function addDays(d: string, n: number): string {
  const t = new Date(d + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function range(args: Args, defaultDays: number): { from: string; to: string } {
  const to = typeof args.to === "string" && DAY_RE.test(args.to) ? args.to : today();
  const from = typeof args.from === "string" && DAY_RE.test(args.from) ? args.from : addDays(to, -(defaultDays - 1));
  if (from > to) throw new Error("from måste vara <= to");
  return { from, to };
}
function int(v: unknown, def: number, min: number, max: number): number {
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : def;
}
function round(v: unknown): unknown {
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) v = Number(v);
  if (typeof v === "number") return Math.round(v * 100) / 100;
  if (v instanceof Date) return v.toISOString();
  return v;
}
function clean<T extends Record<string, unknown>>(rows: T[]): Record<string, unknown>[] {
  return rows.map((r) => {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== null && v !== undefined) o[k] = round(v);
    return o;
  });
}
function dayStr(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

const dateProps = {
  from: { type: "string", description: "Första dag, YYYY-MM-DD (lokal tid)." },
  to: { type: "string", description: "Sista dag, YYYY-MM-DD. Standard: idag." },
};

const OVERVIEW_METRICS = [
  "steps",
  "active_energy_kcal",
  "exercise_min",
  "stand_min",
  "distance_walking_running_km",
  "resting_heart_rate_bpm",
  "hrv_sdnn_ms_avg",
  "heart_rate_bpm_avg",
  "heart_rate_bpm_max",
  "vo2max",
  "body_mass_kg",
];

export const TOOLS: Tool[] = [
  {
    name: "get_sync_status",
    title: "Synkstatus",
    description:
      "Visar när telefonen senast skickade hälsodata och vilket datumintervall som finns. Använd för att veta hur färsk datan är.",
    inputSchema: { type: "object", properties: {} },
    async run(_args: Args, uid: string) {
      const q = sql();
      const [last] = await q.query(`SELECT at, device, app_build, reason, metrics, workouts, nights FROM sync_log WHERE user_id = $1 ORDER BY at DESC LIMIT 1`, [uid]);
      const [span] = await q.query(`SELECT min(day) AS first_day, max(day) AS last_day, count(DISTINCT day) AS days FROM daily_metrics WHERE user_id = $1`, [uid]);
      const [w] = await q.query(`SELECT count(*)::int AS workouts, max(start_at) AS latest_workout FROM workouts WHERE user_id = $1 AND merged_from IS NULL`, [uid]);
      const [s] = await q.query(`SELECT count(*)::int AS nights, max(night) AS latest_night FROM sleep_nights WHERE user_id = $1`, [uid]);
      const recent = await q.query(`SELECT at, reason, app_build, workouts FROM sync_log WHERE user_id = $1 ORDER BY at DESC LIMIT 8`, [uid]);
      const bg = await q.query(`SELECT entry FROM bg_events WHERE user_id = $1 ORDER BY id DESC LIMIT 20`, [uid]);
      return {
        now: new Date().toISOString(),
        last_sync: last ? clean([last])[0] : null,
        recent_syncs: clean(recent),
        background_events: bg.map((r) => r.entry),
        daily_metrics: span?.first_day ? { first_day: dayStr(span.first_day), last_day: dayStr(span.last_day), days: Number(span.days) } : null,
        workouts: clean([w])[0],
        sleep: s?.latest_night ? { nights: s.nights, latest_night: dayStr(s.latest_night) } : { nights: 0 },
      };
    },
  },
  {
    name: "get_overview",
    title: "Översikt per dag",
    description:
      "Kompakt dag-för-dag-översikt: steg, aktiva kalorier, träningsminuter, vilopuls, HRV, puls, sömn och antal pass. Bra startpunkt för frågor som 'hur har veckan varit?'.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", description: "Antal dagar bakåt från idag (1–90). Standard 7.", minimum: 1, maximum: 90 }, ...dateProps },
    },
    async run(args: Args, uid: string) {
      const { from, to } = range(args, int(args.days, 7, 1, 90));
      const q = sql();
      const metrics = await q.query(
        `SELECT day, metric, value FROM daily_metrics WHERE user_id = $4 AND day BETWEEN $1 AND $2 AND metric = ANY($3) ORDER BY day`,
        [from, to, OVERVIEW_METRICS, uid]
      );
      const sleep = await q.query(
        `SELECT night, asleep_min, deep_min, rem_min, awake_min FROM sleep_nights WHERE user_id = $3 AND night BETWEEN $1 AND $2`,
        [from, to, uid]
      );
      const workouts = await q.query(
        `SELECT (start_at AT TIME ZONE '${TZ}')::date AS day, activity, round((duration_s/60)::numeric) AS min, round((distance_m/1000.0)::numeric, 2) AS km
           FROM workouts WHERE user_id = $3 AND duplicate_of IS NULL AND (start_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2 ORDER BY start_at`,
        [from, to, uid]
      );
      const days = new Map<string, Record<string, unknown>>();
      for (let d = from; d <= to; d = addDays(d, 1)) days.set(d, { day: d });
      for (const r of metrics) days.get(dayStr(r.day))![r.metric as string] = round(r.value);
      for (const r of sleep) {
        const o = days.get(dayStr(r.night));
        if (o) {
          o.sleep_h = round(Number(r.asleep_min) / 60);
          if (r.deep_min != null) o.sleep_deep_min = round(r.deep_min);
          if (r.rem_min != null) o.sleep_rem_min = round(r.rem_min);
        }
      }
      for (const r of workouts) {
        const o = days.get(dayStr(r.day));
        if (o) ((o.workouts ??= []) as unknown[]).push(clean([{ activity: r.activity, min: r.min, km: r.km }])[0]);
      }
      return { from, to, units: "steg, kcal, min, km, bpm, ms, ml/kg/min, kg; sleep_h = sovtid i timmar (natten som slutar den dagen)", days: [...days.values()] };
    },
  },
  {
    name: "list_metrics",
    title: "Tillgängliga mått",
    description: "Listar alla dagliga mått som finns i databasen med enhet, första/sista dag och antal dagar. Använd för att hitta rätt metric-namn.",
    inputSchema: { type: "object", properties: {} },
    async run(_args: Args, uid: string) {
      const rows = await sql().query(
        `SELECT metric, max(unit) AS unit, min(day) AS first_day, max(day) AS last_day, count(*)::int AS days
           FROM daily_metrics WHERE user_id = $1 GROUP BY metric ORDER BY metric`,
        [uid]
      );
      return rows.map((r) => ({ ...r, first_day: dayStr(r.first_day), last_day: dayStr(r.last_day) }));
    },
  },
  {
    name: "get_daily_metrics",
    title: "Dagliga mått",
    description:
      "Hämtar dagliga värden för valda mått i ett datumintervall (en rad per dag). Summamått (steg, kalorier, distans, minuter) är dagssummor; mått som slutar på _avg/_min/_max är dagsstatistik. Utan 'metrics' returneras alla mått.",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        metrics: { type: "array", items: { type: "string" }, description: "Metric-namn från list_metrics, t.ex. ['steps','resting_heart_rate_bpm']." },
      },
    },
    async run(args: Args, uid: string) {
      const { from, to } = range(args, 14);
      const metrics = Array.isArray(args.metrics) ? args.metrics.map(String) : null;
      const rows = await sql().query(
        metrics
          ? `SELECT day, metric, value, unit FROM daily_metrics WHERE user_id = $3 AND day BETWEEN $1 AND $2 AND metric = ANY($4) ORDER BY day, metric`
          : `SELECT day, metric, value, unit FROM daily_metrics WHERE user_id = $3 AND day BETWEEN $1 AND $2 ORDER BY day, metric`,
        metrics ? [from, to, uid, metrics] : [from, to, uid]
      );
      const units: Record<string, string> = {};
      const days = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const d = dayStr(r.day);
        if (!days.has(d)) days.set(d, { day: d });
        days.get(d)![r.metric as string] = round(r.value);
        units[r.metric as string] = r.unit as string;
      }
      return { from, to, units, days: [...days.values()] };
    },
  },
  {
    name: "get_metric_trend",
    title: "Trend för ett mått",
    description:
      "Aggregerar ett mått per dag, vecka eller månad (medel, min, max, summa, antal dagar). Bra för trender som 'vilopuls senaste halvåret per vecka'.",
    inputSchema: {
      type: "object",
      required: ["metric"],
      properties: {
        metric: { type: "string", description: "Metric-namn från list_metrics." },
        bucket: { type: "string", enum: ["day", "week", "month"], description: "Standard: week." },
        ...dateProps,
      },
    },
    async run(args: Args, uid: string) {
      const metric = String(args.metric ?? "");
      const bucket = ["day", "week", "month"].includes(String(args.bucket)) ? String(args.bucket) : "week";
      const { from, to } = range(args, 180);
      const rows = await sql().query(
        `SELECT date_trunc('${bucket}', day)::date AS period, avg(value) AS avg, min(value) AS min, max(value) AS max,
                sum(value) AS sum, count(*)::int AS days, max(unit) AS unit
           FROM daily_metrics WHERE user_id = $4 AND metric = $1 AND day BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`,
        [metric, from, to, uid]
      );
      return { metric, bucket, from, to, rows: clean(rows.map((r) => ({ ...r, period: dayStr(r.period) }))) };
    },
  },
  {
    name: "list_workouts",
    title: "Träningspass",
    description:
      "Listar träningspass (från Apple Watch/Hälsa) med workout_id, typ, start, längd, distans, kalorier, snitt-/maxpuls, höjdmeter, effekt och tempo. Tider i lokal tid. has_streams = rådata finns, så get_workout_detail och get_workout_streams fungerar för passet. merged_parts = antal pass som användaren slagit ihop till detta i appen (t.ex. ett långpass som delats när löpbandet stängts av).",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        activity: { type: "string", description: "Filtrera på typ, t.ex. 'running', 'walking', 'cycling', 'strength'." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Max antal, standard 100." },
      },
    },
    async run(args: Args, uid: string) {
      const { from, to } = range(args, 30);
      const limit = int(args.limit, 100, 1, 500);
      const activity = typeof args.activity === "string" && args.activity ? `%${args.activity.toLowerCase()}%` : null;
      const rows = await sql().query(
        `SELECT w.id AS workout_id, activity, to_char(start_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD HH24:MI') AS start_local,
                round((duration_s/60.0)::numeric, 1) AS duration_min, round((distance_m/1000.0)::numeric, 2) AS distance_km,
                active_kcal, avg_hr, max_hr, elevation_m, avg_power_w,
                CASE WHEN distance_m > 0 AND activity IN ('running','walking','hiking') THEN
                  to_char(make_interval(secs => duration_s / (distance_m/1000.0)), 'MI:SS') END AS pace_per_km,
                CASE WHEN avg_speed_mps > 0 THEN round((avg_speed_mps*3.6)::numeric, 1) END AS avg_speed_kmh,
                indoor, source, cardinality(merged_from) AS merged_parts,
                EXISTS (SELECT 1 FROM workout_streams s WHERE s.user_id = w.user_id AND s.workout_id = w.id) AS has_streams
           FROM workouts w
          WHERE user_id = $5 AND duplicate_of IS NULL AND (start_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2
            AND ($3::text IS NULL OR lower(activity) LIKE $3)
          ORDER BY start_at DESC LIMIT $4`,
        [from, to, activity, limit, uid]
      );
      const [d] = await sql().query(
        `SELECT count(*)::int AS n FROM workouts WHERE user_id = $3 AND duplicate_of IS NOT NULL AND merged_into IS NULL AND (start_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2`,
        [from, to, uid]
      );
      return {
        from, to, count: rows.length, workouts: clean(rows),
        hidden_duplicates: d?.n ? `${d.n} pass dolda som dubbletter (samma pass från en annan app, t.ex. Strava)` : undefined,
      };
    },
  },
  {
    name: "get_sleep",
    title: "Sömn",
    description:
      "Sömn per natt (natten räknas till dagen man vaknar): sovtid, tid i säng, kärn-/djup-/REM-sömn och vaken tid i minuter, samt läggdags/uppvakning i lokal tid.",
    inputSchema: { type: "object", properties: { ...dateProps } },
    async run(args: Args, uid: string) {
      const { from, to } = range(args, 14);
      const rows = await sql().query(
        `SELECT night, to_char(start_at AT TIME ZONE '${TZ}', 'HH24:MI') AS bedtime, to_char(end_at AT TIME ZONE '${TZ}', 'HH24:MI') AS wake,
                in_bed_min, asleep_min, core_min, deep_min, rem_min, awake_min, source
           FROM sleep_nights WHERE user_id = $3 AND night BETWEEN $1 AND $2 ORDER BY night`,
        [from, to, uid]
      );
      return { from, to, nights: clean(rows.map((r) => ({ ...r, night: dayStr(r.night) }))) };
    },
  },
  {
    name: "get_workout_stats",
    title: "Träningsstatistik",
    description:
      "Summerar träningspass per vecka eller månad (och per aktivitet): antal pass, total tid, distans, kalorier, höjdmeter, snittpuls och snittempo. Bra för träningsvolym och progression, t.ex. 'löpvolym per vecka senaste kvartalet'.",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        bucket: { type: "string", enum: ["week", "month"], description: "Standard: week." },
        activity: { type: "string", description: "Filtrera på typ, t.ex. 'running'. Utan filter grupperas per aktivitet." },
      },
    },
    async run(args: Args, uid: string) {
      const { from, to } = range(args, 90);
      const bucket = String(args.bucket) === "month" ? "month" : "week";
      const activity = typeof args.activity === "string" && args.activity ? `%${args.activity.toLowerCase()}%` : null;
      const rows = await sql().query(
        `SELECT date_trunc('${bucket}', (start_at AT TIME ZONE '${TZ}'))::date AS period, activity,
                count(*)::int AS sessions,
                round((sum(duration_s)/3600.0)::numeric, 2) AS hours,
                round((sum(distance_m)/1000.0)::numeric, 1) AS km,
                round(sum(active_kcal)::numeric) AS kcal,
                round(sum(elevation_m)::numeric) AS elevation_m,
                round((sum(avg_hr*duration_s)/NULLIF(sum(CASE WHEN avg_hr IS NOT NULL THEN duration_s END),0))::numeric) AS avg_hr,
                CASE WHEN sum(distance_m) > 0 AND activity IN ('running','walking','hiking') THEN
                  to_char(make_interval(secs => sum(duration_s) / (sum(distance_m)/1000.0)), 'MI:SS') END AS avg_pace_per_km
           FROM workouts
          WHERE user_id = $4 AND duplicate_of IS NULL AND (start_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2
            AND ($3::text IS NULL OR lower(activity) LIKE $3)
          GROUP BY 1, 2 ORDER BY 1, 2`,
        [from, to, activity, uid]
      );
      return { from, to, bucket, rows: clean(rows.map((r) => ({ ...r, period: dayStr(r.period) }))) };
    },
  },
  {
    name: "get_workout_detail",
    title: "Passdetaljer",
    description:
      "Analys av ett pass inifrån (kräver has_streams i list_workouts): GAP (backjusterat tempo) totalt och per km, träningsbelastning (TRIMP), dagsform (vilopuls och HRV samma dag mot 28-dagars snitt, sömn natten före), sammanfattning (distans, total tid och rörelsetid, tempo, puls, höjdmeter, effekt, kadens, steglängd, markkontakttid), km-tider (tid, tempo mm:ss/km från rörelsetid, snitt-/maxpuls, höjd upp/ned, effekt, kadens; sista ofullständiga km som egen rad), varv/intervaller, pauser, tid i pulszoner, pulsdrift (första mot andra halvan) och best efforts i passet. Tider (start_s) är sekunder från passets start.",
    inputSchema: {
      type: "object",
      required: ["workout_id"],
      properties: {
        workout_id: { type: "string", description: "workout_id från list_workouts." },
        zones: {
          type: "array",
          items: { type: "number" },
          description: `Valfria pulszonsgränser i bpm, 6 värden (Z1 start … Z5 slut). Standard ${DEFAULT_ZONES.join(", ")}.`,
        },
      },
    },
    async run(args: Args, uid: string) {
      const id = String(args.workout_id ?? "");
      const w = await loadWorkout(uid, id);
      if (!w) {
        const [row] = await sql().query(`SELECT id FROM workouts WHERE user_id = $1 AND id = $2`, [uid, id]);
        throw new Error(row ? "Rådata saknas för passet ännu. Öppna Healthagent på telefonen så laddas serierna upp." : "Okänt workout_id.");
      }
      const { hr_hist, ...a } = w.analysis as typeof w.analysis & { hr_hist?: Record<string, number> };
      const zb = Array.isArray(args.zones) ? args.zones.map(Number).filter(Number.isFinite) : null;
      if (zb && zb.length >= 2) a.hr_zones = zones(buildGrid(w.streams, w.meta), [...zb].sort((x, y) => x - y));
      return {
        workout_id: id,
        activity: w.meta.activity,
        start_local: localTime(w.meta.start),
        end_local: localTime(w.meta.end),
        indoor: w.meta.indoor ?? undefined,
        ...a,
        training_load: hr_hist && Object.keys(hr_hist).length
          ? await (async () => {
              const p = await hrParams(uid);
              return { trimp: Math.round(trimpFromHist(hr_hist, p.rest, p.max)), hr_max: p.max, hr_rest: p.rest };
            })()
          : null,
        day_context: await dayContext(uid, w.meta.start),
        upload: w.upload,
        units: "m, s, bpm, W, steg/min; tempo mm:ss/km (från rörelsetid); start_s = sekunder från passets start",
      };
    },
  },
  {
    name: "get_workout_streams",
    title: "Passets serier",
    description:
      "Nedsamplad tidsserie för ett pass (en rad per intervall): t_s, distans, puls, tempo/fart, effekt, kadens, höjd, steglängd, markkontakttid, vertikal rörelse och (valfritt) koordinater. Max ~500 rader; intervallet höjs automatiskt för långa pass. Koordinater klipps bort de första och sista 300 m.",
    inputSchema: {
      type: "object",
      required: ["workout_id"],
      properties: {
        workout_id: { type: "string" },
        interval_s: { type: "integer", minimum: 1, maximum: 600, description: "Sekunder per rad, standard 15." },
        fields: {
          type: "array",
          items: { type: "string", enum: [...STREAM_FIELDS] },
          description: "Standard: distance, hr, pace, power, cadence, altitude.",
        },
      },
    },
    async run(args: Args, uid: string) {
      const id = String(args.workout_id ?? "");
      const w = await loadWorkout(uid, id);
      if (!w) throw new Error("Rådata saknas för passet (eller okänt workout_id).");
      const fields = Array.isArray(args.fields) ? args.fields.map(String) : [];
      return {
        workout_id: id,
        activity: w.meta.activity,
        start_local: localTime(w.meta.start),
        ...downsample(w.streams, w.meta, int(args.interval_s, 15, 1, 600), fields),
      };
    },
  },
  {
    name: "get_best_efforts",
    title: "Best efforts",
    description:
      "Snabbaste tider på standarddistanser (400 m, 1 km, 1 mile, 5 km, 10 km, halvmaraton, 30 km, maraton) uppmätta inne i löppass, med glidande fönster. Med 'distance': topplista för den distansen. Utan: bästa tid per distans i perioden.",
    inputSchema: {
      type: "object",
      properties: {
        distance: { type: "string", description: "T.ex. '5k', '1k', '400m', 'mile', '10k', 'halvmara', 'maraton'." },
        ...dateProps,
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Antal i topplistan, standard 10." },
      },
    },
    async run(args: Args, uid: string) {
      await refreshStale(uid, 200, 10000);
      const from = typeof args.from === "string" && DAY_RE.test(args.from) ? args.from : "2000-01-01";
      const to = typeof args.to === "string" && DAY_RE.test(args.to) ? args.to : today();
      const limit = int(args.limit, 10, 1, 50);
      const q = sql();
      const fmt = (r: Record<string, unknown>) => ({
        effort: r.effort,
        time: fmtDuration(Number(r.time_s)),
        time_s: Number(r.time_s),
        pace: fmtPace((Number(r.time_s) / Number(r.distance_m)) * 1000),
        avg_hr: r.avg_hr == null ? undefined : Math.round(Number(r.avg_hr)),
        date_local: localTime(new Date(r.workout_start as string).toISOString()),
        workout_id: r.workout_id,
        starts_after: fmtDuration(Number(r.start_s)),
      });
      if (typeof args.distance === "string" && args.distance) {
        const d = effortKey(args.distance);
        if (!d) throw new Error("Okänd distans. Använd 400m, 1k, mile, 5k, 10k, halvmara, 30k eller maraton.");
        const rows = await q.query(
          `SELECT * FROM workout_best_efforts e WHERE user_id = $1 AND effort = $2
             AND (workout_start AT TIME ZONE '${TZ}')::date BETWEEN $3 AND $4
             AND NOT EXISTS (SELECT 1 FROM workouts d JOIN workout_best_efforts o ON o.user_id = d.user_id AND o.workout_id = d.duplicate_of AND o.effort = e.effort
                              WHERE d.user_id = e.user_id AND d.id = e.workout_id) ORDER BY time_s LIMIT $5`,
          [uid, d.key, from, to, limit]
        );
        return { distance: d.key, from, to, efforts: rows.map(fmt) };
      }
      const rows = await q.query(
        `SELECT DISTINCT ON (effort) * FROM workout_best_efforts e WHERE user_id = $1
            AND (workout_start AT TIME ZONE '${TZ}')::date BETWEEN $2 AND $3
             AND NOT EXISTS (SELECT 1 FROM workouts d JOIN workout_best_efforts o ON o.user_id = d.user_id AND o.workout_id = d.duplicate_of AND o.effort = e.effort
                              WHERE d.user_id = e.user_id AND d.id = e.workout_id) ORDER BY effort, time_s`,
        [uid, from, to]
      );
      const order = ["400m", "1k", "1mile", "5k", "10k", "half_marathon", "30k", "marathon"];
      rows.sort((a, b) => order.indexOf(a.effort as string) - order.indexOf(b.effort as string));
      return { from, to, best: rows.map(fmt) };
    },
  },
  {
    name: "get_training_load",
    title: "Träningsbelastning",
    description:
      "Träningsbelastning över tid som i Stravas Fitness & Freshness: TRIMP per dag (pulsbaserad), Fitness (CTL, 42 d), Fatigue (ATL, 7 d), Form (TSB), ACWR och ramp per vecka. Ger nuläge, veckotabell och (för ≤ 42 dagar) dagsrader. Maxpuls/vilopuls kan anges, annars uppskattas de ur datan.",
    inputSchema: {
      type: "object",
      properties: {
        ...dateProps,
        hr_max: { type: "number", description: "Maxpuls i bpm (standard: högsta pulsen i ett pass senaste året)." },
        hr_rest: { type: "number", description: "Vilopuls i bpm (standard: median senaste 60 dagarna)." },
      },
    },
    async run(args: Args, uid: string) {
      const from = typeof args.from === "string" && DAY_RE.test(args.from) ? args.from : undefined;
      const to = typeof args.to === "string" && DAY_RE.test(args.to) ? args.to : undefined;
      const hm = Number(args.hr_max), hrr = Number(args.hr_rest);
      return trainingLoad(uid, { from, to, hr_max: Number.isFinite(hm) && hm > 100 ? hm : undefined, hr_rest: Number.isFinite(hrr) && hrr > 25 ? hrr : undefined });
    },
  },
  {
    name: "find_similar_workouts",
    title: "Liknande pass",
    description:
      "Hittar pass på samma runda som ett givet pass (samma start/mål, liknande distans och rutt) för att jämföra form över tid: tempo, snittpuls, meter per pulsslag och pulsdrift per tillfälle.",
    inputSchema: {
      type: "object",
      required: ["workout_id"],
      properties: { workout_id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50, description: "Standard 20." } },
    },
    async run(args: Args, uid: string) {
      return similarWorkouts(uid, String(args.workout_id ?? ""), int(args.limit, 20, 1, 50));
    },
  },
  {
    name: "list_segments",
    title: "Segment",
    description: "Listar användarens sparade segment (egna sträckor, t.ex. en backe) med id, namn, längd och antal passager.",
    inputSchema: { type: "object", properties: {} },
    async run(_args: Args, uid: string) {
      const rows = await sql().query(
        `SELECT id AS segment_id, name, activity, round(length_m::numeric) AS length_m, created_at, source_workout_id FROM segments WHERE user_id = $1 ORDER BY created_at`,
        [uid]
      );
      return { segments: clean(rows) };
    },
  },
  {
    name: "create_segment",
    title: "Skapa segment",
    write: "create",
    description:
      "Sparar ett eget segment (en sträcka) från en del av ett pass med GPS-rutt, angivet som start- och slutpunkt i km från passets start (t.ex. 2.3–3.1). Segmentet matchas sedan mot alla pass som passerar det, se get_segment_efforts. Hämta gärna get_workout_streams med fields ['distance','altitude'] först för att hitta rätt intervall.",
    inputSchema: {
      type: "object",
      required: ["name", "workout_id", "start_km", "end_km"],
      properties: {
        name: { type: "string", description: "T.ex. 'Svartöbrinken'." },
        workout_id: { type: "string" },
        start_km: { type: "number", description: "Segmentets start, km från passets start." },
        end_km: { type: "number", description: "Segmentets slut, km från passets start." },
      },
    },
    async run(args: Args, uid: string) {
      return createSegment(uid, {
        name: String(args.name ?? "Segment"),
        workout_id: String(args.workout_id ?? ""),
        start_km: Number(args.start_km),
        end_km: Number(args.end_km),
      });
    },
  },
  {
    name: "delete_segment",
    title: "Ta bort segment",
    write: "delete",
    description: "Tar bort ett sparat segment (passen påverkas inte).",
    inputSchema: { type: "object", required: ["segment_id"], properties: { segment_id: { type: "string" } } },
    async run(args: Args, uid: string) {
      const rows = await sql().query(`DELETE FROM segments WHERE user_id = $1 AND id::text = $2 RETURNING name`, [uid, String(args.segment_id ?? "")]);
      if (!rows.length) throw new Error("Okänt segment_id.");
      return { deleted: rows[0].name };
    },
  },
  {
    name: "get_segment_efforts",
    title: "Segmenttider",
    description:
      "Alla passager av ett sparat segment: datum, tid, tempo, snitt-/maxpuls och placering (rank). Bra för att följa formen på en backe eller en favoritsträcka.",
    inputSchema: {
      type: "object",
      required: ["segment_id"],
      properties: { segment_id: { type: "string" }, ...dateProps, limit: { type: "integer", minimum: 1, maximum: 200, description: "Standard 50 (senaste)." } },
    },
    async run(args: Args, uid: string) {
      const from = typeof args.from === "string" && DAY_RE.test(args.from) ? args.from : undefined;
      const to = typeof args.to === "string" && DAY_RE.test(args.to) ? args.to : undefined;
      return segmentEfforts(uid, String(args.segment_id ?? ""), from, to, int(args.limit, 50, 1, 200));
    },
  },
];

/** Dagsform kring ett pass: vilopuls och HRV samma dag mot 28-dagars snitt, sömn natten före (natten som slutar passdagen). */
async function dayContext(uid: string, startIso: string) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(startIso));
  const q = sql();
  const metrics = await q.query(
    `SELECT metric,
            max(value) FILTER (WHERE day = $2) AS day_value,
            avg(value) FILTER (WHERE day BETWEEN $2::date - 28 AND $2::date - 1) AS baseline_28d
       FROM daily_metrics WHERE user_id = $1 AND metric = ANY($3) AND day BETWEEN $2::date - 28 AND $2
      GROUP BY metric`,
    [uid, day, ["resting_heart_rate_bpm", "hrv_sdnn_ms_avg"]]
  );
  const m = (k: string) => {
    const r = metrics.find((x) => x.metric === k);
    if (!r) return null;
    const v = r.day_value == null ? null : Math.round(Number(r.day_value) * 10) / 10;
    const b = r.baseline_28d == null ? null : Math.round(Number(r.baseline_28d) * 10) / 10;
    return { day: v, baseline_28d: b, diff: v != null && b != null ? Math.round((v - b) * 10) / 10 : null };
  };
  const [sleep] = await q.query(
    `SELECT night, asleep_min, deep_min, rem_min, awake_min, to_char(start_at AT TIME ZONE '${TZ}', 'HH24:MI') AS bedtime,
            to_char(end_at AT TIME ZONE '${TZ}', 'HH24:MI') AS wake FROM sleep_nights WHERE user_id = $1 AND night = $2`,
    [uid, day]
  );
  return {
    day,
    resting_hr_bpm: m("resting_heart_rate_bpm"),
    hrv_sdnn_ms: m("hrv_sdnn_ms_avg"),
    sleep_night_before: sleep
      ? {
          asleep_h: Math.round((Number(sleep.asleep_min) / 60) * 100) / 100,
          deep_min: sleep.deep_min == null ? null : Math.round(Number(sleep.deep_min)),
          rem_min: sleep.rem_min == null ? null : Math.round(Number(sleep.rem_min)),
          awake_min: sleep.awake_min == null ? null : Math.round(Number(sleep.awake_min)),
          bedtime: sleep.bedtime,
          wake: sleep.wake,
        }
      : null,
  };
}

function localTime(iso: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .format(new Date(iso));
}

export async function callTool(name: string, args: Args, userId: string) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Okänt verktyg: ${name}`);
  await ensureSchema();
  return tool.run(args ?? {}, userId);
}
