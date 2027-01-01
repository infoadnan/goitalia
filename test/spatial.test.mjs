import test from 'node:test'
import assert from 'node:assert/strict'
import { handle } from '../backend/worker.js'
import { RT, encode, hdr, SHAPE, STOP_AT } from './helpers.mjs'
import { decodeFeed } from '../src/live/pb.js'
import { modelFromTransitous, matchSpatial, expectedDist, romeHms } from '../src/live/spatial.js'
import { makeLine, pointAt } from '../src/live/geo.js'
import { romeYmd } from '../src/live/engine.js'

// a Transitous-like trip: 6 stops every 4 min, first departure 8 min before "now"
const nowS = Math.floor(Date.now() / 1000), t0 = (nowS - 8 * 60) * 1000, ymd = romeYmd(nowS * 1000)
const d = { pts: SHAPE, stops: STOP_AT.map((p, i) => ({ name: 'S' + i, lat: p.lat, lon: p.lon, scheduledDeparture: new Date(t0 + i * 240000).toISOString(), departure: new Date(t0 + i * 240000).toISOString(), arrival: new Date(t0 + i * 240000).toISOString() })) }
const model = modelFromTransitous(d, '163')
const L = model.line
const at = (s, o = {}) => { const p = pointAt(L, s); return { position: { latitude: p.lat, longitude: p.lon, bearing: p.bearing, speed: 6 }, timestamp: nowS - 10, ...o } }
const exp = expectedDist(model, nowS * 1000)
const trip = (id, startTime, extra = {}) => ({ tripId: id, routeId: 'R', startDate: ymd, ...(startTime ? { startTime } : {}), ...extra })
const dec = (ents) => decodeFeed(encode({ header: hdr(nowS - 3), entity: ents.map((v, i) => ({ id: String(i), vehicle: v })) }))

test('expected position follows the stop times', () => {
  assert.ok(Math.abs(exp - (model.stops[2].dist + (model.stops[3].dist - model.stops[2].dist) * 0.0)) < 5 + (model.stops[3].dist - model.stops[2].dist) * 0.01, 'at stop 2 (8 min after start)')
  assert.equal(expectedDist(model, t0 - 60000), null); assert.equal(expectedDist(model, t0 + 99 * 60000), null)
})
test('spatial match: picks the right bus among decoys (other start time, opposite direction, off route, other trip far away)', () => {
  const first = romeHms(model.stops[0].sched)
  const feed = dec([
    { trip: trip('RIGHT', first), ...at(exp + 20) },
    { trip: trip('NEXT_BUS', romeHms(model.stops[0].sched + 1800e3)), ...at(L.len * 0.1) },                      // same line, starts 30 min later, still near the beginning
    { trip: trip('OPPOSITE', first), ...(() => { const a = at(exp); a.position.bearing = (a.position.bearing + 180) % 360; return a })() },
    { trip: trip('OFFROUTE', first), position: { latitude: STOP_AT[2].lat + 0.01, longitude: STOP_AT[2].lon, bearing: 0, speed: 6 }, timestamp: nowS - 5 },
    { trip: trip('STALE', first), ...at(exp, { timestamp: nowS - 900 }) },
  ])
  const m = matchSpatial({ feed, model, nowS, today: ymd })
  assert.equal(m.vehicle.trip.tripId, 'RIGHT'); assert.equal(m.how, 'start')
})
test('spatial match: without start times it still works when one candidate is clearly best, and refuses to guess between two', () => {
  const one = dec([{ trip: trip('A'), ...at(exp + 30) }, { trip: trip('B'), ...at(L.len * 0.9) }])
  assert.equal(matchSpatial({ feed: one, model, nowS, today: ymd }).vehicle.trip.tripId, 'A')
  assert.equal(matchSpatial({ feed: one, model, nowS, today: ymd }).how, 'position')
  const two = dec([{ trip: trip('A'), ...at(exp + 30) }, { trip: trip('B'), ...at(exp + 60) }])
  assert.equal(matchSpatial({ feed: two, model, nowS, today: ymd }), null, 'ambiguous -> no GPS rather than the wrong bus')
  assert.equal(matchSpatial({ feed: dec([]), model, nowS, today: ymd }), null)
  assert.equal(matchSpatial({ feed: dec([{ trip: trip('Y', null, { startDate: '19990101' }), ...at(exp) }]), model, nowS, today: ymd }), null, 'wrong service day')
})
test('worker: ?bbox= and ?start= return only the vehicles inside / starting then (no full decode needed)', async () => {
  const feed = encode({ header: hdr(nowS), entity: [
    { id: '1', vehicle: { trip: { tripId: 'IN1', startTime: '08:00:00' }, position: { latitude: 41.905, longitude: 12.52 }, timestamp: nowS } },
    { id: '2', vehicle: { trip: { tripId: 'IN2', startTime: '09:00:00' }, position: { latitude: 41.906, longitude: 12.53 }, timestamp: nowS } },
    { id: '3', vehicle: { trip: { tripId: 'OUT', startTime: '08:00:00' }, position: { latitude: 41.99, longitude: 12.6 }, timestamp: nowS } }] })
  globalThis.fetch = async () => new Response(feed)
  const env = { VEHICLES_URL: 'https://up/v.pb', TRIPS_URL: 'https://up/t.pb' }
  const ids = async (q) => RT.FeedMessage.decode(new Uint8Array(await (await handle(new Request('https://w/rt/vehicles?' + q), env)).arrayBuffer())).entity.map((e) => e.vehicle.trip.tripId)
  assert.deepEqual(await ids('bbox=41.9,12.5,41.91,12.54'), ['IN1', 'IN2'])
  assert.deepEqual(await ids('bbox=41.9,12.5,41.91,12.54&start=08:00:00'), ['IN1'])
  assert.deepEqual(await ids('start=08:00:00'), ['IN1', 'OUT'])
  assert.equal((await handle(new Request('https://w/rt/vehicles?bbox=1,2,3'), env)).status, 400)
  assert.equal((await handle(new Request('https://w/rt/vehicles?bbox=40,10,45,15'), env)).status, 400, 'huge boxes are refused')
  assert.equal((await handle(new Request('https://w/rt/vehicles?start=evil'), env)).status, 400)
  assert.equal((await handle(new Request('https://w/rt/trips?bbox=41.9,12.5,41.91,12.54'), env)).status, 400)
})
