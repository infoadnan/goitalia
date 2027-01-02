import { useCallback, useEffect, useRef, useState } from 'react'
import { rt, stat } from './instance.js'
import { activeStrikes, freshBulletin, isStrike } from './strikes.js'

// Nearby boards carry Transitous alerts in every city. Only request Rome's
// independent service feed in its coverage area, without sending coordinates.
export function useStrikes(nearby, lang, inRome, visible) {
  const [snapshot, setSnapshot] = useState(null)
  const [checking, setChecking] = useState(false)
  const request = useRef(0)
  const lastCheck = useRef(0)
  const check = useCallback(async (force = false) => {
    if (!inRome || document.hidden || (!force && Date.now() - lastCheck.current < 120000)) return
    const id = ++request.current
    lastCheck.current = Date.now()
    setChecking(true)
    const result = await rt.get('alerts')
    const needsIndex = result.feed?.entities.some(e => isStrike(e.alert) && e.alert.informedEntity.some(s => s.routeId || s.agencyId))
    const index = needsIndex ? await stat.index().catch(() => null) : null
    if (request.current !== id) return
    setSnapshot({ result, index, missingIndex: needsIndex && !index })
    setChecking(false)
  }, [inRome])

  useEffect(() => {
    if (!inRome) {
      request.current++
      lastCheck.current = 0
      setSnapshot(null)
      setChecking(false)
      return
    }
    if (!visible) return
    const tick = () => check()
    tick()
    const timer = setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [check, visible, inRome])

  // Keep the card in sync at a known start or end, even between board refreshes.
  const [, tick] = useState(0)
  const now = Date.now(), result = inRome ? snapshot?.result : null
  let boundary = Infinity
  const items = visible ? activeStrikes(nearby, result, snapshot?.index, lang, now,
    ms => { boundary = Math.min(boundary, ms) }) : []
  useEffect(() => {
    // The app clock already refreshes every 10 s and on visibility changes.
    const delay = boundary - Date.now()
    if (delay > 60000) return
    const timer = setTimeout(() => tick(n => n + 1), Math.max(0, delay))
    return () => clearTimeout(timer)
  }, [boundary, now])
  const partial = !!nearby.error || nearby.stops.some(s => s.times === null || s.times?.[0]?.saved) ||
    (inRome && (!freshBulletin(result, now) || !!snapshot?.missingIndex))
  return { items, partial, busy: checking || nearby.loading, check }
}
