/**
 * Träningsbelastning: TRIMP (Banister) per pass och Fitness/Fatigue/Form (CTL 42 d, ATL 7 d, TSB = CTL − ATL),
 * samma modell som Stravas "Fitness & Freshness" och TrainingPeaks PMC bygger på (pulsbaserad variant).
 *
 * Per pass används pulshistogrammet från rådatan (sekund för sekund) när det finns, annars snittpuls × tid.
 */
import { sql } from "./db";
import { ANALYSIS_VERSION } from "./analysis";
import { refreshStale } from "./streams";

const TZ = "Europe/Stockholm";

export function trimpFromHist(hist: Record<string, number>, rest: number, max: number): number {
  let sum = 0;
  for (const [bpm, secs] of Object.entries(hist)) sum += (secs / 60) * weight(Number(bpm), rest, max);
  return sum;
}
export function trimpFromAvg(avgHr: number, durationS: number, rest: number, max: number): number {
  return (durationS / 60) * weight(avgHr, rest, max);
}
function weight(hr: number, rest: number, max: number): number {
  const r = Math.max(0, Math.min(1, (hr - rest) / Math.max(1, max - rest)));
  return r * 0.64 * Math.exp(1.92 * r);
}

function addDays(d: string, n: number): string {
  const t = new Date(d + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function today(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
const r1 = (x: number) => Math.round(x * 10) / 10;

export async function hrParams(uid: string, overrideMax?: number, overrideRest?: number) {
  const q = sql();
  let max = overrideMax;
  let maxSource = "angiven";
  if (!max) {
    const [r] = await q.query(
      `SELECT max(max_hr) AS m FROM workouts WHERE user_id = $1 AND duplicate_of IS NULL AND start_at > now() - interval '365 days' AND max_hr < 230`,
      [uid]
    );
    max = r?.m ? Math.round(Number(r.m)) : 190;
    maxSource = r?.m ? "högsta pulsen i ett pass senaste året" : "standard";
  }
  let rest = overrideRest;
  let restSource = "angiven";
  if (!rest) {
    const [r] = await q.query(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS m FROM daily_metrics
        WHERE user_id = $1 AND metric = 'resting_heart_rate_bpm' AND day > (now() - interval '60 days')::date`,
      [uid]
    );
    rest = r?.m ? Math.round(Number(r.m)) : 55;
    restSource = r?.m ? "median vilopuls senaste 60 dagarna" : "standard";
  }
  return { max, rest, maxSource, restSource };
}

export async function trainingLoad(uid: string, args: { from?: string; to?: string; hr_max?: number; hr_rest?: number }) {
  await refreshStale(uid, 200, 10000); // äldre pass får pulshistogram (analys v4) i omgångar, max ~10 s per anrop
  const q = sql();
  const to = args.to ?? today();
  const from = args.from ?? addDays(to, -89);
  const warm = addDays(from, -180); // uppvärmning av 42-dagarssnittet
  const p = await hrParams(uid, args.hr_max, args.hr_rest);

  const rows = await q.query(
    `SELECT w.id, w.activity, (w.start_at AT TIME ZONE '${TZ}')::date AS day, w.duration_s, w.avg_hr, w.distance_m,
            s.analysis -> 'hr_hist' AS hist, s.analysis_version
       FROM workouts w LEFT JOIN workout_streams s ON s.user_id = w.user_id AND s.workout_id = w.id
      WHERE w.user_id = $1 AND w.duplicate_of IS NULL AND (w.start_at AT TIME ZONE '${TZ}')::date BETWEEN $2 AND $3
      ORDER BY w.start_at`,
    [uid, warm, to]
  );

  const daily = new Map<string, { load: number; sessions: number; km: number; min: number }>();
  let fromHist = 0, fromAvg = 0, noHr = 0;
  for (const r of rows) {
    const day = r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10);
    let load = 0;
    const hist = r.hist as Record<string, number> | null;
    if (hist && Number(r.analysis_version) === ANALYSIS_VERSION && Object.keys(hist).length) {
      load = trimpFromHist(hist, p.rest, p.max);
      fromHist++;
    } else if (r.avg_hr != null) {
      load = trimpFromAvg(Number(r.avg_hr), Number(r.duration_s), p.rest, p.max);
      fromAvg++;
    } else noHr++;
    const d = daily.get(day) ?? { load: 0, sessions: 0, km: 0, min: 0 };
    d.load += load;
    d.sessions++;
    d.km += Number(r.distance_m ?? 0) / 1000;
    d.min += Number(r.duration_s) / 60;
    daily.set(day, d);
  }

  // EWMA dag för dag
  let ctl = 0, atl = 0;
  const series: { day: string; load: number; ctl: number; atl: number; tsb: number; sessions: number; km: number; min: number }[] = [];
  for (let d = warm; d <= to; d = addDays(d, 1)) {
    const tsb = ctl - atl; // form = gårdagens fitness − gårdagens trötthet
    const x = daily.get(d);
    const load = x?.load ?? 0;
    ctl += (load - ctl) / 42;
    atl += (load - atl) / 7;
    if (d >= from) series.push({ day: d, load: r1(load), ctl: r1(ctl), atl: r1(atl), tsb: r1(tsb), sessions: x?.sessions ?? 0, km: r1(x?.km ?? 0), min: Math.round(x?.min ?? 0) });
  }

  const last = series[series.length - 1];
  const weekAgo = series[series.length - 8];
  const acwr = last && last.ctl > 0 ? Math.round((last.atl / last.ctl) * 100) / 100 : null;

  // per vecka (måndag–söndag)
  const weeks = new Map<string, { week: string; load: number; sessions: number; km: number; min: number; ctl: number; atl: number; tsb: number }>();
  for (const s of series) {
    const dt = new Date(s.day + "T12:00:00Z");
    const monday = addDays(s.day, -((dt.getUTCDay() + 6) % 7));
    const w = weeks.get(monday) ?? { week: monday, load: 0, sessions: 0, km: 0, min: 0, ctl: 0, atl: 0, tsb: 0 };
    w.load = r1(w.load + s.load);
    w.sessions += s.sessions;
    w.km = r1(w.km + s.km);
    w.min += s.min;
    w.ctl = s.ctl; w.atl = s.atl; w.tsb = s.tsb; // värden vid veckans slut
    weeks.set(monday, w);
  }

  return {
    from,
    to,
    model: "TRIMP (Banister, pulsbaserad) → Fitness (CTL, 42 d), Fatigue (ATL, 7 d), Form (TSB = CTL − ATL).",
    hr_params: { hr_max: p.max, hr_max_source: p.maxSource, hr_rest: p.rest, hr_rest_source: p.restSource },
    now: last
      ? {
          day: last.day,
          fitness_ctl: last.ctl,
          fatigue_atl: last.atl,
          form_tsb: last.tsb,
          acwr,
          ramp_ctl_per_week: weekAgo ? r1(last.ctl - weekAgo.ctl) : null,
        }
      : null,
    interpretation:
      "Form (TSB): > +5 utvilad/formtopp, −10…+5 neutral, −30…−10 produktiv träning, < −30 hög risk. ACWR (7 d mot 42 d): 0,8–1,3 lagom, > 1,5 snabb ökning med högre skaderisk. Ramp: ökning av fitness per vecka, ~3–6 är en hållbar uppbyggnad.",
    weeks: [...weeks.values()],
    days: series.length <= 42 ? series : undefined,
    data_quality: { workouts_with_hr_stream: fromHist, workouts_with_avg_hr_only: fromAvg, workouts_without_hr: noHr },
  };
}
