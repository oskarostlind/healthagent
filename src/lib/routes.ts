/**
 * Rutter: egna segment (sträckor) som matchas mot passens GPS-rutter, och liknande pass (samma runda).
 * Geometri på passnivå (start, mål, bounding box) sparas i workout_streams så att kandidater kan filtreras i SQL.
 */
import { sql } from "./db";
import { buildGrid, fmtDuration, fmtPace, geoOf, haversine, type Streams, type WorkoutMeta } from "./analysis";
import { loadWorkout, unpackStreams } from "./streams";

export type Pt = { t: number; lat: number; lon: number; d: number };

/** Ruttpunkter med kumulativ distans från analysens distansspår (klockans distans), så att sträckor mäts som i km-tiderna. */
export function routePoints(st: Streams, meta: WorkoutMeta): Pt[] {
  const r = st.route;
  if (!r || r.t.length < 10) return [];
  const g = buildGrid(st, meta);
  const out: Pt[] = [];
  for (let i = 0; i < r.t.length; i++) {
    const acc = r.hacc?.[i];
    if (acc != null && acc > 50) continue;
    const s = Math.max(0, Math.min(g.n - 1, r.t[i]));
    const k = Math.floor(s);
    const d = k + 1 < g.n ? g.dist[k] + (g.dist[k + 1] - g.dist[k]) * (s - k) : g.dist[k];
    out.push({ t: r.t[i], lat: r.lat[i], lon: r.lon[i], d });
  }
  return out.sort((a, b) => a.t - b.t);
}

export async function saveGeo(userId: string, workoutId: string, st: Streams) {
  const g = geoOf(st);
  await sql().query(
    `UPDATE workout_streams SET geo_done = true, start_lat = $3, start_lon = $4, end_lat = $5, end_lon = $6,
            min_lat = $7, max_lat = $8, min_lon = $9, max_lon = $10 WHERE user_id = $1 AND workout_id = $2`,
    [userId, workoutId, g?.start_lat ?? null, g?.start_lon ?? null, g?.end_lat ?? null, g?.end_lon ?? null, g?.min_lat ?? null, g?.max_lat ?? null, g?.min_lon ?? null, g?.max_lon ?? null]
  );
}

/** Fyller i geometri för pass som laddats upp innan kolumnerna fanns. */
export async function ensureGeo(userId: string, limit = 400) {
  const rows = await sql().query(`SELECT workout_id, data_gz FROM workout_streams WHERE user_id = $1 AND NOT geo_done LIMIT $2`, [userId, limit]);
  for (const r of rows) await saveGeo(userId, r.workout_id as string, unpackStreams(r.data_gz as string));
}

/** Punkter längs en polyline med jämnt avstånd (meter). */
export function resample(pts: { lat: number; lon: number }[], step: number): [number, number][] {
  if (!pts.length) return [];
  const out: [number, number][] = [[pts[0].lat, pts[0].lon]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const seg = haversine(a.lat, a.lon, b.lat, b.lon);
    if (seg <= 0) continue;
    let pos = step - carry;
    while (pos <= seg) {
      const f = pos / seg;
      out.push([a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f]);
      pos += step;
    }
    carry = seg - (pos - step);
  }
  const l = pts[pts.length - 1];
  const lastOut = out[out.length - 1];
  if (haversine(lastOut[0], lastOut[1], l.lat, l.lon) > step / 3) out.push([l.lat, l.lon]);
  return out;
}

function polyLength(p: [number, number][]) {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += haversine(p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]);
  return s;
}

const FOOT = new Set(["running", "walking", "hiking"]);
export const sameSport = (a: string, b: string) => a === b || (FOOT.has(a) && FOOT.has(b) && (a === "running") === (b === "running"));

// ---------- segment ----------

export async function createSegment(userId: string, args: { name: string; workout_id: string; start_km: number; end_km: number }) {
  if (!(args.end_km > args.start_km)) throw new Error("end_km måste vara större än start_km.");
  const w = await loadWorkout(userId, args.workout_id);
  if (!w) throw new Error("Okänt workout_id eller rådata saknas.");
  const pts = routePoints(w.streams, w.meta);
  if (!pts.length) throw new Error("Passet saknar GPS-rutt.");
  const a = args.start_km * 1000, b = args.end_km * 1000;
  const part = pts.filter((p) => p.d >= a && p.d <= b);
  if (part.length < 5) throw new Error("För få GPS-punkter i det intervallet.");
  const poly = resample(part, 10);
  const len = polyLength(poly);
  const lats = poly.map((p) => p[0]), lons = poly.map((p) => p[1]);
  const [row] = await sql().query(
    `INSERT INTO segments (user_id, name, activity, polyline, length_m, min_lat, max_lat, min_lon, max_lon, source_workout_id, source_start_m)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [userId, args.name.slice(0, 120), w.meta.activity, JSON.stringify(poly), len, Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons), args.workout_id, a]
  );
  return { segment_id: row.id, name: args.name, length_m: Math.round(len), points: poly.length, activity: w.meta.activity };
}

type Effort = { t0: number; t1: number; d0: number; d1: number };

/** Hittar alla passager av polylinjen i ett pass (start nära segmentets start, mål nära dess slut, formen följs däremellan). */
export function matchSegment(poly: [number, number][], lengthM: number, pts: Pt[]): Effort[] {
  const R_END = 30, R_SHAPE = 40;
  const [sLat, sLon] = poly[0];
  const [eLat, eLon] = poly[poly.length - 1];
  const checks = Array.from({ length: 11 }, (_, k) => poly[Math.round((k / 10) * (poly.length - 1))]);
  const out: Effort[] = [];
  let i = 0;
  while (i < pts.length) {
    // närmaste punkt till start inom R_END (lokalt minimum)
    if (haversine(pts[i].lat, pts[i].lon, sLat, sLon) > R_END) { i++; continue; }
    let best = i, bestD = haversine(pts[i].lat, pts[i].lon, sLat, sLon);
    let k = i + 1;
    while (k < pts.length && haversine(pts[k].lat, pts[k].lon, sLat, sLon) <= R_END) {
      const dd = haversine(pts[k].lat, pts[k].lon, sLat, sLon);
      if (dd < bestD) { best = k; bestD = dd; }
      k++;
    }
    // mål: inom R_END från slutet, efter 0,8–1,4 × längden
    let end = -1, endD = Infinity;
    for (let j = best + 1; j < pts.length; j++) {
      const along = pts[j].d - pts[best].d;
      if (along > lengthM * 1.4 + 50) break;
      if (along < lengthM * 0.8 - 20) continue;
      const dd = haversine(pts[j].lat, pts[j].lon, eLat, eLon);
      if (dd <= R_END && dd < endD) { end = j; endD = dd; }
    }
    if (end > 0) {
      const slice = pts.slice(best, end + 1);
      const ok = checks.filter(([la, lo]) => slice.some((p) => haversine(p.lat, p.lon, la, lo) <= R_SHAPE)).length;
      if (ok >= 10) {
        out.push({ t0: pts[best].t, t1: pts[end].t, d0: pts[best].d, d1: pts[end].d });
        i = end + 1;
        continue;
      }
    }
    i = k;
  }
  return out;
}

export async function segmentEfforts(userId: string, segmentId: string, from?: string, to?: string, limit = 50) {
  const q = sql();
  const [seg] = await q.query(`SELECT * FROM segments WHERE user_id = $1 AND id::text = $2`, [userId, segmentId]);
  if (!seg) throw new Error("Okänt segment_id.");
  await ensureGeo(userId);
  const pad = 0.0005;
  const rows = await q.query(
    `SELECT workout_id, activity, start_at FROM workout_streams
      WHERE user_id = $1 AND min_lat IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM workouts d WHERE d.user_id = workout_streams.user_id AND d.id = workout_streams.workout_id AND d.duplicate_of IS NOT NULL)
        AND min_lat <= $2 AND max_lat >= $3 AND min_lon <= $4 AND max_lon >= $5
        AND ($6::date IS NULL OR (start_at AT TIME ZONE 'Europe/Stockholm')::date >= $6)
        AND ($7::date IS NULL OR (start_at AT TIME ZONE 'Europe/Stockholm')::date <= $7)
      ORDER BY start_at`,
    [userId, Number(seg.max_lat) + pad, Number(seg.min_lat) - pad, Number(seg.max_lon) + pad, Number(seg.min_lon) - pad, from ?? null, to ?? null]
  );
  const poly = seg.polyline as [number, number][];
  const len = Number(seg.length_m);
  const efforts: Record<string, unknown>[] = [];
  for (const r of rows) {
    if (!sameSport(seg.activity as string, r.activity as string)) continue;
    const w = await loadWorkout(userId, r.workout_id as string);
    if (!w) continue;
    const pts = routePoints(w.streams, w.meta);
    const g = buildGrid(w.streams, w.meta);
    for (const e of matchSegment(poly, len, pts)) {
      const time = e.t1 - e.t0;
      let hs = 0, hc = 0, hm = 0;
      for (let s = Math.floor(e.t0); s <= Math.ceil(e.t1) && s < g.n; s++) {
        const v = g.hr[s];
        if (v != null) { hs += v; hc++; hm = Math.max(hm, v); }
      }
      efforts.push({
        workout_id: r.workout_id,
        date_local: localTime(w.meta.start),
        time_s: Math.round(time),
        time: fmtDuration(time),
        pace: fmtPace((time / len) * 1000),
        avg_hr: hc ? Math.round(hs / hc) : null,
        max_hr: hc ? Math.round(hm) : null,
        starts_at_km: Math.round(e.d0 / 10) / 100,
      });
    }
  }
  const ranked = [...efforts].sort((a, b) => (a.time_s as number) - (b.time_s as number));
  ranked.forEach((e, i) => (e.rank = i + 1));
  return {
    segment: { segment_id: seg.id, name: seg.name, length_m: Math.round(len), activity: seg.activity },
    count: efforts.length,
    best: ranked[0] ?? null,
    efforts: efforts.slice(-limit),
    note: "efforts i datumordning; rank = placering på tid (1 = snabbast).",
  };
}

// ---------- liknande pass ----------

export async function similarWorkouts(userId: string, workoutId: string, limit = 20) {
  const q = sql();
  await ensureGeo(userId);
  const ref = await loadWorkout(userId, workoutId);
  if (!ref) throw new Error("Okänt workout_id eller rådata saknas.");
  const refPts = routePoints(ref.streams, ref.meta);
  if (!refPts.length) throw new Error("Passet saknar GPS-rutt, så det går inte att hitta samma runda.");
  const refGeo = geoOf(ref.streams)!;
  const refDist = ref.analysis.summary.distance_m ?? 0;
  const samples = resample(refPts, Math.max(25, refDist / 30));
  const deg = 0.003; // ~300 m
  const rows = await q.query(
    `SELECT workout_id, activity FROM workout_streams
      WHERE user_id = $1 AND workout_id <> $2 AND start_lat IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM workouts d WHERE d.user_id = workout_streams.user_id AND d.id = workout_streams.workout_id AND d.duplicate_of IS NOT NULL)
        AND abs(start_lat - $3) < $7 AND abs(start_lon - $4) < $7 * 2.3
        AND abs(end_lat - $5) < $7 AND abs(end_lon - $6) < $7 * 2.3
      ORDER BY start_at DESC LIMIT 300`,
    [userId, workoutId, refGeo.start_lat, refGeo.start_lon, refGeo.end_lat, refGeo.end_lon, deg]
  );
  const out: Record<string, unknown>[] = [];
  const row = (w: NonNullable<Awaited<ReturnType<typeof loadWorkout>>>, id: string, score: number | null) => {
    const s = w.analysis.summary;
    const mv = s.moving_time_s || 0;
    const speed = mv > 0 && s.distance_m ? s.distance_m / mv : null;
    return {
      workout_id: id,
      date_local: localTime(w.meta.start),
      distance_m: s.distance_m,
      moving_time: s.moving_time,
      pace: s.pace_moving,
      avg_hr: s.avg_hr,
      m_per_beat: speed && s.avg_hr ? Math.round(((speed * 60) / s.avg_hr) * 100) / 100 : null,
      decoupling_pct: w.analysis.hr_drift?.decoupling_pct ?? null,
      elev_up_m: s.elev_up_m,
      route_match: score,
    };
  };
  for (const r of rows) {
    if (!sameSport(ref.meta.activity, r.activity as string)) continue;
    const w = await loadWorkout(userId, r.workout_id as string);
    if (!w) continue;
    const d = w.analysis.summary.distance_m ?? 0;
    if (!refDist || Math.abs(d - refDist) / refDist > 0.12) continue;
    const pts = routePoints(w.streams, w.meta);
    const thin = pts.filter((_, i) => i % 3 === 0);
    const hits = samples.filter(([la, lo]) => thin.some((p) => haversine(p.lat, p.lon, la, lo) <= 50)).length;
    const score = hits / samples.length;
    if (score >= 0.85) out.push(row(w, r.workout_id as string, Math.round(score * 100) / 100));
    if (out.length >= limit) break;
  }
  return {
    reference: row(ref, workoutId, null),
    similar_count: out.length,
    similar: out,
    note: "Samma runda = start och mål inom ~300 m, distans inom 12 % och minst 85 % av rutten inom 50 m. m_per_beat = meter per pulsslag (högre = bättre form vid samma ansträngning).",
  };
}

function localTime(iso: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
