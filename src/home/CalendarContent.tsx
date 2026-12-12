import { SolarDay } from 'tyme4ts'
import { dateKey } from './time'

function calendarDay(now: Date, timeZone: string) {
  const [year, month, day] = dateKey(now, timeZone).split('-').map(Number)
  const daysInYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365
  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86400000) + 1
  const percent = Math.round((dayOfYear / daysInYear) * 100)
  return { year, month, day, dayOfYear, daysInYear, percent, lunar: SolarDay.fromYmd(year, month, day).getLunarDay() }
}
export function CalendarContent({ now, timeZone }: { now: Date; timeZone: string }) {
  const { year, month, day, dayOfYear, daysInYear, percent, lunar } = calendarDay(now, timeZone)
  return <div className="calendar-content"><div className="calendar-day"><span>{year} 年 {month} 月</span><strong>{String(day).padStart(2, '0')}</strong><p>{new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone }).format(now)}</p></div>
    <div className="lunar-summary"><span>{lunar.toString()}</span><div><b>宜</b><p>{lunar.getRecommends().slice(0, 3).map(item => item.getName()).join(' · ') || '—'}</p></div><div><b>忌</b><p>{lunar.getAvoids().slice(0, 3).map(item => item.getName()).join(' · ') || '—'}</p></div></div>
    <div className="year-rhythm" aria-label={`年度进度 ${percent}%`}><div className="year-rhythm-head"><span>今年第 {dayOfYear} / {daysInYear} 天</span><strong>{percent}%</strong></div><div className="year-rhythm-track"><span style={{ width: `${percent}%` }} /></div></div>
  </div>
}
export { CalendarDetail } from './CalendarDetail'
