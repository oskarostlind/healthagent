/**
 * Analys av ett träningspass från rådata (HealthKit-serier). Rena funktioner utan databas, så att de kan testas lokalt.
 *
 * Alla tider i serierna är sekunder från passets start. Allt räknas om till ett 1 Hz-rutnät:
 *  - distans: från klockans distanssampel, annars GPS-rutten. Avviker samplen från passets totaldistans (t.ex. löpband
 *    via GymKit, där totalen kommer från bandet) kalibreras de mot Träning-appens automatiska km-/mile-delar och totalen
 *  - puls, effekt, kadens, höjd: interpolerade/hållna värden per sekund
 * Ur rutnätet beräknas km-tider, varv, zoner, pulsdrift och best efforts.
 */

export const ANALYSIS_VERSION = 5;

export type Series = { t: number[]; v: number[] };
export type IntervalSeries = { t0: number[]; t1: number[]; v: number[] };
export type Route = { t: number[]; lat: number[]; lon: number[]; alt?: (number | null)[]; spd?: (number | null)[]; hacc?: (number | null)[] };
export type WEvent = { type: string; t0: number; t1: number };
export type WActivity = { type: string; t0: number; t1: number; events?: WEvent[] };

export type Streams = {
  v: 1;
  hr?: Series;
  distance?: IntervalSeries;
  steps?: IntervalSeries;
  speed?: Series;
  power?: Series;
  stride?: Series;
  gct?: Series;
  vo?: Series;
  route?: Route;
  events?: WEvent[];
  activities?: WActivity[];
};

export type WorkoutMeta = { start: string; end: string; activity: string; durationS: number; distanceM?: number | null; indoor?: boolean | null };

export const DEFAULT_ZONES = [124, 139, 154, 168, 183, 198];
export const BEST_EFFORT_DISTANCES: { key: string; m: number }[] = [
  { key: "400m", m: 400 },
  { key: "1k", m: 1000 },
  { key: "1mile", m: 1609.344 },
  { key: "5k", m: 5000 },
  { key: "10k", m: 10000 },
  { key: "half_marathon", m: 21097.5 },
  { key: "30k", m: 30000 },
  { key: "marathon", m: 42195 },
];

const PACED = new Set(["running", "walking", "hiking"]);

// ---------- hjälpare ----------

export function fmtPace(secPerKm: number | null | undefined): string | null {
  if (secPerKm == null || !Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3600) return null;
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}/km`;
}
export function fmtDuration(sec: number | null | undefined): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
const r1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r0 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x));

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Linjär interpolation av (xs, ys) på heltalssekunder 0..n-1. Utanför datan: null (eller närmaste värde inom `hold` s). */
function interp1Hz(xs: number[], ys: (number | null)[], n: number, maxGap: number, hold = 0): (number | null)[] {
  const out: (number | null)[] = new Array(n).fill(null);
  const pts: [number, number][] = [];
  for (let i = 0; i < xs.length; i++) if (ys[i] != null && Number.isFinite(ys[i] as number)) pts.push([xs[i], ys[i] as number]);
  pts.sort((a, b) => a[0] - b[0]);
  if (!pts.length) return out;
  let j = 0;
  for (let s = 0; s < n; s++) {
    while (j < pts.length - 1 && pts[j + 1][0] <= s) j++;
    const [x0, y0] = pts[j];
    if (s < x0) {
      if (x0 - s <= hold) out[s] = y0;
      continue;
    }
    if (j === pts.length - 1) {
      if (s - x0 <= Math.max(hold, 0.5)) out[s] = y0;
      continue;
    }
    const [x1, y1] = pts[j + 1];
    if (x1 - x0 > maxGap) {
      if (s - x0 <= hold) out[s] = y0;
      continue;
    }
    out[s] = x1 === x0 ? y1 : y0 + ((y1 - y0) * (s - x0)) / (x1 - x0);
  }
  return out;
}

function inAny(t: number, ivs: [number, number][]): boolean {
  for (const [a, b] of ivs) if (t >= a && t < b) return true;
  return false;
}

// ---------- pauser ----------

/** Pausintervall från pause/resume-händelser (manuella och automatiska). */
export function pauseIntervals(events: WEvent[] | undefined, duration: number): [number, number][] {
  const out: [number, number][] = [];
  if (!events) return out;
  const ev = [...events].sort((a, b) => a.t0 - b.t0);
  let pausedAt: number | null = null;
  for (const e of ev) {
    if (e.type === "pause" || e.type === "motionPaused") {
      if (pausedAt == null) pausedAt = e.t0;
    } else if (e.type === "resume" || e.type === "motionResumed") {
      if (pausedAt != null) {
        if (e.t0 > pausedAt) out.push([pausedAt, e.t0]);
        pausedAt = null;
      }
    }
  }
  if (pausedAt != null && duration > pausedAt) out.push([pausedAt, duration]);
  return out;
}

// ---------- 1 Hz-rutnät ----------

export type Grid = {
  n: number;
  dist: number[]; // kumulativ distans (m), monoton
  hr: (number | null)[];
  power: (number | null)[];
  cadence: (number | null)[]; // steg/min (båda fötterna)
  alt: (number | null)[];
  lat: (number | null)[];
  lon: (number | null)[];
  stride: (number | null)[];
  gct: (number | null)[];
  vo: (number | null)[];
  moving: boolean[];
  paused: boolean[];
  /** Kostnadsfaktor för lutningen per sekund (1 = plant); GAP-distans = distans × faktor. */
  gapFactor: number[];
  distanceSource: "route" | "samples" | "none";
  /** Sätts när distanssamplen justerats mot passets totaldistans: via automatiska km-/mile-delar eller jämn skalning. */
  distanceCalibration: "auto_splits" | "total" | null;
};

/**
 * Relativ energikostnad för löpning i lutning g (%), jämfört med plant. Kvadratisk modell i linje med Stravas GAP
 * (backe +10 % ≈ 1,48, utför −8 % ≈ 0,88 – brantare utför blir dyrare igen). Begränsas till ±25 %.
 */
export function gradeCost(gradePct: number): number {
  const g = Math.max(-25, Math.min(25, gradePct));
  return 1 + 0.03 * g + 0.0018 * g * g;
}

function gapFactors(dist: number[], alt: (number | null)[], n: number): number[] {
  const out = new Array(n).fill(1);
  // utjämnad höjd (glidande medel 9 s)
  const sm: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = i - 4; k <= i + 4; k++) {
      const v = alt[k];
      if (v != null) { s += v; c++; }
    }
    if (c) sm[i] = s / c;
  }
  for (let i = 1; i < n; i++) {
    // fönster runt i som täcker minst 20 m (max ±30 s)
    let a = i, b = i;
    for (let step = 0; step < 30 && dist[b] - dist[a] < 20; step++) {
      if (a > 0) a--;
      if (b < n - 1) b++;
    }
    const dd = dist[b] - dist[a];
    const ha = sm[a], hb = sm[b];
    if (dd >= 10 && ha != null && hb != null) out[i] = gradeCost(((hb - ha) / dd) * 100);
  }
  return out;
}

/** Kumulativ distans från GPS-rutten. Punkter med dålig noggrannhet och sträckor under pauser hoppas över. */
function routeDistance(route: Route, pauses: [number, number][]): { t: number[]; d: number[] } | null {
  const idx: number[] = [];
  for (let i = 0; i < route.t.length; i++) {
    const acc = route.hacc?.[i];
    if (acc != null && acc > 50) continue;
    if (!Number.isFinite(route.lat[i]) || !Number.isFinite(route.lon[i])) continue;
    idx.push(i);
  }
  if (idx.length < 10) return null;
  idx.sort((a, b) => route.t[a] - route.t[b]);
  const t: number[] = [route.t[idx[0]]];
  const d: number[] = [0];
  for (let k = 1; k < idx.length; k++) {
    const a = idx[k - 1];
    const b = idx[k];
    const dt = route.t[b] - route.t[a];
    let step = haversine(route.lat[a], route.lon[a], route.lat[b], route.lon[b]);
    // hopp efter paus eller GPS-tapp räknas inte; orimliga hastigheter (> 15 m/s) är GPS-fel
    const mid = (route.t[a] + route.t[b]) / 2;
    if (inAny(mid, pauses) || dt <= 0 || step / Math.max(dt, 1) > 15) step = 0;
    t.push(route.t[b]);
    d.push(d[d.length - 1] + step);
  }
  return { t, d };
}

/** Kumulativ distans från klockans distanssampel (varje sampel = sträcka under [t0, t1]). */
function sampleDistance(s: IntervalSeries): { t: number[]; d: number[] } | null {
  if (!s.v.length) return null;
  const order = s.v.map((_, i) => i).sort((a, b) => s.t0[a] - s.t0[b]);
  const t: number[] = [];
  const d: number[] = [];
  let acc = 0;
  for (const i of order) {
    const t0 = s.t0[i];
    const t1 = Math.max(s.t1[i], t0);
    if (!t.length || t0 > t[t.length - 1]) {
      t.push(t0);
      d.push(acc);
    }
    acc += Math.max(0, s.v[i]);
    t.push(t1);
    d.push(acc);
  }
  return { t, d };
}

// ---------- kalibrering mot passets totaldistans ----------

const MILE = 1609.344;

/**
 * Träning-appen lägger automatiskt in en kedja segment per km och en per mile (varje segment börjar där det förra slutar,
 * det sista är den ofullständiga resten). En kedja räknas som automatisk om antalet hela delar stämmer med totaldistansen.
 * Returnerar ankarpunkter (tid → distans) och vilka segment som är automatiska.
 */
export function autoSplits(events: WEvent[] | undefined, totalM: number | null | undefined): { anchors: { t: number; d: number }[]; auto: Set<WEvent> } {
  const auto = new Set<WEvent>();
  const anchors: { t: number; d: number }[] = [];
  if (!events || !totalM || !(totalM > 0)) return { anchors, auto };
  const segs = events.filter((e) => e.type === "segment" && e.t1 > e.t0).sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const chains: WEvent[][] = [];
  for (const e of segs) {
    const c = chains.find((ch) => Math.abs(ch[ch.length - 1].t1 - e.t0) <= 0.6);
    if (c) c.push(e);
    else if (e.t0 <= 1) chains.push([e]);
  }
  const tol = 30;
  for (const ch of chains) {
    const full = ch.length - 1;
    for (const unit of [1000, MILE]) {
      if (full * unit <= totalM + tol && totalM < (full + 1) * unit + tol) {
        for (const e of ch) auto.add(e);
        for (let i = 0; i < full; i++) anchors.push({ t: ch[i].t1, d: (i + 1) * unit });
        break;
      }
    }
  }
  anchors.sort((a, b) => a.t - b.t);
  // Ankarna måste vara strängt växande i både tid och distans, annars litar vi inte på dem.
  for (let i = 1; i < anchors.length; i++) {
    if (anchors[i].t <= anchors[i - 1].t || anchors[i].d <= anchors[i - 1].d) return { anchors: [], auto };
  }
  return { anchors, auto };
}

/**
 * Justerar kumulativ distans (1 Hz) så att den slutar på passets totaldistans när samplen avviker mer än 2 %.
 * Mellan ankarpunkterna behålls samplens form (fartvariationen), bara nivån skalas.
 */
function calibrateDistance(dist: number[], paused: boolean[], events: WEvent[] | undefined, totalM: number | null | undefined, durationS: number, indoor: boolean): { dist: number[]; method: "auto_splits" | "total" } | null {
  const n = dist.length;
  const raw = dist[n - 1];
  if (!totalM || !(totalM > 0) || !(raw > 0)) return null;
  const ratio = totalM / raw;
  if (Math.abs(ratio - 1) <= 0.02 || ratio < 0.33 || ratio > 3) return null;
  const end = Math.min(n - 1, durationS);
  // Luckor i samplen (klockan registrerar ingen rörelse, t.ex. händerna på löpbandets räcke medan bandet rullar):
  // håll farten från sekunderna före luckan, så att sträckan hamnar där den faktiskt gick. Bara inomhus – ute är en lucka ett stopp.
  const inc = new Array<number>(n).fill(0);
  for (let s = 1; s < n; s++) inc[s] = dist[s] - dist[s - 1];
  for (let s = 6; indoor && s < n && s <= end; ) {
    if (inc[s] > 1e-9 || paused[s]) {
      s++;
      continue;
    }
    let e = s;
    while (e + 1 < n && e + 1 <= end && inc[e + 1] <= 1e-9 && !paused[e + 1]) e++;
    if (e - s + 1 >= 3) {
      let before = 0;
      for (let k = s - 5; k < s; k++) before += inc[k];
      for (let k = s; k <= e; k++) inc[k] = before / 5;
    }
    s = e + 1;
  }
  dist = [dist[0]];
  for (let s = 1; s < n; s++) dist.push(dist[s - 1] + inc[s]);
  const rawAt = (t: number) => {
    if (t <= 0) return dist[0];
    if (t >= n - 1) return dist[n - 1];
    const i = Math.floor(t);
    return dist[i] + (dist[i + 1] - dist[i]) * (t - i);
  };
  const inner = autoSplits(events, totalM).anchors.filter((a) => a.t > 1 && a.t < end - 1 && a.d < totalM);
  const pts = [{ t: 0, d: 0 }, ...inner, { t: end, d: totalM }];
  const out = new Array<number>(n).fill(0);
  let k = 0;
  for (let s = 0; s < n; s++) {
    while (k < pts.length - 2 && s > pts[k + 1].t) k++;
    const a = pts[k];
    const b = pts[k + 1];
    if (s >= b.t) {
      out[s] = b.d;
      continue;
    }
    const ra = rawAt(a.t);
    const rb = rawAt(b.t);
    const f = rb > ra ? (dist[s] - ra) / (rb - ra) : (s - a.t) / (b.t - a.t);
    out[s] = a.d + Math.max(0, Math.min(1, f)) * (b.d - a.d);
  }
  for (let s = 1; s < n; s++) if (out[s] < out[s - 1]) out[s] = out[s - 1];
  return { dist: out, method: inner.length ? "auto_splits" : "total" };
}

/** Takt (per sekund) från intervallsampel, t.ex. steg → steg/min. */
function rateGrid(s: IntervalSeries | undefined, n: number, perSeconds: number): (number | null)[] {
  const out: (number | null)[] = new Array(n).fill(null);
  if (!s) return out;
  for (let i = 0; i < s.v.length; i++) {
    const t0 = s.t0[i];
    const t1 = s.t1[i];
    const len = t1 - t0;
    if (len <= 0 || len > 600) continue;
    const rate = (s.v[i] / len) * perSeconds;
    for (let k = Math.max(0, Math.floor(t0)); k < Math.min(n, Math.ceil(t1)); k++) out[k] = rate;
  }
  return out;
}

export function buildGrid(st: Streams, meta: WorkoutMeta): Grid {
  const n = Math.max(1, Math.ceil(meta.durationS) + 1);
  const pauses = pauseIntervals(st.events, meta.durationS);
  const paused = new Array(n).fill(false).map((_, s) => inAny(s, pauses));

  // Distans: klockans distanssampel i första hand (samma källa som Apple Träning och Strava använder – fusion av GPS
  // och accelerometer). GPS-rutten används bara om sampel saknas, t.ex. pass från andra appar.
  let src: Grid["distanceSource"] = "none";
  let track: { t: number[]; d: number[] } | null = null;
  if (st.distance && st.distance.v.length >= 10) {
    track = sampleDistance(st.distance);
    if (track) src = "samples";
  }
  if (!track && st.route && !meta.indoor) {
    track = routeDistance(st.route, pauses);
    if (track) src = "route";
  }
  if (!track && st.distance) {
    track = sampleDistance(st.distance);
    if (track) src = "samples";
  }
  let dist: number[] = new Array(n).fill(0);
  if (track) {
    const di = interp1Hz(track.t, track.d, n, 1e9, 0);
    // före första/efter sista punkten: håll värdet
    let last = 0;
    let firstSeen = false;
    dist = di.map((v) => {
      if (v == null) return last;
      firstSeen = true;
      last = Math.max(last, v);
      return last;
    });
    if (!firstSeen) dist = new Array(n).fill(0);
  }
  // Löpband via GymKit m.m.: passets totaldistans kommer från bandet, medan samplen är klockans egen uppskattning.
  let calibration: Grid["distanceCalibration"] = null;
  if (src === "samples") {
    const c = calibrateDistance(dist, paused, st.events, meta.distanceM, meta.durationS, meta.indoor === true);
    if (c) {
      dist = c.dist;
      calibration = c.method;
    }
  }

  const hr = interp1Hz(st.hr?.t ?? [], st.hr?.v ?? [], n, 60, 5);
  const power = interp1Hz(st.power?.t ?? [], st.power?.v ?? [], n, 30, 5);
  const stride = interp1Hz(st.stride?.t ?? [], st.stride?.v ?? [], n, 60, 5);
  const gct = interp1Hz(st.gct?.t ?? [], st.gct?.v ?? [], n, 60, 5);
  const vo = interp1Hz(st.vo?.t ?? [], st.vo?.v ?? [], n, 60, 5);
  const cadence = rateGrid(st.steps, n, 60);
  const rt = st.route?.t ?? [];
  const alt = interp1Hz(rt, st.route?.alt ?? [], n, 30, 2);
  const lat = interp1Hz(rt, st.route?.lat ?? [], n, 30, 2);
  const lon = interp1Hz(rt, st.route?.lon ?? [], n, 30, 2);

  // Rörelse: fart över 5 s-fönster. Gång räknas som rörelse (Strava-likt tröskelvärde ~0,5 m/s).
  const moving: boolean[] = new Array(n).fill(false);
  for (let s = 1; s < n; s++) {
    const a = Math.max(0, s - 2);
    const b = Math.min(n - 1, s + 2);
    const v = (dist[b] - dist[a]) / Math.max(1, b - a);
    moving[s] = !paused[s] && (src === "none" ? true : v > 0.5);
  }

  const gapFactor = gapFactors(dist, alt, n);
  return { n, dist, hr, power, cadence, alt, lat, lon, stride, gct, vo, moving, paused, gapFactor, distanceSource: src, distanceCalibration: calibration };
}

// ---------- statistik över ett intervall ----------

function mean(xs: (number | null)[], a: number, b: number, mask?: boolean[]): number | null {
  let sum = 0;
  let c = 0;
  for (let i = Math.max(0, a); i < Math.min(xs.length, b); i++) {
    const v = xs[i];
    if (v == null || (mask && !mask[i])) continue;
    sum += v;
    c++;
  }
  return c ? sum / c : null;
}
function max(xs: (number | null)[], a: number, b: number): number | null {
  let m: number | null = null;
  for (let i = Math.max(0, a); i < Math.min(xs.length, b); i++) {
    const v = xs[i];
    if (v != null && (m == null || v > m)) m = v;
  }
  return m;
}

/** Utjämnad höjd (glidande medel 7 s) + hysteres 0,5 m mot GPS-brus. */
function elevation(alt: (number | null)[], a: number, b: number): { up: number; down: number } | null {
  const xs: number[] = [];
  for (let i = Math.max(0, a); i < Math.min(alt.length, b); i++) {
    let s = 0;
    let c = 0;
    for (let k = i - 3; k <= i + 3; k++) {
      const v = alt[k];
      if (v != null) {
        s += v;
        c++;
      }
    }
    if (c) xs.push(s / c);
  }
  if (xs.length < 2) return null;
  let up = 0;
  let down = 0;
  let ref = xs[0];
  for (const v of xs) {
    if (v - ref >= 0.5) {
      up += v - ref;
      ref = v;
    } else if (ref - v >= 0.5) {
      down += ref - v;
      ref = v;
    }
  }
  return { up, down };
}

export type Part = {
  label: string;
  start_s: number;
  distance_m: number;
  time_s: number;
  moving_time_s: number;
  pace: string | null;
  /** Grade adjusted pace: motsvarande tempo på plan mark. */
  gap: string | null;
  avg_speed_kmh: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  elev_up_m: number | null;
  elev_down_m: number | null;
  avg_power_w: number | null;
  cadence_spm: number | null;
};

function part(g: Grid, label: string, t0: number, t1: number, paced: boolean): Part {
  const a = Math.max(0, Math.floor(t0));
  const b = Math.min(g.n - 1, Math.ceil(t1));
  const d = distAt(g, t1) - distAt(g, t0);
  let mv = 0;
  let eq = 0;
  for (let i = a + 1; i <= b; i++) {
    if (!g.moving[i]) continue;
    mv++;
    eq += (g.dist[i] - g.dist[i - 1]) * g.gapFactor[i];
  }
  mv = Math.min(mv, t1 - t0);
  const pace = paced && d > 20 ? (Math.max(mv, 1) / d) * 1000 : null;
  const gap = paced && eq > 20 && g.alt.some((v) => v != null) ? (Math.max(mv, 1) / eq) * 1000 : null;
  const el = elevation(g.alt, a, b + 1);
  return {
    label,
    start_s: r0(t0)!,
    distance_m: r0(d)!,
    time_s: r0(t1 - t0)!,
    moving_time_s: r0(mv)!,
    pace: fmtPace(pace),
    gap: fmtPace(gap),
    avg_speed_kmh: !paced && mv > 0 ? r1((d / mv) * 3.6) : null,
    avg_hr: r0(mean(g.hr, a, b + 1)),
    max_hr: r0(max(g.hr, a, b + 1)),
    elev_up_m: el ? r1(el.up) : null,
    elev_down_m: el ? r1(el.down) : null,
    avg_power_w: r0(mean(g.power, a, b + 1, g.moving)),
    cadence_spm: r0(mean(g.cadence, a, b + 1, g.moving)),
  };
}

function distAt(g: Grid, t: number): number {
  if (t <= 0) return g.dist[0];
  if (t >= g.n - 1) return g.dist[g.n - 1];
  const i = Math.floor(t);
  return g.dist[i] + (g.dist[i + 1] - g.dist[i]) * (t - i);
}
/** Första tidpunkt (s, interpolerad) där distansen når d. */
function timeAt(g: Grid, d: number): number | null {
  if (d <= g.dist[0]) return 0;
  for (let i = 1; i < g.n; i++) {
    if (g.dist[i] >= d) {
      const prev = g.dist[i - 1];
      const frac = g.dist[i] === prev ? 0 : (d - prev) / (g.dist[i] - prev);
      return i - 1 + frac;
    }
  }
  return null;
}

// ---------- delar av analysen ----------

export function splits(g: Grid, paced: boolean, unit = 1000): Part[] {
  const total = g.dist[g.n - 1];
  const out: Part[] = [];
  let t0 = 0;
  let k = 1;
  for (; k * unit <= total; k++) {
    const t1 = timeAt(g, k * unit)!;
    out.push(part(g, `km ${k}`, t0, t1, paced));
    t0 = t1;
  }
  const rest = total - (k - 1) * unit;
  if (rest >= 10) out.push({ ...part(g, `km ${k} (${(rest / 1000).toFixed(2)} km)`, t0, g.n - 1, paced) });
  return out;
}

export function laps(st: Streams, g: Grid, paced: boolean, totalM?: number | null): { source: string; parts: Part[] } | null {
  // 1) Aktiviteter (intervallpass i Träning-appen, multisport)
  if (st.activities && st.activities.length > 1) {
    return {
      source: "workout_activities",
      parts: st.activities.map((a, i) => part(g, `${i + 1}: ${a.type}`, a.t0, Math.min(a.t1, g.n - 1), paced)),
    };
  }
  // 2) Markeringar: "Markera segment" på klockan (dubbeltryck) sparas som marker-händelser. Segmenten i Träning-appen
  //    är sträckorna mellan markeringarna.
  const marks = [...new Set((st.events ?? []).filter((e) => e.type === "marker").map((e) => Math.round(e.t0 * 10) / 10))]
    .filter((t) => t > 1 && t < g.n - 2)
    .sort((a, b) => a - b);
  if (marks.length) {
    const b = [0, ...marks, g.n - 1];
    return { source: "markers", parts: b.slice(1).map((t, i) => part(g, `segment ${i + 1}`, b[i], t, paced)) };
  }
  // 3) Segment-händelser. Träning-appen lägger automatiskt in km- och mile-delar som överlappande segment –
  //    de är inga varv (km-tiderna räknas ändå ut separat) och sorteras bort. Övriga räknas som varv om de inte överlappar.
  const { auto } = autoSplits(st.events, totalM ?? g.dist[g.n - 1]);
  const segs = (st.events ?? []).filter((e) => e.type === "segment" && e.t1 > e.t0 && !auto.has(e)).sort((a, b) => a.t0 - b.t0);
  const overlapping = segs.some((e, i) => i > 0 && e.t0 < segs[i - 1].t1 - 1);
  if (segs.length && !overlapping) {
    return { source: "segment_events", parts: segs.map((e, i) => part(g, `segment ${i + 1}`, e.t0, Math.min(e.t1, g.n - 1), paced)) };
  }
  // 4) Varv-händelser (lap = ett varv mellan två tryck)
  const lapEv = (st.events ?? []).filter((e) => e.type === "lap");
  if (lapEv.length) {
    const ivs = lapEv.every((e) => e.t1 > e.t0)
      ? lapEv.map((e) => [e.t0, e.t1] as [number, number])
      : (() => {
          const b = [0, ...lapEv.map((e) => e.t0).sort((x, y) => x - y), g.n - 1];
          return b.slice(1).map((t, i) => [b[i], t] as [number, number]);
        })();
    return { source: "lap_events", parts: ivs.map(([a, b], i) => part(g, `varv ${i + 1}`, a, Math.min(b, g.n - 1), paced)) };
  }
  return null;
}

export function zones(g: Grid, bounds: number[] = DEFAULT_ZONES) {
  const secs = new Array(bounds.length).fill(0); // [under Z1, Z1..Z5]
  let total = 0;
  for (let i = 0; i < g.n; i++) {
    const v = g.hr[i];
    if (v == null || g.paused[i]) continue;
    total++;
    let z = 0;
    for (let k = 0; k < bounds.length - 1; k++) if (v >= bounds[k]) z = k + 1;
    if (v >= bounds[bounds.length - 1]) z = bounds.length - 1;
    secs[z]++;
  }
  const names = ["under Z1", "Z1", "Z2", "Z3", "Z4", "Z5"];
  return {
    bounds_bpm: bounds,
    zones: secs.map((s, i) => ({
      zone: names[i] ?? `Z${i}`,
      range_bpm: i === 0 ? `< ${bounds[0]}` : `${bounds[i - 1]}–${bounds[i]}`,
      time_s: s,
      time: fmtDuration(s),
      pct: total ? r1((100 * s) / total) : null,
    })).filter((z, i) => i > 0 || z.time_s > 0),
  };
}

/** Pulsdrift: fart per pulsslag (efficiency factor) första vs andra halvan av rörelsetiden. */
export function hrDrift(g: Grid) {
  const idx: number[] = [];
  for (let i = 1; i < g.n; i++) if (g.moving[i] && g.hr[i] != null) idx.push(i);
  if (idx.length < 600) return null; // minst 10 min
  const half = Math.floor(idx.length / 2);
  const halves = [idx.slice(0, half), idx.slice(half)].map((ix) => {
    let d = 0;
    let hr = 0;
    for (const i of ix) {
      d += g.dist[i] - g.dist[i - 1];
      hr += g.hr[i]!;
    }
    const speed = d / ix.length;
    const avgHr = hr / ix.length;
    return { speed, avgHr, ef: (speed * 60) / avgHr, d };
  });
  const [h1, h2] = halves;
  const drift = ((h1.ef - h2.ef) / h1.ef) * 100;
  return {
    first_half: { pace: fmtPace(1000 / h1.speed), avg_hr: r0(h1.avgHr), distance_m: r0(h1.d), m_per_beat: r1((h1.ef * 100) / 100) },
    second_half: { pace: fmtPace(1000 / h2.speed), avg_hr: r0(h2.avgHr), distance_m: r0(h2.d), m_per_beat: r1((h2.ef * 100) / 100) },
    decoupling_pct: r1(drift),
    note: "Positivt värde = pulsen steg i förhållande till farten under andra halvan (aerob drift). Under ~5 % räknas ofta som stabilt.",
  };
}

export type Effort = { key: string; distance_m: number; time_s: number; start_s: number; avg_hr: number | null };

/** Snabbaste sträckan av varje standarddistans (glidande fönster på distans, interpolerad start). */
export function bestEfforts(g: Grid): Effort[] {
  const total = g.dist[g.n - 1];
  const out: Effort[] = [];
  for (const { key, m } of BEST_EFFORT_DISTANCES) {
    if (m > total + 0.5) continue;
    let best = Infinity;
    let bestStart = 0;
    let i = 0;
    for (let j = 1; j < g.n; j++) {
      const target = g.dist[j] - m;
      if (target < 0) continue;
      while (i + 1 < j && g.dist[i + 1] <= target) i++;
      const di = g.dist[i + 1] - g.dist[i];
      const ts = di > 0 ? i + Math.min(1, Math.max(0, (target - g.dist[i]) / di)) : i;
      // slutet interpoleras också: första tidpunkten då sträckan nås inom sekund j
      const dj = g.dist[j] - g.dist[j - 1];
      const over = g.dist[j] - (g.dist[i] + (ts - i) * di) - m;
      const te = dj > 0 ? j - Math.min(1, Math.max(0, over / dj)) : j;
      const dt = te - ts;
      if (dt > 0 && dt < best) {
        best = dt;
        bestStart = ts;
      }
    }
    if (Number.isFinite(best)) {
      out.push({ key, distance_m: m, time_s: Math.round(best * 10) / 10, start_s: r0(bestStart)!, avg_hr: r0(mean(g.hr, Math.floor(bestStart), Math.ceil(bestStart + best) + 1)) });
    }
  }
  return out;
}

// ---------- hela analysen ----------

export function analyze(st: Streams, meta: WorkoutMeta, zoneBounds: number[] = DEFAULT_ZONES) {
  const g = buildGrid(st, meta);
  const paced = PACED.has(meta.activity);
  const total = g.dist[g.n - 1];
  let movingS = 0;
  for (let i = 1; i < g.n; i++) if (g.moving[i]) movingS++;
  const el = elevation(g.alt, 0, g.n);
  const hrVals = st.hr?.v ?? [];
  const efforts = paced ? bestEfforts(g) : [];
  const lp = laps(st, g, paced, meta.distanceM);
  const pausesList = pauseIntervals(st.events, meta.durationS);
  let eq = 0;
  for (let i = 1; i < g.n; i++) if (g.moving[i]) eq += (g.dist[i] - g.dist[i - 1]) * g.gapFactor[i];
  const hasAlt = g.alt.some((v) => v != null);
  // Puls-histogram (sekunder per slag/min) för träningsbelastning med valfri maxpuls/vilopuls i efterhand.
  const hist: Record<string, number> = {};
  for (let i = 0; i < g.n; i++) {
    const v = g.hr[i];
    if (v == null || g.paused[i]) continue;
    const k = String(Math.round(v));
    hist[k] = (hist[k] ?? 0) + 1;
  }

  return {
    analysis_version: ANALYSIS_VERSION,
    hr_hist: hist,
    summary: {
      distance_m: r0(total),
      distance_source: g.distanceSource,
      distance_calibration: g.distanceCalibration,
      apple_distance_m: r0(meta.distanceM ?? null),
      elapsed_time_s: r0(meta.durationS),
      elapsed_time: fmtDuration(meta.durationS),
      moving_time_s: movingS,
      moving_time: fmtDuration(movingS),
      paused_time_s: r0(pausesList.reduce((s, [a, b]) => s + (b - a), 0)),
      pace_moving: paced && total > 0 ? fmtPace((movingS / total) * 1000) : null,
      pace_elapsed: paced && total > 0 ? fmtPace((meta.durationS / total) * 1000) : null,
      gap_moving: paced && hasAlt && eq > 0 ? fmtPace((movingS / eq) * 1000) : null,
      avg_speed_kmh: !paced && movingS > 0 ? r1((total / movingS) * 3.6) : null,
      avg_hr: r0(mean(g.hr, 0, g.n)),
      max_hr: hrVals.length ? r0(Math.max(...hrVals)) : null,
      elev_up_m: el ? r1(el.up) : null,
      elev_down_m: el ? r1(el.down) : null,
      avg_power_w: r0(mean(g.power, 0, g.n, g.moving)),
      cadence_spm: r0(mean(g.cadence, 0, g.n, g.moving)),
      stride_m: mean(g.stride, 0, g.n, g.moving) != null ? Math.round(mean(g.stride, 0, g.n, g.moving)! * 100) / 100 : null,
      ground_contact_ms: r0(mean(g.gct, 0, g.n, g.moving)),
      vertical_oscillation_cm: r1(mean(g.vo, 0, g.n, g.moving)),
      samples: {
        hr: st.hr?.v.length ?? 0,
        route: st.route?.t.length ?? 0,
        distance: st.distance?.v.length ?? 0,
        power: st.power?.v.length ?? 0,
        steps: st.steps?.v.length ?? 0,
      },
    },
    splits_km: paced || total > 0 ? splits(g, paced) : [],
    laps: lp,
    pauses: pausesList.map(([a, b]) => ({ start_s: r0(a), duration_s: r0(b - a) })),
    hr_zones: zones(g, zoneBounds),
    hr_drift: hrDrift(g),
    best_efforts: efforts.map((e) => ({ ...e, time: fmtDuration(e.time_s), pace: fmtPace((e.time_s / e.distance_m) * 1000) })),
  };
}

// ---------- nedsamplad serie för MCP ----------

export const STREAM_FIELDS = ["distance", "hr", "pace", "speed", "power", "cadence", "altitude", "stride", "gct", "vo", "latlng"] as const;

export function downsample(st: Streams, meta: WorkoutMeta, intervalS: number, fields: string[], privacyM = 300, maxRows = 500) {
  const g = buildGrid(st, meta);
  let iv = Math.max(1, Math.round(intervalS));
  while (Math.ceil(g.n / iv) > maxRows) iv = Math.ceil(iv * 1.25);
  const want = new Set(fields.length ? fields : ["distance", "hr", "pace", "power", "cadence", "altitude"]);
  const total = g.dist[g.n - 1];
  const paced = PACED.has(meta.activity);
  const rows: Record<string, unknown>[] = [];
  for (let a = 0; a < g.n - 1; a += iv) {
    const b = Math.min(g.n - 1, a + iv);
    const row: Record<string, unknown> = { t_s: a };
    const d = g.dist[b] - g.dist[a];
    if (want.has("distance")) row.distance_m = r0(g.dist[a]);
    if (want.has("hr")) row.hr = r0(mean(g.hr, a, b));
    if (want.has("pace") && paced) row.pace = d > 1 ? fmtPace(((b - a) / d) * 1000) : null;
    if (want.has("speed") || (want.has("pace") && !paced)) row.speed_kmh = r1((d / (b - a)) * 3.6);
    if (want.has("power")) row.power_w = r0(mean(g.power, a, b));
    if (want.has("cadence")) row.cadence_spm = r0(mean(g.cadence, a, b));
    if (want.has("altitude")) row.altitude_m = r1(mean(g.alt, a, b));
    if (want.has("stride")) row.stride_m = mean(g.stride, a, b) != null ? Math.round(mean(g.stride, a, b)! * 100) / 100 : null;
    if (want.has("gct")) row.gct_ms = r0(mean(g.gct, a, b));
    if (want.has("vo")) row.vo_cm = r1(mean(g.vo, a, b));
    if (want.has("latlng")) {
      const hidden = g.dist[a] < privacyM || g.dist[a] > total - privacyM;
      if (!hidden && g.lat[a] != null && g.lon[a] != null) {
        row.lat = Math.round(g.lat[a]! * 1e5) / 1e5;
        row.lon = Math.round(g.lon[a]! * 1e5) / 1e5;
      }
    }
    if (g.paused[a]) row.paused = true;
    for (const k of Object.keys(row)) if (row[k] == null) delete row[k];
    rows.push(row);
  }
  return {
    interval_s: iv,
    rows: rows.length,
    privacy: want.has("latlng") ? `Koordinater är bortklippta de första och sista ${privacyM} m.` : undefined,
    data: rows,
  };
}

// ---------- geometri ----------

export function geoOf(st: Streams) {
  const r = st.route;
  if (!r || r.t.length < 10) return null;
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (let i = 0; i < r.lat.length; i++) {
    minLat = Math.min(minLat, r.lat[i]); maxLat = Math.max(maxLat, r.lat[i]);
    minLon = Math.min(minLon, r.lon[i]); maxLon = Math.max(maxLon, r.lon[i]);
  }
  const last = r.lat.length - 1;
  return { start_lat: r.lat[0], start_lon: r.lon[0], end_lat: r.lat[last], end_lon: r.lon[last], min_lat: minLat, max_lat: maxLat, min_lon: minLon, max_lon: maxLon };
}


// ---------- sammanslagning ----------

/**
 * Slår ihop serierna från flera pass (t.ex. ett långpass som delats för att löpbandet stängts av) till ett.
 * Tiden är verklig förfluten tid från första passets start; glappet mellan passen blir en paus.
 * Distansen tas från varje dels kalibrerade 1 Hz-rutnät (inte råa sampel), eftersom kalibreringen mot passets totaldistans
 * och Apples automatiska km-delar bara fungerar per del. Delarnas automatiska km-segment tas bort.
 */
export function mergeStreams(parts: { streams: Streams; meta: WorkoutMeta }[]): { streams: Streams; meta: WorkoutMeta } {
  const ps = [...parts].sort((a, b) => Date.parse(a.meta.start) - Date.parse(b.meta.start));
  const T0 = Date.parse(ps[0].meta.start);
  const out: Streams = { v: 1 };
  const series = (k: "hr" | "speed" | "power" | "stride" | "gct" | "vo") => (out[k] ??= { t: [], v: [] });
  const iseries = (k: "distance" | "steps") => (out[k] ??= { t0: [], t1: [], v: [] });
  const events: WEvent[] = [];
  const activities: WActivity[] = [];
  const multiActivity = ps.some((p) => (p.streams.activities?.length ?? 0) > 1);
  const routeKeys = (["alt", "spd", "hacc"] as const).filter((k) => ps.some((p) => p.streams.route?.[k]));
  let prevEnd = 0;
  let total = 0;
  ps.forEach((p, i) => {
    const st = p.streams;
    let off = Math.round((Date.parse(p.meta.start) - T0) / 1000);
    if (i > 0 && off < prevEnd) off = Math.ceil(prevEnd);
    const g = buildGrid(st, p.meta);
    if (g.distanceSource !== "none") {
      const d = iseries("distance");
      for (let s = 1; s < g.n; s++) {
        const inc = g.dist[s] - g.dist[s - 1];
        if (inc > 0) {
          d.t0.push(off + s - 1);
          d.t1.push(off + s);
          d.v.push(Math.round(inc * 1e4) / 1e4);
        }
      }
      total += g.dist[g.n - 1];
    }
    for (const k of ["hr", "speed", "power", "stride", "gct", "vo"] as const) {
      const s = st[k];
      if (!s?.t.length) continue;
      const o = series(k);
      for (let j = 0; j < s.t.length; j++) {
        o.t.push(s.t[j] + off);
        o.v.push(s.v[j]);
      }
    }
    if (st.steps?.v.length) {
      const o = iseries("steps");
      for (let j = 0; j < st.steps.v.length; j++) {
        o.t0.push(st.steps.t0[j] + off);
        o.t1.push(st.steps.t1[j] + off);
        o.v.push(st.steps.v[j]);
      }
    }
    if (st.route?.t.length) {
      const r = (out.route ??= { t: [], lat: [], lon: [] });
      for (const k of routeKeys) r[k] ??= [];
      for (let j = 0; j < st.route.t.length; j++) {
        r.t.push(st.route.t[j] + off);
        r.lat.push(st.route.lat[j]);
        r.lon.push(st.route.lon[j]);
        for (const k of routeKeys) r[k]!.push(st.route[k]?.[j] ?? null);
      }
    }
    const { auto } = autoSplits(st.events, p.meta.distanceM ?? g.dist[g.n - 1]);
    for (const e of st.events ?? []) if (!auto.has(e)) events.push({ type: e.type, t0: e.t0 + off, t1: e.t1 + off });
    if (i > 0 && off > prevEnd) {
      events.push({ type: "pause", t0: prevEnd, t1: prevEnd }, { type: "resume", t0: off, t1: off });
    }
    if (multiActivity) {
      for (const a of st.activities ?? []) {
        activities.push({
          type: a.type,
          t0: a.t0 + off,
          t1: a.t1 + off,
          ...(a.events ? { events: a.events.map((e) => ({ type: e.type, t0: e.t0 + off, t1: e.t1 + off })) } : {}),
        });
      }
    }
    prevEnd = off + p.meta.durationS;
  });
  if (events.length) out.events = events.sort((a, b) => a.t0 - b.t0);
  if (activities.length) out.activities = activities;
  const indoor = ps.every((p) => p.meta.indoor === true) ? true : ps.some((p) => p.meta.indoor === false) ? false : null;
  const meta: WorkoutMeta = {
    start: new Date(T0).toISOString(),
    end: ps[ps.length - 1].meta.end,
    activity: ps[0].meta.activity,
    durationS: prevEnd,
    distanceM: total > 0 ? total : null,
    indoor,
  };
  return { streams: out, meta };
}
