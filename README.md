# healthagent

Privat brygga: **Apple Hälsa → egen server → Claude (MCP)**.

```
Apple Watch → Hälsa (iPhone) → Healthagent-appen → POST /api/ingest → Neon (Postgres)
                                                       Claude → /api/mcp/<MCP_TOKEN>
```

## Delar

| Del | Var | Vad |
|---|---|---|
| iOS-app | `ios/` | SwiftUI + HealthKit. Aggregerar per lokal dag och skickar till `/api/ingest`. Synkar vid öppning och i bakgrunden (observer queries + background delivery, ca 1 gång/timme). |
| Backend | `src/` | Next.js på Vercel (`healthagent`-projektet). Upsert till Neon (`healthagent-db`, Frankfurt). |
| MCP | `src/app/api/mcp/[token]` | Streamable HTTP (JSON). Verktyg: `get_sync_status`, `get_overview`, `list_metrics`, `get_daily_metrics`, `get_metric_trend`, `list_workouts`, `get_sleep`, `query_sql` (read-only). |
| CI | `.github/workflows/ios-testflight.yml` | XcodeGen → arkiv → TestFlight. Signering via App Store Connect API (`ci/signing.py`). Loggar på grenen `ci-logs`. |

## Env (Vercel)

- `DATABASE_URL` – från Neon-integrationen
- `INGEST_TOKEN` – appens bearer-token
- `MCP_TOKEN` – hemlig del av MCP-URL:en

## Secrets (GitHub Actions)

`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `HA_INGEST_TOKEN` (= `INGEST_TOKEN`).

## Koppla till Claude

Inställningar → Connectors → Lägg till anpassad connector → URL `https://healthagent-oskar-ostlinds-projects.vercel.app/api/mcp/<MCP_TOKEN>`.

## Data

- `daily_metrics(day, metric, value, unit)` – summor (steg, kcal, distans, minuter) och dagsstatistik (`*_avg/_min/_max`) för puls, HRV, SpO2, VO2max, vikt, löpdynamik m.m.
- `workouts` – ett pass per rad (typ, tid, distans, kcal, snitt-/maxpuls, höjdmeter, effekt, fart).
- `sleep_nights` – en natt per rad (räknas till dagen man vaknar), en källa per natt för att undvika dubbelräkning.
