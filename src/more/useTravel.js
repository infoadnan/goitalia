import { useCallback, useEffect, useRef, useState } from 'react'
import { get } from '../api.js'
import { t } from '../i18n.js'
import { depInfo } from '../departures.js'
import { fmtTime } from '../util.js'
import { STORE, readTravel, stopKey, lineKey, splitReminders, updateReminder } from './travel.js'

export function useTravel(say) {
  const [prefs, setPrefs] = useState(readTravel)
  const current = useRef(prefs)
  const update = useCallback(patch => {
    const next = { ...current.current, ...(typeof patch === 'function' ? patch(current.current) : patch) }
    current.current = next
    setPrefs(next)
    try { localStorage.setItem(STORE, JSON.stringify(next)) }
    catch { say(t('Storage unavailable. Changes apply to this session only.')) }
  }, [say])
  return [prefs, update]
}

function reminderMessage(r) {
  const title = [r.line, r.stop].join(' · ')
  if (r.cancelled) return title + ' · ' + t('Cancelled')
  if (r.kind === 'exit') return r.line + ' · ' + t('Get ready to exit at {stop}', { stop: r.stop })
  return [r.kind === 'last' ? t('Last departure') : t('Arrival alert'), title, fmtTime(r.when)].join(' · ')
}

async function refreshTrip(r) {
  try {
    const res = await get('/api/v5/trip', { tripId: r.tripId }, { ttl: 30 })
    const leg = res.legs?.find(l => l.mode !== 'WALK' && (!l.tripId || l.tripId === r.tripId))
    return leg?.from && leg.to ? updateReminder(r, leg) : r
  } catch { return r } // The saved time is still usable in a tunnel.
}

// Only active reminders trigger requests. Timers resume on foregrounding.
// No push subscription or background location tracking is used.
export function useReminders(prefs, update, nearby, say) {
  const current = useRef(prefs)
  current.current = prefs
  const publish = useCallback(messages => {
    if (!messages.length) return
    const entries = messages.map(text => ({ text, time: Date.now() }))
    update(p => ({ inbox: [...entries, ...p.inbox].slice(0, 12) }))
    say(messages[0] + (messages.length > 1 ? ' (+' + (messages.length - 1) + ')' : ''), 6500)
    if (current.current.notices && window.Notification?.permission === 'granted') {
      try { new Notification('GoItalia', { body: messages.join(' • ') }) } catch { /* in-app notice remains */ }
    }
  }, [say, update])

  const enabled = prefs.reminders.length > 0
  useEffect(() => {
    if (!enabled) return
    let disposed = false, busy = false, checked = 0
    const tick = async () => {
      if (disposed || document.hidden) return
      const now = Date.now()
      const { pending, due } = splitReminders(current.current.reminders, now)
      if (pending.length !== current.current.reminders.length) {
        update({ reminders: pending })
        publish(due.map(reminderMessage))
      }
      if (busy || now - checked < 45000) return
      const soon = pending.filter(r => r.tripId && r.due - now < 30 * 60000)
      if (!soon.length) return
      checked = now
      busy = true
      const changes = new Map(await Promise.all(soon.map(async r => [r, await refreshTrip(r)])))
      busy = false
      if (disposed || document.hidden) return
      // An item the user removed or replaced while fetching must not reappear.
      update(p => ({ reminders: p.reminders.map(r => changes.get(r) || r) }))
    }
    const timer = setInterval(tick, 5000)
    document.addEventListener('visibilitychange', tick)
    tick()
    return () => { disposed = true; clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [enabled, update, publish])

  const seen = useRef(new Set())
  useEffect(() => {
    if (!prefs.service || document.hidden || nearby.error || !prefs.lines.length) return
    const messages = new Set()
    for (const l of prefs.lines) {
      const stop = nearby.stops.find(s => stopKey(s) === stopKey(l.stop))
      for (const x of stop?.times || []) {
        if (x.saved || lineKey(x) !== l.key) continue
        const d = depInfo(x)
        if (d.m < 0 || d.m > 60) continue
        const prefix = l.name + ' · ' + l.stop.name + ' · '
        const notices = (x.place.alerts || []).map(a => [a.headerText, a.headerText])
        if (d.cancelled || d.late >= 5) {
          const key = x.tripId + (d.cancelled ? '/cancel' : '/delay')
          notices.push([key, fmtTime(d.sched || d.dep) + ' · ' + (d.cancelled ? t('Cancelled') : t('Delayed +{n} min', { n: d.late }))])
        }
        for (const [id, message] of notices) {
          if (!message || seen.current.has(l.id + id)) continue
          seen.current.add(l.id + id)
          messages.add(prefix + message)
        }
      }
    }
    publish([...messages].slice(0, 5))
  }, [prefs.service, prefs.lines, nearby.stops, nearby.error, publish])
}
