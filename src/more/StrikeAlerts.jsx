import { I } from '../icons.jsx'
import { t, getLang } from '../i18n.js'
import { fmtTime } from '../util.js'
import { Hint, MenuRow } from './controls.jsx'

const label = c => t(c[0].toUpperCase() + c.slice(1))
function when(ms) {
  const date = new Date(ms).toLocaleDateString(getLang() === 'it' ? 'it-IT' : 'en-GB',
    { timeZone: 'Europe/Rome', day: 'numeric', month: 'short' })
  return date + ' · ' + fmtTime(ms)
}

export function StrikeAlerts({ strikes, screen, refreshStrikes }) {
  const { items, busy, partial } = strikes
  const active = screen.category ? items.filter(x => x.services[screen.category]) : items
  return <>
    {screen.category && <h2>{label(screen.category)}</h2>}
    {active.map(a => <div className="card strike-info" key={a.key}>
      <div className="strike-heading"><I.warn />{t('Strike in progress')}</div>
      {Object.entries(a.services).map(([mode, lines]) =>
        <div className="strike-line" key={mode}>
          <b>{label(mode)}</b>{lines.length > 0 && <span>{lines.join(', ')}</span>}
        </div>)}
      {!!a.title && <strong>{a.title}</strong>}
      {!!a.description && a.description !== a.title && <p>{a.description}</p>}
      {Number.isFinite(a.start) && <small>{t('From')} {when(a.start)}</small>}
      {Number.isFinite(a.end) && <small>{t('Until')} {when(a.end)}</small>}
      <small>{a.source}</small>
    </div>)}
    {!active.length && !busy && !partial && <Hint>{t(screen.category ? 'No active strike reported for this service.' : 'No active strikes reported for nearby services.')}</Hint>}
    {partial && !busy && <Hint>{t('Some strike information is unavailable. Check the official calendar.')}</Hint>}
    <div className="card">
      <MenuRow label={t('Official strike calendar')} detail={t('Italian Ministry of Transport')} href="https://scioperi.mit.gov.it/scioperi" />
    </div>
    <button className="btn tonal wide" onClick={refreshStrikes} disabled={busy}><I.refresh />{t(busy ? 'Updating…' : 'Refresh')}</button>
  </>
}
