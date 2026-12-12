import { HoroscopeCard } from './HoroscopeCard'
import { AiStatusContent, AiStatusDetail, aiStatusDescription, useAiStatus } from './AiStatusContent'
import { useEffect, useState } from 'react'
import { useLocation } from './useLocation'
import { MaterialIcon } from '../app/MaterialIcon'
import { AppLayout } from '../app/AppLayout'
import { loadSettings, persistSettings, type Settings } from './settings'
import { Panel, Modal, type CardKind } from './ui'
import { TimeContent, TimeDetail } from './TimeContent'
import { SettingsDialog } from './SettingsDialog'
import { CalendarContent, CalendarDetail } from './CalendarContent'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { dateKey, clock } from './time'
import { WeatherContent } from './WeatherContent'
import { WeatherDetail } from './WeatherDetail'
import { loadWeatherSettings, saveWeatherSettings } from './weather-city'
import { ServiceStatusSettings } from './ServiceStatusSettings'
import { DomainContent, DomainDetail, DNSHELoginLink } from './DomainContent'
import './sage-home.css'

export function Home() {
  const [settings, setSettings] = useState(loadSettings)
  const [weatherSettings, setWeatherSettings] = useState(loadWeatherSettings)
  const [weatherCityError, setWeatherCityError] = useState('')
  const [now, setNow] = useState(() => new Date())
  const [activeCard, setActiveCard] = useState<CardKind | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [serviceSettingsOpen, setServiceSettingsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const aiStatus = useAiStatus()
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(timer) }, [])
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const location = useLocation(settings)
  const weatherLocation = useLocation({ ...weatherSettings, overseas: [] })
  const weatherCity = weatherLocation.city
  const localZone = location.city.timeZone
  const domainQuery = useQuery({ queryKey: ['domains'], queryFn: ({ signal }) => api.domains(signal), staleTime: 300000, refetchOnWindowFocus: false })
  const city = location.city
  const weatherQuery = useQuery({ queryKey: ['weather', weatherCity.latitude, weatherCity.longitude, weatherCity.timeZone, dateKey(now, weatherCity.timeZone)],
    queryFn: ({ signal }) => api.weatherDetail(weatherCity, signal), staleTime: 300000 })
  const updated = (value?: string) => value ? `更新 ${clock(new Date(value), deviceZone)}` : '尚未获取'
  const save = (value: Settings) => { persistSettings(value); if (value.mode !== settings.mode) location.invalidate(); setSettings(value) }
  const submitSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!search.trim()) return
    const url = new URL('https://www.google.com/search')
    url.searchParams.set('q', search)
    window.open(url.toString(), '_blank', 'noopener,noreferrer')
    setSearch('')
  }
  const panels = {
    time: <Panel kind="time" open={() => setActiveCard('time')}><TimeContent now={now} localZone={localZone} localName={city.name} overseas={settings.overseas} /></Panel>,
    weather: <Panel kind="weather" open={() => setActiveCard('weather')} footer={<><a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> · {updated(weatherQuery.data?.fetchedAt)}</>} refresh={() => { void weatherQuery.refetch() }} loading={weatherQuery.isFetching}><WeatherContent query={weatherQuery} city={weatherCity} locationStatus={weatherLocation.pending ? '正在定位，暂时显示北京天气' : weatherLocation.error} /></Panel>,
    calendar: <Panel kind="calendar" open={() => setActiveCard('calendar')} footer="本地历法"><CalendarContent now={now} timeZone={localZone} /></Panel>,
    domains: <Panel kind="domains" open={() => setActiveCard('domains')} footer={<><DNSHELoginLink /> · {updated(domainQuery.data?.fetchedAt)}</>} refresh={() => { void domainQuery.refetch() }} loading={domainQuery.isFetching}><DomainContent query={domainQuery} now={now} localZone={deviceZone} /></Panel>,
    status: <Panel kind="ai" actions={<button type="button" className="service-settings-button" onClick={() => setServiceSettingsOpen(true)}><MaterialIcon name="settings" />设置服务</button>} open={() => setActiveCard('ai')} footer={!aiStatus.enabled.length ? '尚未选择服务' : aiStatus.query.data ? `检查 ${clock(new Date(aiStatus.query.data.checkedAt), deviceZone)}` : '尚未获取'} refresh={aiStatus.enabled.length ? () => { void aiStatus.query.refetch() } : undefined} loading={aiStatus.query.isFetching}><AiStatusContent view={aiStatus} /></Panel>,
  }
  const today = new Intl.DateTimeFormat('zh-CN', {month:'long',day:'numeric',weekday:'long',timeZone:localZone}).format(now)
  return <AppLayout page="home" className="home-app"><div className="home-page">
    <header className="home-header">
      <div className="home-intro"><h1 id="page-title" tabIndex={-1}>LifeSpace<span aria-hidden="true">.</span></h1><p>{today} <span className="home-intro-dot">·</span> 把今天放在眼前</p></div>
      <div className="home-header-actions">
        <form className="search-box" role="search" action="https://www.google.com/search" method="get" target="_blank" rel="noopener noreferrer" onSubmit={submitSearch}><MaterialIcon name="search" /><input name="q" aria-label="Google 搜索" placeholder="在 Google 中搜索" value={search} onChange={event => setSearch(event.target.value)} /><button type="submit" aria-label="搜索"><MaterialIcon name="arrow_forward" /></button></form>
        <button className="home-settings" type="button" aria-label="首页设置" onClick={() => setSettingsOpen(true)}><MaterialIcon name="settings"/></button>
      </div>
    </header>
    <section className="day-overview" aria-label="今日概览">{panels.time}{panels.weather}{panels.calendar}</section>
    <section className="operations-overview" aria-label="服务与域名">{panels.status}{panels.domains}</section>
    <section className="zodiac-overview" aria-label="星座运势"><HoroscopeCard now={now}/></section>
    <p className="page-note">生活有自己的节奏，今天也一样。</p>
  </div>
    {serviceSettingsOpen && <ServiceStatusSettings enabled={aiStatus.enabled} change={aiStatus.change} unsaved={aiStatus.unsaved} close={() => setServiceSettingsOpen(false)} />}
    {activeCard === 'ai' && <Modal title="服务状态" description={aiStatusDescription} close={() => setActiveCard(null)}><div className="detail-content"><AiStatusDetail view={aiStatus} /></div></Modal>}
    {activeCard === 'time' && <Modal title="世界时间" close={() => setActiveCard(null)}><div className="detail-content"><TimeDetail now={now} localZone={localZone} localName={city.name} overseas={settings.overseas} /></div></Modal>}
    {activeCard === 'calendar' && <Modal title="日历" className="calendar-modal" expandable close={() => setActiveCard(null)}><CalendarDetail now={now} timeZone={localZone} /></Modal>}
    {activeCard === 'weather' && <Modal title="天气" className="weather-modal" close={() => setActiveCard(null)}><WeatherDetail query={weatherQuery} city={weatherCity} now={now} cityError={weatherCityError} location={weatherLocation} chooseCity={value => { try { const next = saveWeatherSettings(value); if (next.mode !== weatherSettings.mode) weatherLocation.invalidate(); setWeatherSettings(next); if (!value && weatherSettings.mode === 'auto') weatherLocation.retry(); setWeatherCityError('') } catch { setWeatherCityError('浏览器未允许保存天气城市，请检查存储权限') } }} /></Modal>}
    {activeCard === 'domains' && <Modal title="DNSHE 域名" close={() => setActiveCard(null)}><div className="detail-content"><DomainDetail query={domainQuery} now={now} localZone={deviceZone} /></div></Modal>}
    {settingsOpen && <SettingsDialog settings={settings} location={location} save={save} close={() => setSettingsOpen(false)} />}
  </AppLayout>
}
