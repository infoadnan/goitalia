// Client side of the live data: talks to the GoItalia proxy (backend/worker.js), decodes GTFS-RT, keeps diagnostics. Never invents data.
import { decodeFeed } from './pb.js'

const OFFICIAL_VEHICLES = 'https://romamobilita.it/wp-content/uploads/shared/rome_rtgtfs_vehicle_positions_feed.pb'

export const diag = { proxy: false, mode: '', blocked: false, calls: 0, ok: 0, lastOk: 0, lastError: '', vehiclesFeedTs: 0, tripsFeedTs: 0, stale: 0, matched: '', staticGenerated: '', trip: '' }

export function makeRt({ base = (typeof window !== 'undefined' && window.APP_CONFIG?.rtProxy) || '', fetchImpl = (...a) => fetch(...a), timeoutMs = 8000 } = {}) {
  base = String(base).replace(/\/$/, '')
  diag.proxy = !!base; diag.mode = base ? 'proxy' : 'direct'
  const inBox = (v, b) => v.pos && v.pos.lat >= b[0] && v.pos.lat <= b[2] && v.pos.lon >= b[1] && v.pos.lon <= b[3]
  // no proxy: try the official file straight from the browser. Works only if Roma Mobilità allows CORS; otherwise reported as blocked.
  async function direct(params) {
    if (!params.bbox && !params.trip && !params.start && params.all !== '1') return { ok: false, reason: 'no-proxy' }
    diag.calls++
    try {
      const res = await fetchImpl(OFFICIAL_VEHICLES, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const feed = decodeFeed(new Uint8Array(await res.arrayBuffer())), box = params.bbox ? params.bbox.split(',').map(Number) : null
      feed.entities = feed.entities.filter((e) => e.vehicle && (!params.trip || e.vehicle.trip?.tripId === params.trip) && (!params.start || e.vehicle.trip?.startTime === params.start) && (!box || inBox(e.vehicle, box)))
      diag.ok++; diag.lastOk = Date.now(); diag.lastError = ''; diag.blocked = false
      if (feed.header.timestamp) diag.vehiclesFeedTs = feed.header.timestamp
      return { ok: true, feed, feedTs: feed.header.timestamp || 0, stale: 0, fetchedAt: 0 }
    } catch (e) {
      const blocked = e instanceof TypeError; diag.blocked = blocked
      diag.lastError = blocked ? 'blocked by the browser (CORS): a live service is needed' : String(e?.message || e)
      return { ok: false, reason: blocked ? 'blocked' : 'unreachable', error: String(e?.message || e) }
    }
  }
  return {
    configured: true, mode: base ? 'proxy' : 'direct',
    // Alerts are a separate, unfiltered service bulletin.
    async get(kind, params = {}) {
      if (!base) return kind === 'vehicles' ? direct(params) : { ok: false, reason: 'no-proxy' }
      // Keep alert failures and successes separate from GPS/trip health.
      const track = kind !== 'alerts'
      if (track) diag.calls++
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, to = ctl && setTimeout(() => ctl.abort(), timeoutMs)
      try {
        const query = new URLSearchParams(params).toString()
        const res = await fetchImpl(`${base}/rt/${kind}${query ? '?' + query : ''}`, ctl ? { signal: ctl.signal } : undefined)
        if (!res.ok) {
          const info = await res.json().catch(() => null)
          throw new Error(info?.detail?.startsWith('upstream') ? info.detail : 'HTTP ' + res.status)
        }
        const feed = decodeFeed(new Uint8Array(await res.arrayBuffer()))
        const stale = +res.headers.get('x-stale') || 0
        if (track) {
          diag.ok++; diag.lastOk = Date.now(); diag.stale = stale; diag.lastError = ''
          if (feed.header.timestamp) diag[kind + 'FeedTs'] = feed.header.timestamp
        }
        return { ok: true, feed, feedTs: feed.header.timestamp || 0, stale, fetchedAt: +res.headers.get('x-fetched-at') || 0 }
      } catch (e) {
        const reason = e?.name === 'AbortError' ? 'timeout' : e?.message?.startsWith('upstream') ? e.message : 'unreachable'
        if (track) diag.lastError = `${reason}: ${e?.message || e}`
        return { ok: false, reason, error: String(e?.message || e) }
      } finally { if (to) clearTimeout(to) }
    },
  }
}
// pick this trip's entities out of a (pre-filtered, but re-verified) feed
const match = (entity, id, day) => entity?.trip?.tripId === id && (!day || !entity.trip.startDate || entity.trip.startDate === day)
export const vehicleFor = (feed, tripId, day) => feed?.entities.find((e) => match(e.vehicle, tripId, day))?.vehicle || null
export const tripUpdateFor = (feed, tripId, day) => feed?.entities.find((e) => match(e.tripUpdate, tripId, day))?.tripUpdate || null
