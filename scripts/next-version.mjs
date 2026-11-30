// Prints the version of the next release.
//
// Stable (no argument): one patch step above the newest stable release, or the version in
// tauri.conf.json if that is higher, which is how a new minor or major version is started.
// Dev (`--dev`): that same upcoming stable version with `-dev.N` appended, N counting up per dev release.
// So 0.2.5-dev.1, 0.2.5-dev.2, … are followed by the stable 0.2.5, which is newer than all of them.
//
// The released versions are read from standard input, as the output of `git ls-remote --tags`.

import { readFileSync } from 'node:fs'

const parse = (text) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text)
  return match ? match.slice(1).map(Number) : null
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

const configured = parse(JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version)
if (!configured) throw new Error('tauri.conf.json: version must look like 1.2.3')

const tags = [...readFileSync(0, 'utf8').matchAll(/refs\/tags\/v(\S+?)(?:\^\{\})?$/gm)].map((match) => match[1])
const newest = tags.map(parse).filter(Boolean).sort(compare).at(-1)
const stable = (newest && compare(configured, newest) <= 0 ? [newest[0], newest[1], newest[2] + 1] : configured).join('.')

if (process.argv.includes('--dev')) {
  const counts = tags.map((tag) => (tag.startsWith(stable + '-dev.') && /^\d+$/.test(tag.slice(stable.length + 5)) ? Number(tag.slice(stable.length + 5)) : 0))
  console.log(`${stable}-dev.${Math.max(0, ...counts) + 1}`)
} else {
  console.log(stable)
}
