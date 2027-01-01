import { modeCat, delayMin, timeTone } from './util.js'
import { gpsQuality, romeMidnightMs, TH } from './live/engine.js'
import { tripIdCandidates } from './live/gtfs.js'
import { vehicleFor, tripUpdateFor } from './live/rt.js'

// MOTIS often omits the origin departure in a stop board. Its dated trip ID
// still contains the scheduled start, including service hours after midnight.
export function tripStart(x) {
  const origin = x.tripFrom, p = x.place
  const actual = origin?.departure || (origin?.stopId && origin.stopId === p?.stopId && p.departure)
  if (actual || origin?.scheduledDeparture) return Date.parse(actual || origin.scheduledDeparture)
  const m = /^(\d{8})_(\d{1,2}):([0-5]\d)_/.exec(x.tripId)
  return m ? romeMidnightMs(m[1]) + (Number(m[2]) * 60 + Number(m[3])) * 60000 : NaN
}

export function depInfo(x, now = Date.now()) {
  const p = x.place || x, dep = p.departure || p.arrival, sched = p.scheduledDeparture || p.scheduledArrival
  const cancelled = !!(p.cancelled || x.cancelled || x.tripCancelled)
  const remaining = Date.parse(dep) - now, m = Math.floor(remaining / 60000)
  const rt = !!x.realTime && !x.saved && (!x.checkedAt || now - x.checkedAt <= TH.FEED_STALE * 1000)
  const gps = !!x.gpsAt && !x.saved && now - x.gpsAt <= TH.FRESH * 1000
  const start = tripStart(x)
  const active = remaining >= 0 && (m === 0 || (start <= now && rt) || (gps && !(start > now)))
  const tone = timeTone({ sched, actual: dep, rt, cancelled, now: active })
  return { dep, sched, rt, cancelled, m, tone, late: rt ? delayMin(sched, dep) : 0, start, gps }
}

export function groupTimes(times, cat, now = Date.now()) {
  const groups = new Map()
  for (const x of times || []) {
    const mode = modeCat(x.mode)
    if (cat !== 'all' && mode !== cat) continue
    const dep = Date.parse(x.place?.departure || x.place?.arrival)
    if (!Number.isFinite(dep) || dep < now) continue
    const key = [mode, x.agencyId || x.agencyName, x.routeId || x.routeShortName || x.displayName || x.tripShortName, x.headsign || x.tripTo?.name].join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(x)
  }
  return [...groups.values()].map((g) => g.sort((a, b) => Date.parse(a.place.departure) - Date.parse(b.place.departure)))
}

export function occupancyLabel(code) {
  return ['Empty', 'Many seats', 'Few seats', 'Standing only', 'Very crowded', 'Full', 'No boarding', null, 'No boarding'][code] || null
}

export function applyRomeFeed(row, vehicles, updates, now = Date.now()) {
  const serviceDay = /^(\d{8})_/.exec(row.tripId)?.[1]
  const ids = tripIdCandidates(row.tripId)
  const pick = (result, find) => {
    if (!result?.ok || result.stale || !freshFeed(result, now)) return null
    for (const id of ids) {
      const match = find(result.feed, id, serviceDay)
      if (match) return match
    }
    return null
  }
  const v = pick(vehicles, vehicleFor), tu = pick(updates, tripUpdateFor)
  const fresh = v && gpsQuality(v, now / 1000, vehicles.feedTs).status === 'live'
  const out = fresh ? { ...row, gpsAt: (v.ts || vehicles.feedTs) * 1000, occupancy: v.occupancy } : row
  if (!tu || (tu.timestamp && !validAge(tu.timestamp, now))) return out
  const stop = String(row.place.stopId || '').split('_').pop()
  const atStop = tu.stu.filter((u) => u.stopId === stop)
  if (tu.trip?.rel === 3 || tu.trip?.rel === 7) return { ...out, cancelled: true }
  if (atStop.length !== 1) return out
  const u = atStop[0]
  if (u.rel === 1) return { ...out, cancelled: true }
  if (u.rel === 2) return out
  const ev = [u.departure, u.arrival].find((e) => e && (e.time || e.delay != null))
  if (!ev) return out
  const sched = row.place.scheduledDeparture || row.place.departure
  const at = ev.time ? ev.time * 1000 : Date.parse(sched) + ev.delay * 1000
  if (!Number.isFinite(at) || Math.abs(at - Date.parse(sched)) > 6 * 3600000) return out
  return { ...out, realTime: true, checkedAt: now, place: { ...row.place, departure: new Date(at).toISOString(), scheduledDeparture: sched } }
}

export const validAge = (ts, now = Date.now()) => ts > 0 && now / 1000 - ts >= -TH.FUTURE && now / 1000 - ts <= TH.FEED_STALE
export const freshFeed = (r, now) => !!r?.ok && !r.stale && validAge(r.feedTs, now)
