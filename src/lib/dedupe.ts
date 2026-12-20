/**
 * Dubbletter av träningspass: samma pass kommer ofta in från flera källor (klockan, Strava, MergeFit …).
 * Ett pass markeras som dubblett (duplicate_of) när pass av samma typ från en "bättre" källa täcker minst
 * halva dess tid. Rangordning: Apple Watch < iPhone < övriga appar; vid lika rang vinner lägst id (olika källor).
 * Dubbletter döljs i listor, statistik och träningsbelastning men finns kvar och kan hämtas med sitt id.
 * Pass som slagits ihop i appen (merge.ts): delarna behåller duplicate_of = det sammanslagna passet, som själv aldrig rörs här.
 */
import { sql } from "./db";

export async function dedupeWorkouts(userId: string) {
  await sql().query(
    `WITH w AS (
       SELECT id, activity, start_at, end_at, source,
              CASE WHEN source ILIKE '%apple watch%' THEN 0 WHEN source ILIKE '%iphone%' THEN 1 ELSE 2 END AS rank
         FROM workouts WHERE user_id = $1 AND merged_from IS NULL
     ),
     dup AS (
       SELECT a.id, (array_agg(b.id ORDER BY b.rank, b.id))[1] AS of
         FROM w a JOIN w b
           ON b.id <> a.id AND b.activity = a.activity
          AND b.start_at < a.end_at AND b.end_at > a.start_at
          AND (b.rank < a.rank OR (b.rank = a.rank AND b.source IS DISTINCT FROM a.source AND b.id < a.id))
        GROUP BY a.id, a.start_at, a.end_at
       HAVING sum(extract(epoch FROM least(a.end_at, b.end_at) - greatest(a.start_at, b.start_at)))
              >= 0.5 * GREATEST(extract(epoch FROM a.end_at - a.start_at), 1)
     )
     UPDATE workouts x SET duplicate_of = COALESCE(x.merged_into, dup.of)
       FROM (SELECT w.id, dup.of FROM w LEFT JOIN dup ON dup.id = w.id) dup
      WHERE x.user_id = $1 AND x.id = dup.id AND x.duplicate_of IS DISTINCT FROM COALESCE(x.merged_into, dup.of)`,
    [userId]
  );
}
