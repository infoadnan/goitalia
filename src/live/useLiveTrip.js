import { useEffect, useRef, useState } from 'react'
import { vehicleFor, tripUpdateFor, diag } from './rt.js'
import { resolveTrip } from './gtfs.js'
import { buildModel, analyse, romeYmd } from './engine.js'
import { modelFromTransitous, matchSpatial, romeHms } from './spatial.js'
import { rt, stat } from './instance.js'

const bboxOf = (line) => {
  const la = line.pts.map((p) => p[0]), lo = line.pts.map((p) => p[1]), pad = 0.003
  const b = [Math.min(...la) - pad, Math.min(...lo) - pad, Math.max(...la) + pad, Math.max(...lo) + pad]
  return b[2] - b[0] < 0.55 && b[3] - b[1] < 0.55 ? b.map((x) => x.toFixed(5)).join(',') : null
}

// Official live data for one trip. Two ways to find the bus, never a guess:
//  1) static GTFS shards available -> exact trip id (also gives official ETAs from Trip Updates)
//  2) otherwise -> match the GPS fix to the route by position, heading, start time and expected position (matchSpatial)
// Nothing is invented: if there is no vehicle / no fresh GPS the result says so.
export function useLiveTrip(ref0, d) {
  const [S, setS] = useState({ configured: true, phase: 'matching' })
  const model = useRef(null), prev = useRef(null), tid = useRef(null), mode = useRef('static'), lock = useRef(null)

  useEffect(() => {
    if (!d) return
    let off = false; model.current = null; prev.current = null; tid.current = null; lock.current = null
    setS({ configured: true, phase: 'matching' })
    const spatial = () => { model.current = modelFromTransitous(d, ref0.name); mode.current = 'spatial'; diag.matched = 'spatial'; diag.trip = ''; setS({ configured: true, phase: 'polling', model: model.current, mode: 'spatial' }) }
    resolveTrip(stat, ref0, d.stops).then((r) => {
      if (off) return
      if (!r.ok) return spatial()
      model.current = buildModel(r.shard, r.tripId); tid.current = r.tripId; mode.current = 'static'; diag.matched = r.how; diag.trip = r.tripId
      setS({ configured: true, phase: 'polling', how: r.how, model: model.current, mode: 'static' })
    }).catch(() => { if (!off) spatial() })        // no GTFS files deployed: position matching still works
    return () => { off = true }
  }, [ref0.tripId, !!d])

  useEffect(() => {
    if (S.phase !== 'polling') return
    let timer, stopped = false, fails = 0
    const tick = async () => {
      if (stopped) return
      if (document.visibilityState === 'visible') {
        const now = Math.floor(Date.now() / 1000)
        let v, u = { ok: false }, vehicle = null, how = S.how
        if (mode.current === 'static') {
          const id = tid.current;
          [v, u] = await Promise.all([rt.get('vehicles', { trip: id }), rt.get('trips', { trip: id })])
          vehicle = v.ok ? vehicleFor(v.feed, id) : null
        } else {
          if (lock.current) { v = await rt.get('vehicles', { trip: lock.current.tripId }); vehicle = v.ok ? vehicleFor(v.feed, lock.current.tripId) : null; how = lock.current.how; if (v.ok && !vehicle) lock.current = null }
          if (!lock.current) {
            const box = bboxOf(model.current.line), start = romeHms(model.current.stops[0].sched), today = romeYmd(now * 1000), q = (extra) => rt.get('vehicles', { ...(box ? { bbox: box } : { all: '1' }), ...extra })
            v = await q({ start })
            let m = v.ok ? matchSpatial({ feed: v.feed, model: model.current, nowS: now, today }) : null
            if (!m && v.ok) { v = await q({}); m = v.ok ? matchSpatial({ feed: v.feed, model: model.current, nowS: now, today }) : null }   // feeds without start_time
            if (m) { vehicle = m.vehicle; how = m.how; diag.matched = 'spatial-' + m.how; diag.trip = m.vehicle.trip?.tripId || ''; lock.current = m.vehicle.trip?.tripId ? { tripId: m.vehicle.trip.tripId, how: m.how } : null }
          }
        }
        if (stopped) return
        const res = analyse({ model: model.current, vehicle, tu: u.ok ? tripUpdateFor(u.feed, tid.current) : null, now, feedTs: v?.ok ? v.feedTs : 0, prev: prev.current })
        prev.current = res.state
        setS((s) => ({ ...s, ...res, how, feed: { vOk: !!v?.ok, tOk: !!u.ok, reason: v?.ok ? null : v?.reason, stale: v?.ok ? v.stale : 0, feedAge: v?.ok && v.feedTs ? now - v.feedTs : null }, updated: Date.now() }))
        fails = v?.ok || u.ok ? 0 : fails + 1
      }
      timer = setTimeout(tick, Math.min(60000, (rt.mode === 'direct' ? 15000 : 10000) * 2 ** Math.min(fails, 3)))   // 10 s (15 s without proxy), backing off to 60 s on errors
    }
    tick()
    return () => { stopped = true; clearTimeout(timer) }
  }, [S.phase])

  return S
}
