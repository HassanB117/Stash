export type Capture = {
  id: string
  game: string
  date: string
  alt: string
  width: number
  height: number
  video?: { length: string; width: number; height: number }
}

const square = { width: 362, height: 362 }
const wide = { width: 724, height: 362 }
const shortClip = { length: '0:06', width: 512, height: 512 }

export const captureFixtures: Capture[] = [
  { ...wide, id: 'last-gate', game: 'Emberfall', date: '2026-11-30T19:42:00Z', alt: 'A traveler faces a stone ring at sunset' },
  { ...wide, id: 'after-the-rain', game: 'Neon District', date: '2026-11-30T19:04:00Z', alt: 'A rain-soaked alley lit by purple neon' },
  { ...wide, id: 'ridge-run', game: 'Apex Rally', date: '2026-11-30T18:16:00Z', video: { length: '0:08', ...wide }, alt: 'A silver rally car bends around a mountain road' },
  { ...square, id: 'stormwall', game: 'Tidebound', date: '2026-11-30T17:55:00Z', alt: 'A sailor looks toward a fortress in a lightning storm' },
  { ...wide, id: 'red-horizon', game: 'Red Frontier', date: '2026-11-30T17:10:00Z', alt: 'An astronaut and lander overlook a rust-colored canyon' },
  { ...wide, id: 'sunken-keep', game: 'Emberfall', date: '2026-11-30T16:13:00Z', alt: 'Mossy ruins and a teal waterfall' },
  { ...square, id: 'blue-orbit', game: 'Orbital Drift', date: '2026-11-30T15:42:00Z', alt: 'A ship approaches a blue planet' },
  { ...square, id: 'ice-trial', game: 'Apex Rally', date: '2026-11-30T13:34:00Z', video: shortClip, alt: 'A rally car skids across a frozen lake' },
  { ...square, id: 'lantern-quarter', game: 'Neon District', date: '2026-11-28T20:41:00Z', alt: 'Lanterns above a rain-polished street at dusk' },
  { ...square, id: 'sand-citadel', game: 'Red Frontier', date: '2026-11-28T19:23:00Z', alt: 'A ruined fortress in a swirling red sandstorm' },
  { ...wide, id: 'northern-lights', game: 'Apex Rally', date: '2026-11-28T17:34:00Z', alt: 'Green aurora over a snow-covered road' },
  { ...square, id: 'amber-crossing', game: 'Emberfall', date: '2026-11-28T16:30:00Z', alt: 'A traveler approaches a stone gate in golden light' },
  { ...square, id: 'last-tram', game: 'Neon District', date: '2026-10-26T19:35:00Z', video: shortClip, alt: 'A cable car above a city lit in red' },
  { ...square, id: 'coastline-sprint', game: 'Apex Rally', date: '2026-10-26T17:28:00Z', alt: 'A sports car on a coastal road above the sea' },
  { ...square, id: 'outpost-window', game: 'Red Frontier', date: '2026-10-26T12:28:00Z', alt: 'A window looking out over mauve mountains on Mars' },
  { ...square, id: 'alpine-lodge', game: 'Apex Rally', date: '2026-10-26T10:14:00Z', alt: 'An alpine lodge among pine trees at sunset' },
  { ...square, id: 'below-the-reef', game: 'Tidebound', date: '2026-09-18T16:54:00Z', alt: 'A diver enters a teal underwater cavern' },
  { ...square, id: 'silent-station', game: 'Orbital Drift', date: '2026-09-18T11:33:00Z', alt: 'An abandoned ring station backlit in space' },
]

export const coverIds: Record<string, string> = {
  'Apex Rally': 'ice-trial',
  Emberfall: 'amber-crossing',
  'Neon District': 'lantern-quarter',
  'Orbital Drift': 'blue-orbit',
  'Red Frontier': 'sand-citadel',
  Tidebound: 'stormwall',
}

export function mediaUrl(capture: Capture, extension = 'webp') {
  return `${import.meta.env.BASE_URL}captures/${capture.id}.${extension}`
}

export function captureFilename(capture: Capture) {
  return `${capture.id}.${capture.video ? 'mp4' : 'webp'}`
}
