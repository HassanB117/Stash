import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ChevronRight, Menu, Moon, RotateCw, Sun } from 'lucide-react'
import { Button } from '@/components/base/buttons/button'
import { IconButton } from '@/components/base/buttons/icon-button'
import { Drawer } from '@/components/base/drawer/drawer'
import { Kbd } from '@/components/base/kbd/kbd'
import { SearchField } from '@/components/base/search-field/search-field'
import { DirectionProvider } from '@/components/foundations/direction/direction'
import { captureFilename, captureFixtures, coverIds, mediaUrl } from './captures'
import type { Capture } from './captures'
import { BackgroundTasks, CaptureViewer, Settings, SharePage } from './panels'
import { useAppearance, usePreference } from './preferences'
import type { Density, FixtureState } from './preferences'
import { Brand, LibrarySidebar } from './sidebar'
import type { Section } from './sidebar'
import { CaptureTimeline, CollectionState, GalleryToolbar } from './timeline'
import type { MediaFilter } from './timeline'
import '@fontsource-variable/inter'
import '../styles/globals.css'
import './tokens.css'
import './prototype.css'

function GameLibrary({ covers, captures, open }: { covers: Capture[]; captures: Capture[]; open: (game: string) => void }) {
  return (
    <section className="game-shelf" aria-label="Game covers">
      {covers.map((cover) => {
        const count = captures.filter((item) => item.game === cover.game).length
        return (
          <button className="game-cover" key={cover.game} onClick={() => open(cover.game)}>
            <div className="cover-art"><img src={mediaUrl(cover)} alt="" width={cover.width} height={cover.height} /></div>
            <div className="game-copy"><h2>{cover.game}</h2><p>{count} captures</p></div>
          </button>
        )
      })}
    </section>
  )
}

function Gallery({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  const [section, setSection] = useState<Section>('Recent')
  const [game, setGame] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<MediaFilter>('all')
  const [density, setDensity] = usePreference<Density>('density', 'Comfortable')
  const [compactSidebar, setCompactSidebar] = usePreference('sidebar-collapsed', false)
  const [starred, setStarred] = usePreference('stars', ['last-gate', 'sunken-keep', 'blue-orbit'])
  const [status, setStatus] = useState<FixtureState>('loading')
  const [drawer, setDrawer] = useState(false)
  const [viewer, setViewer] = useState<Capture>()
  const [settings, setSettings] = useState(false)
  const [paused, setPaused] = useState(false)
  const [notice, setNotice] = useState('')
  const search = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const dialogTrigger = useRef<HTMLElement | null>(null)
  const loadingTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const isBrowsing = section !== 'Background tasks'

  useEffect(() => {
    loadingTimer.current = setTimeout(() => setStatus('ready'), 270)
    return () => clearTimeout(loadingTimer.current)
  }, [])

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (viewer || settings || drawer) return
      const target = event.target as HTMLElement
      if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !target.closest('input, textarea, select, [contenteditable]'))) {
        event.preventDefault()
        if (!isBrowsing) setSection('Recent')
        requestAnimationFrame(() => search.current?.querySelector('input')?.focus())
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [drawer, isBrowsing, settings, viewer])

  function loadSample() {
    clearTimeout(loadingTimer.current)
    setStatus('loading')
    setNotice('Checking the sample library.')
    loadingTimer.current = setTimeout(() => {
      setStatus('ready')
      setNotice('Sample library is up to date.')
    }, 620)
  }

  function previewState(state: FixtureState) {
    clearTimeout(loadingTimer.current)
    setStatus(state)
    setNotice('')
    setSection('Recent')
    setGame('')
    setQuery('')
    setFilter('all')
    scroller.current?.scrollTo(0, 0)
  }

  function closeDrawer() {
    setDrawer(false)
    requestAnimationFrame(() => menuButton.current?.focus())
  }

  function navigate(destination: Section, name = '') {
    setSection(destination)
    setGame(name)
    setFilter('all')
    setQuery('')
    scroller.current?.scrollTo(0, 0)
    if (drawer) closeDrawer()
  }

  function toggleStar(id: string) {
    setStarred((items) => items.includes(id) ? items.filter((key) => key !== id) : [...items, id])
  }

  function openSettings() {
    dialogTrigger.current = drawer ? menuButton.current : document.activeElement as HTMLElement
    setDrawer(false)
    setSettings(true)
  }

  function restoreDialogFocus() {
    requestAnimationFrame(() => {
      const trigger = dialogTrigger.current
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else search.current?.querySelector('input')?.focus({ preventScroll: true })
    })
  }

  const captures = status === 'ready' ? captureFixtures : []
  const games = [...new Set(captures.map((item) => item.game))]
  const covers = games.flatMap((name) => captures.find((item) => item.id === coverIds[name]) ?? [])
  const normalized = query.trim().toLowerCase()
  const gamesView = section === 'Games' && !game
  const shownCovers = covers.filter((item) => item.game.toLowerCase().includes(normalized))
  const visible = captures.filter((item) => (
    (section !== 'Starred' || starred.includes(item.id))
    && (!game || game === item.game)
    && (!normalized || `${captureFilename(item)} ${item.game}`.toLowerCase().includes(normalized))
    && (filter === 'all' || (filter === 'videos' ? Boolean(item.video) : !item.video))
  ))
  const selectedIndex = visible.findIndex((item) => item.id === viewer?.id)
  const heading = game || (section === 'Recent' ? 'Recent captures' : section)
  const captureSummary = `${visible.length} ${visible.length === 1 ? 'capture' : 'captures'}`
  const sidebarProps = { section, game, covers, navigate, openGame: (name: string) => navigate('Games', name), openSettings }
  const ThemeIcon = appearance.dark ? Sun : Moon

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace">Skip to library</a>
      <div className="desktop-sidebar"><LibrarySidebar {...sidebarProps} compact={compactSidebar} toggle={() => setCompactSidebar(!compactSidebar)} /></div>
      <Drawer placement="start" size="sm" className="mobile-drawer" aria-label="Library navigation" isOpen={drawer} onOpenChange={(open) => { if (!open) closeDrawer() }}>
        <LibrarySidebar {...sidebarProps} close={closeDrawer} />
      </Drawer>
      <main id="workspace" tabIndex={-1} className="workspace">
        <header className="topbar">
          <div className="topbar-location">
            <IconButton ref={menuButton} className="mobile-menu chrome-icon" icon={Menu} aria-label="Open navigation" onClick={() => setDrawer(true)} />
            <div className="mobile-brand"><Brand /></div>
            <div className="breadcrumb"><span>{isBrowsing ? 'Library' : 'System'}</span><ChevronRight size={13} aria-hidden /><strong>{section}</strong>{game && <><ChevronRight size={13} aria-hidden /><span>{game}</span></>}</div>
          </div>
          <div className="topbar-actions">
            {isBrowsing && (
              <div className="search-wrap" ref={search}>
                <SearchField shape="rounded" size="small" aria-label={gamesView ? 'Search games' : 'Search captures'} placeholder={gamesView ? 'Search games' : 'Search captures'} value={query} onChange={setQuery} />
                {!query && <Kbd className="search-key" aria-hidden>{navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K'}</Kbd>}
              </div>
            )}
            <IconButton size="small" className="chrome-icon" icon={ThemeIcon} aria-label={appearance.dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={() => appearance.setTheme(appearance.dark ? 'Light' : 'Dark')} />
            <IconButton size="small" className="chrome-icon" icon={RotateCw} aria-label="Refresh library" onClick={loadSample} />
          </div>
        </header>
        <span className="sr-only" role="status">{notice}</span>
        <div className="view-head">
          {game && <Button variant="ghost" size="small" className="back-to-games" leadingIcon={ArrowLeft} onClick={() => navigate('Games')}>All games</Button>}
          <h1>{heading}</h1>
          {isBrowsing && status === 'ready' && <p>{gamesView ? `${shownCovers.length} ${shownCovers.length === 1 ? 'game' : 'games'}` : captureSummary}</p>}
          {!isBrowsing && <p>Sample library scans and media jobs</p>}
        </div>
        {isBrowsing && !gamesView && <GalleryToolbar density={density} setDensity={setDensity} filter={filter} setFilter={(next) => { setFilter(next); scroller.current?.scrollTo(0, 0) }} />}
        <div className="media-scroll" ref={scroller} data-density={density.toLowerCase()}>
          {!isBrowsing ? (
            <BackgroundTasks paused={paused} setPaused={setPaused} refreshing={status === 'loading'} refresh={loadSample} notice={notice} />
          ) : gamesView && shownCovers.length > 0 ? (
            <GameLibrary covers={shownCovers} captures={captures} open={(name) => navigate('Games', name)} />
          ) : !gamesView && visible.length > 0 ? (
            <CaptureTimeline captures={visible} starred={starred} toggleStar={toggleStar} openViewer={(item, trigger) => { dialogTrigger.current = trigger; setViewer(item) }} timelineRevision={`${section}:${game}`} />
          ) : (
            <CollectionState status={status} type={normalized || filter !== 'all' || gamesView ? 'query' : section === 'Starred' ? 'starred' : 'library'} recover={() => {
              if (status === 'ready') { setFilter('all'); setQuery('') }
              else loadSample()
            }} />
          )}
        </div>
      </main>
      {viewer && (
        <CaptureViewer
          item={viewer} isStarred={starred.includes(viewer.id)} toggleStar={() => toggleStar(viewer.id)}
          close={() => { setViewer(undefined); restoreDialogFocus() }}
          previous={selectedIndex > 0 ? () => setViewer(visible[selectedIndex - 1]) : undefined}
          next={selectedIndex >= 0 && selectedIndex < visible.length - 1 ? () => setViewer(visible[selectedIndex + 1]) : undefined}
        />
      )}
      <Settings isOpen={settings} close={() => { setSettings(false); restoreDialogFocus() }} density={density} setDensity={setDensity} theme={appearance.theme} setTheme={appearance.setTheme} status={status} setStatus={previewState} />
    </div>
  )
}

function App() {
  const [hash, setHash] = useState(window.location.hash)
  const appearance = useAppearance()
  useEffect(() => {
    const update = () => setHash(window.location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const shared = captureFixtures.find((item) => `#share/${item.id}` === hash)
  return (
    <DirectionProvider locale="en-US">
      {hash.startsWith('#share/') ? <SharePage item={shared} brand={<Brand />} /> : <Gallery appearance={appearance} />}
    </DirectionProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
