# GoItalia

[Open GoItalia](https://infoadnan.github.io/goitalia/) for Italian public transport directions and departure boards in English or Italian.

## Local development

Use Node.js 22 or 24, npm and the `zip` command for test fixtures.

```sh
npm ci
npm test
npm run dev
```

The root `index.html` is the Vite entry point. Keep it in source control. The production build inlines the UI into `dist/index.html`. The Rome timetable lives alongside it in `dist/gtfs/`.

```sh
npm run build
npm run build:gtfs
npm run build:worker
```

An existing schedule can also be compiled with `node scripts/build-gtfs.mjs --zip /path/to/rome_static_gtfs.zip --out dist/gtfs`. The default download checks Roma Mobilità and falls back to the Rome schedule published by Transitous. Archives with a Last-Modified date older than seven days are rejected. Route files include stop sequences and the Rome service calendar.

## Deployment

- GitHub Pages builds on pushes to `main` and nightly from `.github/workflows/pages.yml`. Use GitHub Actions as the Pages source. The workflow publishes `dist`. The timetable step is optional, so check the build log and `gtfs/index.json` even after a successful deployment.
- Cloudflare Workers serves the feed proxy using `backend/wrangler.toml` and `backend/worker.js`. For a separate manual deployment, run `npx wrangler deploy --config backend/wrangler.toml` from the repository root. The root URL redirects to the app. `/health` checks the Worker process. Check `/rt/vehicles?all=1`, `/rt/trips?route=__none__` and `/rt/alerts` to verify access to the three upstream feeds.
- Configure allowed website origins in `ALLOWED_ORIGINS`. If the app moves, update the redirect and the `rtProxy` setting in `index.html`. Private feed keys belong in Worker secrets. Only use a public project URL and publishable client key for optional Supabase sync.
- The app remains usable when a map, a live feed or the timetable download fails. Under More, open Live data status and choose Run check to see data availability and age. HTTP 502 with an upstream 403 means the provider declined the feed request. Check provider access before changing the frontend.

## Data and display

[Transitous](https://transitous.org/sources/) provides journeys, stops and departures. [Roma Servizi per la Mobilità](https://romamobilita.it/sistemi-e-tecnologie/open-data/) provides Rome schedules, trip updates, vehicle positions and service alerts. Map data includes [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Review [Transitous usage conditions](https://transitous.org/api/) before distribution or wider usage.

Around you shows a strike on affected bus, metro, tram and train cards during a reported disruption window. More → Strike alerts lists the notices and links to the [official calendar](https://scioperi.mit.gov.it/scioperi). Coverage depends on nearby Transitous departures and, in Rome, the GTFS-Realtime service feed. Saved boards and stale snapshots are excluded.

A fresh matching position can show LIVE GPS. Delayed or stale signals are labelled. An optional grey marker estimates position using stop times. Occupancy is shown only when reported. Scheduled times, predictions and saved rows have separate labels. A green countdown indicates a running service or a departure due now. Amber and red show delays. A moon identifies a night bus.

`npm run check:feeds -- 1` probes the upstream feeds from the local network. `npm test` exercises the Worker, GTFS builder, decoder, route matching, service dates, ETA propagation, stale responses, occupancy and time colours using local fixtures.
