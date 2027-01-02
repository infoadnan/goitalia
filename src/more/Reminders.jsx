import { useState, useEffect } from 'react'
import { get } from '../api.js'
import { t } from '../i18n.js'
import { fmtTime, nice, modeCat, lineColor } from '../util.js'
import { depInfo } from '../departures.js'
import { I } from '../icons.jsx'
import { Choices, Toggle, Hint, MenuRow, FindPlace, Remove } from './controls.jsx'
import { boardingReminder, boardingTime, exitChoices, exitReminder, tripStops, serviceEnd, upcoming, lineKey, savedLine, lineLabel, direction, stopKey } from './travel.js'

const reminderLabels = { arrival: 'Arrival alert', exit: 'Get off alert', last: 'Last departure' }

export function ReminderList({ prefs, update, open, say }) {
  const [capable, setCapable] = useState(() => typeof window.Notification?.requestPermission === 'function')
  const allow = async on => {
    if (!on) return update({ notices: false })
    try {
      if (await Notification.requestPermission() === 'granted') return update({ notices: true })
    } catch { setCapable(false) }
    say(t('Browser notifications unavailable. Alerts will appear in the app.'))
  }
  return <>
    <Hint>{t('Keep GoItalia open and visible. Alerts use the latest available trip times and may be missed if the screen locks.')}</Hint>
    {!!prefs.reminders.length && <><h2>{t('Active reminders')}</h2><div className="card">
      {prefs.reminders.map(r => <MenuRow key={r.id} label={r.line + ' · ' + t(reminderLabels[r.kind])}
        detail={r.stop + ' · ' + t('Alert at {time}', { time: fmtTime(r.due) })} value={fmtTime(r.when)}
        trailing={<Remove name={r.line + ' · ' + r.stop} onClick={() => update({ reminders: prefs.reminders.filter(a => a.id !== r.id) })} />} />)}
    </div></>}
    <h2>{t('New reminder')}</h2>
    <div className="card">
      <MenuRow icon="clock" color="#1675cc" label={t('Arrival alert')} detail={t('5, 10 or 15 minutes before arrival')} onClick={() => open('arrival')} />
      <MenuRow icon="exit" label={t('Get off alert')} detail={t('One or two stops before your destination')} onClick={() => open('exit')} />
      <MenuRow icon="moon" color="#6655c9" label={t('Last departure')} detail={t('Last departures before 04:00 in Rome')} onClick={() => open('last')} />
    </div>
    <h2>{t('Notifications')}</h2>
    <div className="card">
      <Toggle label={t('Service alerts')} detail={t('Cancellations, notices and delays of 5 min or more for favourite lines in nearby results.')} checked={prefs.service} onChange={service => update({ service })} />
      {capable && <Toggle label={t('Browser notifications')} detail={t('Also show alerts outside the app when supported.')} checked={prefs.notices && Notification.permission === 'granted'} onChange={allow} />}
    </div>
    {!!prefs.inbox.length && <>
      <h2>{t('Recent alerts')}</h2>
      <div className="card">{prefs.inbox.map((m, i) => <MenuRow key={i} label={m.text} detail={fmtTime(m.time)} />)}</div>
      <button className="link" onClick={() => update({ inbox: [] })}>{t('Clear alerts')}</button>
    </>}
  </>
}

export function FavouriteLines({ prefs, update, open }) {
  return <>
    <button className="btn primary wide" onClick={() => open('addLine')}>{t('Add a line')}</button>
    <Hint>{t('Choose a stop and direction to see its next departures here.')}</Hint>
    <div className="card">
      {prefs.lines.map(l => <div key={l.id} className="more-pair">
        <MenuRow label={l.name + ' · ' + l.head} icon={modeCat(l.mode)} color={'#' + lineColor(null, l.mode)}
          detail={l.stop.name} onClick={() => open('line', { line: l })} />
        <Remove name={l.name} onClick={() => update({ lines: prefs.lines.filter(a => a.id !== l.id) })} />
      </div>)}
    </div>
  </>
}

async function loadLeg(tripId) {
  const res = await get('/api/v5/trip', { tripId }, { ttl: 30 })
  const leg = res.legs?.find(l => l.mode !== 'WALK' && (!l.tripId || l.tripId === tripId))
  if (!leg?.from || !leg.to || leg.cancelled) throw new Error('Trip unavailable')
  return leg
}

function StopChoices({ trip, onSelect }) {
  const [lead, setLead] = useState(1)
  const [state, setState] = useState({})
  useEffect(() => {
    let stale = false
    loadLeg(trip.tripId).then(leg => {
      if (!stale) setState({ stops: tripStops(leg) })
    }).catch(() => { if (!stale) setState({ error: true }) })
    return () => { stale = true }
  }, [trip.tripId])
  if (state.error) return <Hint>{t("Couldn't load this trip.")}</Hint>
  if (!state.stops) return <Hint>{t('Searching…')}</Hint>
  const choices = exitChoices(state.stops, lead, Date.now(), trip.boarding)
  return <>
    <Choices label="Remind me" value={lead} options={[[1, '1 stop before'], [2, '2 stops before']]} onChange={setLead} />
    <h2>{t('Get off at')}</h2>
    <div className="card">
      {!choices.length && <Hint>{t('No upcoming stops with enough notice.')}</Hint>}
      {choices.map(c => <MenuRow key={c.index} label={nice(c.stop.name)} detail={t('Alert at {time}', { time: fmtTime(c.alertAt) })}
        onClick={() => onSelect(exitReminder(trip, c, lead))} />)}
    </div>
  </>
}

// Use the stop board for both line selection and one-time departure reminders.
function Board({ stop, line, kind, select, loadBoard }) {
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState({})
  const [query, setQuery] = useState('')
  useEffect(() => {
    let stale = false
    const end = kind === 'last' ? serviceEnd() : 0
    setState({})
    loadBoard(stop, 30, retry ? 0 : 15, end).then(rows => {
      if (!stale) setState({ rows, end })
    }).catch(() => { if (!stale) setState({ error: true }) })
    return () => { stale = true }
  }, [stop, kind, retry, loadBoard])
  if (!state.rows && !state.error) return <Hint>{t('Searching…')}</Hint>
  let rows = upcoming(state.rows, state.end)
  if (kind === 'arrival') rows = rows.filter(x => Date.parse(boardingTime(x.place, kind)) > Date.now())
  if (kind === 'addLine') {
    const seen = new Set()
    rows = rows.filter(x => !seen.has(lineKey(x)) && seen.add(lineKey(x)))
  }
  if (line) rows = rows.filter(x => lineKey(x) === line.key)
  const matches = rows.filter(x => (lineLabel(x) + ' ' + direction(x)).toLowerCase().includes(query.toLowerCase().trim()))
  return <>
    {kind === 'last' && <Hint>{t('Last departures before 04:00 in Rome')}</Hint>}
    {rows.length > 4 && <div className="searchbox"><I.search /><input type="search" placeholder={t('Search for a line')} aria-label={t('Search for a line')} value={query} onChange={e => setQuery(e.target.value)} /></div>}
    <div className="card">
      {matches.map((x, i) => <MenuRow key={i} icon={modeCat(x.mode)} color={'#' + lineColor(x.routeColor, x.mode)}
        label={[lineLabel(x), direction(x)].filter(Boolean).join(' · ')} detail={kind === 'addLine' ? x.agencyName : t(depInfo(x).rt ? 'Live' : 'Scheduled')}
        value={kind !== 'addLine' ? fmtTime(boardingTime(x.place, kind)) : null}
        disabled={!x.tripId && ['exit','line'].includes(kind)}
        onClick={() => select(x)} />)}
      {!matches.length && <Hint>{t(state.error ? "Couldn't load this stop." : 'No upcoming departures found.')}</Hint>}
    </div>
    <button className="center" onClick={() => setRetry(v => v + 1)}>{t('Refresh')}</button>
  </>
}

export function PickDeparture(props) {
  const { screen, update, prefs, say, pop, openTrip, loadBoard } = props
  const { panel: kind, line } = screen
  const [stop, setStop] = useState(line?.stop)
  const [trip, setTrip] = useState(null)
  const [item, setItem] = useState(null)
  const [minutes, setMinutes] = useState(kind === 'last' ? 15 : 5)
  const [reminder, setReminder] = useState(null)
  const select = x => {
    if (kind === 'line') return openTrip(x)
    if (kind === 'addLine') {
      const l = savedLine(stop, x)
      if (prefs.lines.some(v => v.id === l.id)) return say(t('Already saved'))
      update({ lines: [...prefs.lines, l] })
      say(t('Saved'))
      pop()
    } else if (kind === 'exit') setTrip({ tripId: x.tripId, name: lineLabel(x), head: direction(x), boarding: x.place })
    else setItem({ ...x, place: { ...x.place, name: x.place.name || stop.name } })
  }
  const save = r => {
    if (r.when <= Date.now()) return say(t('This departure has passed.'))
    update({ reminders: [...prefs.reminders.filter(a => a.id !== r.id), r].sort((a,b) => a.due - b.due) })
    pop()
  }
  const reset = () => { setItem(null); setTrip(null); setReminder(null); setStop(null) }
  const r = reminder || (item && boardingReminder(item, kind, minutes))
  if (!stop && !trip) return <>
    {kind === 'exit' && !!props.recentTrips.length && <>
      <h2>{t('Recently viewed trips')}</h2><div className="card">
        {props.recentTrips.map(l => <MenuRow key={l.tripId} label={l.name} detail={l.head} onClick={() => setTrip(l)} />)}
      </div>
    </>}
    <h2>{t('Choose a stop')}</h2>
    <FindPlace {...props} stopOnly onPick={setStop} />
  </>
  return <>
    <div className="card"><MenuRow label={trip ? [trip.name, trip.head].filter(Boolean).join(' · ') : nice(stop.name)}
      detail={line ? line.name + ' · ' + line.head : null} trailing={!line && <button className="link" onClick={reset}>{t('Change')}</button>} /></div>
    {r ? <>
      {item && <Choices label="Remind me" value={minutes} options={[[5,'5 min'],[10,'10 min'],[15,'15 min']]} onChange={setMinutes} />}
      <div className="card"><MenuRow label={r.line + ' · ' + (item ? direction(item) : r.stop)} value={fmtTime(r.when)}
        detail={r.due <= Date.now() ? t('The reminder will appear now.') : t('Alert at {time}', {time: fmtTime(r.due)})} /></div>
      <button className="btn primary wide" onClick={() => save(r)}>{t('Set reminder')}</button>
      <button className="center" onClick={() => { setReminder(null); setItem(null) }}>{t('Choose again')}</button>
    </> : trip ? <StopChoices trip={trip} onSelect={setReminder} /> :
      <Board key={stopKey(stop)} kind={kind} stop={stop} line={line} select={select} loadBoard={loadBoard} />}
  </>
}
