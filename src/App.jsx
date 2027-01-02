import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import { get, clearApiCache } from './api.js'
import { More as MoreMenu } from './more/More.jsx'
import { useTravel, useReminders } from './more/useTravel.js'
import { STORE, clearTimetables, planParams, point, remember, speed, stopKey, withinPreferences } from './more/travel.js'
import { t, setLang } from './i18n.js'
import { useStrikes } from './live/useStrikes.js'
import { useLiveTrip } from './live/useLiveTrip.js'
import { pointAt, makeLine, stopDistances } from './live/geo.js'
import { TH } from './live/engine.js'
import { applyRomeFeed, depInfo, freshFeed, groupTimes, occupancyLabel, tripStart } from './departures.js'
import { diag } from './live/rt.js'
import { rt, stat } from './live/instance.js'
import { I, Glyph } from './icons.jsx'
import { GLYPH, STOPK } from './glyphs.js'
import { addLayers, STYLES, showRoute, clearRoute, fitPts, fc, el, marker, reduced, vehEl } from './mapkit.js'
import { CATS, CAT_COLOR, MODE_OF, modeCat, lineColor, onColor, lineName, nice, hav, walkMin, setUnits, fmtTime, fmtDay, minutesUntil, romeHour, decode, ld, sv, nearestCity, bearing, stopCat, stopCats, guessCats, shortOperator, isNight, isMetroCode, delayMin, timeTone } from './util.js'

const CFG = { RADIUS: 2000, REFRESH: 20,
  // [how many, max metres] of the nearest stops to keep for every transport type
  PICK: { bus: [6, 600], metro: [3, 1800], train: [2, 2000], tram: [2, 1000], ferry: [1, 2000], other: [1, 1000] }, VEH: 20, CENTER: [41.8902, 12.4922] }
const contact = window.APP_CONFIG?.contact?.endsWith('@example.com') ? '' : window.APP_CONFIG?.contact || ''
const CITIES = [
  { n: 'Rome', lat: 41.9028, lon: 12.4964, ops: [['ATAC', 'https://www.atac.roma.it'], ['Trenitalia', 'https://www.trenitalia.com']] },
  { n: 'Milan', lat: 45.4642, lon: 9.19, ops: [['ATM', 'https://www.atm.it'], ['Trenitalia', 'https://www.trenitalia.com']] },
  { n: 'Naples', lat: 40.8518, lon: 14.2681, ops: [['ANM', 'https://www.anm.it'], ['EAV', 'https://www.eavsrl.it']] },
  { n: 'Turin', lat: 45.0703, lon: 7.6869, ops: [['GTT', 'https://www.gtt.to.it'], ['Trenitalia', 'https://www.trenitalia.com']] },
  { n: 'Genoa', lat: 44.4056, lon: 8.9463, ops: [['AMT Genova', 'https://www.amt.genova.it'], ['Trenitalia', 'https://www.trenitalia.com']] },
  { n: 'Catania', lat: 37.5079, lon: 15.087, ops: [['AMT Catania', 'https://www.amt.ct.it'], ['FCE Circumetnea', 'https://www.circumetnea.it']] },
]
const NAV = [['home', 'dirs', 'Directions'], ['nearby', 'loc', 'Stations'], ['lines', 'lines', 'Lines'], ['tickets', 'ticket', 'Tickets'], ['more', 'more', 'More']]

/* ---------- small pieces ---------- */
const Chip = ({ name, color, mode, sm, src }) => {
  const c = lineColor(color, mode), cat = modeCat(mode), Ic = I[cat] || I.bus, n = lineName(name)
  const chip = <span className={'lc' + (sm ? ' sm' : '')} style={{ background: '#' + c, color: onColor(c) }}>{!sm && !(cat === 'metro' && isMetroCode(n)) && <Ic />}{n}</span>
  if (!isNight(name, mode, src)) return chip
  return <span className="lcw">{chip}<span className="moon" role="img" aria-label={t('Night bus')} title={t('Night bus')}><I.moon /></span></span>
}
const Roll = ({ k, children, cls }) => <b key={k} className={'roll ' + (cls || '')}>{children}</b>

function Delay({ sched, actual, rt, cancelled }) {
  if (cancelled) return <span className="delay cx">{t('Cancelled')}</span>
  if (!rt) return null
  const m = delayMin(sched || actual, actual)
  return m >= 1 ? <span className={'delay ' + (m >= 5 ? 'late' : 'warn')}>{t('Delayed +{n} min', { n: m })}</span>
    : m <= -1 ? <span className={'delay early' + (m <= -5 ? ' big' : '')}><I.clock />{t('{n} min early', { n: -m })}</span>
    : <span className="delay ok">{t('On time')}</span>
}
// the departure a passenger can actually take next (cancelled ones are skipped)
const nextOf = (list) => list.find((y) => !depInfo(y).cancelled)
const byNext = (groups) => [...groups].sort((a, b) => { const at = (g) => { const y = nextOf(g); return y ? +new Date(depInfo(y).dep) : Infinity }; return at(a) - at(b) })
const DepartureDisplay = createContext('both')
function When({ x }) {
  const display = useContext(DepartureDisplay)
  const { dep, sched, rt, gps, cancelled, m, tone, late } = depInfo(x), far = m >= 60
  const live = !cancelled && (rt || gps)
  const absolute = display === 'clock' || (far && display === 'both')
  const framed = live || (!cancelled && m > 0 && !far)
  const colour = tone === 'now' && !live ? '' : tone
  return (
    <span className="tm">
      <span className={'minutes ' + colour + (framed ? ' framed' : '') + (display === 'clock' ? ' absolute' : '')}>
        {live && <I.live />}
        {cancelled ? <s>{fmtTime(sched || dep)}</s> : absolute ? fmtTime(dep) : m <= 0 ? <Roll k="n">{t('now')}</Roll> : <><Roll k={m}>{m}</Roll><small>{t('min')}</small></>}
      </span>
      {!cancelled && display === 'both' && <span className="clock">
        <span>{t(rt ? 'est' : 'sched')}{!far && ' ' + fmtTime(dep)}</span>
        {late !== 0 && <span>{t('sched')} <s>{fmtTime(sched)}</s></span>}
      </span>}
    </span>
  )
}
const STATION_CATS = ['metro', 'train', 'ferry']                    // stations (many platforms) are grouped; bus/tram poles are exact
const isStationLike = (cats) => cats.some((c) => STATION_CATS.includes(c))
const sameStop = (a, b) => a === b || (!String(b).includes('_') && String(a).endsWith('_' + b))
// Only departures where a passenger can really get on at THIS stop: no terminus arrivals, no drop-off-only,
// and (for bus/tram poles) nothing that belongs to a neighbouring pole of the same stop group (other side of the road, other direction).
const boardable = (rows, s) => (rows || []).filter((x) => x.place?.departure && x.place.pickupType !== 'NOT_ALLOWED' && x.pickupDropoffType !== 'NOT_ALLOWED' && (!s.exact || !x.place.stopId || sameStop(x.place.stopId, s.stopId)))
// ---- Rome buses and trams: official Roma Mobilità live data on the departure list (only when APP_CONFIG.rtProxy is set) ----
// A row changes only when the official feed carries the very same trip id. Anything unmatched stays exactly as Transitous sent it.
const inRome = (s) => s.lat > 41.6 && s.lat < 42.2 && s.lon > 12.2 && s.lon < 12.9
const feedCache = new Map()
function readFeed(kind, params) {
  const key = kind + JSON.stringify(params)
  const hit = feedCache.get(key)
  if (hit && hit.until > Date.now()) return hit.promise
  if (feedCache.size > 48) feedCache.delete(feedCache.keys().next().value)
  const entry = { until: Date.now() + 20000, promise: rt.get(kind, params) }
  feedCache.set(key, entry)
  return entry.promise
}

async function withRomeLive(rows, s) {
  if (!window.APP_CONFIG?.rtProxy || !inRome(s)) return rows
  const stop = x => String(x.place.stopId || '').split('_').pop()
  const wanted = x => ['bus', 'tram'].includes(modeCat(x.mode)) && x.tripId && (!x.routeId || x.routeId.startsWith('it-Lazio-Rome_')) && Math.abs(minutesUntil(x.place.departure)) <= 90
  const ids = [...new Set(rows.filter(wanted).map(stop).filter(Boolean))].slice(0, 4)
  if (!ids.length) return rows
  const [vehicles, ...updates] = await Promise.all([readFeed('vehicles', { all: '1' }), ...ids.map(stop => readFeed('trips', { stop }))])
  return rows.map(x => wanted(x) ? applyRomeFeed(x, vehicles, updates[ids.indexOf(stop(x))]) : x)
}

async function stopRows(s, n, ttl = 15, end = 0) {
  const params = { stopId: stopKey(s), n: s.exact ? Math.min(60, n * 2) : n }
  if (end) Object.assign(params, { n: 60, time: new Date(end - 1000).toISOString(), direction: 'EARLIER' })
  const r = await get('/api/v1/stoptimes', params, { ttl })
  return boardable(r.stopTimes, s).map(x => ({ ...x, checkedAt: Date.now() }))
}

const savedRows = rows => rows?.map(x => ({ ...x, saved: true, realTime: false, gpsAt: null, occupancy: null }))
const savedStops = stops => stops.map(s => ({ ...s, times: savedRows(s.times) }))
const slimRow = (x) => ({ place: { stopId: x.place?.stopId, departure: x.place?.departure, arrival: x.place?.arrival, scheduledDeparture: x.place?.scheduledDeparture, track: x.place?.track, scheduledArrival: x.place?.scheduledArrival, pickupType: x.place?.pickupType, cancelled: x.place?.cancelled }, saved: true, cancelled: x.cancelled || x.tripCancelled, routeId: x.routeId, agencyId: x.agencyId, displayName: x.displayName, routeShortName: x.routeShortName, tripShortName: x.tripShortName, headsign: x.headsign, tripTo: x.tripTo && { name: x.tripTo.name }, tripFrom: x.tripFrom && { stopId: x.tripFrom.stopId, departure: x.tripFrom.departure, scheduledDeparture: x.tripFrom.scheduledDeparture }, agencyName: x.agencyName, tripId: x.tripId, routeColor: x.routeColor, routeType: x.routeType, routeLongName: x.routeLongName, mode: x.mode })
const cacheGet = (k) => { const c = ld(k, null); return c && Date.now() - c.t < 12 * 3600e3 ? c : null }   // last good copy for tunnels / metro / bad signal
// Departure board row: line number | destination, operator, status | next time (largest) ... then the later times underneath
function DepRow({ list, onOpen, i = 0, next = false }) {
  const x = nextOf(list) || list[0], p = x.place || {}, name = x.displayName || x.routeShortName || x.tripShortName, cat = modeCat(x.mode)
  const { sched, dep, rt, cancelled, gps, start } = depInfo(x)
  const occupancy = gps && occupancyLabel(x.occupancy)
  const origin = start > Date.now() && start < Date.parse(dep) && start - Date.now() < 24 * 3600000
  const later = list.filter((y) => y !== x).slice(0, 3)
  const sub = [shortOperator(x.agencyName), p.track && `${t('Platform')} ${p.track}`].filter(Boolean).join(' · ')
  return (
    <button className={'dep svc' + (cat === 'train' || cat === 'ferry' ? ' compact' : '') + (next ? ' is-next' : '') + (cancelled ? ' cancelled' : '')} style={{ '--i': i }} disabled={!x.tripId} onClick={() => onOpen(x)}>
      <span className="sr-main">
        <span className="sr-line"><Chip name={name} color={x.routeColor} mode={x.mode} src={x} /></span>
        <span className="hd">
          <span className="hn">{nice(x.headsign || x.tripTo?.name || '')}</span>
          {sub && <small className="sub">{sub}</small>}
        </span>
        <When x={x} />
      </span>
      <span className="sr-status">
        {next && <span className="st next">{t('Next')}</span>}
        {!cancelled && <span className="st">{(rt || gps) && <I.live />}{t(x.saved ? 'Saved' : gps ? 'LIVE GPS' : rt ? 'Live' : 'Scheduled')}</span>}
        <Delay sched={sched} actual={dep} rt={rt} cancelled={cancelled} />
        {occupancy && !cancelled && <span className="st">{t(occupancy)}</span>}
        {origin && !cancelled && <span className="origin-time">{t('Starts at {time}', { time: fmtTime(start) })}</span>}
      </span>
      {later.length > 0 && <span className="sr-next"><span className="lbl">{t('Then')}</span>{later.map((y, k) => {
        const d = depInfo(y), tone = d.tone === 'now' ? 'tx now' : d.tone
        return <span key={k} className={'slot ' + tone}>{d.rt && !d.cancelled && <I.live />}{d.cancelled ? <><s>{fmtTime(d.sched || d.dep)}</s><em>{t('Cancelled')}</em></> : <>{fmtTime(d.dep)}{d.late >= 1 && <em>+{d.late}</em>}</>}</span>
      })}</span>}
    </button>
  )
}
function Modes({ cats, value, onChange }) {
  return (
    <div className="chips" role="group">
      {CATS.filter((c) => c === 'all' || cats.has(c)).map((c) => { return <button key={c} className="chp" aria-pressed={value === c} onClick={() => onChange(c)}>{c !== 'all' && (() => { const Ic = I[c]; return <Ic /> })()}{t(c === 'all' ? 'All' : c[0].toUpperCase() + c.slice(1))}</button> })}
    </div>
  )
}
const stopColor = (c) => (c === 'bus' ? '#D92D20' : '#' + CAT_COLOR[c]) // bus stops are red; the line chips keep their own colour
const StopIcon = ({ cat }) => <Glyph k={STOPK[cat] || 'busstop'} />
const Skel = ({ n = 3 }) => <div className="skels" aria-busy="true">{Array.from({ length: n }, (_, i) => <div key={i} className="skrow" style={{ '--i': i }}><span className="sk sk-chip" /><span className="sk-col"><span className="sk sk-l1" /><span className="sk sk-l2" /></span><span className="sk sk-t" /></div>)}</div>
function NetBanner({ slow, error, cached, gpsSlow, onRetry, onLocate }) {
  if (!slow && !error && !gpsSlow) return null
  const msg = error ? (cached ? t('Offline: showing saved data from {t}', { t: fmtTime(cached) }) : t("Can't reach live data.")) : gpsSlow ? t('Still finding your location…') : t('Slow connection…')
  return <div className={'netbar' + (error ? ' warn' : '')} role="status"><span>{msg}</span><button onClick={error || !gpsSlow ? onRetry : onLocate}>{t('Retry')}</button></div>
}

/* ---------- main ---------- */
// Animate copies outside the splash so the iris mask cannot clip them.
function flyFromLogo() {
  const arrow = document.querySelector('.splash .sp-mark .ic')
  const word = document.querySelector('.splash .sp-word')
  const route = document.querySelector('.splash .sp-route')
  // Full-screen mobile tabs show their own header and hide the map's top bar.
  const wm = document.querySelector('.pagehead .logo .wm') || document.querySelector('.topbar .logo .wm')
  const lines = document.querySelector('.nav button[data-k="lines"]')
  const icon = lines?.querySelector('i .ic')
  if (!arrow?.animate || !word || !route) return

  // An early tap can catch the mobile header partway through its entrance.
  wm?.closest('.screen')?.getAnimations?.().find(a => a.animationName === 'fi')?.finish()

  // Restore the real header and icon even if an animation is suspended.
  const play = (target, frames, opts, cleanup) => {
    let animation, expiry
    const done = () => { clearTimeout(expiry); cleanup?.() }
    try {
      animation = target.animate(frames, opts)
      animation.finished.then(done, done)
      expiry = setTimeout(() => {
        animation.cancel?.()
        done()
      }, (opts.delay || 0) + opts.duration + 150)
      return animation
    } catch {
      animation?.cancel?.()
      done()
      return false
    }
  }

  const fly = (el, frames, opts, header) => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    const keyframes = frames(r)
    const c = el.cloneNode(true)
    c.classList.add('flyer')
    c.setAttribute('aria-hidden', 'true')
    Object.assign(c.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })
    document.body.appendChild(c)
    let observer
    const flight = play(c, keyframes, { fill: 'forwards', ...opts }, () => {
      observer?.disconnect()
      c.remove()
    })
    if (!flight) return false
    el.style.visibility = 'hidden'
    if (header && flight.effect?.setKeyframes) {
      observer = new MutationObserver(() => flight.effect.setKeyframes(frames(r)))
      observer.observe(header, { childList: true })
    }
    return true
  }

  fly(arrow, r => [
    { transform: 'none', color: '#fff' },
    { transform: 'translateY(16px) scale(.9)', color: '#16B37E', offset: .22 },
    { transform: `translateY(${-r.bottom - 60}px) scale(1.5)`, color: '#16B37E' },
  ], { duration: 780, easing: 'cubic-bezier(.5,0,.6,1)' })

  const land = (el, target, delay = 0) => {
    const dest = target?.getBoundingClientRect()
    if (!dest?.width || !dest.height) return false
    // On desktop the map warning can appear or clear above the logo mid-flight.
    // offsetTop tracks that layout change without counting the header's slide.
    const bar = target.closest('.brandbar')
    const initialTop = bar?.offsetTop
    return fly(el, r => {
      const x = dest.left + dest.width / 2 - (r.left + r.width / 2)
      const shift = bar ? bar.offsetTop - initialTop : 0
      const y = dest.top + shift + dest.height / 2 - (r.top + r.height / 2)
      const k = dest.width / r.width
      const end = `translate(${x}px,${y}px) scale(${k},${el === word ? k : .7})`
      if (el === word) return [
        { transform: 'none', opacity: 1 },
        { transform: end, opacity: 1, offset: .88 },
        { transform: end, opacity: 0 },
      ]
      return [
        { transform: 'none', opacity: 1 },
        { transform: `translate(${x * .45}px,${y * .5}px) scale(${(1 + k) / 2},1.3)`, opacity: 1, offset: .5 },
        { transform: end, opacity: 1, offset: .85 },
        { transform: end, opacity: 0 },
      ]
    }, { duration: 850, delay, easing: 'cubic-bezier(.65,0,.25,1)' }, bar?.parentElement)
  }
  if (land(word, wm)) {
    play(wm, [{ opacity: 0 }, { opacity: 0, offset: .8 }, { opacity: 1 }], { duration: 900 })
    play(wm.closest('.logo'), [{ scale: 1 }, { scale: 1.1, offset: .4 }, { scale: 1 }], { delay: 760, duration: 420, easing: 'ease-out' })
  }
  const delay = 90
  if (land(route, icon, delay)) {
    play(icon, [
      { opacity: 0, scale: .4 },
      { opacity: 0, scale: .4, offset: .68 },
      { opacity: 1, scale: 1.3, offset: .86 },
      { opacity: 1, scale: 1 },
    ], { duration: delay + 1000 })
    play(lines.querySelector('span'), [
      { transform: 'none' },
      { transform: 'scale(1.2)', color: '#16B37E', offset: .4 },
      { transform: 'none' },
    ], { delay: delay + 700, duration: 420, easing: 'ease-out' })
  }
}

function Splash({ onOut, onDone }) {
  const [out, setOut] = useState(false), done = useRef(false)
  const leave = () => {
    if (done.current) return
    done.current = true
    const skipMotion = reduced()
    // Dismiss the splash even if the browser cannot start a logo animation.
    setTimeout(onDone, skipMotion ? 120 : 650)
    if (!skipMotion) {
      try { flyFromLogo() } catch { /* Continue with the CSS transition. */ }
    }
    setOut(true)
    onOut()
  }
  useEffect(() => { const id = setTimeout(leave, reduced() ? 400 : 1900); return () => clearTimeout(id) }, [])
  return (
    <div className={'splash' + (out ? ' out' : '')} onClick={leave} aria-hidden="true">
      <div className="sp-amb"><i /><i /><i /></div>
      <div className="sp-card">
        <div className="sp-mark"><I.nav /><span className="sp-shine" /></div>
        <div className="sp-word"><b>Go</b>Italia</div>
        <svg className="sp-route" viewBox="0 0 240 30" aria-hidden="true"><path className="sp-line" d="M10 15C52 2 80 28 120 15S190 2 230 15" /><circle cx="10" cy="15" r="5" /><circle cx="120" cy="15" r="5" /><circle cx="230" cy="15" r="5" /></svg>
      </div>
    </div>
  )
}

export default function App() {
  const [lang, setL] = useState(() => ld('lang', /^it/i.test(navigator.language) ? 'it' : 'en'))
  setLang(lang)
  const [theme, setTheme] = useState(() => ld('theme', 'system'))
  const [sysDark, setSysDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  const dark = theme === 'dark' || theme === 'night' || (theme === 'system' && sysDark)
  const [tab, setTab] = useState('home')
  const [stack, setStack] = useState([])
  const [dir, setDir] = useState('fade')
  const [me, setMe] = useState(null)
  const [mapUnavailable, setMapUnavailable] = useState(false)
  const [onboard, setOnboard] = useState(() => !ld('onboarded', false))
  const [nearby, setNearby] = useState(() => { const c = cacheGet('cache.nearby'); return c ? { stops: savedStops(c.stops), loading: true, error: null, updated: c.t, cached: c.t, center: c.center } : { stops: [], loading: true, error: null, updated: 0 } })
  const [filter, setFilter] = useState('all')
  const [stTab, setStTab] = useState('near')
  const [favStops, setFavStops] = useState(() => ld('favStops', []))
  const [favs, setFavs] = useState(() => ld('favs', {}))
  const [pref, setPref] = useState(() => ld('pref', 'fast'))
  const [alerts, setAlerts] = useState([])
  const [plan, setPlan] = useState({ from: null, to: null, mode: 'now', value: '', res: null, loading: false, err: '' })
  const [snap, setSnap] = useState(1)
  const [H, setH] = useState(() => window.innerHeight)
  const [base, setBase] = useState(158)
  const [laid, setLaid] = useState(false)
  const sheetEl = useRef(null), probeEl = useRef(null)
  const [wide, setWide] = useState(window.innerWidth >= 900)
  const [toast, setToast] = useState('')
  const [tripLive, setTripLive] = useState(false)
  const [slow, setSlow] = useState(false), [gpsWait, setGpsWait] = useState(false), [gpsSlow, setGpsSlow] = useState(false)
  const [boot, setBoot] = useState(0)   // 0 launch animation, 1 app entering, 2 done
  const [estPos, setEstPosState] = useState(() => ld('estPos', true))
  const [user, setUserState] = useState(() => ld('user', null))

  const appEl = useRef(null), mapEl = useRef(null), map = useRef(null), ready = useRef(false)
  const meRef = useRef(null), mk = useRef({}), sheetPx = useRef(0)
  const screen = stack[stack.length - 1] || { t: tab }

  useLayoutEffect(() => { const body = document.getElementById('body'); if (body) body.scrollTop = 0 }, [screen.t, screen.panel, screen.ref?.tripId, screen.s?.stopId])
  useEffect(() => { document.documentElement.lang = lang }, [lang])
  const [, refreshClock] = useState(0)
  useEffect(() => {
    const clock = () => { if (!document.hidden) refreshClock(n => n + 1) }
    const timer = setInterval(clock, 10000)
    document.addEventListener('visibilitychange', clock)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', clock) }
  }, [])

  const push = (s) => { if (s.t === 'trip' || s.t === 'detail') setSnap(1); setDir('fwd'); setStack((a) => [...a, s]) }
  const pop = () => { setDir(screen.panel === 'strikes' && screen.category ? 'fade' : 'back'); setStack((a) => a.slice(0, -1)) }
  const goTab = (k) => { setDir('fade'); setStack([]); setTab(k); if (k === 'home' || k === 'nearby') setSnap((s) => Math.max(s, 1)) }
  const saveUser = (u) => { setUserState(u); sv('user', u) }
  const signOut = () => { saveUser(null); say(t('Signed out')) }
  const snapshot = () => ({ favs, favStops, pref, lang, theme })
  async function syncDown(u) {
    if (!SB || !u?.token) return
    try {
      const r = await sbFetch(`/rest/v1/user_data?select=data&user_id=eq.${u.id}`, { method: 'GET', token: u.token })
      const d = r[0]?.data; if (!d) return
      if (d.favs) { setFavs(d.favs); sv('favs', d.favs) } if (d.favStops) { setFavStops(d.favStops); sv('favStops', d.favStops) } if (d.pref) { setPref(d.pref); sv('pref', d.pref) }
    } catch { /* optional */ }
  }
  useEffect(() => { // cloud backup of favourites/settings (only when signed in with a cloud account)
    if (!SB || !user?.cloud) return
    const id = setTimeout(() => sbFetch('/rest/v1/user_data?on_conflict=user_id', { token: user.token, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { user_id: user.id, data: snapshot() } }).catch(() => {}), 1500)
    return () => clearTimeout(id)
  }, [favs, favStops, pref, user])
  const toastTimer = useRef()
  const say = useCallback((m, duration = 2400) => {
    clearTimeout(toastTimer.current)
    setToast({ text: m, alert: duration > 2400 })
    toastTimer.current = setTimeout(() => setToast(''), duration)
  }, [])
  const [prefs, update] = useTravel(say)
  setUnits(speed[prefs.pace], prefs.clock)
  useReminders(prefs, update, nearby, say)
  const mapDark = prefs.mapStyle === 'auto' ? dark : prefs.mapStyle === 'dark'
  const darkRef = useRef(mapDark); darkRef.current = mapDark
  const precise = useRef(prefs.precise); precise.current = prefs.precise

  /* layout + theme */
  useLayoutEffect(() => {
    const r = () => { setH(appEl.current.clientHeight); setWide(window.innerWidth >= 900); setBase(parseFloat(getComputedStyle(probeEl.current).bottom) || 0) }
    r(); requestAnimationFrame(() => setLaid(true)); window.addEventListener('resize', r); window.visualViewport?.addEventListener('resize', r)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)'), f = (e) => setSysDark(e.matches)
    mq?.addEventListener?.('change', f)
    return () => { window.removeEventListener('resize', r); window.visualViewport?.removeEventListener('resize', r); mq?.removeEventListener?.('change', f) }
  }, [])
  useEffect(() => { const night = theme === 'night'; document.documentElement.dataset.theme = dark ? 'dark' : 'light'; document.documentElement.toggleAttribute('data-night', night); document.querySelector('meta[name=theme-color]')?.setAttribute('content', night ? '#000000' : dark ? '#0B0F0D' : '#0B6B4F') }, [dark, theme])
  const snaps = useMemo(() => { const a = Math.max(0, H - base); return [Math.round(a * 0.34), Math.round(a * 0.6), Math.max(Math.round(a * 0.6), a - 78)] }, [H, base])
  const FULLS = ['home', 'lines', 'tickets', 'more', 'plan', 'place', 'signin', 'signup', 'profile', 'livestatus']
  const full = !wide && FULLS.includes(screen.t)
  const fullRef = useRef(false); fullRef.current = full
  const sheetH = wide ? 0 : full ? H - base : snaps[snap]
  sheetPx.current = sheetH
  const baseRef = useRef(158), topEl = useRef(null); baseRef.current = base
  const flyVis = (ll, zoom) => {
    const m = map.current; if (!m) return
    const topH = (topEl.current?.offsetHeight || 0) + 6
    const off = wide ? [210, 0] : fullRef.current ? [0, 0] : [0, (topH - sheetPx.current - baseRef.current) / 2]
    m.flyTo({ center: ll, zoom, offset: off, duration: reduced() ? 0 : 900 })
  }
  const pad = () => {
    const top = (topEl.current?.offsetHeight || 70) + 18
    if (wide) return { top, bottom: 60, left: 450, right: 60 }
    const bottom = sheetPx.current + baseRef.current + 20
    const scale = Math.min(1, Math.max(0, H - 80) / (top + bottom))
    return { top: Math.floor(top * scale), bottom: Math.floor(bottom * scale), left: 28, right: 28 }
  }

  /* map */
  const mapPos = useRef(CFG.CENTER)
  useEffect(() => {
    let m
    try { m = new maplibregl.Map({ container: mapEl.current, style: STYLES[mapDark ? 'dark' : 'light'][0], center: [CFG.CENTER[1], CFG.CENTER[0]], zoom: 13.5, attributionControl: false }) } catch { setMapUnavailable(true); return }
    m.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: `<a href="https://transitous.org/sources" target="_blank" rel="noreferrer">Transitous</a>${contact ? ' · ' + contact : ''}` }), 'bottom-left')
    const fold = () => { const b = m.getContainer().querySelector('.maplibregl-ctrl-attrib'); b?.classList.remove('maplibregl-compact-show'); b?.removeAttribute('open') }
    m.on('load', fold); m.on('resize', fold); m.on('style.load', fold); const foldTimer = setTimeout(fold, 400)
    map.current = m
    let fb = 0
    m.on('style.load', () => { clearTimeout(fb); setMapUnavailable(false); addLayers(m, darkRef.current); ready.current = true; loadStopsLayer() })
    m.on('error', (e) => { if (!ready.current && !e.sourceId) {
      if (!fb) fb = setTimeout(() => m.setStyle(STYLES[darkRef.current ? 'dark' : 'light'][1]), 0)
      else setMapUnavailable(true)
    } })
    m.on('click', 'stops', (e) => { const p = e.features[0].properties; const ex = p.exact === true || p.exact === 'true'; push({ t: 'stop', s: { stopId: p.id, parentId: ex ? undefined : p.id, exact: ex, name: p.name, lat: +p.lat, lon: +p.lon } }) })
    m.on('moveend', () => { const c = m.getCenter(); mapPos.current = [c.lat, c.lng]; clearTimeout(loadStopsLayer.tm); loadStopsLayer.tm = setTimeout(loadStopsLayer, 500) })
    return () => { ready.current = false; clearTimeout(foldTimer); clearTimeout(fb); clearTimeout(loadStopsLayer.tm); m.remove(); map.current = null }
  }, [])
  useEffect(() => { // theme change -> restyle
    const m = map.current; if (!m || !m.isStyleLoaded()) return
    ready.current = false; m.setStyle(STYLES[mapDark ? 'dark' : 'light'][0])
  }, [mapDark])
  useEffect(() => { map.current?.resize() }, [wide])

  /* my location */
  const locate = useCallback((fly = true) => new Promise((res) => {
    if (!navigator.geolocation) return res(null)
    setGpsWait(true)
    navigator.geolocation.getCurrentPosition((p) => {
      setGpsWait(false); const c = [p.coords.latitude, p.coords.longitude]; meRef.current = c; setMe(c)
      if (fly && map.current) flyVis([c[1], c[0]], 15.5)
      res(c)
    }, () => { setGpsWait(false); res(null) }, { enableHighAccuracy: precise.current, timeout: 9000, maximumAge: 20000 })
  }), [])
  useEffect(() => {
    if (!me || !map.current) return
    mk.current.me?.remove()
    mk.current.me = marker(map.current, el('mk-me', '<i></i>'), me[0], me[1])
  }, [me])
  useEffect(() => {
    if (onboard) return
    if (ld('useLocation', false)) locate(true).then(c => loadNearby(c || CFG.CENTER))
    else loadNearby(CFG.CENTER)
  }, [onboard])
  const findMe = async () => {
    const c = await locate(true)
    if (c) { sv('useLocation', true); loadNearby(c) }
    else say(t('Location unavailable. Choose a stop on the map.'))
  }

  /* nearby stops + departures */
  const nbReq = useRef(0)
  const loadNearby = useCallback(async (center, silent) => {
    center = center || meRef.current || mapPos.current
    const id = ++nbReq.current
    setNearby((n) => ({ ...n, loading: true, error: null, center }))
    const R = CFG.RADIUS, dLa = R / 111320, dLo = R / (111320 * Math.cos((center[0] * Math.PI) / 180))
    try {
      const raw = await get('/api/v1/map/stops', { min: `${center[0] - dLa},${center[1] - dLo}`, max: `${center[0] + dLa},${center[1] + dLo}` }, { ttl: 300 })
      if (id !== nbReq.current) return
      const groups = new Map()
      for (const s of raw) {
        const d = hav(center, [s.lat, s.lon]); if (d > R) continue
        const sc = s.modes?.length ? stopCats(s.modes) : guessCats(s.name), station = isStationLike(sc)
        const key = station ? s.parentId || nice(s.name).toLowerCase() : s.stopId, g = groups.get(key)
        if (!g) groups.set(key, { ...s, distance: d, key, exact: !station, modes: [...(s.modes || [])] })
        else { g.modes = [...new Set([...g.modes, ...(s.modes || [])])]; if (d < g.distance) Object.assign(g, { lat: s.lat, lon: s.lon, distance: d, stopId: s.stopId, name: s.name }) }
      }
      const all = [...groups.values()].map((g) => ({ ...g, cats: g.modes.length ? stopCats(g.modes) : guessCats(g.name) })).sort((a, b) => a.distance - b.distance)
      // keep the nearest few stops of EVERY transport type (bus, metro, train, tram, ferry), not just the closest ones
      const picked = new Map()
      for (const [cat, [n, max]] of Object.entries(CFG.PICK)) all.filter((g) => g.cats.includes(cat) && g.distance <= max).slice(0, n).forEach((g) => picked.set(g.key, g))
      if (!picked.size) all.slice(0, 8).forEach((g) => picked.set(g.key, g))
      const byDist = [...picked.values()].sort((a, b) => a.distance - b.distance).slice(0, 14)
      const firsts = ['bus', 'metro', 'train', 'tram', 'ferry', 'other'].map((c) => byDist.find((g) => g.cats.includes(c))).filter(Boolean)
      const list = [...new Set([...firsts, ...byDist])]
      const results = await Promise.all(list.map(async (s) => {
        const n = s.cats.length === 1 && s.cats[0] === 'bus' ? 14 : 30
        try {
          const times = await stopRows(s, n)
          if (id !== nbReq.current) return { ...s, n, times: null }
          if (!silent) setNearby(old => {
            if (old.center !== center || old.updated) return old
            const stops = old.stops.filter(x => list.some(v => v.key === x.key) && x.key !== s.key)
            stops.push({ ...s, n, times })
            return { ...old, stops: stops.sort((a,b) => list.findIndex(v => v.key === a.key) - list.findIndex(v => v.key === b.key)) }
          })
          return { ...s, n, times }
        } catch { return { ...s, n, times: null } }
      }))
      if (id !== nbReq.current) return
      if (results.length && results.every((r) => r.times === null)) throw new Error('all failed')
      const al = new Map()
      results.forEach((r) => (r.times || []).forEach((x) => (x.place?.alerts || []).forEach((a) => a.headerText && al.set(a.headerText, a))))
      setAlerts([...al.values()])
      setNearby({ stops: results, loading: false, error: null, updated: Date.now(), cached: 0, center })
      enrich(results, id)
      sv('cache.nearby', { t: Date.now(), center, stops: results.filter((x) => x.times).slice(0, 12).map((x) => ({ ...x, times: x.times.slice(0, 24).map(slimRow) })) })
    } catch (e) { if (id === nbReq.current) setNearby((n) => { if (n.stops.length) return { ...n, stops: savedStops(n.stops), loading: false, error: e.message || 'error', cached: n.cached || n.updated }; const c = cacheGet('cache.nearby'); return c ? { stops: savedStops(c.stops), loading: false, error: e.message || 'error', updated: c.t, cached: c.t, center: c.center } : { ...n, loading: false, error: e.message || 'error' } }) }
  }, [])
  function enrich(stops, id) {
    for (const s of stops) {
      if (!s.times?.length || !inRome(s)) continue
      withRomeLive(s.times, s).then(times => {
        if (id !== nbReq.current || times === s.times) return
        setNearby(old => ({ ...old, stops: old.stops.map(x => x.key === s.key && x.times === s.times ? { ...x, times } : x) }))
      }).catch(() => {}) // The scheduled board remains available on provider errors.
    }
  }
  useEffect(() => {
    if (onboard) return
    const refresh = () => {
      if (!document.hidden && !nbRef.current.loading && ['home', 'nearby', 'lines', 'strikeMenu'].includes(scrRef.current)) loadNearby(nbRef.current.center, true)
    }
    const id = setInterval(refresh, prefs.saver ? 180000 : 90000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', refresh) }
  }, [onboard, loadNearby, prefs.saver])
  useEffect(() => { if (!nearby.loading) { setSlow(false); return } const id = setTimeout(() => setSlow(true), 7000); return () => clearTimeout(id) }, [nearby.loading])
  useEffect(() => { if (!gpsWait) { setGpsSlow(false); return } const id = setTimeout(() => setGpsSlow(true), 7000); return () => clearTimeout(id) }, [gpsWait])
  const nbRef = useRef(nearby); nbRef.current = nearby
  const strikeMenu = screen.t === 'more' && (!screen.panel || screen.panel === 'strikes')
  const scrRef = useRef(screen.t); scrRef.current = strikeMenu ? 'strikeMenu' : screen.t
  useEffect(() => {
    const current = nbRef.current
    if (strikeMenu && !onboard && !current.loading && Date.now() - current.updated > 90000) loadNearby(current.center, true)
  }, [strikeMenu, onboard, loadNearby])
  useEffect(() => {
    if (onboard) return
    let busy = false, disposed = false
    const timer = setInterval(async () => {
      const current = nbRef.current, id = nbReq.current
      if (busy || document.hidden || current.loading || current.error || !['home', 'nearby'].includes(scrRef.current)) return
      busy = true
      const fresh = await Promise.all(current.stops.slice(0, 4).map(async s => {
        try { return { ...s, times: await stopRows(s, s.n || 14) } }
        catch { return { ...s, times: savedRows(s.times) } }
      }))
      busy = false
      if (disposed || id !== nbReq.current || !fresh.length) return
      if (fresh.every(s => !s.times || s.times[0]?.saved)) {
        setNearby(old => ({ ...old, stops: savedStops(old.stops), error: 'offline', cached: old.updated }))
        return
      }
      const index = new Map(fresh.map(s => [s.key, s]))
      setNearby(old => ({ ...old, updated: Date.now(), stops: old.stops.map(s => index.get(s.key) || s) }))
      enrich(fresh.filter(s => !s.times?.[0]?.saved), id)
    }, (prefs.saver ? 60 : CFG.REFRESH) * 1000)
    return () => { disposed = true; clearInterval(timer) }
  }, [onboard, prefs.saver])

  const loadStopsLayer = useCallback(async () => {
    const m = map.current
    if (!m || !ready.current || fullRef.current || !m.getSource('stops')) return
    if (m.getZoom() < 14.5) { m.getSource('stops').setData(fc([])); return }
    const b = m.getBounds()
    try {
      const raw = await get('/api/v1/map/stops', { min: `${b.getSouth()},${b.getWest()}`, max: `${b.getNorth()},${b.getEast()}` }, { ttl: 120 })
      const seen = new Set(), feats = []
      for (const s of raw) { const sc = s.modes?.length ? stopCats(s.modes) : guessCats(s.name), station = isStationLike(sc), id = station ? s.parentId || s.stopId : s.stopId; if (seen.has(id) || feats.length > 300) continue; seen.add(id); feats.push({ type: 'Feature', properties: { id, exact: !station, name: nice(s.name), lat: s.lat, lon: s.lon, cat: s.modes?.length ? stopCat(s.modes) : guessCats(s.name)[0] }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } }) }
      m.getSource('stops').setData(fc(feats))
    } catch { /* keep */ }
  }, [])
  useEffect(() => { if (!full) { map.current?.resize(); loadStopsLayer(); if (screen.t === 'nearby' && meRef.current) flyVis([meRef.current[1], meRef.current[0]], 15.5) } }, [full, screen.t])

  /* sheet drag */
  const drag = useRef(null)
  const gDown = (e) => { drag.current = { y: e.clientY, h: snaps[snap], t: performance.now(), v: 0, ly: e.clientY, lt: performance.now() }; e.currentTarget.setPointerCapture(e.pointerId); appEl.current.classList.add('dragging') }
  const gMove = (e) => {
    const d = drag.current; if (!d) return
    const h = Math.max(snaps[0] - 30, Math.min(snaps[2] + 10, d.h + (d.y - e.clientY)))
    const now = performance.now(); d.v = (d.ly - e.clientY) / Math.max(1, now - d.lt); d.ly = e.clientY; d.lt = now
    appEl.current.style.setProperty('--sheet', h + 'px')
  }
  const gUp = () => {
    const d = drag.current; if (!d) return; drag.current = null
    const cur = parseFloat(appEl.current.style.getPropertyValue('--sheet')) || snaps[snap], proj = cur + d.v * 180
    let best = 0; snaps.forEach((s, i) => { if (Math.abs(s - proj) < Math.abs(snaps[best] - proj)) best = i })
    appEl.current.classList.remove('dragging'); appEl.current.style.setProperty('--sheet', snaps[best] + 'px'); setSnap(best)
  }

  const center = nearby.center
  const strikes = useStrikes(nearby, lang, !!center && inRome({ lat: center[0], lon: center[1] }),
    !onboard && (screen.t === 'home' || strikeMenu))
  const refreshStrikes = () => { loadNearby(center, true); strikes.check(true) }

  /* shared actions */
  const openTrip = (x) => push({ t: 'trip', ref: { tripId: x.tripId, name: x.displayName || x.routeShortName || x.tripShortName, color: x.routeColor, mode: x.mode, routeType: x.routeType, routeLongName: x.routeLongName } })
  const toggleFav = (s) => { const k = stopKey(s), on = favStops.some((f) => f.id === k), n = on ? favStops.filter((f) => f.id !== k) : [...favStops, { id: k, exact: !!s.exact, name: s.name, lat: s.lat, lon: s.lon }]; setFavStops(n); sv('favStops', n) }
  const isFav = (s) => favStops.some((f) => f.id === stopKey(s))
  const startPlan = (to) => { setPlan((p) => ({ ...p, to: to || p.to, res: null, err: '' })); push({ t: 'plan' }) }

  const startRoute = ({ from, to }) => {
    setPlan({ from, to, mode: 'now', value: '', res: null, err: '', loading: false })
    push({ t: 'plan' })
  }

  const legendCats = screen.t === 'trip' ? [modeCat(screen.ref.mode)] : screen.t === 'nearby' ? CATS.filter((c) => c !== 'all' && nearby.stops.some((x) => (x.times || []).some((y) => modeCat(y.mode) === c))) : []
  const common = { mapPos, findMe, push, pop, openTrip, map, say, pad, snap, setSnap, wide, flyVis, estPos }

  return (
    <div data-screen={screen.t} data-layout={prefs.layout} className={'device boot' + boot + (laid ? ' laid' : '')} ref={appEl} style={{ '--sheet': sheetH + 'px' }} data-snap={snap} data-full={full}>
      <div ref={mapEl} className="map" role="region" aria-label="Map" />
      <div className="topbar" ref={topEl}>
        {mapUnavailable && <div className="map-warning" role="status">{t('Map unavailable. Timetables still work.')}</div>}
        <div className="brandbar">
          <div className="logo"><i><I.nav /></i><span className="wm"><b>Go</b>Italia</span></div>
          <span className="spacer" />
          {nearby.error && <span className="badge-off">{t('Offline')}</span>}
        </div>
        {legendCats.length > 0 && (
          <div className="legend">{screen.t === 'trip' && tripLive && <span><i className="d rt" />{t('Live position')}</span>}{legendCats.map((c) => { const Ic = I[c]; return <span key={c}><span className="lg" style={{ background: '#' + CAT_COLOR[c] }}><Ic /></span>{t(c[0].toUpperCase() + c.slice(1))}</span> })}</div>)}
      </div>
      <button className="fab" onClick={findMe} aria-label={t('My location')}><I.locate /></button>

      <i className="probe" ref={probeEl} />
      <section className="sheet" aria-label="Panel" ref={sheetEl}>
        <div className="ambient" aria-hidden="true"><i /><i /><i /></div>
        <div className="grab" role="button" tabIndex={0} aria-label="Resize" onPointerDown={gDown} onPointerMove={gMove} onPointerUp={gUp} onPointerCancel={gUp} onKeyDown={(e) => e.key === 'Enter' && setSnap((snap + 1) % 3)}><span /></div>
        <div className="sheet-body" id="body">
          {['home', 'nearby', 'lines'].includes(screen.t) && <NetBanner slow={slow} error={nearby.error} cached={nearby.cached} gpsSlow={gpsSlow} onRetry={() => loadNearby()} onLocate={findMe} />}
          <div key={screen.t + (screen.panel || screen.ref?.tripId || screen.s?.stopId || screen.i || '')} className={'screen ' + dir}>
            {full && <div className="pagehead"><div className="logo"><i><I.nav /></i><span className="wm"><b>Go</b>Italia</span></div>{nearby.error && <span className="badge-off">{t('Offline')}</span>}</div>}
            <DepartureDisplay.Provider value={prefs.display}>
            {screen.t === 'home' && <Home {...common} strikes={strikes.items} me={me} nearby={nearby} loadNearby={loadNearby} favs={favs} startPlan={startPlan} goTab={goTab} />}
            {screen.t === 'nearby' && <Nearby {...common} nearby={nearby} loadNearby={loadNearby} filter={filter} setFilter={setFilter} stTab={stTab} setStTab={setStTab} favStops={favStops} />}
            {screen.t === 'stop' && <StopView {...common} s={screen.s} nearby={nearby} fav={isFav(screen.s)} toggleFav={() => toggleFav(screen.s)} me={me} />}
            </DepartureDisplay.Provider>
            {screen.t === 'trip' && <TripView {...common} ref0={screen.ref} setTripLive={setTripLive} />}
            {screen.t === 'lines' && <Lines {...common} nearby={nearby} alerts={alerts} />}
            {screen.t === 'tickets' && <Tickets me={me} nearby={nearby} map={map} />}
            {screen.t === 'more' && <More strikes={strikes} refreshStrikes={refreshStrikes} screen={screen} pop={pop} prefs={prefs} update={update} nearby={nearby}
              openTrip={openTrip} startRoute={startRoute} plan={plan} push={push} user={user} signOut={signOut} say={say}
              lang={lang} setL={(v) => { setL(v); sv('lang', v) }}
              theme={theme} setTheme={(v) => { setTheme(v); sv('theme', v) }}
              pref={pref} setPref={(v) => { setPref(v); sv('pref', v) }}
              favs={favs} setFavs={(v) => { setFavs(v); sv('favs', v) }}
              favStops={favStops} setFavStops={(v) => { setFavStops(v); sv('favStops', v) }}
              estPos={estPos} setEstPos={(v) => { setEstPosState(v); sv('estPos', v) }} />}
            {['signin', 'signup', 'profile'].includes(screen.t) && <Auth mode={screen.t} user={user} setUser={saveUser} pop={pop} push={push} onSignedIn={syncDown} />}
            {screen.t === 'livestatus' && <LiveStatus pop={pop} />}
            {screen.t === 'plan' && <Plan prefs={prefs} update={update} {...common} plan={plan} setPlan={setPlan} me={me} favs={favs} pref={pref} setAlerts={setAlerts} />}
            {screen.t === 'detail' && <Detail {...common} plan={plan} i={screen.i} pref={pref} />}
            {screen.t === 'place' && <Plan {...common} plan={plan} setPlan={setPlan} me={me} favs={favs} pref={pref} setAlerts={setAlerts} pickFav={screen.k} setFavs={(v) => { setFavs(v); sv('favs', v) }} />}
          </div>
        </div>
      </section>

      <nav className="nav" aria-label="Main">
        {NAV.map(([k, ic, label]) => { const Ic = I[ic]; return <button key={k} data-k={k} aria-current={tab === k ? 'page' : undefined} onClick={() => goTab(k)}><i><Ic /></i><span>{t(label)}</span></button> })}
      </nav>
      {toast && <div className={toast.alert ? 'toast travel-notice' : 'toast'} role="status">{toast.text}</div>}

      {boot < 2 && <Splash onOut={() => setBoot(1)} onDone={() => setBoot(2)} />}
      {onboard && (
        <div className="overlay"><div className="onb">
          <div className="logo big"><i><I.nav /></i></div>
          <h2>{t('Live buses, trams, metro and trains')}</h2>
          <p>{t('Use your location to find nearby stops. Map and transit services receive the coordinates needed for your search.')}</p>
          <button className="btn primary" onClick={() => { sv('onboarded', true); sv('useLocation', true); setOnboard(false) }}>{t('Use my location')}</button>
          <button className="btn tonal" onClick={() => { sv('onboarded', true); sv('useLocation', false); meRef.current = null; setOnboard(false) }}>{t('Not now, show Rome')}</button>
        </div></div>)}
    </div>
  )
}

/* ---------- screens ---------- */
function StopCard({ s, onOpen, openTrip, cat = 'all', max = 4, i = 0 }) {
  const [open, setOpen] = useState(false)
  const all = byNext(groupTimes(s.times, cat)), cats = new Set((s.times || []).map((x) => modeCat(x.mode)))
  const sc = s.modes?.length ? stopCat(s.modes) : s.cats?.[0] || [...cats][0] || 'bus'
  const base = sc === 'train' || sc === 'ferry' ? Math.min(max, 2) : max, groups = open ? all : all.slice(0, base), hidden = all.length - base
  const lines = [...new Set((s.times || []).map((x) => lineName(x.displayName || x.routeShortName)))].slice(0, 7).join(', ')
  return (
    <div className="card stopcard" style={{ '--i': i }}>
      <button className="stophead" onClick={() => onOpen(s)}>
        <span className="sq" style={{ background: stopColor(sc) }}><StopIcon cat={sc} /></span>
        <span className="sn"><b>{nice(s.name)}</b><small>{[s.distance != null && `${t('{m} min walk', { m: walkMin(s.distance) })}`, lines].filter(Boolean).join(' · ')}</small></span>
        <I.chev />
      </button>
      {s.times === null ? <p className="muted pad">{t("Couldn't load this stop. Pull to refresh.")}</p>
        : groups.length ? groups.map((g, k) => <DepRow key={k} list={g} onOpen={openTrip} i={k} next={k === 0 && !!nextOf(g)} />) : <p className="muted pad">{t('No departures in the next hour.')}</p>}
      {hidden > 0 && <button className="more-row" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? t('Show less') : t('Show {n} more', { n: hidden })}<span className={'chev ' + (open ? 'up' : 'down')}><I.chev /></span></button>}
    </div>
  )
}

function Home({ push, openTrip, strikes, nearby, loadNearby, startPlan, goTab, favs }) {
  const h = romeHour(), greet = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  const ORDER = ['bus', 'metro', 'train', 'tram', 'ferry']
  const byCat = ORDER.map((c) => [c, nearby.stops.find((s) => (s.cats || []).includes(c))]).filter(([, s]) => s)
  const top = [...new Map([...byCat.map(([, s]) => s), ...nearby.stops].map((s) => [s.key, s])).values()].slice(0, 4)
  return (
    <>
      <h1 className="greet">{t(greet)}</h1>
      <button className="search" onClick={() => startPlan()}><span className="si"><I.search /></span>{t('Where to?')}</button>
      <div className="quick">
        {['home', 'work'].map((k) => <button key={k} className="qk" onClick={() => (favs[k] ? startPlan(favs[k]) : push({ t: 'place', k }))}><b>{t(k === 'home' ? 'Home' : 'Work')}</b><small>{favs[k] ? nice(favs[k].name) : t('Tap to set')}</small></button>)}
      </div>
      {byCat.length > 0 && (<>
        <h2>{t('Around you')}</h2>
        <div className="tiles">{byCat.map(([c, s], i) => {
          const g = byNext(groupTimes(s.times, c))[0], y = g && nextOf(g), Ic = I[c], d = y && depInfo(y)
          return <div key={c} className="tile-wrap">
            <button className="tile" style={{ '--c': '#' + CAT_COLOR[c], '--i': i }} onClick={() => push({ t: 'stop', s })}>
              <span className="tile-ic"><Ic /></span>
              <b>{t(c[0].toUpperCase() + c.slice(1))}</b>
              <span className="tile-n">{nice(s.name)}</span>
              <small>{t('{m} min walk', { m: walkMin(s.distance) })}{d && d.m < 60 && <> · {lineName(y.displayName || y.routeShortName)} <span className={'qnow ' + d.tone}>{d.m <= 0 ? t('now') : d.m + '′'}</span></>}</small>
            </button>
            {strikes.some(a => a.services[c]) && <button className="tile-strike" aria-label={t('Strike alert') + ' · ' + t(c[0].toUpperCase() + c.slice(1))}
              onClick={() => push({ t: 'more', panel: 'strikes', category: c })}>
              <span><I.warn />{t('Strike alert')}</span>
            </button>}
          </div>
        })}</div>
      </>)}
      <h2>{t('Nearest stops')}</h2>
      {nearby.loading && !nearby.stops.length && <Skel />}
      {nearby.error && !nearby.stops.length && <div className="err"><b>{t("Couldn't load live data.")}</b><button className="btn tonal" onClick={() => loadNearby()}>{t('Retry')}</button></div>}
      {!nearby.loading && !nearby.error && !nearby.stops.length && <p className="muted">{t('No stops found nearby. Move the map to a city and tap refresh.')}</p>}
      <div className="stagger">{top.map((s, i) => <StopCard key={s.key} s={s} i={i} max={3} openTrip={openTrip} onOpen={(x) => push({ t: 'stop', s: x })} />)}</div>
      {nearby.stops.length > top.length && <button className="btn tonal wide" onClick={() => goTab('nearby')}>{t('All stops nearby')} <I.chev /></button>}
    </>
  )
}

function Nearby({ mapPos, push, openTrip, nearby, loadNearby, filter, setFilter, stTab, setStTab, favStops }) {
  const cats = new Set(nearby.stops.flatMap((s) => [...(s.cats || []), ...(s.times || []).map((x) => modeCat(x.mode))]))
  const list = filter === 'all' ? nearby.stops : nearby.stops.filter((s) => (s.cats || []).includes(filter) || groupTimes(s.times, filter).length)
  return (
    <>
      <div className="tabs2"><button aria-pressed={stTab === 'near'} onClick={() => setStTab('near')}>{t('Nearest stops')}</button><button aria-pressed={stTab === 'fav'} onClick={() => setStTab('fav')}>★ {t('Favourites')}</button></div>
      {stTab === 'near' ? (<>
        <div className="row between"><Modes cats={cats} value={filter} onChange={setFilter} /><button className="icbtn" onClick={() => loadNearby(mapPos.current)} aria-label="Refresh"><I.refresh /></button></div>
        {nearby.loading && !nearby.stops.length && <Skel n={4} />}
        <div className="stagger">{list.map((s, i) => <StopCard key={s.key} s={s} i={i} cat={filter} openTrip={openTrip} onOpen={(x) => push({ t: 'stop', s: x })} />)}</div>
      </>) : favStops.length ? favStops.map((f) => (
        <button key={f.id} className="card stophead solo" onClick={() => push({ t: 'stop', s: { stopId: f.id, parentId: f.exact ? undefined : f.id, exact: !!f.exact, name: f.name, lat: f.lat, lon: f.lon } })}><span className="sq" style={{ background: stopColor('bus') }}><StopIcon cat="bus" /></span><span className="sn"><b>{nice(f.name)}</b></span><I.chev /></button>
      )) : <p className="muted">{t('No favourite stops yet. Tap the star on a stop to add it.')}</p>}
    </>
  )
}

function StopView({ s, pop, openTrip, map, nearby, fav, toggleFav, me, snap, setSnap, flyVis }) {
  const ck = 'cache.stop.' + stopKey(s), [offline, setOffline] = useState(0)
  const [times, setTimes] = useState(() => nearby.stops.find(x => stopKey(x) === stopKey(s))?.times || savedRows(cacheGet(ck)?.rows) || null)
  const [f, setF] = useState('all')
  const busy = useRef(false)
  const load = useCallback(async () => {
    if (busy.current || document.hidden) return
    busy.current = true
    try {
      const rows = await stopRows(s, 30)
      setTimes(rows); setOffline(0)
      sv(ck, { t: Date.now(), rows: rows.slice(0, 40).map(slimRow) })
      setTimes(await withRomeLive(rows, s).catch(() => rows))
    } catch {
      const c = cacheGet(ck)
      setTimes(x => savedRows(x?.length ? x : c?.rows || [])); setOffline(c?.t || -1)
    } finally { busy.current = false }
  }, [s])
  useEffect(() => {
    load()
    const id = setInterval(load, CFG.REFRESH * 1000), m = map.current
    document.addEventListener('visibilitychange', load)
    flyVis([s.lon, s.lat], 16.2)
    const mkr = m && marker(m, el('mk-stop', '<i></i>'), s.lat, s.lon)
    return () => { clearInterval(id); mkr?.remove(); document.removeEventListener('visibilitychange', load) }
  }, [s])
  const cats = new Set((times || []).map((x) => modeCat(x.mode))), groups = byNext(groupTimes(times, f))
  const d = me ? hav(me, [s.lat, s.lon]) : null
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button><button className={'icbtn star' + (fav ? ' on' : '')} onClick={toggleFav} aria-label={t(fav ? 'Remove from favourites' : 'Add to favourites')}><I.star on={fav} /></button></div>
      {offline < 0 && <NetBanner error onRetry={load} />}
      {offline > 0 && <div className="netbar warn" role="status"><span>{t('Offline: showing saved data from {t}', { t: fmtTime(offline) })}</span><button onClick={load}>{t('Retry')}</button></div>}
      <h1 className="title">{nice(s.name)}</h1>
      <p className="muted">{d != null && t('{m} min walk', { m: walkMin(d) })}</p>
      <div className="row between"><Modes cats={cats} value={f} onChange={setF} /></div>
      {times === null && <Skel />}
      <div className="card stagger">{groups.map((g, i) => <DepRow key={i} i={i} list={g} onOpen={openTrip} next={i === 0 && !!nextOf(g)} />)}{times && !groups.length && offline >= 0 && <p className="muted pad">{t('No departures in the next hour.')}</p>}</div>
    </>
  )
}

function TripView({ ref0, pop, map, pad, setTripLive, estPos }) {
  const [d, setD] = useState(null), [err, setErr] = useState(false), [, tick] = useState(0)
  const live = useLiveTrip(ref0, d), [tripOffline, setTripOffline] = useState(0)
  const cancelled = !!(live.cancelled || d?.l.cancelled)
  const age = live.vehicle ? Math.max(0, Date.now() / 1000 - live.vehicle.ts) : 0
  const gs = cancelled || age > TH.STALE ? 'none' : age > TH.DELAYED ? 'stale' : age > TH.FRESH && live.gps?.status === 'live' ? 'delayed' : live.gps?.status
  const gpsOn = !!live.vehicle && ['live', 'delayed', 'stale'].includes(gs)
  const currentFeed = Date.now() - live.updated <= TH.FEED_STALE * 1000
  const loadingTrip = useRef(false)
  useEffect(() => { setTripLive(gs === 'live'); return () => setTripLive(false) }, [gs])
  const mkRef = useRef(null), vn = useRef(null), anim = useRef({ raf: 0, s: null })
  const col = '#' + lineColor(ref0.color, ref0.mode), cat = modeCat(ref0.mode)
  const load = useCallback(async () => {
    if (document.hidden || loadingTrip.current) return
    loadingTrip.current = true
    try {
      const r = await get('/api/v5/trip', { tripId: ref0.tripId }, { ttl: 10 })
      const l = r.legs.find((x) => x.mode !== 'WALK') || r.legs[0]
      const stops = [l.from, ...(l.intermediateStops || []), l.to], g = l.legGeometry
      const pts = g?.points && g.points.length >= 4 ? decode(g.points, g.precision || 6) : stops.map((s) => [s.lat, s.lon])
      if (pts.length < 2) throw new Error('Trip geometry unavailable')
      setD({ l, stops, pts }); setErr(false); setTripOffline(0)
      sv('cache.trip.' + ref0.tripId, { t: Date.now(), d: { l, stops, pts } }); const ix = ld('cache.trips', []).filter((k) => k !== ref0.tripId); ix.unshift(ref0.tripId); ix.slice(8).forEach((k) => { try { localStorage.removeItem('cache.trip.' + k) } catch {} }); sv('cache.trips', ix.slice(0, 8))
    } catch { const c = cacheGet('cache.trip.' + ref0.tripId); if (c) { setD((x) => x || c.d); setErr(false); setTripOffline(c.t) } else setErr(true) }
    finally { loadingTrip.current = false }
  }, [ref0.tripId])
  useEffect(() => {
    load()
    const a = setInterval(load, CFG.REFRESH * 1000), b = setInterval(() => { if (!document.hidden) tick(n => n + 1) }, 1000)
    document.addEventListener('visibilitychange', load)
    return () => { clearInterval(a); clearInterval(b); document.removeEventListener('visibilitychange', load) }
  }, [load])

  const T = (s) => +new Date(s.departure || s.arrival || s.scheduledDeparture || s.scheduledArrival)
  const now = Date.now()
  // official (GTFS) stop index <-> Transitous stop index
  const toT = useMemo(() => {
    if (!live.model || !d) return null
    const S = live.model.stops, A = d.stops
    if (S.length === A.length && S.every((s, i) => hav([s.lat, s.lon], [A[i].lat, A[i].lon]) < 150)) return S.map((_, i) => i)
    let from = 0
    return S.map((s) => { let b = -1, bd = 150; for (let k = from; k < A.length; k++) { const dd = hav([s.lat, s.lon], [A[k].lat, A[k].lon]); if (dd < bd) { bd = dd; b = k } } if (b >= 0) from = b + 1; return b })
  }, [live.model, d])
  const gpsNext = gpsOn && gs !== 'stale' && live.nextIdx != null && toT ? toT[live.nextIdx] : -1
  const etaFor = k => {
    if (!currentFeed || !toT || !live.etas) return null
    const si = toT.indexOf(k)
    return si >= 0 ? live.etas[si] : null
  }
  const timeNext = d?.stops.findIndex((s, k) => {
    const eta = etaFor(k)
    return !s.cancelled && !eta?.skipped && (eta?.src?.startsWith('realtime') ? eta.time : T(s)) >= now
  })
  let nextIdx = cancelled ? -1 : gpsNext >= 0 ? gpsNext : timeNext >= 0 ? timeNext : d?.stops.length
  while (d && nextIdx >= 0 && nextIdx < d.stops.length && (d.stops[nextIdx].cancelled || etaFor(nextIdx)?.skipped)) nextIdx++

  // map: route line + stop dots
  useEffect(() => {
    const m = map.current; if (!d || !m) return
    showRoute(m, [{ type: 'Feature', properties: { color: col }, geometry: { type: 'LineString', coordinates: d.pts.map(([a, b]) => [b, a]) } }], true)
    const dots = d.stops.map((s) => { const n = el('mk-dot', '<i></i>'); n.style.setProperty('--c', col); n.title = nice(s.name); return marker(m, n, s.lat, s.lon) })
    fitPts(m, d.pts, pad())
    return () => { dots.forEach((x) => x.remove()); clearRoute(m) }
  }, [!!d])
  // OPT-IN (More > Estimated position): when there is no official GPS, place a grey marker from the stop times along the route. Always labelled ESTIMATED.
  const estLine = useMemo(() => (d ? makeLine(d.pts) : null), [d])
  const estDist = useMemo(() => (d && estLine ? stopDistances(estLine, d.stops.map((x) => [x.lat, x.lon])) : null), [d, estLine])
  const est = (() => {
    if (!estPos || gpsOn || !d || !estLine || cancelled) return null
    const A = (x) => +new Date(x.arrival || x.departure || x.scheduledArrival || x.scheduledDeparture), D = (x) => +new Date(x.departure || x.arrival || x.scheduledDeparture || x.scheduledArrival)
    for (let i = 1; i < d.stops.length; i++) {
      const a = A(d.stops[i]), dp = D(d.stops[i - 1])
      if (now >= dp && now <= a) return { s: estDist[i - 1] + ((now - dp) / Math.max(1, a - dp)) * (estDist[i] - estDist[i - 1]), offRoute: false, ts: 0, estimated: true }
      if (now > a && now <= D(d.stops[i])) return { s: estDist[i], offRoute: false, ts: 0, estimated: true }
    }
    return null
  })()
  // bus marker = the official GPS fix snapped onto the route; between two real fixes it moves ALONG the route (no extrapolation, no invented position)
  const v = gpsOn ? live.vehicle : est, model = gpsOn ? live.model : estLine ? { line: estLine } : null
  useEffect(() => {
    const m = map.current, A = anim.current
    cancelAnimationFrame(A.raf)
    if (!m || !v || !model) { mkRef.current?.remove(); mkRef.current = null; vn.current = null; A.s = null; return }
    const place = (s) => pointAt(model.line, s), raw = v.offRoute
    if (!mkRef.current) {
      vn.current = vehEl(lineName(ref0.name), lineColor(ref0.color, ref0.mode), gs === 'live' && !v.estimated)
      vn.current.el.classList.toggle('est', !!v.estimated)
      vn.current.el.classList.toggle('stale', gs !== 'live')
      const p = raw ? { lat: v.lat, lon: v.lon, bearing: v.bearing ?? 0 } : place(v.s)
      mkRef.current = marker(m, vn.current.el, p.lat, p.lon); vn.current.rot(p.bearing); A.s = raw ? null : v.s; return
    }
    vn.current.el.classList.toggle('rt', gs === 'live' && !v.estimated); vn.current.el.classList.toggle('stale', gs !== 'live'); vn.current.el.classList.toggle('est', !!v.estimated)
    if (raw) { mkRef.current.setLngLat([v.lon, v.lat]); vn.current.rot(v.bearing ?? 0); A.s = null; return }
    const s0 = A.s ?? v.s, s1 = v.s
    if (!(s1 > s0) || reduced()) { const p = place(s1); mkRef.current.setLngLat([p.lon, p.lat]); vn.current.rot(p.bearing); A.s = s1; return }
    const t0 = performance.now(), dur = 2200
    const step = (nw) => { const k = Math.min(1, (nw - t0) / dur), e = 1 - (1 - k) ** 3, s = s0 + (s1 - s0) * e, p = place(s); mkRef.current?.setLngLat([p.lon, p.lat]); vn.current?.rot(p.bearing); A.s = s; if (k < 1) A.raf = requestAnimationFrame(step) }
    A.raf = requestAnimationFrame(step)
  }, [v?.ts, Math.round((v?.s || 0) / 3), v?.offRoute, gs, model, !!v?.estimated])
  useEffect(() => () => { cancelAnimationFrame(anim.current.raf); mkRef.current?.remove(); mkRef.current = null }, [])

  if (err) return <><div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div><div className="err"><b>{t("Couldn't load this trip.")}</b><button className="btn tonal" onClick={load}>{t('Retry')}</button></div></>
  const l = d?.l
  const ago = (a) => (a < 90 ? t('{n}s ago', { n: Math.round(a) }) : t('{n} min ago', { n: Math.round(a / 60) }))
  const gpsTag = !live.configured || cancelled ? null
    : gs === 'live' ? <span className="tag live"><i />{t('LIVE GPS')} · {ago(age)}</span>
    : gs === 'delayed' ? <span className="tag warn">{t('GPS DELAYED')} · {ago(age)}</span>
    : gs === 'stale' ? <span className="tag warn">{t('GPS SIGNAL LOST')} · {ago(age)}</span>
    : live.phase === 'polling' || live.phase === 'nomatch' || live.phase === 'static-error' ? <span className="tag sched">{t('NO LIVE GPS')}</span> : null
  const rtEta = (currentFeed && live.etaSrc === 'realtime') || (!tripOffline && !!l?.realTime)
  const estTag = est && map.current ? <span className="tag est">{t('ESTIMATED POSITION')}</span> : null
  const etaTag = cancelled ? <span className="tag cx">{t('CANCELLED')}</span> : rtEta ? <span className="tag rt">{t('REAL-TIME ETA')}</span> : <span className="tag sched">{t('SCHEDULED')}</span>
  const issue = cancelled ? null : live.phase === 'static-error' ? t('Live GPS needs the GoItalia data files, which were not found.')
    : live.phase === 'nomatch' ? t("This bus couldn't be matched to the official timetable, so there is no GPS for it.")
    : live.feed && !live.feed.vOk ? (live.feed.reason === 'blocked' ? t('The official GPS feed cannot be read directly from the browser. The GoItalia live service must be set up for live GPS.') : t('The live GPS service is unreachable. Showing timetable and real-time ETA only.'))
    : gs === 'invalid' ? t('The GPS data for this bus looks invalid and is ignored.')
    : gs === 'none' && live.phase === 'polling' && live.feed ? t('No live GPS for this bus right now.')
    : v?.offRoute ? t('The GPS fix is off the route, so it is not used to find the next stop.')
    : live.feed?.feedAge > TH.FEED_STALE ? t('The live feed is not updating (last update {n} min ago).', { n: Math.round(live.feed.feedAge / 60) })
    : live.feed?.stale ? t('Live data is {n}s old: the service is temporarily degraded.', { n: live.feed.stale }) : null
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      {tripOffline > 0 && <div className="netbar warn" role="status"><span>{t('Offline: showing saved data from {t}', { t: fmtTime(tripOffline) })}</span><button onClick={load}>{t('Retry')}</button></div>}
      <div className="trip-head"><Chip name={ref0.name} color={ref0.color} mode={ref0.mode} src={{ routeType: ref0.routeType ?? l?.routeType, routeLongName: ref0.routeLongName || l?.routeLongName }} />
        {d ? <div className="od"><div className="route-od"><span>{nice(d.stops[0].name)}</span><I.arrow /><span>{nice(l.headsign || l.to.name)}</span></div>
          <small>{[shortOperator(l.agencyName), t('{n} stops', { n: d.stops.length })].filter(Boolean).join(' · ')}</small>
          <div className="tags">{gpsTag}{estTag}{etaTag}</div></div> : <div className="skel grow" />}</div>
      {issue && <p className="small muted note">{issue}</p>}
      {!d ? <Skel n={5} /> : (<>
        <div className="tl stagger">{d.stops.map((s, k) => {
          const e = etaFor(k), off = e && e.src !== 'scheduled' && !e.skipped ? new Date(e.time).toISOString() : null
          const tm = off || (s.arrival && k ? s.arrival : s.departure || s.arrival), sch = k ? s.scheduledArrival || s.scheduledDeparture : s.scheduledDeparture || s.scheduledArrival
          const rtk = !!off || (!tripOffline && !!l.realTime)
          const shifted = rtk && tm && sch && Math.abs(new Date(tm) - new Date(sch)) >= 60000, passed = k < nextIdx, isNext = k === nextIdx, last = k === d.stops.length - 1
          const active = isNext && (gs === 'live' || (rtk && T(d.stops[0]) <= now) || minutesUntil(tm) === 0)
          const tone = passed ? '' : timeTone({ sched: sch, actual: tm, rt: rtk, cancelled: s.cancelled || cancelled || e?.skipped, now: active })
          return (
            <div key={k} className={'tl-row' + (passed ? ' passed' : '')} style={{ '--i': Math.min(k, 12) }}>
              <div className="tl-time">{shifted ? <><span className={'tx ' + tone}><i>{t('est')}</i> {fmtTime(tm)}</span><span className="old"><i>{t('sched')}</i> <s>{fmtTime(sch)}</s></span></> : tm ? <span className={'tx ' + tone}>{fmtTime(tm)}</span> : ''}</div>
              <div className={'tl-rail' + (k === 0 ? ' first' : '') + (last ? ' last' : '')} style={{ '--c': col }}>
                {isNext && gpsOn && gs !== 'stale' && nextIdx > 0 && !last && <span className="busmark" style={{ '--c': col }}><Glyph k={cat} /></span>}<span className={'node' + (isNext ? ' nextnode' : '')} />
              </div>
              <div className="tl-body"><div className="stn" style={{ fontWeight: isNext || last ? 800 : 600 }}>{nice(s.name)}{last && <span className="destflag">{t('Destination')}</span>}{e?.skipped && <span className="destflag">{t('Skipped')}</span>}</div>
                {(s.track || isNext) && <div className="info">{s.track && <span className="plat">{t('Platform')} {s.track}</span>}{isNext && <span className={'small ' + (tone ? 'tx ' + tone : 'muted')}>{minutesUntil(tm) <= 0 ? t('Arriving') : t('in {m} min', { m: minutesUntil(tm) })} · {rtk ? t('real-time') : t('scheduled')}</span>}{isNext && <Delay sched={sch} actual={tm} rt={rtk} cancelled={s.cancelled} />}</div>}
              </div>
            </div>)
        })}</div>
        <p className="small muted note">{gs === 'live' ? t('Position from the official vehicle GPS, matched to the route.') + (live.how === 'start' ? ' ' + t('The bus was identified by position and start time.') : live.how === 'position' ? ' ' + t('The bus was identified by position only.') : '') : est ? t('The grey marker is an estimate from the stop times, not a GPS position.') : gs === 'delayed' || gs === 'stale' ? t('The dimmed marker is the last known GPS position, not where the bus is now.') : t('No live GPS position is shown. Times come from the official timetable and real-time feed.')}</p>
      </>)}
    </>
  )
}

function LiveStatus({ pop }) {
  const [r, setR] = useState(null), [busy, setBusy] = useState(false)
  const hist = useRef([])
  const run = async () => {
    setBusy(true)
    const [v, u] = await Promise.all([rt.get('vehicles', { all: '1' }), rt.get('trips', { route: '__none__' })])
    const now = Math.floor(Date.now() / 1000)
    if (v.ok && v.feedTs && !hist.current.includes(v.feedTs)) hist.current.push(v.feedTs)
    const ages = v.ok ? v.feed.entities.filter((e) => e.vehicle?.ts).map((e) => now - e.vehicle.ts).sort((a, b) => a - b) : []
    let idx = null; try { idx = await stat.index() } catch { /* not deployed */ }
    const gaps = hist.current.slice(1).map((x, i) => x - hist.current[i])
    setR({ v, u, now, count: v.ok ? v.feed.entities.length : 0, fresh: ages.filter((a) => a >= -TH.FUTURE && a <= TH.FRESH).length, median: ages.length ? ages[Math.floor(ages.length / 2)] : null, newest: ages[0] ?? null, idx, gaps }); setBusy(false)
  }
  const since = result => result.feedTs ? t('feed updated {n}s ago', { n: Math.max(0, r.now - result.feedTs) }) : t('Unknown')
  const Row = ({ k, v, ok }) => <div className="dep line static"><div className="hd">{k}<small>{v}</small></div><span className={'dot ' + (ok === true ? 'good' : ok === false ? 'bad' : '')} /></div>
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      <h1 className="title">{t('Live data status')}</h1>
      <p className="muted small">{t('Checks the official Roma Mobilità feeds through the GoItalia live service.')}</p>
      <div className="card">
        <Row k={t('Live service')} v={rt.mode === 'proxy' ? t('Configured') : diag.blocked ? t('Not set up: the official feed blocks the browser (CORS). Deploy the Worker.') : t('Not set up (trying the official feed directly)')} ok={r ? freshFeed(r.v) && freshFeed(r.u) : undefined} />
        <Row k={t('Timetable data (GTFS)')} v={r ? (r.idx ? `${r.idx.counts.routes} ${t('routes')} · ${(r.idx.modified || r.idx.generated).slice(0, 10)}` : t('Not found (run the GitHub Action)')) : '—'} ok={r ? !!r.idx : undefined} />
        {r && <>
          <Row k={t('Vehicle positions feed')} v={r.v.ok ? `${r.count} ${t('vehicles')} · ${since(r.v)}${r.v.stale ? ` · ${t('stale copy')}` : ''}` : `${t('Unreachable')}: ${r.v.reason}`} ok={freshFeed(r.v)} />
          <Row k={t('GPS freshness')} v={r.median != null ? `${r.fresh}/${r.count} ${t('fresh')} · ${t('median fix age {n}s', { n: r.median })} · ${t('newest {n}s', { n: r.newest })}` : '—'} ok={r.median != null ? freshFeed(r.v) && r.median >= -TH.FUTURE && r.median <= TH.DELAYED : undefined} />
          <Row k={t('Trip updates feed')} v={r.u.ok ? since(r.u) : `${t('Unreachable')}: ${r.u.reason}`} ok={freshFeed(r.u)} />
          <Row k={t('Observed update interval')} v={r.gaps.length ? `${Math.round(r.gaps.reduce((a, b) => a + b, 0) / r.gaps.length)} s (${r.gaps.length + 1} ${t('samples')})` : t('Run the check a few times, 30 s apart')} />
        </>}
        <Row k={t('Last bus matched')} v={diag.trip ? `${diag.trip} (${diag.matched})` : '—'} />
        {diag.lastError && <Row k={t('Last error')} v={diag.lastError} ok={false} />}
      </div>
      <button className="btn primary wide" onClick={run} disabled={busy}>{busy ? '…' : t('Run check')}</button>
    </>
  )
}

function Lines({ push, nearby, alerts, openTrip }) {
  const [q, setQ] = useState(''), [cat, setCat] = useState('all'), [mode, setMode] = useState('lines')
  const items = useMemo(() => {
    const m = new Map()
    nearby.stops.forEach((s) => (s.times || []).forEach((x) => { const n = lineName(x.displayName || x.routeShortName), k = n + '|' + modeCat(x.mode); if (n && !m.has(k)) m.set(k, { name: n, mode: x.mode, cat: modeCat(x.mode), color: x.routeColor, routeType: x.routeType, routeLongName: x.routeLongName, tripId: x.tripId, head: nice(x.headsign || ''), live: false, at: nice(s.name) }) }))
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  }, [nearby.updated])
  const shown = items.filter((l) => (cat === 'all' || l.cat === cat) && l.name.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="searchbox"><I.search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search for a line')} inputMode="search" /></div>
      <div className="tabs2"><button aria-pressed={mode === 'lines'} onClick={() => setMode('lines')}>{t('Lines')}</button><button aria-pressed={mode === 'alerts'} onClick={() => setMode('alerts')}>{t('Alerts')}{alerts.length ? ` (${alerts.length})` : ''}</button></div>
      {mode === 'lines' ? (<>
        <Modes cats={new Set(items.map((l) => l.cat))} value={cat} onChange={setCat} />
        <p className="small muted">{t('Lines serving stops near you.')}</p>
        {nearby.loading && !items.length && <Skel n={4} />}
        <div className="card stagger">{shown.map((l, i) => (
          <button key={l.name + l.cat} className="dep line" style={{ '--i': Math.min(i, 14) }} disabled={!l.tripId} onClick={() => openTrip({ tripId: l.tripId, routeShortName: l.name, routeColor: l.color, mode: l.mode, routeType: l.routeType, routeLongName: l.routeLongName })}>
            <Chip name={l.name} color={l.color} mode={l.mode} src={l} /><div className="hd">{l.head || t(l.cat[0].toUpperCase() + l.cat.slice(1))}<small>{l.at || t('Live on the map')}</small></div><I.chev />
          </button>))}{!nearby.loading && !shown.length && <p className="muted pad">{t('No lines match your search.')}</p>}</div>
      </>) : alerts.length ? alerts.map((a, i) => <div key={i} className="card alert"><b>{a.headerText}</b>{a.descriptionText && <p>{a.descriptionText.slice(0, 280)}</p>}</div>) : <p className="muted">{t('No service alerts reported right now.')}</p>}
    </>
  )
}

function Tickets({ me, nearby, map }) {
  const c0 = nearestCity((me || nearby.center || [41.9, 12.49])[0], (me || nearby.center || [41.9, 12.49])[1], CITIES), [sel, setSel] = useState(c0.n)
  const c = CITIES.find((x) => x.n === sel)
  const rail = [['Trenitalia', 'https://www.trenitalia.com'], ['Italo', 'https://www.italotreno.it']]
  return (
    <>
      <h1 className="title">{t('Tickets')}</h1>
      <p className="muted">{t('Buy tickets from the official operators. Prices and rules change, so always check there.')}</p>
      <h2>{t('City')}</h2>
      <div className="chips">{CITIES.map((x) => <button key={x.n} className="chp" aria-pressed={sel === x.n} onClick={() => { setSel(x.n); map.current?.flyTo({ center: [x.lon, x.lat], zoom: 12.5 }) }}>{t(x.n)}</button>)}</div>
      <div className="card stagger">{[...c.ops, ...rail.filter((r) => !c.ops.some((o) => o[0] === r[0]))].map(([n, u], i) => (
        <a key={n} className="dep line" style={{ '--i': i }} href={u} target="_blank" rel="noreferrer"><span className="sq"><I.ticket /></span><div className="hd">{n}<small>{t('Official site')}</small></div><I.ext /></a>))}</div>
    </>
  )
}

function Seg({ value, opts, onChange }) { return <div className="seg">{opts.map(([v, l]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}</div> }
const SB = window.APP_CONFIG?.supabaseUrl && window.APP_CONFIG?.supabaseKey ? { url: window.APP_CONFIG.supabaseUrl.replace(/\/$/, ''), key: window.APP_CONFIG.supabaseKey } : null
async function sbFetch(path, { body, token, method = 'POST', headers = {} } = {}) {
  const res = await fetch(SB.url + path, { method, headers: { apikey: SB.key, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.msg || j.error_description || j.message || 'HTTP ' + res.status)
  return j
}
const initials = (n = '') => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'

function Auth({ mode, user, setUser, pop, push, onSignedIn }) {
  const [f, setF] = useState({ name: user?.name || '', email: user?.email || '', password: '' }), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  const up = (k) => (e) => setF({ ...f, [k]: e.target.value })
  async function submit(e) {
    e.preventDefault(); setMsg(''); setBusy(true)
    try {
      if (mode === 'profile') { setUser({ ...user, name: f.name.trim() || user.name, email: f.email.trim() }); pop(); return }
      if (!SB) { if (!f.name.trim()) throw new Error(t('Please enter your name.')); setUser({ name: f.name.trim(), email: f.email.trim(), local: true }); pop(); return }
      if (f.password.length < 8) throw new Error(t('Password must be at least 8 characters.'))
      const j = mode === 'signup' ? await sbFetch('/auth/v1/signup', { body: { email: f.email.trim(), password: f.password, data: { name: f.name.trim() } } }) : await sbFetch('/auth/v1/token?grant_type=password', { body: { email: f.email.trim(), password: f.password } })
      if (!j.access_token) { setMsg(t('Check your email to confirm your account, then sign in.')); return }
      const u = { id: j.user.id, email: j.user.email, name: j.user.user_metadata?.name || f.name.trim() || j.user.email.split('@')[0], token: j.access_token, cloud: true }
      setUser(u); onSignedIn?.(u); pop()
    } catch (er) { setMsg(er.message) }
    setBusy(false)
  }
  const title = mode === 'profile' ? t('Edit profile') : !SB ? t('Create profile') : mode === 'signup' ? t('Create account') : t('Sign in')
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      <h1 className="title">{title}</h1>
      {!SB && mode !== 'profile' && <p className="muted small">{t('Cloud sign-in is not configured on this site yet, so your profile is saved on this device only.')}</p>}
      <form className="form" onSubmit={submit}>
        {(mode !== 'signin' || (!SB)) && <label><span>{t('Name')}</span><input value={f.name} onChange={up('name')} autoComplete="name" /></label>}
        <label><span>{t('Email')}{!SB && ` (${t('optional')})`}</span><input type="email" value={f.email} onChange={up('email')} autoComplete="email" required={!!SB && mode !== 'profile'} /></label>
        {SB && mode !== 'profile' && <label><span>{t('Password')}</span><input type="password" value={f.password} onChange={up('password')} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required /></label>}
        {msg && <p className="error" role="alert">{msg}</p>}
        <button className="btn primary wide" disabled={busy}>{busy ? '…' : mode === 'profile' ? t('Save') : !SB ? t('Create profile') : title}</button>
      </form>
      {mode !== 'profile' && SB && <button className="link center" onClick={() => { pop(); push({ t: mode === 'signup' ? 'signin' : 'signup' }) }}>{mode === 'signup' ? t('Already have an account? Sign in') : t('New here? Create an account')}</button>}
    </>
  )
}

function More(props) {
  const { push, user, say } = props
  const share = async () => { const d = { title: 'GoItalia', url: location.href.split('#')[0] }; try { navigator.share ? await navigator.share(d) : (await navigator.clipboard.writeText(d.url), say(t('Link copied'))) } catch {} }
  const clearAll = () => {
    if (!confirm(t('Delete all saved data on this device?'))) return
    try {
      const keys = ['user', 'favs', 'favStops', 'pref', 'onboarded', 'useLocation', 'lang', 'theme', 'estPos', STORE]
      keys.forEach(k => localStorage.removeItem(k))
      clearTimetables()
    } catch {}
    location.reload()
  }
  return (
    <MoreMenu {...props} contact={contact} share={share} clearAll={clearAll} loadBoard={stopRows}
      clearCache={() => { clearApiCache(); feedCache.clear() }}>
      {user ? (
        <div className="pcard"><span className="avatar">{initials(user.name)}</span><div className="pc-t"><b>{user.name}</b><small>{user.email || (user.local ? t('Profile on this device') : '')}</small></div>
          <button className="link" onClick={() => push({ t: 'profile' })}>{t('Edit')}</button></div>
      ) : (
        <div className="pcard solo"><span className="avatar"><I.user /></span><div className="pc-t"><b>{t('Your profile')}</b><small>{t(SB ? 'Save places and settings, and sync them across devices.' : 'Profile on this device')}</small></div>
          <div className="pc-btns">{SB && <button className="btn primary" onClick={() => push({ t: 'signin' })}>{t('Sign in')}</button>}<button className="btn tonal" onClick={() => push({ t: 'signup' })}>{t(SB ? 'Sign up' : 'Create profile')}</button></div></div>
      )}
    </MoreMenu>
  )
}

function Plan({ prefs, update, findMe, plan, setPlan, me, favs, pref, push, pop, map, pad, setAlerts, pickFav, setFavs }) {
  const [field, setField] = useState(plan.to ? 'from' : 'to'), [q, setQ] = useState(''), [opts, setOpts] = useState([])
  const set = (o) => setPlan((p) => ({ ...p, ...(['from', 'to', 'value', 'mode'].some(k => k in o) ? { res: null, err: '' } : {}), ...o }))
  useEffect(() => {
    setOpts([])
    if (q.trim().length < 2) return
    let stale = false
    const id = setTimeout(async () => {
      const c = map.current?.getCenter() || { lat: CFG.CENTER[0], lng: CFG.CENTER[1] }
      try {
        const rows = await get('/api/v1/geocode', { text: q.trim(), place: `${c.lat},${c.lng}`, language: document.documentElement.lang }, { ttl: 120 })
        if (!stale) setOpts(rows.slice(0, 6))
      } catch { if (!stale) setOpts([]) }
    }, 300)
    return () => { stale = true; clearTimeout(id) }
  }, [q])
  const pick = (o) => {
    const p = { name: nice(o.name), lat: o.lat, lon: o.lon }
    if (pickFav) { setFavs({ ...favs, [pickFav]: p }); pop(); return }
    set({ [field]: p }); setQ(''); setOpts([]); if (field === 'to' && !plan.from) setField('from')
  }
  const from = plan.from || (me ? { isLocation: true, name: t('My location'), lat: me[0], lon: me[1] } : null)
  async function run() {
    if (!from || !plan.to) return
    set({ loading: true, err: '', res: null })
    const when = plan.mode === 'now' || !plan.value ? null : new Date(plan.value)
    try {
      const r = await get('/api/v5/plan', { fromPlace: `${from.lat},${from.lon}`, toPlace: `${plan.to.lat},${plan.to.lon}`, time: when?.toISOString(), arriveBy: plan.mode === 'arrive' && when ? 'true' : null, numItineraries: 6, ...planParams(prefs) }, { ttl: 60 })
      let its = (r.itineraries || []).filter(it => withinPreferences(it, prefs))
      if (its.length && prefs.history && !plan.to.isLocation) {
        const route = { from: plan.from?.isLocation ? null : point(plan.from), to: point(plan.to) }
        update(p => p.history ? { recent: remember(p.recent, route) } : {})
      }
      const al = []; its.forEach((it) => it.legs.forEach((l) => (l.alerts || []).forEach((a) => a.headerText && al.push(a)))); if (al.length) setAlerts((o) => [...o, ...al.filter((a) => !o.some((b) => b.headerText === a.headerText))])
      const walk = (x) => x.legs.filter((l) => l.mode === 'WALK').reduce((n, l) => n + l.duration, 0)
      its = pref === 'fewest' ? [...its].sort((a, b) => a.transfers - b.transfers || a.duration - b.duration) : pref === 'walk' ? [...its].sort((a, b) => walk(a) - walk(b) || a.duration - b.duration) : its
      set({ loading: false, res: its, err: its.length ? '' : t(prefs.limit || prefs.modes.length ? 'No routes found. Check travel preferences in More.' : 'No route found. Check that both points are in a covered city.') })
    } catch (e) { set({ loading: false, err: t("Couldn't plan this trip right now. Try again.") }) }
  }
  const mins = (s) => Math.max(1, Math.round(s / 60))
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      <h1 className="title">{pickFav ? t('Set ' + (pickFav === 'home' ? 'Home' : 'Work')) : t('Plan a trip')}</h1>
      {pickFav ? <div className="searchbox"><I.search /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search address or stop')} /></div> : (<>
        <div className="od-box">
          <button className={'odf' + (field === 'from' ? ' on' : '')} onClick={() => setField('from')}><small>{t('From')}</small>{from?.name || t('Choose a start')}</button>
          <button className="icbtn" onClick={() => set({ from: plan.to, to: from })} aria-label={t('Swap')}><I.swap /></button>
          <button className={'odf' + (field === 'to' ? ' on' : '')} onClick={() => setField('to')}><small>{t('To')}</small>{plan.to?.name || t('Where to?')}</button>
        </div>
        <div className="searchbox"><I.search /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={field === 'from' ? t('Search a starting point') : t('Search address or stop')} /></div>
      </>)}
      {field === 'from' && !pickFav && <button className="opt" onClick={() => { set({ from: null }); if (!me) findMe() }}><I.locate /><b>{t('My location')}</b></button>}
      {!q && !pickFav && ['home', 'work'].filter((k) => favs[k]).map((k) => <button key={k} className="opt" onClick={() => set({ [field]: favs[k] })}><I.star /><span><b>{t(k === 'home' ? 'Home' : 'Work')}</b><small>{nice(favs[k].name)}</small></span></button>)}
      <div className="stagger">{opts.map((o, i) => <button key={i} className="opt" style={{ '--i': i }} onClick={() => pick(o)}>{(I[o.type === 'STOP' ? 'bus' : 'loc'])()}<span><b>{nice(o.name)}</b><small>{o.type === 'STOP' ? t('Stop') : o.type === 'ADDRESS' ? t('Address') : t('Place')}{o.areas?.[0]?.name ? ` · ${o.areas.find((a) => a.default)?.name || o.areas[0].name}` : ''}</small></span></button>)}</div>
      {!pickFav && (<>
        <Seg value={plan.mode} onChange={(v) => set({ mode: v })} opts={[['now', t('Leave now')], ['depart', t('Depart at')], ['arrive', t('Arrive by')]]} />
        {plan.mode !== 'now' && <input type="datetime-local" className="dt" value={plan.value} onChange={(e) => set({ value: e.target.value })} />}
        <button className="btn primary wide" disabled={!from || !plan.to || plan.loading || (plan.mode !== 'now' && !plan.value)} onClick={run}>{plan.loading ? t('Searching…') : t('Find routes')}</button>
        {plan.loading && <Skel n={3} />}
        {plan.err && <p className="error">{plan.err}</p>}
        <div className="stagger">{plan.res?.map((x, i) => (
          <button key={i} className={'card trip' + (i === 0 ? ' best' : '')} style={{ '--i': i }} onClick={() => push({ t: 'detail', i })}>
            <div className="trip-top"><strong>{mins(x.duration)} {t('min')}</strong><span className="muted">{fmtTime(x.startTime)} → {fmtTime(x.endTime)}</span></div>
            <div className="legs">{x.legs.filter((l) => l.mode !== 'WALK' || l.duration >= 120).map((l, j) => (
              <span key={j} className="leg">{j > 0 && <I.chev />}{l.mode === 'WALK' ? <span className="walk"><I.walk />{mins(l.duration ?? (new Date(l.endTime) - new Date(l.startTime)) / 1000)}</span> : <Chip name={l.displayName || l.routeShortName || l.tripShortName} color={l.routeColor} mode={l.mode} src={l} />}</span>))}</div>
            <small className="muted">{x.transfers === 0 ? t('Direct') : t('{n} changes', { n: x.transfers })}{i === 0 ? ` · ${t('Best route')}` : ''}</small>
          </button>))}</div>
      </>)}
    </>
  )
}

function Detail({ plan, i, pop, map, pad }) {
  const it = plan.res?.[i]
  useEffect(() => {
    const m = map.current; if (!it || !m) return
    const feats = [], pts = []
    it.legs.forEach((l) => { const g = l.legGeometry, p = g?.points ? decode(g.points, g.precision || 6) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]]; pts.push(...p); feats.push({ type: 'Feature', properties: { walk: l.mode === 'WALK', color: '#' + lineColor(l.routeColor, l.mode) }, geometry: { type: 'LineString', coordinates: p.map(([a, b]) => [b, a]) } }) })
    showRoute(m, feats, true); fitPts(m, pts, pad())
    const a = marker(m, el('mk-end', ''), it.legs[0].from.lat, it.legs[0].from.lon), b = marker(m, el('mk-end to', ''), it.legs.at(-1).to.lat, it.legs.at(-1).to.lon)
    return () => { a.remove(); b.remove(); clearRoute(m) }
  }, [it])
  if (!it) return <button className="back" onClick={pop}><I.back />{t('Back')}</button>
  const mins = (s) => (Number.isFinite(s) ? Math.max(1, Math.round(s / 60)) : '–')
  const dur = (l) => l.duration ?? (new Date(l.endTime) - new Date(l.startTime)) / 1000
  return (
    <>
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      <h1 className="title">{mins(it.duration)} {t('min')} <small className="muted">{fmtTime(it.startTime)} → {fmtTime(it.endTime)}</small></h1>
      <ol className="steps stagger">{it.legs.map((l, k) => {
        const walk = l.mode === 'WALK', c = '#' + lineColor(l.routeColor, l.mode)
        const start = tripStart({ ...l, place: l.from })
        const on = (at) => minutesUntil(at) >= 0 && (minutesUntil(at) === 0 || (l.realTime && start <= Date.now() && +new Date(l.endTime) >= Date.now()))
        const from = timeTone({ sched: l.scheduledStartTime, actual: l.startTime, rt: l.realTime, cancelled: l.cancelled, now: on(l.startTime) }), to = timeTone({ sched: l.scheduledEndTime, actual: l.endTime, rt: l.realTime, cancelled: l.cancelled, now: on(l.endTime) })
        return walk ? (
          <li key={k} className="step" style={{ '--c': '#8E9B94', '--i': k }}><b><I.walk />{t('Walk')} {mins(dur(l))} {t('min')}</b><small>{Math.round(l.distance || 0)} m · {nice(l.to.name)}</small></li>
        ) : (
          <li key={k} className="step" style={{ '--c': c, '--i': k }}>
            <div><b className={'tx ' + from}>{fmtTime(l.startTime)}</b> {t('Board')} <Chip sm name={l.displayName || l.routeShortName} color={l.routeColor} mode={l.mode} src={l} /> {t('at')} {nice(l.from.name)} {l.from.track && <span className="plat">{t('Platform')} {l.from.track}</span>} <Delay sched={l.scheduledStartTime} actual={l.startTime} rt={l.realTime} cancelled={l.cancelled} /></div>
            <small>{l.headsign ? `${t('Towards')} ${nice(l.headsign)} · ` : ''}{t('{n} stops', { n: (l.intermediateStops?.length || 0) + 1 })} · {mins(dur(l))} {t('min')}</small>
            <div><b className={'tx ' + to}>{fmtTime(l.endTime)}</b> {t('Get off at')} {nice(l.to.name)}</div>
          </li>)
      })}</ol>
    </>
  )
}
