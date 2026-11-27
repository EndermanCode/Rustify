// Spotify's "Canvas": the short looping clip many tracks have. The clip is an ordinary video file on
// Spotify's CDN; this is how it is asked for and how its address is found in the answers.

/**
 * Body of a request to the canvas service for one track, in protobuf wire format:
 * `EntityCanvazRequest { repeated Entity entities = 1 { string entity_uri = 1 } }`.
 */
export function canvasRequest(trackUri: string): Uint8Array<ArrayBuffer> {
  const uri = new TextEncoder().encode(trackUri)
  // Both lengths fit in a single byte for any track uri.
  if (uri.length > 120) throw new Error('uri too long')
  return Uint8Array.from([0x0a, uri.length + 2, 0x0a, uri.length, ...uri])
}

/**
 * Points a recorded request of the page at another track: every variable that names a track is set to
 * `trackUri`. Returns false if there was none, in which case the request would only repeat the page's
 * own question and must not be used.
 */
export function retarget(variables: Record<string, unknown>, trackUri: string): boolean {
  let found = false
  for (const [key, value] of Object.entries(variables)) {
    if (typeof value === 'string' && value.startsWith('spotify:track:')) {
      variables[key] = trackUri
      found = true
    }
  }
  return found
}

/**
 * The address of a video clip in an answer, whichever form the answer has: the address is plain text
 * both in the service's binary answer and in the GraphQL one. Still pictures are not clips.
 */
export function clipUrlIn(answer: string): string | null {
  return /https:\/\/[a-z0-9.-]+\.(?:scdn\.co|spotifycdn\.com)\/[\x21-\x7e]*?\.mp4/.exec(answer)?.[0] ?? null
}
