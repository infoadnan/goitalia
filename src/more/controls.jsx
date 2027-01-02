import { useEffect, useState } from 'react'
import { t, getLang } from '../i18n.js'
import { I } from '../icons.jsx'
import { get } from '../api.js'
import { nice } from '../util.js'
import { point, pointKey, stopKey, stopRef } from './travel.js'

const paths = {
  bell: 'M6 9a6 6 0 0112 0c0 6 2 6 2 8H4c0-2 2-2 2-8M10 20a2.5 2.5 0 004 0',
  settings: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z',
  display: 'M3 5h18v13H3zM9 21h6M8 14l2.5-6 2.5 6m-4-2h3m3-1h2v3h-2z',
  info: 'M21 12a9 9 0 11-18 0 9 9 0 0118 0M11 11h1v5m-1 0h2M12 7.5v.1',
  upload: 'M5 10v10h14V10M12 15V3m-4 4 4-4 4 4',
  bin: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  exit: 'M11 4H5v16h6m-1-8h11m-4-4 4 4-4 4',
}
export function SymbolIcon({ name }) {
  const Ic = I[name]
  return Ic ? <Ic /> : <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}

export function MenuRow({ icon, color, label, detail, value, onClick, href, trailing, disabled, danger }) {
  const Tag = href ? 'a' : onClick ? 'button' : 'div'
  return <Tag className={'more-row-item' + (danger ? ' danger' : '')} onClick={onClick} disabled={disabled}
    {...(href ? { href, target: '_blank', rel: 'noreferrer' } : {})}>
    {icon && <span className="more-icon" style={{ backgroundColor: color }}><SymbolIcon name={icon} /></span>}
    <span className="more-text"><b>{label}</b>{detail && <small>{detail}</small>}</span>
    {value != null && <span className="more-value">{value}</span>}
    {trailing ?? (href ? <I.ext /> : onClick ? <I.chev /> : null)}
  </Tag>
}

export function Toggle({ label, detail, checked, onChange, disabled }) {
  return <button role="switch" aria-checked={checked} className="more-row-item" disabled={disabled} onClick={() => onChange(!checked)}>
    <span className="more-text"><b>{label}</b>{detail && <small>{detail}</small>}</span>
    <span className="more-toggle" />
  </button>
}

export function Choices({ label, value, options, onChange }) {
  return <>
    <h2>{t(label)}</h2>
    <div role="group" aria-label={t(label)} className="seg">
      {options.map(([k, text]) => <button key={k} aria-pressed={value === k} onClick={() => onChange(k)}>{t(text)}</button>)}
    </div>
  </>
}

export function Remove({ name, onClick }) {
  return <button className="more-remove" aria-label={t('Remove') + ' ' + name} onClick={onClick}><SymbolIcon name="bin" /></button>
}

export function Hint({ children }) {
  return <p className="more-hint">{children}</p>
}

export function FindPlace({ stopOnly, onPick, nearby, favStops, favs, prefs, myLocation }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState({ items: [] })
  const q = query.trim()
  const [lat, lon] = nearby.center || [41.8902, 12.4922]
  useEffect(() => {
    if (q.length < 2) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const list = await get('/api/v1/geocode', { text: q, place: lat + ',' + lon, language: getLang() }, { ttl: 120 })
        const items = list.filter(o => !stopOnly || (o.type === 'STOP' && (o.id || o.stopId)))
        if (!stale) setResult({ q, items })
      } catch { if (!stale) setResult({ q, error: true, items: [] }) }
    }, 300)
    return () => { stale = true; clearTimeout(timer) }
  }, [q, lat, lon, stopOnly])
  const stops = new Map()
  for (const s of [...favStops, ...nearby.stops]) {
    const ref = stopRef(s)
    stops.set(stopKey(ref), ref)
  }
  const places = [...['home','work'].filter(k => favs[k]).map(k => ({ ...favs[k], label: t(k === 'home' ? 'Home' : 'Work') })), ...prefs.places]
  return <>
    <div className="searchbox"><I.search /><input type="search" autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
      placeholder={t(stopOnly ? 'Search for a stop' : 'Search address or stop')} aria-label={t(stopOnly ? 'Search for a stop' : 'Search address or stop')} /></div>
    {q.length >= 2 ? <div className="card" aria-live="polite">
      {result.q !== q ? <Hint>{t('Searching…')}</Hint> : result.error ? <Hint>{t("Can't reach live data.")}</Hint> :
       !result.items.length ? <Hint>{t('No matches. Try another name.')}</Hint> :
       result.items.map((o, i) => <MenuRow key={i} label={nice(o.name)} detail={[o.areas?.find(a => a.default)?.name || o.areas?.[0]?.name, stopOnly && (o.stopId || o.id)?.split('_').pop()].filter(Boolean).join(' · ')}
         onClick={() => onPick(stopOnly ? { ...point(o), stopId: o.stopId || o.id, exact: false } : point(o))} />)}
    </div> : <>
      {!stopOnly && (myLocation || places.length > 0) && <div className="card">
        {myLocation && <MenuRow icon="locate" label={t('My location')} onClick={() => onPick(null)} />}
        {places.map(p => <MenuRow key={p.label + pointKey(p)} label={p.label} detail={p.name} onClick={() => onPick(point(p))} />)}
      </div>}
      {stops.size > 0 && <><h2>{t('Stops nearby and favourites')}</h2><div className="card">
        {[...stops].map(([id, s]) => <MenuRow key={id} label={s.name} detail={id?.split('_').pop()} onClick={() => onPick(stopOnly ? s : point(s))} />)}
      </div></>}
    </>}
  </>
}
