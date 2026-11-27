import { useEffect, useMemo, useRef } from 'react'
import { useCrossfade, usePresence } from '../presence'

interface Props {
  cover: string | null
  /** The user's own picture; null means "use the cover". */
  image: string | null
  /** A video clip to run behind everything, softened; null for none. */
  clip?: string | null
  playing?: boolean
}

function ClipLayer({ src, playing }: { src: string; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (playing) void el.play().catch(() => {})
    else el.pause()
  }, [playing, src])
  return (
    <div className="bg-layer bg-clip">
      <video ref={ref} src={src} muted loop playsInline preload="auto" disablePictureInPicture onCanPlay={(e) => (e.currentTarget.dataset.ready = '')} />
    </div>
  )
}

/** The backdrop behind everything: the blurred cover of the current track, or the user's own picture. */
export function Background({ cover, image, clip, playing = true }: Props) {
  const src = image ?? cover
  const kind = image ? 'image' : 'cover'
  const current = useMemo(() => (src ? { src, kind } : null), [src, kind])
  // The previous layer stays underneath until the new one has faded in.
  const layers = useCrossfade(current, src ? `${kind}:${src}` : null, 1400)
  // The clip lies over the picture and fades in once it can play; when it goes, it fades out again.
  const clipLayer = usePresence(clip ?? null, 900)

  return (
    <div className="background" aria-hidden="true">
      {layers.map((layer) => (
        <div key={layer.key} className={`bg-layer bg-${layer.item.kind}`}>
          <img src={layer.item.src} alt="" draggable={false} />
        </div>
      ))}
      {clipLayer.value && (
        <div className="bg-clip-wrap" data-state={clipLayer.closing ? 'closing' : 'open'}>
          <ClipLayer key={clipLayer.value} src={clipLayer.value} playing={playing} />
        </div>
      )}
      <div className="bg-shade" />
    </div>
  )
}
