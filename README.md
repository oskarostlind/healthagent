![Healthagent](docs/readme/banner.webp)

# Healthagent

Ask Claude or ChatGPT about your own Apple Health data. An iPhone app syncs it to a server, and an MCP server lets the AI read it once you have connected your account.

[App Store](https://apps.apple.com/se/app/id6828576345)

```mermaid
flowchart LR
  A[Apple Watch] --> B[Apple Health]
  B --> C[iPhone app<br>SwiftUI + HealthKit]
  C --> D[Next.js API]
  D --> E[(PostgreSQL<br>Frankfurt)]
  E --> F[MCP server]
  F <--> G[Claude / ChatGPT]
```

## What you can ask

- "How has my sleep been this week compared to last week?"
- "Show my running volume for the last three months."
- "Have I run this route faster before?"

The MCP server has 17 tools covering daily metrics, sleep, workouts, training load, best efforts and custom segments.

## How it works

- **Sync.** The app listens for changes in HealthKit and syncs in the background, roughly once an hour. [`ios/`](ios)
- **Login.** The MCP server uses OAuth with PKCE, dynamic client registration and Sign in with Apple. [`src/lib/oauth.ts`](src/lib/oauth.ts)
- **Workout analysis.** Splits, grade-adjusted pace, heart rate zones, heart rate drift and best efforts are calculated from the raw series. [`src/lib/analysis.ts`](src/lib/analysis.ts)
- **Training load.** Fitness, fatigue and form come from Banister's TRIMP model. [`src/lib/load.ts`](src/lib/load.ts)
- **Duplicates.** The same run often arrives from both the watch and another app. Overlapping workouts are merged. [`src/lib/dedupe.ts`](src/lib/dedupe.ts)
- **Privacy.** When GPS points are returned, the first and last 300 metres of a route are left out.

## Stack

| | |
|---|---|
| iOS | Swift, SwiftUI, HealthKit, XcodeGen |
| Backend | Next.js 16, TypeScript |
| Data | PostgreSQL on Neon |
| CI | GitHub Actions to TestFlight, signed through the App Store Connect API |

## Run the backend

```bash
npm install
npm run dev
```

| Variable | Used for |
|---|---|
| `DATABASE_URL` | PostgreSQL |
| `APPLE_BUNDLE_ID`, `APPLE_SERVICES_ID` | Sign in with Apple |
| `PUBLIC_BASE_URL` | OAuth and MCP addresses |

Pushing changes to the iOS app builds it and uploads it to TestFlight. The workflow needs the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8`.

Healthagent does not give medical advice.
