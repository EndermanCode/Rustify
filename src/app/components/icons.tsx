import type { ReactNode } from 'react'

const icon = (path: ReactNode, viewBox = '0 0 24 24') =>
  function Icon({ size = 20 }: { size?: number }) {
    return (
      <svg width={size} height={size} viewBox={viewBox} fill="currentColor" aria-hidden="true">
        {path}
      </svg>
    )
  }

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export const PlayIcon = icon(<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z" />)
export const PauseIcon = icon(
  <>
    <rect x="5.5" y="4" width="4.5" height="16" rx="1.4" />
    <rect x="14" y="4" width="4.5" height="16" rx="1.4" />
  </>
)
export const NextIcon = icon(<path d="M4 5.5v13a1 1 0 0 0 1.55.83L15 13v5.5a1.5 1.5 0 0 0 3 0v-13a1.5 1.5 0 0 0-3 0V11L5.55 4.67A1 1 0 0 0 4 5.5Z" />)
export const PrevIcon = icon(<path d="M20 5.5v13a1 1 0 0 1-1.55.83L9 13v5.5a1.5 1.5 0 0 1-3 0v-13a1.5 1.5 0 0 1 3 0V11l9.45-6.33A1 1 0 0 1 20 5.5Z" />)
export const ShuffleIcon = icon(
  <g {...stroke}>
    <path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8c1.1 1.6 2.3 2.6 4.3 2.6H21" />
    <path d="M3 17h3.5c1.3 0 2.3-.5 3.1-1.3M14 8.3c.9-.8 2-1.3 3.500-1.300H21" />
    <path d="m18 4 3 3-3 3M18 14l3 3-3 3" />
  </g>
)
export const RepeatIcon = icon(
  <g {...stroke}>
    <path d="M4 12V9.5A3.5 3.5 0 0 1 7.5 6H20M20 12v2.5a3.5 3.5 0 0 1-3.500 3.500H4" />
    <path d="m17 3 3 3-3 3M7 15l-3 3 3 3" />
  </g>
)
export const VolumeIcon = icon(
  <>
    <path d="M4 9.5v5a1 1 0 0 0 1 1h3l4.300 3.600a1 1 0 0 0 1.700-.8V5.700a1 1 0 0 0-1.700-.8L8 8.500H5a1 1 0 0 0-1 1Z" />
    <path {...stroke} d="M17 9a4.200 4.200 0 0 1 0 6M19.500 6.500a7.800 7.800 0 0 1 0 11" />
  </>
)
export const VolumeLowIcon = icon(
  <>
    <path d="M4 9.5v5a1 1 0 0 0 1 1h3l4.300 3.600a1 1 0 0 0 1.700-.8V5.700a1 1 0 0 0-1.700-.8L8 8.500H5a1 1 0 0 0-1 1Z" />
    <path {...stroke} d="M17 9a4.200 4.200 0 0 1 0 6" />
  </>
)
export const MuteIcon = icon(
  <>
    <path d="M4 9.5v5a1 1 0 0 0 1 1h3l4.300 3.600a1 1 0 0 0 1.700-.8V5.700a1 1 0 0 0-1.700-.8L8 8.500H5a1 1 0 0 0-1 1Z" />
    <path {...stroke} d="m17 9.500 5 5M22 9.500l-5 5" />
  </>
)
export const SearchIcon = icon(
  <g {...stroke}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.500 4.500" />
  </g>
)
export const LibraryIcon = icon(
  <g {...stroke}>
    <path d="M5 4v16M10 4v16M14.500 5.200l4.500 14.300" />
  </g>
)
export const GearIcon = icon(
  <g {...stroke}>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2.800v2.400M12 18.800v2.400M2.800 12h2.400M18.800 12h2.400M5.500 5.500l1.700 1.700M16.800 16.800l1.700 1.700M5.500 18.500l1.700-1.700M16.800 7.200l1.700-1.700" />
  </g>
)
export const ChevronLeftIcon = icon(<path {...stroke} d="m14.500 5.500-6.500 6.500 6.500 6.500" />)
export const ChevronRightIcon = icon(<path {...stroke} d="m9.500 5.500 6.500 6.500-6.500 6.500" />)
export const ChevronDownIcon = icon(<path {...stroke} d="m5.500 9 6.500 6.500L18.500 9" />)
export const CloseIcon = icon(<path {...stroke} d="m6.500 6.500 11 11M17.500 6.500l-11 11" />)
export const MoreIcon = icon(
  <>
    <circle cx="5.500" cy="12" r="1.700" />
    <circle cx="12" cy="12" r="1.700" />
    <circle cx="18.500" cy="12" r="1.700" />
  </>
)
/** Two people: listening together. */
export const JamIcon = icon(
  <g {...stroke}>
    <circle cx="9" cy="8.500" r="3.100" />
    <path d="M3.200 19c.400-3.200 2.700-5.200 5.800-5.200s5.400 2 5.800 5.200" />
    <path d="M15.300 5.700a3.100 3.100 0 0 1 0 5.600M17.600 14.300c1.900.700 3 2.400 3.300 4.700" />
  </g>
)
export const DevicesIcon = icon(
  <g {...stroke}>
    <rect x="3" y="5" width="12" height="9" rx="1.800" />
    <path d="M6 18h6M9 14v4" />
    <rect x="16" y="9" width="5.500" height="10.500" rx="1.600" />
  </g>
)
export const ComputerIcon = icon(
  <g {...stroke}>
    <rect x="3.500" y="5" width="17" height="11" rx="2" />
    <path d="M8.500 20h7M12 16v4" />
  </g>
)
export const PhoneIcon = icon(
  <g {...stroke}>
    <rect x="7" y="3" width="10" height="18" rx="2.400" />
    <path d="M11 17.800h2" />
  </g>
)
export const SpeakerIcon = icon(
  <g {...stroke}>
    <rect x="6" y="3" width="12" height="18" rx="2.400" />
    <circle cx="12" cy="14" r="3" />
    <path d="M12 7.200h.01" />
  </g>
)
export const MoonIcon = icon(<path {...stroke} d="M19.500 14.200A7.800 7.800 0 0 1 9.800 4.500a7.800 7.800 0 1 0 9.700 9.700Z" />)
export const MiniPlayerIcon = icon(
  <g {...stroke}>
    <rect x="3" y="4.500" width="18" height="15" rx="2.500" />
    <rect x="12" y="12" width="6.500" height="5" rx="1.200" fill="currentColor" stroke="none" />
  </g>
)
export const ExpandIcon = icon(<path {...stroke} d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />)
export const QueueAddIcon = icon(<path {...stroke} d="M4 7h11M4 12h7M4 17h7M17 12v7M13.500 15.500h7" />)
export const LyricsIcon = icon(<path {...stroke} d="M5 4.500h14a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500h-7.500l-4.500 3.500v-3.500H5A1.500 1.500 0 0 1 3.500 15V6A1.500 1.500 0 0 1 5 4.500ZM7.500 9h9M7.500 12h5.500" />)
export const InfoIcon = icon(
  <>
    <circle {...stroke} cx="12" cy="12" r="8.750" />
    <path {...stroke} d="M12 11v5.500" />
    <circle cx="12" cy="7.700" r="1.150" />
  </>
)
export const PlusCircleIcon = icon(
  <g {...stroke}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 8.200v7.600M8.200 12h7.600" />
  </g>
)
/** A filled disc with the tick cut out of it. */
export const CheckCircleIcon = icon(
  <path
    fillRule="evenodd"
    d="M12 2.500a9.500 9.500 0 1 0 0 19 9.500 9.500 0 0 0 0-19Zm4.640 7.330a.950.950 0 0 0-1.380-1.300l-4.500 4.780-2.050-2.050a.950.950 0 0 0-1.340 1.340l2.740 2.740a.950.950 0 0 0 1.360-.020l5.170-5.490Z"
  />
)
export const CheckIcon = icon(<path {...stroke} d="m5 12.500 4.500 4.500L19 7.500" />)
export const WarningIcon = icon(
  <g {...stroke}>
    <path d="M12 4 2.800 19.500h18.400L12 4Z" />
    <path d="M12 10v4.500M12 17.200h.01" />
  </g>
)
export const NoteIcon = icon(
  <path d="M9 4.800v10.400a3.200 3.200 0 1 0 2 3V8.400l7-1.800v6.600a3.200 3.200 0 1 0 2 3V3.600a1 1 0 0 0-1.250-.97l-9 2.300A1 1 0 0 0 9 5.900Z" />
)

/* Window controls in the style of Windows 11: thin, 10 px glyphs. */
const thin = { fill: 'none', stroke: 'currentColor', strokeWidth: 1 } as const
export const WinMinimizeIcon = icon(<path {...thin} d="M0 5.500h10" />, '0 0 10 10')
export const WinMaximizeIcon = icon(<rect {...thin} x="0.500" y="0.500" width="9" height="9" rx="1.500" />, '0 0 10 10')
export const WinCloseIcon = icon(<path {...thin} d="m0.500 0.500 9 9M9.500 0.500l-9 9" />, '0 0 10 10')
