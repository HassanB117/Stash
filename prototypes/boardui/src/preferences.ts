import { useEffect, useState } from 'react'

export const densities = ['Compact', 'Comfortable', 'Large'] as const
export type Density = typeof densities[number]

export const themes = ['System', 'Light', 'Dark'] as const
export type Theme = typeof themes[number]

export type FixtureState = 'ready' | 'loading' | 'empty' | 'error'

export function usePreference<T>(name: string, initial: T) {
  const key = `stash-media-prototype:${name}`
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key)
      return stored === null ? initial : JSON.parse(stored)
    } catch {
      return initial
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // The current session still works when storage is unavailable.
    }
  }, [key, value])
  return [value, setValue] as const
}

export function useAppearance() {
  const [theme, setTheme] = usePreference<Theme>('theme', 'Dark')
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const dark = theme === 'Dark' || (theme === 'System' && systemDark)

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemDark(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    const background = getComputedStyle(root).getPropertyValue('--color-background-full').trim()
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', background)
  }, [dark])
  return { theme, setTheme, dark }
}
