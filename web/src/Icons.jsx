// One stroke icon set for both views. Paths sit in a 24 by 24 box.
const SHIELD = 'M12 3l7 3v5c0 4.6-3 8.3-7 10-4-1.7-7-5.4-7-10V6z'
export const ICON_PATHS = {
  agent: 'M7 9h10v9H7zM12 5v4M12 4.5v.5M10 13h.01M14 13h.01M4 12v4M20 12v4',
  auth: `${SHIELD}M9 11.5h6v4.5H9zM10.3 11.5v-1.3a1.7 1.7 0 0 1 3.4 0v1.3`,
  inject: 'M3 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0M11 12h10M17 12v4M21 12v3',
  guard: `${SHIELD}M8.5 14a3.5 3.5 0 0 1 7 0M12 14l2.2-3`,
  allow: 'M5 12.5l4.5 4.5L19 7.5',
  block: 'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M6.4 6.4l11.2 11.2',
  idp: 'M3 6h18v12H3zM6.5 10.5a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0M5.8 15.5c1-2 4-2 5 0M13.5 10h5M13.5 14h4',
  kc: 'M9 8a3 3 0 1 0 6 0 3 3 0 1 0-6 0M5 20c1-4 4-6 7-6s6 2 7 6',
  provider: 'M4 5h16v13H4zM9 11.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 11.5h2M7 18v2M17 18v2',
  mcp: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
  a2a: 'M4 9h15l-3.5-3.5M20 15H5l3.5 3.5',
  bypass: 'M3 17h3c4 0 3-10 7-10h7M16.500 3.500 20 7l-3.500 3.500',
  slots: 'M4 5h16v5H4zM4 14h16v5H4zM7.500 7.500h.01M7.500 16.500h.01',
  llm: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  ext: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M3 12h18M12 3c3.4 3 3.4 15 0 18M12 3c-3.4 3-3.4 15 0 18',
}

export default function Glyph({ name, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  )
}
