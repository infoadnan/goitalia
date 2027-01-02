import { modeCat, lineName } from '../util.js'

// Stop boards refresh every 20–180 s. Roma Mobilità publishes bulletins less
// often than vehicle positions. Never use an offline copy as a live warning.
const BOARD_TTL = 5 * 60000
const BULLETIN_TTL = 15 * 60000
const ROME = 'it-Lazio-Rome_'
const supported = new Set(['bus', 'metro', 'train', 'tram'])

function timestamp(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return NaN
  if (typeof value === 'string' && !/^\d+$/.test(value)) return Date.parse(value)
  const n = Number(value)
  return n < 1e12 ? n * 1000 : n
}

function translated(value, lang) {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  return (value.find(v => v.language?.split('-')[0] === lang) || value[0])?.text?.trim() || ''
}

// GTFS-RT cause STRIKE = 4, effect NO_EFFECT = 10. MOTIS uses enum names.
export function isStrike(a) {
  if (!a) return false
  if (a.cause === 'STRIKE' || a.cause === 4) return true
  const unspecified = [undefined, 'UNKNOWN_CAUSE', 'OTHER_CAUSE', 1, 2].includes(a.cause)
  return unspecified && !!a.impactPeriod?.length &&
    /\b(scioper[oi]|strike)\b/i.test(translated(a.headerText, 'it'))
}

function strikePeriod(a, now, onBoundary) {
  if (!isStrike(a) || a.effect === 'NO_EFFECT' || a.effect === 10) return null
  const title = translated(a.headerText, 'it') + ' ' + translated(a.headerText, 'en')
  const text = title + ' ' + translated(a.descriptionText, 'it') + ' ' + translated(a.descriptionText, 'en')
  if (/\b(revoca(?:to)?|annullato|rinviato|differito|terminato|concluso|called off|cancelled strike|canceled strike|no strike|nessuno sciopero)\b/i.test(title)) return null
  if (/\b(sciopero (?:è stato |e' stato |è )?(?:revocato|annullato|rinviato|differito|terminato)|revoca dello sciopero|strike (?:has been |is |was )?(?:called off|cancelled|canceled|postponed|over))\b/i.test(text)) return null
  // A publication window can begin days before the actual disruption.
  const periods = a.impactPeriod?.length ? a.impactPeriod : a.activePeriod
  if (!Array.isArray(periods)) return null
  for (const range of periods) {
    if (range?.start == null) continue
    const start = timestamp(range.start)
    const end = range.end == null ? Infinity : timestamp(range.end)
    if (!(start < end && now < end)) continue
    if (now < start) {
      onBoundary?.(start)
      continue
    }
    onBoundary?.(end)
    return { start, end }
  }
  return null
}

export function freshBulletin(result, now) {
  if (!result?.ok || result.stale || result.feed?.header?.incrementality === 1) return false
  const age = now - result.feedTs * 1000
  return age >= -120000 && age < BULLETIN_TTL
}

function routeMode(type) {
  if (type === 0 || (type >= 900 && type < 1000)) return 'tram'
  if (type === 1 || (type >= 400 && type < 700)) return 'metro'
  if (type === 2 || (type >= 100 && type < 200)) return 'train'
  if (type === 3 || type === 11 || (type >= 700 && type < 900)) return 'bus'
}

const localId = id => id?.startsWith(ROME) ? id.slice(ROME.length) : id
const rowMode = x => x.mode === 'LONG_DISTANCE' ? 'train' : modeCat(x.mode)
const rowName = x => lineName(x.displayName || x.routeShortName || x.tripShortName)

// All attributes of one selector must match the SAME service. In particular,
// never match another city's route or agency solely by its short identifier.
function matches(selector, x) {
  const { agencyId, routeType, routeId, stopId, directionId, trip } = selector
  if (!(x.routeId || x.place?.stopId)?.startsWith(ROME)) return false
  if (agencyId && agencyId !== localId(x.agencyId)) return false
  if (routeType != null && Number(x.routeType) !== routeType) return false
  if (routeId && routeId !== localId(x.routeId)) return false
  if (stopId && stopId !== localId(x.place?.stopId)) return false
  if (directionId != null && Number(x.directionId) !== directionId) return false
  if (trip) {
    if (trip.routeId && trip.routeId !== localId(x.routeId)) return false
    if (trip.tripId && !x.tripId?.endsWith(ROME + trip.tripId)) return false
    if (trip.startDate && !x.tripId?.startsWith(trip.startDate + '_')) return false
    if (trip.startTime && trip.startTime.slice(0, 5) !== x.tripId?.split('_')[1]) return false
    if (trip.directionId != null && Number(x.directionId) !== trip.directionId) return false
  }
  return !!(routeId || stopId || agencyId || routeType != null || trip?.tripId || trip?.routeId)
}

export function activeStrikes(nearby, bulletin, index, lang, now = Date.now(), onBoundary) {
  const groups = new Map()
  function record(a, period, mode, line, source) {
    if (!supported.has(mode)) return
    const title = translated(a.headerText, lang)
    const description = translated(a.descriptionText, lang)
    const key = JSON.stringify([(title || description).toLowerCase(), period.start, period.end])
    if (!groups.has(key)) groups.set(key, { key, title, description, ...period, services: {}, source })
    const group = groups.get(key)
    const lines = group.services[mode] ||= []
    if (line && !lines.includes(line)) lines.push(line)
    if (source === 'Roma Mobilità') group.source = source
  }

  const rows = []
  if (!nearby.error) for (const stop of nearby.stops) {
    for (const x of stop.times || []) {
      if (x.saved || now - (x.checkedAt || nearby.updated || 0) >= BOARD_TTL) continue
      rows.push(x)
      for (const list of [x.place?.alerts, x.alerts]) {
        if (!Array.isArray(list)) continue
        for (const a of list) {
          const period = strikePeriod(a, now, onBoundary)
          if (period) record(a, period, rowMode(x), rowName(x), 'Transitous')
        }
      }
    }
  }

  if (freshBulletin(bulletin, now)) for (const { alert } of bulletin.feed.entities) {
    const period = strikePeriod(alert, now, onBoundary)
    if (!period) continue
    for (const selector of alert.informedEntity) {
      const { routeType, routeId, agencyId, stopId, trip, directionId } = selector
      // Network and whole-line strikes can remove all departures from a board.
      if (!stopId && !trip && directionId == null) {
        const route = routeId && index?.routes?.[routeId]
        if (route && (!agencyId || route[4] === agencyId) && (routeType == null || routeType === route[3])) {
          record(alert, period, routeMode(route[3]), lineName(route[0]), 'Roma Mobilità')
          continue
        }
        if (!routeId && agencyId && index?.routes) {
          const modes = new Set()
          for (const [, , , type, agency] of Object.values(index.routes)) {
            if (agency === agencyId && (routeType == null || routeType === type)) modes.add(routeMode(type))
          }
          for (const mode of modes) record(alert, period, mode, '', 'Roma Mobilità')
          if (modes.size) continue
        }
        if (!routeId && !agencyId && routeType != null) {
          record(alert, period, routeMode(routeType), '', 'Roma Mobilità')
          continue
        }
      }
      for (const row of rows) {
        if (matches(selector, row)) record(alert, period, rowMode(row), rowName(row), 'Roma Mobilità')
      }
    }
  }
  return [...groups.values()]
}
