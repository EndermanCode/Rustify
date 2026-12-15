// Diagnostics: what Spotify's own scripts say about messages and friends. The web player does not
// show either, so there is no request of the page to learn from; this looks for traces in its code.
// Everything found is part of Spotify's public scripts, nothing of it is about the user.

export interface SocialTraces {
  /** GraphQL operations whose name sounds like messages or friends, as "name (query|mutation)". */
  operations: string[]
  /** Paths and addresses of services that sound like it. */
  paths: string[]
}

const OPERATION = /"([A-Za-z0-9_]+)","(query|mutation)","[0-9a-f]{64}"/g
const QUOTED = /["'`]([^"'`\s\\]{4,120})["'`]/g
const OPERATION_NAME = /messag|chat|conversation|inbox|thread|follow|friend|buddy|social/i
/** Words that name a service; a bare "message" is in every script, so a path has to go with it. */
const PATH_NAME = /messag|inbox|conversation|chat|buddy|presence-view|user-profile-view|social-connect|socialgraph|friend/i
/** Paths that only sound like it: browser messaging, service workers, pictures. */
const NOISE = /postmessage|onmessage|messagechannel|\.(svg|png|jpg|css|js|map|woff2?)(\?|$)/i

/** Most there is room for in one line of the log. */
const LIMIT = 80

export function socialTraces(script: string): SocialTraces {
  const operations = new Set<string>()
  const paths = new Set<string>()
  for (const [, name, kind] of script.matchAll(OPERATION)) {
    if (OPERATION_NAME.test(name)) operations.add(`${name} (${kind})`)
  }
  for (const [, text] of script.matchAll(QUOTED)) {
    if (text.includes('/') && PATH_NAME.test(text) && !NOISE.test(text)) paths.add(text)
  }
  return { operations: [...operations], paths: [...paths] }
}

export function mergeTraces(all: SocialTraces[]): SocialTraces {
  const pick = (key: keyof SocialTraces): string[] => [...new Set(all.flatMap((traces) => traces[key]))].sort().slice(0, LIMIT)
  return { operations: pick('operations'), paths: pick('paths') }
}
