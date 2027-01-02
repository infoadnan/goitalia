import { useState } from 'react'
import { t } from '../i18n.js'
import { nice } from '../util.js'
import { I } from '../icons.jsx'
import { point, pointKey, routeKey, stopRef } from './travel.js'
import { FindPlace, Hint, MenuRow, Remove, Toggle } from './controls.jsx'

export function SavedPlaces(props) {
  const { favs, setFavs, prefs, update, push, open, startRoute } = props
  return <>
    <div className="card">
      {['home', 'work'].map(k => <div className="more-pair" key={k}>
        <MenuRow label={t(k === 'home' ? 'Home' : 'Work')} detail={favs[k]?.name || t('Not set')}
          value={t(favs[k] ? 'Change' : 'Set')} onClick={() => push({ t: 'place', k })} />
        {favs[k] && <Remove name={favs[k].name} onClick={() => { const f = { ...favs }; delete f[k]; setFavs(f) }} />}
      </div>)}
    </div>
    {!!prefs.places.length && <div className="card">
      {prefs.places.map(p => <div className="more-pair" key={pointKey(p)}>
        <MenuRow label={p.label} detail={p.name} onClick={() => startRoute({ from: null, to: p })} />
        <Remove name={p.label} onClick={() => update({ places: prefs.places.filter(v => v !== p) })} />
      </div>)}
    </div>}
    <button className="btn primary wide" onClick={() => open('newPlace')}>{t('Add a place')}</button>
  </>
}

export function AddPlace(props) {
  const { prefs, update, pop } = props
  const [place, setPlace] = useState(null)
  const [label, setLabel] = useState('')
  if (!place) return <FindPlace {...props} onPick={setPlace} />
  const save = e => {
    e.preventDefault()
    const saved = { ...point(place), label: label.trim() || place.name }
    update({ places: [saved, ...prefs.places.filter(v => pointKey(v) !== pointKey(saved))] })
    pop()
  }
  return <form className="form" onSubmit={save}>
    <div className="card"><MenuRow label={place.name} trailing={<button type="button" className="link" onClick={() => setPlace(null)}>{t('Change')}</button>} /></div>
    <label><span>{t('Place name')}</span><input maxLength={50} placeholder={t('School, gym, shop…')} value={label} onChange={e => setLabel(e.target.value)} /></label>
    <button className="btn primary" type="submit">{t('Save')}</button>
  </form>
}

export function FavouriteStops({ favStops, setFavStops, push }) {
  return <div className="card">{favStops.length ? favStops.map(f => <div className="more-pair" key={f.id}>
    <MenuRow icon="loc" label={nice(f.name)} onClick={() => push({ t: 'stop', s: stopRef(f) })} />
    <Remove name={f.name} onClick={() => setFavStops(favStops.filter(v => v.id !== f.id))} />
  </div>) : <Hint>{t('No favourite stops yet. Tap the star on a stop to add it.')}</Hint>}</div>
}

export function SavedRoutes({ prefs, update, startRoute, open, plan, say }) {
  const title = route => (route.from?.name || t('My location')) + ' → ' + route.to.name
  const saved = r => prefs.routes.some(x => routeKey(x) === routeKey(r))
  const save = r => {
    if (saved(r)) return say(t('Already saved'))
    update({ routes: [...prefs.routes, { from: r.from?.isLocation ? null : point(r.from), to: point(r.to) }] })
    say(t('Saved'))
  }
  return <>
    {!!prefs.routes.length && <div className="card">
      {prefs.routes.map(r => <div className="more-pair" key={routeKey(r)}>
        <MenuRow icon="route" label={r.label || title(r)} detail={r.label && title(r)} onClick={() => startRoute(r)} />
        <Remove name={title(r)} onClick={() => update({ routes: prefs.routes.filter(v => v !== r) })} />
      </div>)}
    </div>}
    <button className="btn primary wide" onClick={() => open('newRoute')}>{t('Add a route')}</button>
    {plan.to && !plan.to.isLocation && !saved(plan) && <><h2>{t('Current route')}</h2><div className="card">
      <MenuRow label={title(plan)} trailing={<button className="link" onClick={() => save(plan)}>{t('Save')}</button>} />
    </div></>}
    <h2>{t('Recent journeys')}</h2>
    <div className="card">
      <Toggle label={t('Remember searches')} detail={t('Keep the last 10 routes on this device. Turning this off clears the list.')}
        checked={prefs.history} onChange={history => update({ history, recent: history ? prefs.recent : [] })} />
      {prefs.history && prefs.recent.map(r => <div className="more-pair" key={routeKey(r)}>
        <MenuRow label={title(r)} onClick={() => startRoute(r)} />
        {!saved(r) && <button className="link" onClick={() => save(r)}>{t('Save')}</button>}
      </div>)}
    </div>
    {!!prefs.recent.length && <button className="link" onClick={() => update({ recent: [] })}>{t('Clear history')}</button>}
  </>
}

export function AddRoute(props) {
  const { prefs, update, pop, say } = props
  const [from, setFrom] = useState(null)
  const [to, setTo] = useState(null)
  const [field, setField] = useState('to')
  const [label, setLabel] = useState('')
  const save = () => {
    if (pointKey(from) === pointKey(to)) return say(t('Choose a different destination.'))
    const route = { from, to, label: label.trim() }
    if (prefs.routes.some(v => routeKey(v) === routeKey(route))) return say(t('Already saved'))
    update({ routes: [...prefs.routes, route] })
    pop()
  }
  return <>
    <div className="card">
      <MenuRow label={from?.name || t('My location')} detail={t('From')} onClick={() => setField('from')} />
      <MenuRow label={to?.name || t('Where to?')} detail={t('To')} onClick={() => setField('to')} />
    </div>
    {field ? <>
      <h2>{t(field === 'from' ? 'From' : 'To')}</h2>
      <FindPlace key={field} {...props} myLocation={field === 'from'} onPick={p => {
        if (field === 'from') { setFrom(p); setField(to ? '' : 'to') }
        else { setTo(p); setField('') }
      }} />
    </> : <>
      <div className="form"><label><span>{t('Route name')} ({t('optional')})</span><input maxLength={60} value={label} onChange={e => setLabel(e.target.value)} /></label></div>
      <button className="btn primary wide" onClick={save}><I.star />{t('Save route')}</button>
    </>}
  </>
}
