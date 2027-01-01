import { useEffect, useRef, useState } from 'react'
import { vehicleFor, tripUpdateFor, diag } from './rt.js'
import { resolveTrip } from './gtfs.js'
import { buildModel, analyse, romeYmd } from './engine.js'
import { modelFromTransitous, matchSpatial } from './spatial.js'
import { freshFeed, validAge } from '../departures.js'
import { modeCat } from '../util.js'
import { rt, stat } from './instance.js'

const matching = { configured: true, phase: 'matching' }
const bboxOf = (line) => {
  const la = line.pts.map((p) => p[0]), lo = line.pts.map((p) => p[1]), pad = 0.003
  const b = [Math.min(...la) - pad, Math.min(...lo) - pad, Math.max(...la) + pad, Math.max(...lo) + pad]
  return b[2] - b[0] < 0.55 && b[3] - b[1] < 0.55 ? b.map((x) => x.toFixed(5)).join(',') : null
}

export function useLiveTrip(ref0, d) {
  const [state, setState] = useState(matching)
  const latest = useRef(d)
  latest.current = d
  const eligible = d && ['bus', 'tram'].includes(modeCat(ref0.mode)) &&
    (d.l.routeId ? d.l.routeId.startsWith('it-Lazio-Rome_') : d.stops.some(s => s.lat > 41.6 && s.lat < 42.2 && s.lon > 12.2 && s.lon < 12.9))
  useEffect(() => {
    if (!eligible) { setState({ configured: false, phase: 'unsupported' }); return }
    let stopped = false, timer, prev, model, method, lastId, failures = 0, pending = false
    const day = /^(\d{8})_/.exec(ref0.tripId)?.[1] || romeYmd(Date.parse(d.l.scheduledStartTime || d.l.startTime))
    setState(matching)
    const tick = async () => {
      if (stopped || pending || document.hidden) return
      clearTimeout(timer)
      pending = true
      try {
        let v, u, vehicle, tu, how = method
        if (model) {
          const id = model.tripId
          ;[v, u] = await Promise.all([rt.get('vehicles', { trip: id }), rt.get('trips', { trip: id })])
          if (v.ok) vehicle = vehicleFor(v.feed, id, day)
          if (freshFeed(u)) tu = tripUpdateFor(u.feed, id, day)
          if (tu?.timestamp && !validAge(tu.timestamp)) tu = null
        }
        if (stopped) return
        const current = model || modelFromTransitous(latest.current, ref0.name)
        if (!model) {
          // A route and a time window are both required for a spatial fallback.
          const route = latest.current.l.routeId?.replace(/^it-Lazio-Rome_/, '')
          const bbox = bboxOf(current.line)
          if (!route || !bbox) { stopped = true; setState({ configured: true, phase: 'nomatch' }); return }
          current.route.id = route
          v = await rt.get('vehicles', { bbox, route })
          if (stopped) return
          const match = freshFeed(v) && matchSpatial({ feed: v.feed, model: current, nowS: Math.floor(Date.now() / 1000), today: day })
          vehicle = match?.vehicle
          how = match?.how
          if (vehicle?.trip?.tripId !== lastId) prev = null
          lastId = vehicle?.trip?.tripId
          diag.trip = lastId || ''
          diag.matched = how || ''
        }
        const now = Math.floor(Date.now() / 1000)
        const res = analyse({ model: current, vehicle, tu, now, feedTs: v?.feedTs, prev })
        prev = res.state
        if (res.gps.status === 'live' && !freshFeed(v)) res.gps.status = 'delayed'
        setState({ configured: true, phase: 'polling', model: current, ...res, how, updated: Date.now(),
          feed: { vOk: v.ok, tOk: !!u?.ok, reason: v.reason, stale: v.stale, feedAge: v.feedTs ? now - v.feedTs : null } })
        failures = v.ok && (!u || u.ok) ? 0 : failures + 1
      } catch {
        if (!stopped) setState({ configured: true, phase: 'polling', feed: { vOk: false } })
        failures++
      } finally {
        pending = false
        if (!stopped) timer = setTimeout(tick, Math.min(60000, 15000 * 2 ** Math.min(failures, 2)))
      }
    }
    const start = async () => {
      try {
        const match = await resolveTrip(stat, { ...ref0, name: d.l.routeShortName || ref0.name }, d.stops)
        if (stopped) return
        if (match.ok) {
          model = buildModel(match.shard, match.tripId)
          model.day = day
          diag.trip = match.tripId
          diag.matched = method = match.how
        }
      } catch { /* The official timetable can be temporarily unavailable. */ }
      if (!stopped) { document.addEventListener('visibilitychange', tick); tick() }
    }
    start()
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', tick) }
  }, [ref0.tripId, eligible])
  return state
}
