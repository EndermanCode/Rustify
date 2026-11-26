import { useEffect, useRef, useState } from 'react'

interface Layer {
  key: number
  src: string
  kind: 'cover' | 'image'
}

interface Props {
  cover: string | null
  /** The user's own picture; null means "use the cover". */
  image: string | null
}

/** The backdrop behind everything: the blurred cover of the current track, or the user's own picture. */
export function Background({ cover, image }: Props) {
  const src = image ?? cover
  const kind = image ? 'image' : 'cover'
  const [layers, setLayers] = useState<Layer[]>([])
  const counter = useRef(0)

  useEffect(() => {
    if (!src) {
      setLayers([])
      return
    }
    // Keep the previous layer underneath until the new one has faded in.
    setLayers((old) => [...old.slice(-1), { src, kind, key: ++counter.current }])
    const t = setTimeout(() => setLayers((old) => old.slice(-1)), 1400)
    return () => clearTimeout(t)
  }, [src, kind])

  return (
    <div className="background" aria-hidden="true">
      {layers.map((layer) => (
        <div key={layer.key} className={`bg-layer bg-${layer.kind}`}>
          <img src={layer.src} alt="" draggable={false} />
        </div>
      ))}
      <div className="bg-shade" />
    </div>
  )
}
