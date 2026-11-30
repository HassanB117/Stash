import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Copy, Download as DownloadIcon, ExternalLink, ImageOff, Info, Link2, Pause, Play, RotateCw, Star } from 'lucide-react'
import { Button, ButtonLink } from '@/components/base/buttons/button'
import { IconButton } from '@/components/base/buttons/icon-button'
import { Modal, ModalBody, ModalHeader } from '@/components/base/modal/modal'
import { ProgressBar } from '@/components/base/progress/progress'
import { Select, SelectItem } from '@/components/base/select/select'
import { cx } from '@/utils/cx'
import { captureFilename, captureFixtures, mediaUrl } from './captures'
import type { Capture } from './captures'
import { densities, themes } from './preferences'
import type { Density, FixtureState, Theme } from './preferences'

function CaptureMedia({ item }: { item: Capture }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <div className="media-unavailable" role="status"><ImageOff size={24} aria-hidden />This sample media could not be opened.</div>
  if (item.video) return <video controls playsInline preload="metadata" poster={mediaUrl(item)} src={mediaUrl(item, 'mp4')} aria-label={captureFilename(item)} onError={() => setFailed(true)} />
  return <img src={mediaUrl(item)} alt={item.alt} width={item.width} height={item.height} onError={() => setFailed(true)} />
}

function Download({ item, primary = false }: { item: Capture; primary?: boolean }) {
  const extension = item.video ? 'mp4' : 'webp'
  return <ButtonLink variant={primary ? 'primary' : 'secondary'} size="small" href={mediaUrl(item, extension)} download={captureFilename(item)} leadingIcon={DownloadIcon}>Download</ButtonLink>
}

export function CaptureViewer({ item, isStarred, toggleStar, close, previous, next }: {
  item: Capture
  isStarred: boolean
  toggleStar: () => void
  close: () => void
  previous?: () => void
  next?: () => void
}) {
  const [details, setDetails] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const linkField = useRef<HTMLInputElement>(null)
  const link = new URL(`#share/${item.id}`, window.location.href).toString()
  const size = item.video ?? item

  useEffect(() => { setCopyStatus('') }, [item.id])
  useEffect(() => {
    const handleKeys = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement
      if (element.closest('input, textarea, select, video, [contenteditable]')) return
      const action = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined
      if (action) {
        event.preventDefault()
        action()
      }
    }
    window.addEventListener('keydown', handleKeys)
    return () => window.removeEventListener('keydown', handleKeys)
  }, [previous, next])

  async function copyShare() {
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Link copied.')
    } catch {
      linkField.current?.select()
      setCopyStatus('Link selected. Copy it with your keyboard.')
    }
  }

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open) close() }} size="xl" className="viewer-panel">
      <ModalHeader title={captureFilename(item)} description={`${item.game} · ${item.video ? 'Video' : 'Screenshot'}`} closeLabel="Close capture" />
      <ModalBody>
        <div className="viewer-media"><CaptureMedia key={item.id} item={item} /></div>
        <div className="viewer-toolbar">
          <div className="viewer-actions">
            <IconButton size="small" icon={ChevronLeft} aria-label="Previous capture" disabled={!previous} onClick={previous} />
            <IconButton size="small" icon={ChevronRight} aria-label="Next capture" disabled={!next} onClick={next} />
          </div>
          <div className="viewer-actions">
            <IconButton size="small" icon={Star} className={cx(isStarred && 'is-starred')} aria-label={`Star ${captureFilename(item)}`} aria-pressed={isStarred} onClick={toggleStar} />
            <IconButton size="small" icon={Info} aria-label="Capture details" aria-expanded={details} aria-controls="capture-details" onClick={() => setDetails(!details)} />
            <Button variant={sharing ? 'secondary' : 'primary'} size="small" leadingIcon={Link2} aria-expanded={sharing} aria-controls="capture-share" onClick={() => { setSharing(!sharing); setCopyStatus('') }}>Share</Button>
            <Download item={item} />
          </div>
        </div>
        {details && (
          <dl id="capture-details" className="capture-details">
            <div><dt>Dimensions</dt><dd>{size.width} × {size.height}</dd></div>
            <div><dt>Format</dt><dd>{item.video ? 'MP4 · H.264' : 'WebP'}</dd></div>
            {item.video && <div><dt>Duration</dt><dd>{item.video.length}</dd></div>}
            <div><dt>Captured</dt><dd>{new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(item.date))}</dd></div>
          </dl>
        )}
        {sharing && (
          <div id="capture-share" className="share-controls">
            <label htmlFor="sample-link">Sample share link</label>
            <input id="sample-link" ref={linkField} value={link} readOnly />
            <Button size="small" leadingIcon={Copy} onClick={copyShare}>Copy link</Button>
            <ButtonLink variant="ghost" size="small" href={link} target="_blank" rel="noreferrer" trailingIcon={ExternalLink}>Preview share</ButtonLink>
            <p role="status">{copyStatus}</p>
          </div>
        )}
      </ModalBody>
    </Modal>
  )
}

export function SharePage({ item, brand }: { item: Capture | undefined; brand: ReactNode }) {
  return (
    <div className="share-page">
      <header>{brand}<ButtonLink variant="ghost" href="#">Back to library</ButtonLink></header>
      <main>
        {item ? (
          <>
            <div className="share-heading"><div><h1>{captureFilename(item)}</h1><p>{item.game} · Sample share</p></div><Download item={item} primary /></div>
            <div className="viewer-media"><CaptureMedia key={item.id} item={item} /></div>
          </>
        ) : (
          <div className="collection-state"><ImageOff size={24} aria-hidden /><h1>Capture unavailable</h1><p>This sample share does not match a capture in the prototype.</p></div>
        )}
      </main>
    </div>
  )
}

const stateOptions: { id: FixtureState; label: string }[] = [
  { id: 'ready', label: 'Sample library' },
  { id: 'loading', label: 'Loading' },
  { id: 'empty', label: 'Empty library' },
  { id: 'error', label: 'Load failed' },
]

export function Settings({ isOpen, close, density, setDensity, theme, setTheme, status, setStatus }: {
  isOpen: boolean
  close: () => void
  density: Density
  setDensity: (density: Density) => void
  theme: Theme
  setTheme: (theme: Theme) => void
  status: FixtureState
  setStatus: (state: FixtureState) => void
}) {
  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => { if (!open) close() }} size="md">
      <ModalHeader title="Settings" description="Preferences for this prototype" closeLabel="Close settings" />
      <ModalBody>
        <div className="settings-row">
          <div><h2 id="theme-label">Appearance</h2><p>Follow your system or choose a theme.</p></div>
          <Select size="sm" aria-labelledby="theme-label" selectedKey={theme} onSelectionChange={(key) => { if (themes.includes(key as Theme)) setTheme(key as Theme) }}>
            {themes.map((item) => <SelectItem key={item} id={item}>{item}</SelectItem>)}
          </Select>
        </div>
        <div className="settings-row">
          <div><h2 id="settings-density-label">Gallery density</h2><p>Set the thumbnail size across timelines.</p></div>
          <Select size="sm" aria-labelledby="settings-density-label" selectedKey={density} onSelectionChange={(key) => { if (densities.includes(key as Density)) setDensity(key as Density) }}>
            {densities.map((item) => <SelectItem key={item} id={item}>{item}</SelectItem>)}
          </Select>
        </div>
        <div className="settings-row">
          <div><h2 id="preview-state-label">Preview state</h2><p>Review how the library handles loading and errors.</p></div>
          <Select size="sm" aria-labelledby="preview-state-label" selectedKey={status} onSelectionChange={(key) => {
            const state = stateOptions.find((item) => item.id === key)
            if (state) { setStatus(state.id); close() }
          }}>
            {stateOptions.map((item) => <SelectItem key={item.id} id={item.id}>{item.label}</SelectItem>)}
          </Select>
        </div>
      </ModalBody>
    </Modal>
  )
}

export function BackgroundTasks({ paused, setPaused, refreshing, refresh, notice }: {
  paused: boolean
  setPaused: (paused: boolean) => void
  refreshing: boolean
  refresh: () => void
  notice: string
}) {
  return (
    <div className="task-list">
      <section>
        <div className="task-heading">
          <div><h2>Library scan</h2><p>{refreshing ? 'Checking sample files…' : `${captureFixtures.length} sample captures indexed`}</p></div>
          <Button size="small" leadingIcon={RotateCw} disabled={refreshing} onClick={refresh}>Rescan library</Button>
        </div>
        {notice && <p className="task-notice">{notice}</p>}
      </section>
      <section>
        <div className="task-heading">
          <div><h2>Media jobs</h2><p>{paused ? 'Paused · 6 queued' : 'Rendering · 2 active, 4 queued'}</p></div>
          <Button variant="secondary" size="small" leadingIcon={paused ? Play : Pause} onClick={() => setPaused(!paused)}>{paused ? 'Resume jobs' : 'Pause jobs'}</Button>
        </div>
        <ProgressBar aria-label="Demo render queue" value={18} maxValue={24} description="18 of 24 jobs completed" />
      </section>
    </div>
  )
}
