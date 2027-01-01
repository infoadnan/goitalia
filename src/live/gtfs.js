// Loads the static GTFS shards built by scripts/build-gtfs.mjs and matches a Transitous trip to an official GTFS trip.
import { hav } from '../util.js'
import { romeYmd } from './engine.js'
import { diag } from './rt.js'

export function makeStatic({ base, fetchImpl = (...a) => fetch(...a) } = {}) {
  base = base || (typeof location !== 'undefined' ? new URL('gtfs/', location.href).href : 'gtfs/')
  const cache = new Map()
  const getJson = (rel) => {
    if (!cache.has(rel)) cache.set(rel, fetchImpl(base + rel, { signal: AbortSignal.timeout(8000) }).then((r) => { if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`); return r.json() }).catch((e) => { cache.delete(rel); throw e }))
    return cache.get(rel)
  }
  return {
    index: async () => { const i = await getJson('index.json'); diag.staticGenerated = i.generated; return i },
    route: (rid) => getJson('route/' + encodeURIComponent(rid) + '.json'),
  }
}

// "20261126_08:15_it-rome_12345" -> ["20261126_08:15_it-rome_12345", "08:15_it-rome_12345", "it-rome_12345", "12345"]
export function tripIdCandidates(id = '') {
  const parts = String(id).split('_'), out = new Set([id])
  for (let i = 1; i < parts.length; i++) out.add(parts.slice(i).join('_'))
  return [...out]
}
const romeSecs = (iso) => { const p = new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Europe/Rome', hour12: false }).split(':').map(Number); return p[0] * 3600 + p[1] * 60 + p[2] }

// ref = {tripId, name(line short name)}, stops = Transitous trip stops [{lat, lon, departure|scheduledDeparture ...}]
// Strategy: 1) exact GTFS trip id inside the Transitous id  2) same route + start time (±2 min) + first/last stop within a few hundred metres.
export async function resolveTrip(st, ref, stops) {
  const idx = await st.index(), rids = idx.byShort[String(ref.name || '').toUpperCase()] || []
  if (!rids.length) return { ok: false, reason: 'route-not-in-gtfs' }
  const cands = tripIdCandidates(ref.tripId), shards = await Promise.all(rids.map((r) => st.route(r)))
  const first = stops[0], last = stops.at(-1), t0 = romeSecs(first.scheduledDeparture || first.departure || first.arrival || first.scheduledArrival)
  const day = /^(\d{8})_/.exec(ref.tripId)?.[1] || romeYmd(Date.parse(first.scheduledDeparture || first.departure || first.arrival))
  const runs = (sh, tid) => {
    const days = idx.dates?.[sh.services?.[tid]]
    return !days || days.includes(day)
  }
  for (const sh of shards) for (const c of cands) {
    if (Object.hasOwn(sh.trips, c) && runs(sh, c)) return { ok: true, shard: sh, tripId: c, day, how: 'id', index: idx }
  }
  let best = null, tie = false
  for (const sh of shards) for (const [tid, t] of Object.entries(sh.trips)) {
    const delta = Math.abs(t[1] % 86400 - t0)
    if (!(delta <= 120) || !runs(sh, tid)) continue
    const pat = sh.patterns[t[0]], a = sh.stops[pat.stops[0]], b = sh.stops[pat.stops.at(-1)]
    if (!a || !b) continue
    const d1 = hav([first.lat, first.lon], [a[1], a[2]]), d2 = hav([last.lat, last.lon], [b[1], b[2]])
    if (!(d1 < 250 && d2 < 400)) continue
    const score = d1 + d2 + delta
    if (!best || score < best.score) { best = { score, sh, tid }; tie = false }
    else if (score === best.score) tie = true
  }
  return best && !tie ? { ok: true, day, shard: best.sh, tripId: best.tid, how: 'time+stops', index: idx } : { ok: false, reason: 'no-matching-trip' }
}
