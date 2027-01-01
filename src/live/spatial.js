// Matching an official GPS fix to the bus the user tapped WITHOUT needing the static GTFS: by position on the route, heading,
// start time (when the feed has it) and where that bus should be right now according to the stop times.
import { makeLine, snap, stopDistances, angDiff } from './geo.js'
import { gpsQuality, TH } from './engine.js'

const ms = (iso) => +new Date(iso)
// model from the Transitous trip (stops + route geometry); stops[i].a / .d = arrival / departure in ms (real-time when available)
export function modelFromTransitous(d, name) {
  const line = makeLine(d.pts), dist = stopDistances(line, d.stops.map((s) => [s.lat, s.lon]))
  const stops = d.stops.map((s, i) => ({ id: s.stopId || String(i), name: s.name, lat: s.lat, lon: s.lon, dist: dist[i], a: ms(s.arrival || s.departure || s.scheduledArrival || s.scheduledDeparture), d: ms(s.departure || s.arrival || s.scheduledDeparture || s.scheduledArrival), sched: ms(s.scheduledDeparture || s.scheduledArrival || s.departure || s.arrival) }))
  return { spatial: true, route: { short: name }, stops, line, shapeOk: true }
}
// distance along the route where the bus should be at nowMs according to the (real-time) stop times; null before departure / after arrival
export function expectedDist(model, nowMs) {
  const S = model.stops
  for (let i = 1; i < S.length; i++) {
    if (nowMs >= S[i - 1].d && nowMs <= S[i].a) return S[i - 1].dist + ((nowMs - S[i - 1].d) / Math.max(1, S[i].a - S[i - 1].d)) * (S[i].dist - S[i - 1].dist)
    if (nowMs > S[i].a && nowMs <= S[i].d) return S[i].dist
  }
  return null
}
export const romeHms = (ms_) => new Date(ms_).toLocaleTimeString('en-GB', { timeZone: 'Europe/Rome', hour12: false })   // "08:05:00"
export const hmsSecs = (t) => { const [h, m, s] = String(t).split(':').map(Number); return h * 3600 + m * 60 + (s || 0) }

const MAX_LATERAL = 60, MAX_HEADING = 75, MAX_START_DIFF = 150, MAX_EXPECTED_ERR = 3000
// returns { entity, vehicle, how: 'start' | 'position', score } or null (never guesses between two equally good candidates)
export function matchSpatial({ feed, model, nowS, today }) {
  if (!feed) return null
  const nowMs = nowS * 1000, exp = expectedDist(model, nowMs), first = model.stops[0]
  if (exp == null) return null
  const firstSecs = hmsSecs(romeHms(first.sched))
  const cands = []
  for (const e of feed.entities) {
    const v = e.vehicle; if (!v?.pos) continue
    const q = gpsQuality(v, nowS, feed.header?.timestamp); if (!['live', 'delayed'].includes(q.status)) continue
    if (model.route.id && v.trip?.routeId && model.route.id !== v.trip.routeId) continue
    if (v.trip?.startDate && today && v.trip.startDate !== today) continue
    const r = snap(model.line, [v.pos.lat, v.pos.lon], { heading: v.pos.bearing, speed: v.pos.speed })
    if (!r || r.lateral > MAX_LATERAL) continue
    if (v.pos.speed > 1.5 && v.pos.bearing != null) { const a = model.line.pts[Math.min(r.i, model.line.pts.length - 1)], b = model.line.pts[r.i - 1]; if (a && b && angDiff(Math.atan2((a[1] - b[1]) * Math.cos(a[0] * Math.PI / 180), a[0] - b[0]) * 180 / Math.PI + 360, v.pos.bearing + 360) > MAX_HEADING) continue }
    let startPenalty = 0, hasStart = false
    if (v.trip?.startTime) { hasStart = true; const diff = Math.abs(hmsSecs(v.trip.startTime) % 86400 - firstSecs); if (diff > MAX_START_DIFF) continue; startPenalty = diff / 10 }
    const err = exp == null ? 0 : Math.abs(r.s - exp)
    if (exp != null && err > MAX_EXPECTED_ERR) continue
    cands.push({ entity: e, vehicle: v, hasStart, score: r.lateral + err / 20 + startPenalty, s: r.s })
  }
  if (!cands.length) return null
  cands.sort((a, b) => a.score - b.score)
  const [best, second] = cands
  if (second && best.hasStart === second.hasStart && second.score < best.score * 1.25 + 8) return null   // two similar candidates and no start time to tell them apart: do not guess
  return { entity: best.entity, vehicle: best.vehicle, how: best.hasStart ? 'start' : 'position', score: best.score, candidates: cands.length }
}
