// Cheap server-side filtering of a GTFS-RT FeedMessage WITHOUT decoding it (so it fits Cloudflare's free CPU limit):
// walk the top-level records, keep the header and only the entities that contain a field-anchored needle.
const enc = new TextEncoder()
const varintBytes = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128) } o.push(n); return o }
export const needle = (tagByte, text) => { const t = enc.encode(text); return new Uint8Array([tagByte, ...varintBytes(t.length), ...t]) }
export const TAG = { tripId: 0x0a, routeId: 0x2a, tuStopId: 0x22, vpStopId: 0x3a, startTime: 0x12 }

function includes(hay, s, e, nd) {
  const n = nd.length, first = nd[0]
  for (let i = s; i <= e - n; i++) {
    if (hay[i] !== first) continue
    let k = 1; while (k < n && hay[i + k] === nd[k]) k++
    if (k === n) return true
  }
  return false
}
const readVar = (b, i) => { let r = 0, m = 1, x; do { if (i >= b.length || m > 2 ** 63) throw new Error('invalid varint'); x = b[i++]; r += (x & 127) * m; m *= 128 } while (x & 128); return [r, i] }

const f32 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true)
function scan(b, s, e, want) {          // first length-delimited child with field number `want`
  let i = s
  while (i < e) {
    const [tag, j] = readVar(b, i), f = tag >>> 3, w = tag & 7
    if (w === 2) { const [len, k] = readVar(b, j); if (f === want) return [k, k + len]; i = k + len }
    else if (w === 0) i = readVar(b, j)[1]
    else if (w === 5) i = j + 4
    else if (w === 1) i = j + 8
    else return null
  }
  return null
}
// [lat, lon] of a VehiclePosition entity without decoding the rest
export function vehiclePoint(b, s, e) {
  const v = scan(b, s, e, 4); if (!v) return null
  const p = scan(b, v[0], v[1], 2); if (!p) return null
  let lat = null, lon = null, i = p[0]
  while (i < p[1]) { const [tag, j] = readVar(b, i), f = tag >>> 3, w = tag & 7; if (w === 5) { if (f === 1) lat = f32(b, j); else if (f === 2) lon = f32(b, j); i = j + 4 } else if (w === 0) i = readVar(b, j)[1]; else if (w === 2) { const [l, k] = readVar(b, j); i = k + l } else if (w === 1) i = j + 8; else return null }
  return lat == null || lon == null ? null : [lat, lon]
}

// keeps entities containing ALL needles (field-anchored) and passing the optional predicate
export function filterFeed(buf, needles, maxEntities = 200, pred = null) {
  const header = [], kept = []
  let i = 0
  while (i < buf.length) {
    const start = i, [tag, j] = readVar(buf, i), f = tag >>> 3, w = tag & 7
    if (w !== 2) throw new Error('unexpected wire type at top level')
    const [len, k] = readVar(buf, j), end = k + len
    if (end > buf.length) throw new Error('truncated feed')
    if (f === 1) header.push([start, end])
    else if (f === 2 && kept.length < maxEntities && needles.every((nd) => includes(buf, k, end, nd)) && (!pred || pred(buf, k, end))) kept.push([start, end])
    i = end
  }
  const parts = [...header, ...kept], out = new Uint8Array(parts.reduce((a, [s, e]) => a + e - s, 0))
  let o = 0; for (const [s, e] of parts) { out.set(buf.subarray(s, e), o); o += e - s }
  return { body: out, total: kept.length }
}
export const headerTimestamp = (buf) => {
  let i = 0
  while (i < buf.length) {
    const [tag, j] = readVar(buf, i), f = tag >>> 3, w = tag & 7
    if (w !== 2) return null
    const [len, k] = readVar(buf, j)
    if (k + len > buf.length) return null
    if (f === 1) { let p = k; while (p < k + len) { const [t2, q] = readVar(buf, p); if ((t2 & 7) === 0) { const [v, r] = readVar(buf, q); if (t2 >>> 3 === 3) return v; p = r } else if ((t2 & 7) === 2) { const [l2, r] = readVar(buf, q); p = r + l2 } else return null } return null }
    i = k + len
  }
  return null
}
