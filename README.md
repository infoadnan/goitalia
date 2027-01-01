# GoItalia

Live public transport for Italy. Rome gets **official Roma Mobilità GPS + trip updates**; everything else keeps working through Transitous.

## How the live part works
```
Roma Mobilità GTFS-RT (.pb)  ->  Cloudflare Worker (backend/worker.js)  ->  GoItalia (GitHub Pages)
  vehicle positions, trip updates     CORS + 8 s cache + filter by trip          decode, match to route, ETA
Roma Mobilità static GTFS (.zip) ->  GitHub Action (scripts/build-gtfs.mjs) ->  /gtfs/*.json shards next to index.html
```
* GitHub Pages cannot run servers and the official files send no CORS headers, so a tiny proxy is required. It needs **no API key** (the feeds are public). It only proxies the two configured feed URLs.
* Labels in the trip screen: **LIVE GPS** (official fix ≤ 60 s old), **GPS DELAYED / SIGNAL LOST** (older, marker dimmed), **NO LIVE GPS**, **REAL-TIME ETA** (official Trip Updates or the Transitous real-time flag), **SCHEDULED**.
* Never faked: no GPS → no bus marker. Fixes with bad coordinates, future timestamps, jumps > ~100 km/h or going backwards are rejected; fixes > 120 m from the route are flagged and not used for the next stop.

## Deploy
**Minimum (real live GPS in ~5 minutes): the Worker + one line in index.html. No GitHub Action needed.**
1. Cloudflare (free) -> Workers & Pages -> Create -> *Hello World* -> Edit code -> paste `worker.bundle.js` -> Deploy. Settings -> Variables: `ALLOWED_ORIGINS` = `https://YOUR-USER.github.io`.
2. In `index.html` set `rtProxy: 'https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev'` (and `contact`). Upload `index.html` to GitHub as before.
3. Without the Worker the app tries the official file directly; if Roma Mobilità does not allow browser access (CORS) it says so and shows a clearly labelled *ESTIMATED POSITION* (More -> Estimated position can switch it off).

**Optional, more precise (exact GTFS trip ids + official Trip Updates ETAs):** upload this whole folder (with `.github/workflows`) to the repo, Settings -> Pages -> Source: *GitHub Actions*. The Action runs the tests, builds the app, downloads the official static GTFS and deploys `gtfs/` next to `index.html` (refreshed nightly).

**Verify:** Actions -> *Check official ... feeds* -> Run workflow (reachability, CORS, feed age, GPS age, real update interval). In the app: More -> **Live data status** -> Run check.

## Tests
`npm test` (26 tests): decoder verified against Google's official `gtfs-realtime-bindings`, server-side filter, worker (CORS, stale fallback, no open proxy), GTFS builder, route matching, next stop, ETA propagation, staleness, end to end.
