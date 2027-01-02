import { useMemo } from 'react'
import { I } from '../icons.jsx'
import { t } from '../i18n.js'
import { ld, nice } from '../util.js'
import { lineLabel, direction, stopTime } from './travel.js'
import { Choices, MenuRow } from './controls.jsx'
import { SavedPlaces, SavedRoutes, AddPlace, AddRoute, FavouriteStops } from './Saved.jsx'
import { ReminderList, FavouriteLines, PickDeparture } from './Reminders.jsx'
import { TravelPreferences, Display, DataSettings, Timetables, About } from './Settings.jsx'
import { StrikeAlerts } from './StrikeAlerts.jsx'
import './more.css'

const panels = {
  reminders: ['Travel alerts', ReminderList],
  strikes: ['Strike alerts', StrikeAlerts],
  arrival: ['Arrival alert', PickDeparture],
  exit: ['Get off alert', PickDeparture],
  last: ['Last departure', PickDeparture],
  lines: ['Favourite lines', FavouriteLines],
  addLine: ['Add a line', PickDeparture],
  line: ['Departures', PickDeparture],
  routes: ['Saved routes', SavedRoutes],
  newRoute: ['Add a route', AddRoute],
  places: ['Saved places', SavedPlaces],
  newPlace: ['Add a place', AddPlace],
  stops: ['Favourite stops', FavouriteStops],
  travel: ['Travel preferences', TravelPreferences],
  display: ['Display & time', Display],
  data: ['Location & data', DataSettings],
  boards: ['Offline timetables', Timetables],
  about: ['About & privacy', About],
}

function recentTrips() {
  const trips = []
  for (const tripId of ld('cache.trips', [])) {
    const l = ld('cache.trip.' + tripId, null)?.d?.l
    if (l?.to && !l.cancelled && stopTime(l.to) > Date.now()) {
      trips.push({ tripId, name: lineLabel(l) || nice(l.from.name), head: direction(l) || nice(l.to.name) })
    }
  }
  return trips
}

export function More(props) {
  const { screen, push, pop, prefs, favStops, favs, lang, setL, theme, setTheme, children, share, contact, clearAll, user, signOut } = props
  const open = (panel, data) => push({ t: 'more', panel, ...data })
  const { panel } = screen
  const trips = useMemo(() => panel === 'exit' ? recentTrips() : [], [panel])
  if (panel) {
    const [title, Page] = panels[panel]
    return <div className="more-menu">
      <div className="head"><button className="back" onClick={pop}><I.back />{t('Back')}</button></div>
      <h1 className="title">{t(title)}</h1>
      <Page {...props} open={open} recentTrips={trips} />
    </div>
  }
  const link = (panel, icon, color, count) => <MenuRow label={t(panels[panel][0])} icon={icon} color={color}
    value={count || null} onClick={() => open(panel)} />
  return <div className="more-menu">
    <h1 className="title">{t('More')}</h1>
    {children}
    <h2>{t('My travel')}</h2>
    <div className="card">
      {link('reminders', 'bell', '#d85331', prefs.reminders.length)}
      {link('strikes', 'warn', props.strikes.items.length ? '#c8292d' : '#566476', props.strikes.items.length)}
      {link('routes', 'route', '#1078cd', prefs.routes.length)}
      {link('lines', 'bus', '#7651c4', prefs.lines.length)}
      {link('places', 'loc', '#09855c', Object.values(favs).filter(Boolean).length + prefs.places.length)}
      {link('stops', 'star', '#cc8014', favStops.length)}
    </div>
    <Choices label="Language" value={lang} onChange={setL} options={[['en','English'],['it','Italiano']]} />
    <Choices label="Appearance" value={theme} onChange={setTheme} options={[['system','System'],['light','Light'],['dark','Dark'],['night','Night']]} />
    <h2>{t('Preferences')}</h2>
    <div className="card">
      {link('travel', 'settings', '#09855c')}
      {link('display', 'display', '#6856cb')}
      {link('data', 'locate', '#1675cc')}
    </div>
    <h2>{t('App')}</h2>
    <div className="card">
      <MenuRow icon="upload" label={t('Share the app')} onClick={share} />
      {contact.includes('@') && <MenuRow icon="ext" label={t('Send feedback')} href={'mailto:' + contact + '?subject=GoItalia%20feedback'} />}
      <MenuRow icon="live" color="#1078cd" label={t('Live data status')} detail={t('Official feeds, GPS freshness and update interval')} onClick={() => push({ t: 'livestatus' })} />
      {link('about', 'info', '#566476')}
      <MenuRow icon="bin" danger label={t('Delete saved data')} detail={t('Favourites, places, settings and profile on this device')} onClick={clearAll} />
      {user && <MenuRow icon="exit" label={t('Sign out')} onClick={signOut} />}
    </div>
    <p className="copy sources"><a href="https://transitous.org/sources/" target="_blank" rel="noreferrer">Transitous</a> · <a href="https://romamobilita.it/sistemi-e-tecnologie/open-data/" target="_blank" rel="noreferrer">Roma Mobilità</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a><br /><a href="https://github.com/infoadnan/goitalia" target="_blank" rel="noreferrer">GoItalia · GitHub</a></p>
    <p className="copy">Copyright by ITGo</p>
  </div>
}
