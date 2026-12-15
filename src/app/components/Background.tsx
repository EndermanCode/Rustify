import { useEffect, useMemo } from 'react'
import { useCrossfade } from '../presence'

interface Props {
  cover: string | null
  /** The user's own picture; null means "use the cover". */
  image: string | null
}

/** The backdrop behind everything: the blurred cover of the current track, or the user's own picture. */
export function Background({ cover, image }: Props) {
  const src = image ?? cover
  const kind = image ? 'image' : 'cover'
  const current = useMemo(() => (src ? { src, kind } : null), [src, kind])
  // The previous layer stays underneath until the new one has faded in.
  const layers = useCrossfade(current, src ? `${kind}:${src}` : null, 1400)
  // The glass surfaces go by this: over the user's own picture they have to blur what is behind them;
  // the cover is blurred already, and blurring it again would be work without effect.
  useEffect(() => {
    document.documentElement.dataset.bg = image ? 'image' : 'cover'
  }, [image])

  return (
    <div className="background" aria-hidden="true">
      {layers.map((layer) => (
        <div key={layer.key} className={`bg-layer bg-${layer.item.kind}`}>
          <img src={layer.item.src} alt="" draggable={false} />
        </div>
      ))}
      <div className="bg-shade" />
    </div>
  )
}
