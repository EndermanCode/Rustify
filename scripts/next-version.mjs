// Prints the version of the next release: one patch step above the newest released version, or the
// version in tauri.conf.json if that is higher (which is how a new minor or major version is started).
// The released versions are read from standard input, as the output of `git ls-remote --tags`.

import { readFileSync } from 'node:fs'

const parse = (text) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text)
  return match ? match.slice(1).map(Number) : null
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

const configured = parse(JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version)
if (!configured) throw new Error('tauri.conf.json: version must look like 1.2.3')

const released = [...readFileSync(0, 'utf8').matchAll(/refs\/tags\/v(\d+\.\d+\.\d+)$/gm)].map((match) => parse(match[1])).sort(compare)
const newest = released.at(-1)
const next = newest && compare(configured, newest) <= 0 ? [newest[0], newest[1], newest[2] + 1] : configured
console.log(next.join('.'))
