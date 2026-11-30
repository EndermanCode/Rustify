// Adds the track to the liked songs with one click, and shows when it is already there.

import { setLiked, useLiked } from '../likes'
import { usePlayer } from '../player'
import { CheckCircleIcon, PlusCircleIcon } from './icons'

export function LikeButton({ uri, size = 20 }: { uri: string; size?: number }) {
  const liked = useLiked(uri)
  const { run } = usePlayer()
  // What the DJ says, for one, cannot be liked.
  if (!uri.startsWith('spotify:track:')) return null
  const label = liked ? 'Aus Lieblingssongs entfernen' : 'Zu Lieblingssongs hinzufügen'
  return (
    <button
      type="button"
      className={`icon-btn like-btn${liked ? ' is-liked' : ''}`}
      aria-label={label}
      aria-pressed={liked === true}
      title={label}
      onClick={() => run(() => setLiked(uri, !liked), liked ? 'Aus Lieblingssongs entfernt' : 'Zu Lieblingssongs hinzugefügt')}
    >
      <span className="morph" data-on={liked === true}>
        <CheckCircleIcon size={size} />
        <PlusCircleIcon size={size} />
      </span>
    </button>
  )
}
