import test from 'node:test'
import assert from 'node:assert/strict'
import { setUnits, fmtTime, walkMin } from '../src/util.js'
import {
  defaults, planParams, withinPreferences, remember, routeKey, lineKey,
  upcoming, serviceEnd, exitChoices, exitReminder, boardingReminder, updateReminder,
  splitReminders, stopRef, stopKey, clearTimetables, STORE, readTravel,
} from '../src/more/travel.js'

const now = Date.parse('2027-01-02T10:00:00Z')
const iso = min => new Date(now + min * 60000).toISOString()
const stop = min => ({ stopId: 's' + min, name: 'Stop ' + min, departure: iso(min), scheduledDeparture: iso(min) })
const row = min => ({ routeShortName: '51', mode: 'BUS', tripId: 't' + min, headsign: 'A', place: stop(min) })

test('unchanged defaults send no additional routing parameters and keep 24-hour time', () => {
  assert.deepEqual(planParams(defaults), {})
  assert.equal(defaults.layout, 'standard')
  assert.equal(defaults.display, 'both')
  assert.equal(defaults.history || defaults.notices || defaults.service, false)
  assert.equal(fmtTime(iso(0)), '11:00')
  assert.equal(walkMin(400), 5)
  try {
    setUnits(60, '12')
    assert.match(fmtTime(iso(0)), /11:00\sAM/)
    assert.equal(walkMin(400), 7)
  } finally { setUnits(80, '24') }
})

test('filters count all walking legs, separate subway from trains, and allow walking transfers', () => {
  const prefs = { ...defaults, modes: ['train','bus'], limit: 500, pace: 'slow' }
  assert.equal(planParams(prefs).pedestrianSpeed, '1.00')
  assert.equal(planParams(prefs).transitModes.includes('SUBWAY'), false)
  const journey = (mode, distance) => ({ legs: [{ mode: 'WALK', distance: 300 }, { mode }, { mode: 'WALK', distance }] })
  assert.equal(withinPreferences(journey('SUBWAY', 0), prefs), false)
  assert.equal(withinPreferences(journey('REGIONAL_RAIL', 200), prefs), true)
  assert.equal(withinPreferences(journey('BUS', 201), prefs), false)
  assert.equal(withinPreferences(journey('SUBWAY', 501), defaults), true)
})

test('recent journeys are deduplicated and bounded to 10 from this device', () => {
  let recent = []
  const make = lon => ({ from: null, to: { lat: 1, lon } })
  for (let i = 0; i < 12; i++) recent = remember(recent, make(i))
  assert.equal(recent.length, 10)
  recent = remember(recent, make(5))
  assert.equal(recent.length, 10)
  assert.equal(routeKey(recent[0]), 'me>1,5')
  assert.equal(recent.some(x => x.to.lon === 0), false)
})

test('favourite stops retain exact pole identities and direction-specific lines', () => {
  assert.equal(stopKey(stopRef({ id: 'station', exact: false })), 'station')
  assert.equal(stopKey(stopRef({ stopId: 's1', parentId: 'station', exact: true })), 's1')
  assert.notEqual(lineKey(row(10)), lineKey({ ...row(10), headsign:'B' }))
  assert.notEqual(lineKey(row(10)), lineKey({ ...row(10), agencyId:'other' }))
})

test('service day ends at the next 04:00 in Rome, including daylight-saving changes', () => {
  for (const [at, end] of [
    ['2027-01-02T00:05Z','2027-01-02T03:00Z'], ['2027-01-02T03:00Z','2027-01-03T03:00Z'],
    ['2027-03-27T23:15Z','2027-03-28T02:00Z'], ['2027-10-30T23:10Z','2027-10-31T03:00Z'],
  ]) assert.equal(serviceEnd(Date.parse(at)), Date.parse(end))
})

test('last service uses the latest eligible trip per direction and excludes stale or cancelled events', () => {
  const rows = [row(20),row(3),row(-10),row(60),{...row(50),tripCancelled:true},
    {...row(40),saved:true},{...row(30),headsign:'B'}, {...row(45),place:{ ...stop(45),cancelled:true }}]
  assert.deepEqual(upcoming(rows, Date.parse(iso(60)), now).map(x=>x.tripId), ['t20','t30'])
})

test('get-off reminders follow stop order, ignore earlier stops and target a real drop-off', () => {
  const stops = [stop(3),stop(7),stop(9),{...stop(11),cancelled:true},stop(13),{...stop(17),dropoffType:'NOT_ALLOWED'}]
  const choices = exitChoices(stops, 2, now, stop(7))
  assert.deepEqual(choices.map(c => c.index), [4])
  assert.equal(choices[0].alertAt, Date.parse(iso(7)))
  assert.deepEqual(exitChoices(stops, 1, now, stop(99)), [])
  const r = exitReminder({ name:'51', tripId:'t3' }, choices[0], 2)
  const leg = { from: stops[0], intermediateStops: stops.slice(1,5), to: stops.at(-1) }
  assert.equal(updateReminder(r,leg).due,r.due)
  leg.intermediateStops[3] = { ...stop(13),cancelled:true }
  assert.equal(updateReminder(r,leg).cancelled,true)
})

test('departure alerts are retimed once, cancelled if skipped and expired after travel', () => {
  const dwelling = { ...row(12), place: { ...stop(12), arrival:iso(10) } }
  assert.equal(boardingReminder(dwelling, 'arrival', 5).when, Date.parse(iso(10)))
  assert.equal(boardingReminder(dwelling, 'last', 5).when, Date.parse(iso(12)))
  const original = boardingReminder(row(12), 'arrival', 5)
  const delayed = updateReminder(original, { from: { ...stop(12), departure:iso(16) }, to:stop(18) })
  assert.equal(delayed.due,Date.parse(iso(11)))
  const check = m => splitReminders([delayed], Date.parse(iso(m)))
  assert.deepEqual(check(8).pending,[delayed])
  assert.deepEqual(check(11),{ pending:[],due:[delayed] })
  assert.deepEqual(check(20),{ pending:[],due:[] })
  assert.equal(updateReminder(original, { from:{...stop(12),cancelled:true}, to:stop(30) }).cancelled,true)
})

test('clearing timetables preserves profiles, favourites and unrelated browser data', t => {
  const storage = {
    'cache.nearby': 'x', 'cache.stop.123': 'x', 'cache.more.boards': '[]', 'cache.trip.test': 'x',
    unrelated:'safe', user:'profile', favStops:'[]', [STORE]: JSON.stringify({ history:true, routes:'invalid', reminders:null }),
  }
  Object.defineProperties(storage, {
    getItem: { value:key => storage[key] }, removeItem:{ value:key => delete storage[key] }
  })
  globalThis.localStorage = storage
  t.after(() => { delete globalThis.localStorage })
  assert.deepEqual(readTravel().routes, [])
  assert.deepEqual(readTravel().reminders, [])
  clearTimetables()
  assert.deepEqual(Object.keys(storage),['unrelated','user','favStops',STORE])
  assert.equal(readTravel().history,true)
})
