import { modeCat, lineName, nice, ld } from '../util.js'
import { romeYmd, romeMidnightMs } from '../live/engine.js'

export const STORE = 'goitalia.more.v1'
export const defaults = {
  layout: 'standard', clock: '24', display: 'both', mapStyle: 'auto',
  pace: 'normal', limit: 0, modes: [], saver: false, precise: true,
  history: false, notices: false, service: false,
  routes: [], recent: [], places: [], lines: [], reminders: [], inbox: [],
}
export function readTravel() {
  const saved = ld(STORE, {})
  const out = { ...defaults }
  for (const [k, d] of Object.entries(defaults)) {
    const v = saved[k]
    if (Array.isArray(d)) {
      if (Array.isArray(v)) out[k] = v.filter(item => item && (k === 'modes' ? typeof item === 'string' : typeof item === 'object'))
    } else if (typeof v === typeof d) out[k] = v
  }
  return out
}

export const modes = {
  bus: 'BUS,COACH', metro: 'SUBWAY', tram: 'TRAM',
  train: 'HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_RAIL,SUBURBAN',
  ferry: 'FERRY', other: 'FUNICULAR,AERIAL_LIFT,OTHER',
}
export const speed = { slow: 60, normal: 80, fast: 100 } // metres per minute
export function planParams(prefs) {
  const params = {}
  if (prefs.pace !== 'normal') params.pedestrianSpeed = (speed[prefs.pace] / 60).toFixed(2)
  if (prefs.modes.length) params.transitModes = prefs.modes.map(k => modes[k]).join(',')
  return params
}
export function withinPreferences(it, prefs) {
  let distance = 0
  for (const leg of it.legs || []) {
    if (leg.mode === 'WALK') {
      distance += leg.distance ?? ((leg.duration || 0) * speed[prefs.pace] / 60)
    } else if (prefs.modes.length) {
      const mode = leg.mode === 'LONG_DISTANCE' ? 'train' : modeCat(leg.mode)
      if (!prefs.modes.includes(mode)) return false
    }
  }
  return !prefs.limit || distance <= prefs.limit
}

// A null origin means "my location". Never store the coordinates of a location fix.
export const point = p => p && ({ name: nice(p.name), lat: p.lat, lon: p.lon })
export const pointKey = p => p ? [p.lat, p.lon].join(',') : 'me'
export const routeKey = r => pointKey(r.from) + '>' + pointKey(r.to)
export const remember = (recent, route) => [route, ...recent.filter(r => routeKey(r) !== routeKey(route))].slice(0, 10)
export const stopKey = s => s.exact ? s.stopId : s.parentId || s.stopId
export const stopRef = s => ({ ...point(s), stopId: s.stopId || s.id, parentId: s.parentId, exact: !!s.exact })
export const lineLabel = x => lineName(x.displayName || x.routeShortName || x.tripShortName)
export const direction = x => nice(x.headsign || x.tripTo?.name || '')
export const lineKey = x => JSON.stringify([x.mode, x.agencyId || x.agencyName, x.routeId || lineLabel(x), x.directionId, direction(x)])
export const savedLine = (s, x) => ({
  id: stopKey(s) + '|' + lineKey(x), key: lineKey(x), name: lineLabel(x),
  head: direction(x), mode: x.mode, stop: stopRef(s),
})
export function upcoming(rows, lastBefore = 0, now = Date.now()) {
  const list = (rows || []).filter(x => {
    const time = Date.parse(x.place?.departure)
    return time > now && (!lastBefore || time < lastBefore) && !x.saved && !x.cancelled &&
      !x.tripCancelled && !x.place.cancelled && lineLabel(x)
  }).sort((a, b) => Date.parse(a.place.departure) - Date.parse(b.place.departure))
  return lastBefore ? [...new Map(list.map(x => [lineKey(x), x])).values()]
    .sort((a, b) => Date.parse(a.place.departure) - Date.parse(b.place.departure)) : list
}

// 04:00 local time also exists on both daylight-saving changeover days.
export function serviceEnd(now = Date.now()) {
  const today = romeMidnightMs(romeYmd(now)) + 4 * 3600000
  return now < today ? today : romeMidnightMs(romeYmd(today + 24 * 3600000)) + 4 * 3600000
}
export const tripStops = leg => [leg.from, ...(leg.intermediateStops || []), leg.to]
export const stopTime = s => Date.parse(s.arrival || s.departure || s.scheduledArrival || s.scheduledDeparture)
export const canExit = s => !s.cancelled && s.dropoffType !== 'NOT_ALLOWED' && s.pickupDropoffType !== 'NOT_ALLOWED'
export function exitChoices(stops, lead, now = Date.now(), boarding) {
  let first = 0
  if (boarding) {
    first = stops.findIndex(s => s.stopId === boarding.stopId &&
      Date.parse(s.scheduledDeparture || s.departure) === Date.parse(boarding.scheduledDeparture || boarding.departure))
    if (first < 0 && stops.filter(s => s.stopId === boarding.stopId).length === 1) {
      first = stops.findIndex(s => s.stopId === boarding.stopId)
    }
    if (first < 0) return []
  }
  const active = stops.map((stop, index) => ({ stop, index })).filter(s => s.index >= first && !s.stop.cancelled)
  return active.slice(lead).map((s, i) => ({ ...s, alertAt: stopTime(active[i].stop) }))
    .filter(c => canExit(c.stop) && c.alertAt > now && stopTime(c.stop) >= c.alertAt)
}

export const boardingTime = (place, kind) => (kind === 'arrival' && place.arrival) || place.departure
export function boardingReminder(row, kind, minutes) {
  const when = Date.parse(boardingTime(row.place, kind))
  return {
    id: JSON.stringify([kind, row.tripId, row.place.stopId, row.place.scheduledDeparture || row.place.departure]),
    tripId: row.tripId, kind, minutes, line: lineLabel(row), stop: nice(row.place.name),
    stopId: row.place.stopId, scheduled: row.place.scheduledDeparture || row.place.departure,
    when, due: when - minutes * 60000,
  }
}
export function exitReminder(trip, choice, lead) {
  const { stop, index, alertAt } = choice
  return {
    id: JSON.stringify(['exit', trip.tripId, index]), tripId: trip.tripId, kind: 'exit',
    line: trip.name, stop: nice(stop.name), stopId: stop.stopId, index, lead,
    when: stopTime(stop), due: alertAt,
  }
}

// Re-read the same trip and boarding event, never a similarly named vehicle or stop.
export function updateReminder(r, leg) {
  if (leg.cancelled || leg.tripCancelled) return { ...r, cancelled: true }
  const stops = tripStops(leg)
  if (r.kind === 'exit') {
    const target = stops[r.index]
    if (!target || target.stopId !== r.stopId) return r
    if (!canExit(target)) return { ...r, cancelled: true }
    const prior = stops.slice(0, r.index).filter(s => !s.cancelled).at(-r.lead)
    const due = stopTime(prior || {}), when = stopTime(target)
    return Number.isFinite(due) && when >= due ? { ...r, due, when } : r
  }
  const candidates = stops.filter(s => s.stopId === r.stopId)
  const s = candidates.find(s => Date.parse(s.scheduledDeparture || s.departure) === Date.parse(r.scheduled)) ||
    (candidates.length === 1 ? candidates[0] : null)
  if (!s) return r
  if (s.cancelled || s.pickupType === 'NOT_ALLOWED') return { ...r, cancelled: true }
  const when = Date.parse(boardingTime(s, r.kind))
  return Number.isFinite(when) ? { ...r, when, due: when - r.minutes * 60000 } : r
}
export function splitReminders(list, now = Date.now()) {
  const pending = [], due = []
  for (const r of list) {
    if (now >= r.when + 60000) continue
    if (r.cancelled || r.due <= now) due.push(r)
    else pending.push(r)
  }
  return { pending, due }
}
export function clearTimetables() {
  for (const k of Object.keys(localStorage)) {
    if (k === 'cache.nearby' || k === 'cache.trips' || k === 'cache.more.boards' || /^cache\.(stop|trip)\./.test(k)) localStorage.removeItem(k)
  }
}
