#!/usr/bin/env node
// Builds compact per-route JSON shards from the official Roma Mobilità static GTFS, for the GoItalia app (served from GitHub Pages).
//   node scripts/build-gtfs.mjs [--zip path-or-url] [--out gtfs]
// Run by .github/workflows/pages.yml (GitHub Actions has internet access; the browser never downloads the 100+ MB zip).
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import yauzl from 'yauzl'
import { makeLine, stopDistances, encodePolyline } from '../src/live/geo.js'
import { hav } from '../src/util.js'

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const OFFICIAL = 'https://romamobilita.it/wp-content/uploads/shared/rome_static_gtfs.zip'
const SRC = arg('zip', process.env.GTFS_URL || OFFICIAL)
const OUT = arg('out', 'gtfs')

function csvLine(line) {
  const out = []; let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++ } else q = false } else cur += c }
    else if (c === '"') q = true
    else if (c === ',') { out.push(cur); cur = '' }
    else cur += c
  }
  out.push(cur); return out
}
async function download(url) {
  const sources = url === OFFICIAL ? [url, 'https://romamobilita.it/sites/default/files/rome_static_gtfs.zip',
    'https://api.transitous.org/source-data/processed/it_Lazio-Rome.gtfs.zip'] : [url]
  for (const source of sources) {
    try {
      const res = await fetch(source, { headers: { 'user-agent': 'GoItalia/2 (+https://github.com/infoadnan/goitalia)' }, signal: AbortSignal.timeout(90000) })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const modified = Date.parse(res.headers.get('last-modified'))
      if (Date.now() - modified > 7 * 86400000) throw new Error('archive older than a week')
      const data = Buffer.from(await res.arrayBuffer())
      if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new Error('response is not a ZIP')
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goitalia-'))
      const file = path.join(dir, 'rome.zip')
      fs.writeFileSync(file, data)
      console.log('Timetable source', new URL(source).hostname)
      return { file, source, modified }
    } catch (e) { console.warn('Timetable download failed:', new URL(source).hostname, e.message) }
  }
  throw new Error('No current Rome timetable could be downloaded')
}
function openZip(file) {
  return new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, z) => {
    if (e) return rej(e)
    const entries = {}
    z.on('error', rej)
    z.on('entry', (en) => { entries[path.basename(en.fileName)] = en; z.readEntry() })
    z.on('end', () => res({ z, entries }))
    z.readEntry()
  }))
}
async function eachRow({ z, entries }, name, fn, required = true) {
  const en = entries[name]
  if (!en) { if (required) throw new Error(`${name} missing from GTFS`); return 0 }
  const stream = await new Promise((res, rej) => z.openReadStream(en, (e, s) => (e ? rej(e) : res(s))))
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
  let head = null, n = 0
  for await (const raw of rl) {
    const line = raw.replace(/^\uFEFF/, '')
    if (!line.trim()) continue
    if (!head) { head = csvLine(line).map((h) => h.trim()); continue }
    const v = csvLine(line), r = {}
    for (let i = 0; i < head.length; i++) r[head[i]] = v[i]
    fn(r); n++
  }
  return n
}
const secs = (t) => { if (!t) return null; const [h, m, s] = t.trim().split(':').map(Number); return h * 3600 + m * 60 + (s || 0) }

export async function build(src, out) {
  const { file, source, modified } = /^https?:/.test(src) ? await download(src) : { file: src, source: src }
  let zip
  try {
    zip = await openZip(file)
    return await buildSchedule(zip, source, out, modified)
  } finally {
    zip?.z.close()
    if (file !== src) { fs.unlinkSync(file); fs.rmdirSync(path.dirname(file)) }
  }
}

async function buildSchedule(zip, src, out, modified) {
  // Rome publishes its service days as exceptions without a weekly calendar.
  const dates = {}
  if (!zip.entries['calendar.txt']) await eachRow(zip, 'calendar_dates.txt', (r) => {
    if (r.exception_type === '1') (dates[r.service_id] ||= []).push(r.date)
  }, false)
  const routes = new Map(), stops = new Map(), trips = new Map(), shapes = new Map(), st = new Map()
  await eachRow(zip, 'routes.txt', (r) => routes.set(r.route_id, { id: r.route_id, short: (r.route_short_name || r.route_long_name || r.route_id).trim(), long: r.route_long_name || '', color: (r.route_color || '').toUpperCase(), type: +r.route_type, agency: r.agency_id || '' }))
  await eachRow(zip, 'stops.txt', (r) => stops.set(r.stop_id, [r.stop_name, +(+r.stop_lat).toFixed(6), +(+r.stop_lon).toFixed(6)]))
  await eachRow(zip, 'trips.txt', (r) => trips.set(r.trip_id, { route: r.route_id, service: r.service_id, dir: r.direction_id === '' || r.direction_id == null ? null : +r.direction_id, head: r.trip_headsign || '', shape: r.shape_id || '' }))
  await eachRow(zip, 'shapes.txt', (r) => { let a = shapes.get(r.shape_id); if (!a) shapes.set(r.shape_id, (a = [])); a.push([+r.shape_pt_sequence, +r.shape_pt_lat, +r.shape_pt_lon]) }, false)
  const nst = await eachRow(zip, 'stop_times.txt', (r) => {
    let t = st.get(r.trip_id); if (!t) st.set(r.trip_id, (t = []))
    t.push([+r.stop_sequence, r.stop_id, secs(r.arrival_time) ?? secs(r.departure_time)])
  })
  if (!nst) throw new Error('Missing timetable rows')

  const poly = new Map()
  for (const [id, a] of shapes) { a.sort((x, y) => x[0] - y[0]); poly.set(id, a.map((p) => [p[1], p[2]])) }

  const byRoute = new Map(); let nTrips = 0, skipped = 0
  for (const [tid, rows] of st) {
    st.delete(tid)
    const tr = trips.get(tid)
    if (!tr || !routes.has(tr.route)) { skipped++; continue }
    rows.sort((a, b) => a[0] - b[0])
    let last = rows[0][2] ?? 0; const times = rows.map((r) => (last = r[2] ?? last))
    let R = byRoute.get(tr.route); if (!R) byRoute.set(tr.route, (R = { pats: new Map(), trips: {}, services: {} }))
    const stopIds = rows.map((r) => r[1]), seq = rows.map((r) => r[0]), key = `${tr.dir}|${tr.shape}|${stopIds.join(',')}|${seq.join(',')}`
    let P = R.pats.get(key); if (!P) R.pats.set(key, (P = { idx: R.pats.size, dir: tr.dir, headsign: tr.head, shape: tr.shape, stops: stopIds, seq }))
    if (dates[tr.service]) R.services[tid] = tr.service
    R.trips[tid] = [P.idx, times[0], ...times.slice(1).map((t, i) => t - times[i])]; nTrips++
  }

  if (!nTrips) throw new Error('Empty GTFS')
  fs.mkdirSync(path.join(out, 'route'), { recursive: true })
  const index = { dates, modified: modified ? new Date(modified).toISOString() : undefined, generated: new Date().toISOString(), source: /^https?:/.test(src) ? new URL(src).origin + new URL(src).pathname : path.basename(src), counts: { routes: byRoute.size, trips: nTrips, stopTimes: nst, shapes: shapes.size }, routes: {}, byShort: {} }
  for (const [rid, R] of byRoute) {
    const ro = routes.get(rid), pats = [...R.pats.values()], usedStops = {}, usedShapes = {}
    const patterns = pats.map((p) => {
      const coords = p.stops.map((s) => stops.get(s)).map((s) => (s ? [s[1], s[2]] : null))
      if (coords.some((c) => !c)) throw new Error(`route ${rid}: stop missing from stops.txt`)
      const shapePts = poly.get(p.shape)
      let dist
      if (shapePts && shapePts.length > 1) { dist = stopDistances(makeLine(shapePts), coords); usedShapes[p.shape] = encodePolyline(shapePts) }
      else { dist = [0]; for (let i = 1; i < coords.length; i++) dist.push(Math.round(dist[i - 1] + hav(coords[i - 1], coords[i]))) }
      p.stops.forEach((s) => (usedStops[s] = stops.get(s)))
      return { id: p.idx, dir: p.dir, headsign: p.headsign, shape: shapePts ? p.shape : '', stops: p.stops, seq: p.seq, dist }
    })
    fs.writeFileSync(path.join(out, 'route', encodeURIComponent(rid) + '.json'), JSON.stringify({ route: ro, patterns, stops: usedStops, shapes: usedShapes, trips: R.trips, services: R.services }))
    index.routes[rid] = [ro.short, ro.long, ro.color, ro.type, ro.agency]
    ;(index.byShort[ro.short.toUpperCase()] ||= []).push(rid)
  }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index))
  console.log(`GTFS built: ${byRoute.size} routes, ${nTrips} trips, ${nst} stop_times (${skipped} trips skipped) -> ${out}/`)
  return index
}
if (import.meta.url === `file://${process.argv[1]}`) build(SRC, OUT).catch((e) => { console.error(e); process.exit(1) })
