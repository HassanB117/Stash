import { Activity, Clock3, Gamepad2, Layers3, PanelLeftClose, PanelLeftOpen, Settings2, Star, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button as AriaButton } from 'react-aria-components'
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip'
import { cx } from '@/utils/cx'
import { mediaUrl } from './captures'
import type { Capture } from './captures'

export const sections = [
  { name: 'Recent', Icon: Clock3 },
  { name: 'Games', Icon: Gamepad2 },
  { name: 'Starred', Icon: Star },
] as const

export type Section = typeof sections[number]['name'] | 'Background tasks'

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="brand" aria-label="Stash">
      <span className="brand-mark"><Layers3 size={17} aria-hidden /></span>
      {!compact && <span>Stash</span>}
    </div>
  )
}

function SidebarButton({ title, Icon, selected, compact, action, image }: {
  title: string
  Icon?: LucideIcon
  selected?: boolean
  compact: boolean
  action: () => void
  image?: string
}) {
  const trigger = (
    <AriaButton onPress={action} aria-current={selected ? 'page' : undefined} aria-label={title} className="sidebar-item">
      {Icon && <Icon size={17} aria-hidden />}
      {image && <img src={image} alt="" width="18" height="18" />}
      {!compact && <span>{title}</span>}
    </AriaButton>
  )
  return compact ? <TooltipTrigger delay={280}>{trigger}<Tooltip placement="right">{title}</Tooltip></TooltipTrigger> : trigger
}

// Adapted from BoardUI DashboardSidebar's floating surface, scroll region and 60px rail.
export function LibrarySidebar({ section, game, covers, navigate, openGame, openSettings, compact = false, toggle, close }: {
  section: Section
  game: string
  covers: Capture[]
  navigate: (section: Section) => void
  openGame: (name: string) => void
  openSettings: () => void
  compact?: boolean
  toggle?: () => void
  close?: () => void
}) {
  const CollapseIcon = compact ? PanelLeftOpen : PanelLeftClose
  const collapseLabel = compact ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <aside className={cx('library-sidebar bg-background-secondary-default shadow-sidebar', compact && 'is-compact', close && 'is-drawer')} aria-label="Stash library">
      <div className="sidebar-scroll">
        <div className="sidebar-top">
          <Brand compact={compact} />
          {toggle && (
            <TooltipTrigger delay={300}>
              <AriaButton className="sidebar-toggle" aria-label={collapseLabel} aria-expanded={!compact} onPress={toggle}>
                <CollapseIcon size={16} aria-hidden />
              </AriaButton>
              <Tooltip placement={compact ? 'right' : 'bottom'}>{collapseLabel}</Tooltip>
            </TooltipTrigger>
          )}
          {close && <AriaButton className="sidebar-toggle" aria-label="Close navigation" onPress={close}><X size={17} aria-hidden /></AriaButton>}
        </div>
        <nav className="sidebar-group" aria-label="Library">
          {!compact && <p className="sidebar-label">Library</p>}
          {sections.map(({ name, Icon }) => <SidebarButton key={name} title={name} Icon={Icon} selected={section === name && !game} compact={compact} action={() => navigate(name)} />)}
        </nav>
        {!compact && covers.length > 0 && (
          <nav className="sidebar-group sidebar-games" aria-label="Recently captured games">
            <p className="sidebar-label">Recently captured</p>
            {covers.slice(0, 4).map((cover) => (
              <SidebarButton key={cover.game} title={cover.game} image={mediaUrl(cover)} selected={game === cover.game} compact={false} action={() => openGame(cover.game)} />
            ))}
          </nav>
        )}
      </div>
      <div className="sidebar-bottom">
        <nav className="sidebar-group" aria-label="System">
          <SidebarButton title="Background tasks" Icon={Activity} selected={section === 'Background tasks'} compact={compact} action={() => navigate('Background tasks')} />
          <SidebarButton title="Settings" Icon={Settings2} compact={compact} action={openSettings} />
        </nav>
        {!compact && <p className="sidebar-footnote">Sample library</p>}
      </div>
    </aside>
  )
}
