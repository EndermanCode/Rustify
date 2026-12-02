import { useEffect, useRef, useState } from 'react'
import { everyVisible } from '../visible'
import { mountLights, setLayout } from './lights'

type Box = [number, number, number, number]

/** How often the stage is measured; things on it move when the window is resized or a clip comes and goes. */
const MEASURE_MS = 400

/** The light of the show, laid over the stage it is placed in. */
export function StageLights() {
  const host = useRef<HTMLDivElement>(null)
  // Without the means to draw light, a still picture made of gradients stands in.
  const [flat, setFlat] = useState(false)

  useEffect(() => {
    const el = host.current!
    const stage = el.parentElement!
    const measure = (): void => {
      const all = stage.getBoundingClientRect()
      if (all.width === 0 || all.height === 0) return
      const box = (selector: string): Box => {
        const r = stage.querySelector(selector)?.getBoundingClientRect()
        return r ? [(r.left - all.left) / all.width, (r.top - all.top) / all.height, (r.right - all.left) / all.width, (r.bottom - all.top) / all.height] : [0, 0, 0, 0]
      }
      const wall = box('.led-wall')
      setLayout({ truss: box('.truss i')[3], floor: wall[3], wall, picture: box('.led-picture') })
    }
    measure()
    const stop = everyVisible(MEASURE_MS, measure)
    const unmount = mountLights(el, setFlat)
    return () => {
      stop()
      unmount()
    }
  }, [])

  return <div ref={host} className={`stage-lights${flat ? ' is-flat' : ''}`} aria-hidden="true" />
}
