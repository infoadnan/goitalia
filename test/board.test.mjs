import test from 'node:test'
import assert from 'node:assert/strict'
import { applyRomeFeed, depInfo, groupTimes, occupancyLabel, tripStart } from '../src/departures.js'
import { analyse, buildEtas } from '../src/live/engine.js'
import { makeLine } from '../src/live/geo.js'
import { resolveTrip } from '../src/live/gtfs.js'
import { matchSpatial } from '../src/live/spatial.js'
import { handle } from '../backend/worker.js'
import { decodeFeed } from '../src/live/pb.js'
import { encode, hdr } from './helpers.mjs'

const now = Date.parse('2027-01-02T04:10:00Z')
const iso = min => new Date(now + min * 60000).toISOString()
const row = { mode: 'BUS', tripId: '20270102_05:05_it-Lazio-Rome_0#9285-4', routeShortName: '51', headsign: 'San Giovanni',
  place: { stopId: 'it-Lazio-Rome_70479', departure: iso(3), scheduledDeparture: iso(3) } }
const trip = { tripId: '0#9285-4', startDate: '20270102', routeId: '51' }
const vehicle = { trip, ts: now / 1000 - 20, pos: { lat: 41.89, lon: 12.49 }, occupancy: 0 }
const feed = (...entities) => ({ ok: true, feedTs: now / 1000 - 5, feed: { entities } })

test('Rome dated trip ID provides the missing origin time including after midnight', () => {
  assert.equal(tripStart(row), Date.parse(iso(-5)))
  assert.equal(tripStart({ tripId: '20270101_25:07_it-Lazio-Rome_N1' }), Date.parse('2027-01-02T00:07:00Z'))
  assert.equal(tripStart({ ...row, tripFrom: { departure: iso(1) } }), Date.parse(iso(1)))
})

for (const mode of ['BUS', 'TRAM', 'SUBWAY', 'RAIL']) test(mode + ' shows green only for Now or a confirmed running service, with delay taking priority', () => {
  const x = { ...row, mode, realTime: true }
  const tone = overrides => depInfo({ ...x, ...overrides }, now).tone
  assert.equal(tone({}), 'now')
  assert.equal(tone({ realTime: false }), '')
  assert.equal(tone({ tripFrom: { departure: iso(1) } }), '')
  assert.equal(tone({ tripId: 'opaque' }), '')
  assert.equal(tone({ saved: true }), '')
  assert.equal(tone({ checkedAt: now - 181000 }), '')
  assert.equal(tone({ realTime: false, place: { departure: iso(0.5) } }), 'now')
  assert.equal(tone({ place: { departure: iso(-0.2) } }), '')
  assert.equal(tone({ place: { ...row.place, departure: iso(5) } }), 'warn')
  assert.equal(tone({ place: { ...row.place, departure: iso(8) } }), 'late')
  assert.equal(tone({ tripCancelled: true }), 'late')
})

test('board drops expired rows, sorts actual departures and separates same-number modes', () => {
  const rows = [10, -1, 2].map(n => ({ ...row, place: { departure: iso(n) } }))
  const g = groupTimes([...rows, { ...row, mode: 'TRAM' }], 'all', now)
  assert.equal(g.length, 2)
  assert.deepEqual(g[0].map(x => x.place.departure), [iso(2), iso(10)])
})

test('only current and matching official observations provide occupancy and departure updates', () => {
  const tu = { trip, timestamp: now / 1000, stu: [{ stopId: '70479', departure: { delay: 120 } }] }
  const v = feed({ vehicle }), u = feed({ tripUpdate: tu })
  const live = applyRomeFeed(row, v, u, now)
  assert.equal(live.place.departure, iso(5))
  assert.equal(occupancyLabel(live.occupancy), 'Empty')
  assert.equal(occupancyLabel(7), null)
  assert.equal(occupancyLabel(undefined), null)
  assert.equal(depInfo(live, now).tone, 'warn')
  assert.equal(applyRomeFeed(row, { ...v, stale: 12 }, { ...u, feedTs: now / 1000 - 200 }, now), row)
  assert.equal(applyRomeFeed(row, feed({ vehicle: { ...vehicle, trip: { ...trip, startDate: '20270101' } } }), null, now), row)
  assert.equal(applyRomeFeed(row, null, feed({ tripUpdate: { ...tu, stu: [{ stopId: '70479', rel: 1 }] } }), now).cancelled, true)
})

test('service calendars reject trip IDs reused on a different day', async () => {
  const st = { index: async () => ({ byShort: { 51: ['51'] }, dates: { A: ['20270101'] } }),
    route: async () => ({ services: { [trip.tripId]: 'A' }, trips: { [trip.tripId]: [0, 18300] } }) }
  const result = await resolveTrip(st, { ...row, name: '51' }, [{ departure: iso(-5) }, { arrival: iso(10) }])
  assert.equal(result.ok, false)
})

const model = { stops: [0, 1, 2, 3].map(i => ({ id: 'S' + (i % 2), sec: 18000 + i * 120, seq: (i + 1) * 5, dist: i * 100 })), line: makeLine([[41.89, 12.49], [41.89, 12.50]]) }
test('stop_sequence resolves repeated stops and NO_DATA stops delay propagation', () => {
  const e = buildEtas(model, { trip, delay: 30, stu: [{ seq: 10, rel: 2 }, { seq: 15, stopId: 'S0', arrival: { delay: 45 } }] }, now)
  assert.deepEqual(e.etas.map(x => x.src), ['realtime-propagated', 'scheduled', 'realtime', 'realtime-propagated'])
})
test('stale or off-route locations cannot claim the next stop', () => {
  for (const v of [{ ...vehicle, ts: now / 1000 - 310 }, { ...vehicle, pos: { lat: 41.92, lon: 12.55 } }]) {
    const r = analyse({ model, vehicle: { ...v, stopId: 'S0' }, now: now / 1000 })
    assert.equal(r.nextIdx, null)
  }
})
test('no spatial match outside the trip time window', () => {
  assert.equal(matchSpatial({ feed: feed({ vehicle }).feed, nowS: now / 1000, model: { ...model, stops: [{ sched: now+1000, d: now+1000 }, { a: now+2000 }] } }), null)
})
test('Worker accepts encoded Rome hash IDs, redirects the bare URL and rejects HTML as data', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const probe = path => new Request('https://worker.local' + path)
  const env = { VEHICLES_URL: 'https://test.local/rome' }
  globalThis.fetch = async () => new Response(encode({ header: hdr(now / 1000), entity: [{ id: 'bus', vehicle: { trip } }] }))
  const path = '/rt/vehicles?trip=0%239285-4'
  const r = await handle(probe(path), env)
  assert.equal(r.status, 200)
  assert.equal(decodeFeed(new Uint8Array(await r.arrayBuffer())).entities[0].vehicle.trip.tripId, trip.tripId)
  assert.equal((await handle(probe('/'), env)).headers.get('location'), 'https://infoadnan.github.io/goitalia/')
  globalThis.fetch = async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
  assert.equal((await handle(probe(path), { VEHICLES_URL: 'https://test.local/html' })).status, 502)
})
