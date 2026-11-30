import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Grid2X2, ImageOff, Images, RotateCw, SearchX, Star, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/base/buttons/button'
import { IconButton } from '@/components/base/buttons/icon-button'
import { Select, SelectItem } from '@/components/base/select/select'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Skeleton } from '@/components/base/skeleton/skeleton'
import { cx } from '@/utils/cx'
import { captureFilename, mediaUrl } from './captures'
import type { Capture } from './captures'
import { densities } from './preferences'
import type { Density, FixtureState } from './preferences'

export type MediaFilter = 'all' | 'screenshots' | 'videos'
type Day = { key: string; label: string; month: string; captures: Capture[] }
const dayFormat = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const monthFormat = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' })

function captureDays(captures: Capture[]) {
  const days = new Map<string, Day>()
  for (const item of captures) {
    const key = item.date.slice(0, 10)
    let day = days.get(key)
    if (!day) {
      const date = new Date(item.date)
      day = { key, label: dayFormat.format(date), month: monthFormat.format(date), captures: [] }
      days.set(key, day)
    }
    day.captures.push(item)
  }
  return [...days.values()]
}

export function GalleryToolbar({ density, setDensity, filter, setFilter }: {
  density: Density
  setDensity: (density: Density) => void
  filter: MediaFilter
  setFilter: (filter: MediaFilter) => void
}) {
  return (
    <div className="gallery-toolbar">
      <SegmentedControl
        aria-label="Capture type"
        selectedKeys={[filter]}
        onSelectionChange={(keys) => {
          const next = [...keys][0]
          if (next === 'all' || next === 'screenshots' || next === 'videos') setFilter(next)
        }}
      >
        <SegmentedControlItem id="all">All captures</SegmentedControlItem>
        <SegmentedControlItem id="screenshots">Screenshots</SegmentedControlItem>
        <SegmentedControlItem id="videos">Videos</SegmentedControlItem>
      </SegmentedControl>
      <Select
        className="density-control"
        size="sm"
        aria-label="Gallery density"
        selectedKey={density}
        onSelectionChange={(key) => { if (densities.includes(key as Density)) setDensity(key as Density) }}
        renderValue={<span className="density-value"><Grid2X2 size={15} aria-hidden /><span>{density}</span></span>}
      >
        {densities.map((value) => <SelectItem key={value} id={value}>{value}</SelectItem>)}
      </Select>
    </div>
  )
}

function CaptureTile({ item, starred, toggle, open }: {
  item: Capture
  starred: boolean
  toggle: () => void
  open: (trigger: HTMLButtonElement) => void
}) {
  const [unavailable, setUnavailable] = useState(false)
  return (
    <article className="capture-tile">
      <button
        className="tile-open"
        onClick={(event) => open(event.currentTarget)}
        aria-label={`Open ${captureFilename(item)}`}
        aria-description={`${item.game}. ${item.video ? `Video, ${item.video.length}.` : 'Screenshot.'}${unavailable ? ' Preview unavailable.' : ''}`}
      >
        {!unavailable && <img src={mediaUrl(item)} alt={item.alt} width={item.width} height={item.height} loading="lazy" onError={() => setUnavailable(true)} />}
      </button>
      {unavailable && <span className="tile-fallback" aria-hidden><ImageOff size={20} />Preview unavailable</span>}
      <span className="tile-caption" aria-hidden><span>{item.game}</span></span>
      {item.video && <span className="duration" aria-hidden><Clapperboard size={13} />{item.video.length}</span>}
      <IconButton size="small" className={cx('tile-star', starred && 'is-starred')} aria-label={`Star ${captureFilename(item)}`} aria-pressed={starred} icon={Star} onClick={toggle} />
    </article>
  )
}

export function CollectionState({ status, type, recover }: { status: FixtureState; type: 'starred' | 'query' | 'library'; recover: () => void }) {
  if (status === 'loading') {
    return (
      <section className="timeline-loading" role="status" aria-label="Loading captures">
        <Skeleton className="loading-date" />
        <div className="capture-grid">{Array.from({ length: 12 }, (_, index) => <Skeleton key={index} className="loading-tile" />)}</div>
      </section>
    )
  }
  const error = status === 'error'
  const isLibraryEmpty = status === 'empty'
  const Mark = error ? TriangleAlert : type === 'query' ? SearchX : type === 'starred' ? Star : Images
  const title = error ? 'Couldn’t load captures' : isLibraryEmpty ? 'Your library is empty' : type === 'starred' ? 'No starred captures yet' : 'No matching captures'
  const message = error ? 'The sample library could not be loaded.' : isLibraryEmpty ? 'New screenshots and videos will appear here.' : type === 'starred' ? 'Star a capture to see it here.' : 'Try a different search or change the capture type.'
  const action = error ? 'Try again' : isLibraryEmpty ? 'Restore sample library' : type === 'query' ? 'Clear filters' : null
  return (
    <section className="collection-state" role={error ? 'alert' : 'status'}>
      <Mark size={23} aria-hidden />
      <h2>{title}</h2>
      <p>{message}</p>
      {action && <Button variant={status === 'ready' ? 'secondary' : 'primary'} leadingIcon={error ? RotateCw : undefined} onClick={recover}>{action}</Button>}
    </section>
  )
}

export function CaptureTimeline({ captures, starred, toggleStar, openViewer, timelineRevision }: {
  captures: Capture[]
  starred: string[]
  toggleStar: (id: string) => void
  openViewer: (item: Capture, trigger: HTMLButtonElement) => void
  timelineRevision: string
}) {
  const days = captureDays(captures)
  const months = days.filter((day, index) => index === 0 || day.key.slice(0, 7) !== days[index - 1].key.slice(0, 7))
  const [month, setMonth] = useState<string | undefined>(months[0]?.month)
  const timeline = useRef<HTMLDivElement>(null)
  const daysKey = days.map(({ key }) => key).join(',')
  useEffect(() => {
    const region = timeline.current
    if (!region) return
    const scroller = region.closest('.media-scroll')
    if (!scroller) return
    const markers = [...region.querySelectorAll<HTMLElement>('[data-month]')]
    function update() {
      if (!scroller) return
      const top = scroller.getBoundingClientRect().top + 54
      const active = markers.filter((marker) => marker.getBoundingClientRect().top <= top).at(-1) ?? markers[0]
      setMonth(active?.dataset.month)
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(region)
    return () => { scroller.removeEventListener('scroll', update); observer.disconnect() }
  }, [daysKey, timelineRevision])

  return (
    <div className="timeline-layout" ref={timeline}>
      <div className="timeline-days">
        {days.map((day) => (
          <section key={day.key} id={`day-${day.key}`} data-month={day.month} className="capture-day" aria-labelledby={`heading-${day.key}`}>
            <div className="day-heading">
              <h2 id={`heading-${day.key}`}><time dateTime={day.key}>{day.label}</time></h2>
              <span>{day.captures.length} {day.captures.length === 1 ? 'capture' : 'captures'}</span>
            </div>
            <div className="capture-grid">
              {day.captures.map((item) => (
                <CaptureTile key={item.id} item={item} starred={starred.includes(item.id)} toggle={() => toggleStar(item.id)} open={(trigger) => openViewer(item, trigger)} />
              ))}
            </div>
          </section>
        ))}
      </div>
      {months.length > 1 && (
        <nav className="month-index" aria-label="Jump to month">
          <span>{months[0].key.slice(0, 4)}</span>
          {months.map((item) => (
            <button key={item.key} aria-label={`Jump to ${item.month}`} aria-current={month === item.month ? 'location' : undefined} onClick={() => {
              const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
              document.getElementById(`day-${item.key}`)?.scrollIntoView({ behavior, block: 'start' })
            }}>{item.month}</button>
          ))}
        </nav>
      )}
    </div>
  )
}
