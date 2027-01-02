import test from 'node:test'
import assert from 'node:assert/strict'
import { encode, hdr } from './helpers.mjs'
import { decodeFeed } from '../src/live/pb.js'
import { makeRt, diag } from '../src/live/rt.js'
import { activeStrikes } from '../src/live/strikes.js'

const now = Date.parse('2027-01-02T10:06:00Z'), sec = now / 1000
const iso = offset => new Date(now + offset * 1000).toISOString()
const disruption = { cause: 'STRIKE', effect: 'REDUCED_SERVICE', headerText: 'Local strike',
  impactPeriod: [{ start: iso(-10), end: iso(30) }] }
const row = { mode: 'BUS', routeType: 3, routeShortName: '51', agencyId: 'OP1', routeId: 'it-Lazio-Rome_51',
  directionId: '0', tripId: '20270102_11:45_it-Lazio-Rome_0#6402-9', place: { stopId: 'it-Lazio-Rome_70479' } }
const board = (...times) => ({ updated: now, stops: [{ times }] })
const nearby = (alert, overrides) => board({ ...row, place: { ...row.place, alerts: [alert] }, ...overrides })
const active = (alert, ms = now) => activeStrikes(nearby(alert), null, null, 'en', ms)
const bulletin = (selectors, fields = {}, entity = {}) => {
  const alert = { cause: 4, effect: 2, activePeriod: [{ start: sec - 20, end: sec + 60 }], informedEntity: selectors,
    headerText: { translation: [{ language: 'it', text: 'Sciopero' }, { language: 'en', text: 'Strike' }] },
    descriptionText: { translation: [{ language: 'it', text: 'Servizio ridotto' }] }, ...fields }
  const bytes = encode({ header: hdr(sec), entity: [{ id: '1', alert, ...entity }] })
  return { ok: true, feed: decodeFeed(bytes), feedTs: sec, bytes }
}

test('show only in actual strike intervals, including start, excluding end and mid-day breaks', () => {
  const split = { ...disruption, communicationPeriod: [{ start: iso(-3600) }],
    impactPeriod: [...disruption.impactPeriod, { start: iso(60), end: iso(120) }] }
  for (const [seconds, count] of [[-11, 0], [-10, 1], [29, 1], [30, 0], [59, 0], [60, 1], [120, 0]]) {
    assert.equal(active(split, now + seconds * 1000).length, count)
  }
  const boundaries = []
  activeStrikes(nearby(split), null, null, 'en', now + 31000, time => boundaries.push(time))
  assert.deepEqual(boundaries, [now + 60000])
})

test('no alert for ordinary notices, cancelled strikes, invalid times, or announcement alone', () => {
  for (const fields of [
    { cause: 'CONSTRUCTION' }, { effect: 'NO_EFFECT' }, { headerText: 'Sciopero revocato' },
    { descriptionText: 'The strike has been called off.' }, { headerText: 'Strike postponed' },
    { impactPeriod: [{ start: 'bad' }] }, { impactPeriod: [{ end: iso(10) }] },
    { impactPeriod: null, communicationPeriod: [{ start: iso(-50) }] },
  ]) assert.deepEqual(active({ ...disruption, ...fields }), [])
  assert.equal(active({ ...disruption, cause: 'UNKNOWN_CAUSE', headerText: 'Sciopero nazionale' }).length, 1)
})

test('match the specific departure modes and lines at shared stops, merging repeated notices', () => {
  const byMode = (mode, displayName) => ({ ...row, mode, displayName, alerts: [disruption] })
  for (const [mode, category] of [['BUS', 'bus'], ['SUBWAY', 'metro'], ['REGIONAL_RAIL', 'train'], ['TRAM', 'tram']]) {
    const rows = board(byMode(mode, 'A'), byMode(mode, 'A'), byMode(mode, 'B'), byMode('FERRY', '3'), row)
    const items = activeStrikes(rows, null, null, 'it', now)
    assert.equal(items.length, 1)
    assert.deepEqual(items[0].services, { [category]: ['A', 'B'] })
  }
  const grouped = board(byMode('SUBWAY', 'MEA'), byMode('LONG_DISTANCE', 'FR'))
  assert.deepEqual(activeStrikes(grouped, null, null, 'en', now)[0].services, { metro: ['A'], train: ['FR'] })
})

test('discard cached, offline and old board strikes', () => {
  for (const data of [nearby(disruption, { saved: true }), { ...nearby(disruption), error: 'offline' },
    nearby(disruption, { checkedAt: now - 300000 })]) assert.deepEqual(activeStrikes(data, null, null, 'en', now), [])
})

test('decode real GTFS-RT fields, prefer impact to announcement or active period and map lines even with no departures', () => {
  const index = { routes: { MEA: ['MEA', '', '', 1], 51: ['51', '', '', 3] } }
  const src = bulletin([{ routeId: 'MEA' }, { routeType: 0 }, { routeId: '51' }, { routeType: 2 }],
    { impactPeriod: [{ start: sec + 10, end: sec + 25 }], communicationPeriod: [{ start: sec - 500 }] })
  const read = (offset, lang = 'en') => activeStrikes(board(), src, index, lang, now + offset * 1000)
  assert.deepEqual(read(0), [])
  assert.deepEqual(read(10)[0].services, { metro: ['A'], tram: [], bus: ['51'], train: [] })
  assert.equal(read(10)[0].title, 'Strike')
  assert.equal(read(10, 'it')[0].title, 'Sciopero')
  assert.equal(read(10, 'it')[0].description, 'Servizio ridotto')
  assert.equal(read(10)[0].end, (sec + 25) * 1000)
  assert.deepEqual(read(25), [])
})

test('agency, direction, stop and trip constraints must all match the same Rome service', () => {
  const sel = { agencyId: 'OP1', routeId: '51', directionId: 0, routeType: 3, stopId: '70479',
    trip: { tripId: '0#6402-9', startDate: '20270102', startTime: '11:45:00' } }
  const data = board(row, { ...row, mode: 'SUBWAY', directionId: '1' }, { ...row, mode: 'RAIL', routeId: 'elsewhere_51' })
  const read = change => activeStrikes(data, bulletin([{ ...sel, ...change }]), null, 'en', now)
  assert.deepEqual(read({})[0].services, { bus: ['51'] })
  for (const change of [{ agencyId: 'OP2' }, { stopId: '70480' }, { trip: { tripId: 'bogus' } }, { routeType: 1 }]) {
    assert.deepEqual(read(change), [])
  }
})

test('ignore withdrawn, incomplete, unscoped, stale and non-strike GTFS alerts', () => {
  const selectors = [{ routeType: 3 }], valid = bulletin(selectors)
  for (const src of [bulletin([]), bulletin(selectors, { cause: 10 }), bulletin(selectors, { effect: 10 }),
    bulletin(selectors, {}, { isDeleted: true }), { ...valid, ok: false }, { ...valid, stale: 2 },
    { ...valid, feedTs: sec - 900 }, { ...valid, feedTs: sec + 180 },
    { ...valid, feed: { ...valid.feed, header: { incrementality: 1 } } }]) {
    assert.deepEqual(activeStrikes(board(row), src, null, 'it', now), [])
  }
})

test('use the configured anonymous endpoint without changing trip or vehicle health', async () => {
  const before = { ...diag }
  const rt = makeRt({ base: 'https://example.test/', fetchImpl: async url => {
    assert.equal(url, 'https://example.test/rt/alerts')
    return new Response(bulletin([{ routeType: 0 }]).bytes)
  } })
  const result = await rt.get('alerts')
  assert.equal(result.feedTs, sec)
  assert.deepEqual(activeStrikes(board(), result, null, 'it', now)[0].services, { tram: [] })
  assert.equal(diag.ok, before.ok)
  assert.equal(diag.lastError, before.lastError)
})

test('operator-wide strikes use only that operator’s modes when all departures stop', () => {
  const index = { routes: { MEA: ['MEA', '', '', 1, 'OP1'], 51: ['51', '', '', 3, 'OP1'], 2: ['2', '', '', 0, 'OP2'] } }
  const read = fields => activeStrikes(board(), bulletin([{ agencyId: 'OP1', ...fields }]), index, 'en', now)
  assert.deepEqual(read({})[0].services, { bus: [], metro: [] })
  assert.deepEqual(read({ routeType: 1 })[0].services, { metro: [] })
  assert.deepEqual(read({ routeId: '51' })[0].services, { bus: ['51'] })
  assert.deepEqual(read({ routeId: '2' }), [])
  assert.deepEqual(read({ routeType: 0 }), [])
})
