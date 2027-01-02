import { useState } from 'react'
import { t } from '../i18n.js'
import { fmtTime, fmtDay, ld, nice } from '../util.js'
import { clearTimetables, modes, stopKey, lineLabel, direction, upcoming } from './travel.js'
import { Choices, Toggle, Hint, MenuRow, Remove, FindPlace } from './controls.jsx'
import { version } from '../../package.json'

export function TravelPreferences({ prefs, update, pref, setPref, say }) {
  const keys = Object.keys(modes)
  const enabled = prefs.modes.length ? prefs.modes : keys
  const toggle = k => {
    const next = enabled.includes(k) ? enabled.filter(v => v !== k) : [...enabled, k]
    if (!next.length) return say(t('Keep at least one mode of transport.'))
    update({ modes: next.length === keys.length ? [] : next })
  }
  return <>
    <Choices label="Route preference" value={pref} onChange={setPref} options={[['fast','Fastest'],['fewest','Fewest changes'],['walk','Least walking']]} />
    <Choices label="Walking speed" value={prefs.pace} onChange={pace => update({ pace })} options={[['slow','Slow'],['normal','Normal'],['fast','Fast']]} />
    <Choices label="Maximum walking distance" value={prefs.limit} onChange={limit => update({ limit })} options={[[0,'Any'],[300,'300 m'],[500,'500 m'],[1000,'1 km']]} />
    <h2>{t('Preferred transport')}</h2>
    <div className="card">
      {keys.map(k => <Toggle key={k} label={t(k[0].toUpperCase() + k.slice(1))} checked={enabled.includes(k)} onChange={() => toggle(k)} />)}
    </div>
    <Hint>{t('These filters apply to new route searches. The walking limit covers the whole journey.')}</Hint>
    <button className="center" onClick={() => { setPref('fast'); update({ pace: 'normal', limit: 0, modes: [] }) }}>{t('Reset route preferences')}</button>
  </>
}

export function Display({ prefs, update }) {
  return <>
    <Choices label="Home screen layout" value={prefs.layout} onChange={layout => update({ layout })} options={[['compact','Compact'],['standard','Standard'],['large','Large']]} />
    <Hint>{t('Adjust the size of the Around You cards. Standard keeps the current layout.')}</Hint>
    <Choices label="Departure display" value={prefs.display} onChange={display => update({ display })} options={[['minutes','Countdown'],['clock','Time'],['both','Both']]} />
    <Choices label="Time format" value={prefs.clock} onChange={clock => update({ clock })} options={[['12','12 h'],['24','24 h']]} />
    <Choices label="Map style" value={prefs.mapStyle} onChange={mapStyle => update({ mapStyle })} options={[['auto','Automatic'],['light','Light'],['dark','Dark']]} />
  </>
}

const BOARD_KEY = 'cache.more.boards'
export function DataSettings({ prefs, update, estPos, setEstPos, open, say, clearCache }) {
  const clean = () => {
    if (!confirm(t('Clear downloaded timetables and temporary data? Your saved routes and favourites will stay.'))) return
    try {
      clearTimetables()
      clearCache()
      say(t('Cache cleared'))
    } catch { say(t('Could not clear the cache.')) }
  }
  return <>
    <h2>{t('Location')}</h2>
    <div className="card">
      <Toggle label={t('High accuracy')} detail={t('Request a more precise position on the next location check.')} checked={prefs.precise} onChange={precise => update({ precise })} />
      <Toggle label={t('Estimated position')} checked={estPos} onChange={setEstPos} />
    </div>
    <Hint>{t('When a bus has no official GPS, show a grey estimate from the stop times. It is never shown as live.')}</Hint>
    <h2>{t('Data')}</h2>
    <div className="card">
      <Toggle label={t('Data saver')} detail={t('Refresh nearby departures less often. Active reminders still update.')} checked={prefs.saver} onChange={saver => update({ saver })} />
      <MenuRow label={t('Offline timetables')} onClick={() => open('boards')} />
      <MenuRow label={t('Clear cache')} onClick={clean} />
    </div>
  </>
}

export function Timetables(props) {
  const [boards, setBoards] = useState(() => ld(BOARD_KEY, []))
  const [pick, setPick] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(null)
  const store = next => {
    try { localStorage.setItem(BOARD_KEY, JSON.stringify(next)); setBoards(next); return true }
    catch { props.say(t('Storage unavailable.')); return false }
  }
  const download = async s => {
    setBusy(true)
    try {
      const rows = upcoming(await props.loadBoard(s, 30, 0)).map(x => ({
        label: [lineLabel(x), direction(x)].filter(Boolean).join(' · '),
        time: x.place.scheduledDeparture || x.place.departure,
      }))
      if (!rows.length) return props.say(t('No upcoming departures found.'))
      const board = { name: s.name, id: stopKey(s), time: Date.now(), rows }
      if (store([board, ...boards.filter(b => b.id !== board.id)])) { setSelected(board); setPick(false) }
    } catch { props.say(t("Couldn't load this stop.")) }
    finally { setBusy(false) }
  }
  if (busy) return <Hint>{t('Searching…')}</Hint>
  if (selected) return <>
    <button className="link" onClick={() => setSelected(null)}>{t('All saved stops')}</button>
    <h2>{nice(selected.name)}</h2>
    <Hint>{t('Saved')} · {fmtDay(selected.time)} · {fmtTime(selected.time)} · {t('Scheduled')}</Hint>
    <div className="card">{selected.rows.map((r, i) => <MenuRow key={i} label={r.label} detail={fmtDay(r.time)} value={fmtTime(r.time)} />)}</div>
  </>
  if (pick) return <FindPlace {...props} stopOnly onPick={download} />
  return <>
    <Hint>{t('Save a copy of upcoming departures to read without a connection while the app stays open. Times do not update automatically.')}</Hint>
    <button className="btn primary wide" onClick={() => setPick(true)}>{t('Save a timetable')}</button>
    <div className="card">{boards.map(b => <div key={b.id} className="more-pair">
      <MenuRow label={nice(b.name)} detail={fmtDay(b.time) + ' · ' + fmtTime(b.time)} onClick={() => setSelected(b)} />
      <Remove name={b.name} onClick={() => store(boards.filter(a => a.id !== b.id))} />
    </div>)}</div>
  </>
}

export function About() {
  return <>
    <div className="card"><MenuRow icon="nav" label="GoItalia" detail={t('Version') + ' ' + version} /></div>
    <h2>{t('Privacy')}</h2>
    <Hint>{t('Saved routes, custom places, lines, reminders and optional journey history are stored on this device. You can clear them in More.')}</Hint>
    <Hint>{t('Location is used for nearby stops and directions. Transitous receives search terms, stops and route coordinates. Map providers receive the area you view.')}</Hint>
    <h2>{t('Help')}</h2>
    <div className="card">
      <MenuRow label={t('Report incorrect information')} detail={t('GitHub reports are public. Leave out personal details.')} href="https://github.com/infoadnan/goitalia/issues/new" />
      <MenuRow label={t('Data sources')} href="https://transitous.org/sources/" />
      <MenuRow label="OpenStreetMap" href="https://www.openstreetmap.org/copyright" />
    </div>
  </>
}
