// Goes through the built UI the way a user would, with the made-up engine behind it, and says what does
// not work: `npm run functest`. Needs Playwright with its Chromium, which is not one of the project's
// dependencies: it is a large download, and nothing else here needs it. Names of checks given as
// arguments run only those.

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const AT_ONCE = 4

function findPlaywright() {
  const require = createRequire(import.meta.url)
  for (const name of ['playwright', '@playwright/test']) {
    try {
      return require(name)
    } catch {
      // Try the other one.
    }
  }
  console.error('Playwright ist nicht installiert. Einmalig, ohne es ins Projekt aufzunehmen:\n  npm install --no-save playwright && npx playwright install chromium')
  process.exit(2)
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function same(got, wanted, what) {
  if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(got)} statt ${JSON.stringify(wanted)}`)
}

/** Asks until the answer is the one wanted, for what needs a moment to come about. */
async function until(ask, wanted, what, withinMs = 4000) {
  const end = Date.now() + withinMs
  for (;;) {
    const got = await ask()
    if (JSON.stringify(got) === JSON.stringify(wanted)) return
    if (Date.now() > end) return same(got, wanted, what)
    await sleep(40)
  }
}

const settings = (patch) => `set=${encodeURIComponent(JSON.stringify(patch))}`

/** What the checks ask and do again and again. */
function helpers(page) {
  const texts = (selector) => page.locator(selector).allTextContents()
  return {
    page,
    texts,
    press: (...keys) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve()),
    count: (selector) => page.locator(selector).count(),
    playing: () => page.locator('.transport-track .row-title').textContent(),
    playButton: () => page.locator('.transport .play-btn').getAttribute('aria-label'),
    sheet: () => page.locator('.sheet').getAttribute('data-state'),
    volume: async () => Number(await page.getByRole('slider', { name: 'Lautstärke' }).getAttribute('aria-valuenow')),
    seconds: async () => {
      const [minutes, seconds] = (await page.getByRole('slider', { name: 'Position' }).getAttribute('aria-valuetext')).split(':')
      return Number(minutes) * 60 + Number(seconds)
    },
    toast: (text) => page.locator('.toast', { hasText: text }).first().waitFor({ timeout: 4000 }),
    button: (name) => page.getByRole('button', { name, exact: true }),
    row: (index) => page.locator('.content .track').nth(index),
    rows: () => texts('.content .track .row-title'),
    upNext: () => texts('.panel .queue-drop .row-title'),
    menuItem: (name) => page.getByRole('menuitem', { name, exact: true }),
    focused: () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName),
    async drag(from, to, share = 0.8) {
      const a = await from.boundingBox()
      const b = await to.boundingBox()
      await page.mouse.move(a.x + 60, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(b.x + 60, b.y + b.height * share, { steps: 8 })
      await sleep(150)
      await page.mouse.up()
    }
  }
}

const WIDE = { width: 1700, height: 900 }
const LIST = 'browse&open=spotify:playlist:mock0'

/** Name, address of the state to start from, what is done and expected there, and the size of the window. */
const CHECKS = [
  ['start', '', async ({ sheet, playing, playButton, count }) => {
    same([await sheet(), await playing(), await playButton()], ['open', 'Midnight Boulevard', 'Pause'], 'Nach dem Start')
    same(await count('.spotlight'), 1, 'Spotlight')
  }],
  ['nothing-playing', 'idle', async ({ count, texts }) => {
    same([await count('.transport'), await texts('.view-title')], [0, ['Bibliothek']], 'Ohne laufenden Titel')
  }],
  ['play-pause', 'browse', async ({ press, playButton, button }) => {
    await press('Space')
    await until(playButton, 'Wiedergabe', 'Leertaste')
    await button('Wiedergabe').first().click()
    await until(playButton, 'Pause', 'Knopf')
  }],
  ['next-previous', 'browse', async ({ press, playing, button, seconds }) => {
    await press('Control+ArrowRight')
    await until(playing, 'Paper Planes Over Tokyo', 'Strg + →')
    await button('Nächster Titel').click()
    await until(playing, 'Glasshouse', 'Knopf für den nächsten')
    await press('ArrowRight', 'Control+ArrowLeft')
    await until(async () => (await seconds()) < 3, true, 'Strg + ← geht an den Anfang')
  }],
  ['seek', 'browse', async ({ page, seconds, press }) => {
    await press('Space')
    const before = await seconds()
    await press('ArrowRight')
    await until(seconds, before + 5, '→')
    await press('ArrowLeft', 'ArrowLeft')
    await until(seconds, before - 5, '← zweimal')
    const box = await page.getByRole('slider', { name: 'Position' }).boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await until(async () => Math.abs((await seconds()) - 90) <= 2, true, 'Klick in die Mitte')
  }],
  ['quick-keys-add-up', 'browse&lag=500', async ({ press, seconds, volume }) => {
    const [at, loud] = [await seconds(), await volume()]
    for (let i = 0; i < 4; i++) await press('ArrowRight', 'Control+ArrowUp')
    await until(volume, loud + 20, 'Viermal Strg + ↑')
    await until(async () => (await seconds()) - at >= 20, true, 'Viermal →')
  }],
  ['mute-returns-to-the-volume', 'browse', async ({ press, volume, button }) => {
    const before = await volume()
    await press('m')
    await until(volume, 0, 'M')
    await press('m')
    await until(volume, before, 'M noch einmal')
    await button('Stumm').click()
    await until(volume, 0, 'Knopf')
    await press('m')
    await until(volume, before, 'M nach dem Knopf')
  }],
  ['wheel-sideways-leaves-volume', 'browse', async ({ page, volume }) => {
    const before = await volume()
    await page.getByRole('slider', { name: 'Lautstärke' }).hover()
    await page.mouse.wheel(40, 0)
    await sleep(250)
    same(await volume(), before, 'Rad zur Seite')
    await page.mouse.wheel(0, -40)
    await until(volume, before + 5, 'Rad nach oben')
  }],
  ['shuffle-repeat', 'browse', async ({ page, button, count }) => {
    await button('Zufallswiedergabe').click()
    await until(() => button('Zufallswiedergabe').getAttribute('aria-pressed'), 'false', 'Zufall aus')
    for (const now of ['Wiederholen: Titel', 'Wiederholen: aus', 'Wiederholen: alle']) await page.getByRole('button', { name: now }).click()
    await until(() => count('[aria-label="Wiederholen: Titel"]'), 1, 'Wiederholen einmal reihum')
  }],
  ['refused-command', 'browse&refuse&lag=100', async ({ button, playButton, toast, press, count }) => {
    await press('Space')
    await until(playButton, 'Wiedergabe', 'Sofort angezeigt')
    await toast('Spotify hat nicht geantwortet.')
    await until(playButton, 'Pause', 'Nach der Absage wieder wie vorher')
    const like = '.transport .like-btn[aria-pressed="true"]'
    same(await count(like), 0, 'Herz vorher')
    await button('Zu Lieblingssongs hinzufügen').first().click()
    await until(() => count(like), 1, 'Herz sofort')
    await until(() => count(like), 0, 'Herz nach der Absage')
  }],
  ['search', 'browse', async ({ page, press, texts, rows, button }) => {
    await press('Control+k')
    // Typed without a pause: the first letter has to arrive as well.
    await page.keyboard.type('nova')
    await until(() => texts('.view-title'), ['Ergebnisse für „nova“'], 'Suche')
    same((await rows()).length, 6, 'Gefundene Songs')
    await press('Escape')
    await until(() => texts('.empty-title'), ['Wonach möchtest du suchen?'], 'Geleerte Suche')
    await button('Zurück').click()
    await until(() => texts('.view-title'), ['Bibliothek'], 'Zurück')
    await press('Alt+ArrowRight')
    await until(() => texts('.view-title'), [], 'Alt + →')
    await press('Alt+ArrowLeft')
    await until(() => texts('.view-title'), ['Bibliothek'], 'Alt + ←')
  }],
  ['search-from-anywhere', '', async ({ page, press, focused, sheet, count }) => {
    await press('Control+k')
    await page.keyboard.type('ab')
    same([await focused(), await page.getByLabel('Suche', { exact: true }).inputValue()], ['Suche', 'ab'], 'Aus Now Playing')
    await until(sheet, 'closed', 'Now Playing geht zu')
    await press('Control+,')
    await page.getByRole('dialog', { name: 'Einstellungen' }).waitFor()
    await press('Control+k')
    await until(() => count('.modal'), 0, 'Einstellungen gehen zu')
    same(await focused(), 'Suche', 'Aus den Einstellungen')
  }],
  ['library-filter', 'browse', async ({ page, count }) => {
    for (const [part, size] of [['Playlists', 6], ['Alben', 1], ['Künstler', 1], ['Alle', 8]]) {
      await page.locator('.view').getByRole('radio', { name: part }).click()
      await until(async () => [await count('.view .card'), await count('.sidebar-row')], [size, size], part)
    }
  }],
  ['open-from-the-library', 'browse', async ({ page, texts, press }) => {
    await page.locator('.sidebar-row', { hasText: 'Album 1' }).click()
    await until(() => texts('.content h1'), ['Album 1'], 'Album')
    await page.locator('.content .track .row-link').first().click()
    await until(() => texts('.content h1'), ['Nova Lane'], 'Künstler')
    await press('Alt+ArrowLeft')
    await until(() => texts('.content h1'), ['Album 1'], 'Zurück zum Album')
  }],
  ['long-list', 'browse&tracks=1000&open=spotify:playlist:mock1', async ({ page, press, rows, texts }) => {
    await until(async () => (await rows()).length > 0, true, 'Liste')
    await press('Control+f')
    await page.keyboard.type('orbit')
    await until(async () => (await rows()).every((name) => name.startsWith('Orbit')), true, 'Nur Treffer')
    // Ten of a hundred in each of the nine further stretches, and the one on the first page.
    await until(() => texts('.list-found'), ['91 Treffer'], 'Die ganze Liste durchsucht', 10_000)
    await press('Escape')
    await until(async () => (await rows()).length, 892, 'Die ganze Liste')
    const names = await rows()
    same(new Set(names).size, names.length, 'Kein Titel doppelt')
  }],
  ['play-from-a-list', LIST, async ({ row, playing, page, count }) => {
    await row(4).locator('.track-lead').click()
    await until(playing, 'Low Tide', 'Titel aus der Liste')
    await until(() => count('.is-pending'), 0, 'Nichts mehr unterwegs')
    await page.locator('.content').getByRole('button', { name: 'Pause' }).first().waitFor()
  }],
  ['two-requests-in-a-row', `${LIST}&slow=100&lag=400`, async ({ row, playing }) => {
    await row(2).locator('.track-lead').click()
    await row(5).locator('.track-lead').click()
    await until(playing, 'Neon Rain', 'Der zuletzt gewählte spielt')
  }],
  ['context-menu', LIST, async ({ row, press, toast, menuItem, page, texts, rows }) => {
    await row(3).click({ button: 'right' })
    await until(() => page.evaluate(() => document.activeElement?.textContent), 'Abspielen', 'Erster Eintrag hat den Fokus')
    await press('ArrowDown', 'Enter')
    await toast('Zur Warteschlange hinzugefügt')
    await row(3).click({ button: 'right' })
    await menuItem('Link kopieren').click()
    await toast('Link kopiert')
    await row(1).click({ button: 'right' })
    await menuItem('Aus dieser Playlist entfernen').click()
    await toast('Aus „Late Night Drive“ entfernt')
    same((await rows()).slice(0, 2), ['Midnight Boulevard', 'Glasshouse'], 'Der Titel ist weg')
    await row(2).click({ button: 'right' })
    await menuItem('Zum Album').click()
    await until(() => texts('.content h1'), ['Album 1'], 'Zum Album')
  }],
  ['add-to-a-playlist', LIST, async ({ row, menuItem, toast, page, texts }) => {
    await row(3).click({ button: 'right' })
    await menuItem('Playlists').click()
    await menuItem('Fokus').click()
    await toast('Zu „Fokus“ hinzugefügt')
    await row(3).click({ button: 'right' })
    await menuItem('Playlists').click()
    await until(() => texts('.menu [aria-checked="true"]'), ['Fokus'], 'Angehakt')
    await page.locator('.menu button', { hasText: 'Fokus' }).click()
    await toast('Aus „Fokus“ entfernt')
  }],
  ['second-menu-is-its-own', LIST, async ({ row, menuItem, page, texts }) => {
    await row(0).click({ button: 'right' })
    await menuItem('Playlists').click()
    await row(5).click({ button: 'right' })
    await page.locator('.menu[data-state="open"]').waitFor()
    same((await texts('.menu button'))[0], 'Abspielen', 'Menü des zweiten Titels')
  }],
  ['like', 'browse', async ({ page, count, toast }) => {
    await page.locator('.transport .like-btn').click()
    await toast('Zu Lieblingssongs hinzugefügt')
    await until(() => count('.transport .like-btn[aria-pressed="true"]'), 1, 'Herz')
  }],
  ['like-before-the-answer', 'browse&slow=900', async ({ page, count }) => {
    await page.locator('.transport .like-btn').click()
    await sleep(1500)
    same(await count('.transport .like-btn[aria-pressed="true"]'), 1, 'Die späte Antwort ändert nichts mehr')
  }],
  ['unlike-in-the-list', 'browse&track=1&open=spotify:collection:tracks', async ({ row, menuItem, count }) => {
    const lit = () => count('.transport .like-btn[aria-pressed="true"]')
    await until(lit, 1, 'Herz vorher')
    await row(1).click({ button: 'right' })
    await menuItem('Aus Lieblingssongs entfernen').click()
    await until(lit, 0, 'Herz danach')
  }],
  ['queue', `${LIST}&${settings({ sidePanel: 'queue' })}`, async ({ page, drag, upNext, row, playing }) => {
    const entry = (index) => page.locator('.panel .queue-drop li').nth(index)
    const before = await upNext()
    await drag(entry(0), entry(3))
    const moved = [before[1], before[2], before[3], before[0], ...before.slice(4)]
    await until(upNext, moved, 'Umsortiert')
    await sleep(400)
    await drag(row(4), entry(1))
    await until(async () => (await upNext()).length, before.length + 1, 'Hineingezogen')
    const at = (await upNext()).indexOf('Low Tide')
    // Right away, while it still is the entry made up here and not yet the one Spotify reports.
    await entry(at).locator('.queue-row').click()
    await until(playing, 'Low Tide', 'Sprung zum hineingezogenen Titel')
    same((await upNext())[0], moved[at], 'Was danach kommt')
  }, WIDE],
  ['queue-jump-fails', `nojump&${settings({ spotLyrics: false })}`, async ({ page, toast, count }) => {
    await page.locator('.spot-queue .queue-drop .queue-row').nth(1).click()
    await toast('Spotify ist nicht zu diesem Titel gesprungen.')
    same(await count('.queue-row .spinner'), 0, 'Nichts mehr unterwegs')
  }],
  ['lyrics', settings({ stageLayout: 'stage', lyricSize: 'l' }), async ({ page, press, seconds }) => {
    await press('Space')
    await page.getByRole('button', { name: 'Midnight boulevard, take me home' }).click()
    await until(seconds, 45, 'Klick auf eine Zeile springt dorthin')
    const offCentre = () =>
      page.evaluate(() => {
        const middle = (selector) => {
          const { top, height } = document.querySelector(selector).getBoundingClientRect()
          return top + height / 2
        }
        return Math.abs(middle('.lyrics .is-active') - middle('.lyrics')) < 12
      })
    await until(offCentre, true, 'Gesungene Zeile in der Mitte')
    await page.setViewportSize({ width: 960, height: 620 })
    await until(offCentre, true, 'Auch nach dem Verkleinern des Fensters')
  }],
  ['no-lyrics', `nolyrics&${settings({ stageLayout: 'stage' })}`, async ({ page }) => page.getByText('Für diesen Titel gibt es keine Lyrics.').waitFor()],
  ['now-playing-glides', 'browse', async ({ page, sheet, press }) => {
    const way = await page.evaluate(async () => {
      const seen = []
      document.querySelector('.transport-track').click()
      for (const end = performance.now() + 1500; performance.now() < end; ) {
        await new Promise(requestAnimationFrame)
        const at = document.querySelector('.sheet').style.transform.match(/, ([-\d.e]+)%/)
        if (at) seen.push(Number(at[1]))
        if (document.querySelector('.sheet').dataset.state === 'open') break
      }
      return seen
    })
    // The last stretch is the slowest: whatever ends the movement early shows as a leap to nought.
    const last = way.filter((at) => at > 0).pop()
    same(last < 5, true, `Die letzte Stelle vor dem Ziel (${last} %) liegt nahe daran`)
    await press('Escape')
    await until(sheet, 'closed', 'Escape')
    await press('Control+l')
    await until(sheet, 'open', 'Strg + L')
  }],
  ['mini-player', 'browse', async ({ press, count, button }) => {
    await press('Control+m')
    await until(() => count('.mini'), 1, 'Strg + M')
    await button('Pause').click()
    await button('Wiedergabe').waitFor()
    await button('Großes Fenster').click()
    await until(() => count('.mini'), 0, 'Zurück')
  }],
  ['settings', 'browse', async ({ page, press, count, button }) => {
    await press('Control+,')
    const tab = (name) => page.locator('.modal-tabs').getByRole('radio', { name }).click()
    for (const name of ['Aussehen', 'Now Playing', 'Allgemein', 'Konto', 'Tasten']) {
      await tab(name)
      await page.locator('.modal-body .setting-group').first().waitFor()
    }
    await tab('Now Playing')
    await page.getByRole('radio', { name: 'Bühne' }).click()
    await button('Fertig').click()
    await until(() => count('.modal'), 0, 'Geschlossen')
    await press('Control+l')
    await page.locator('.led-wall').waitFor()
  }],
  ['settings-survive-a-start', 'browse&settings=look', async ({ page }) => {
    await page.getByRole('switch', { name: 'Akzentfarbe aus dem Cover' }).click()
    await page.reload()
    await until(() => page.getByRole('switch', { name: 'Akzentfarbe aus dem Cover' }).getAttribute('aria-checked'), 'false', 'Nach dem Neuladen')
  }],
  ['background-picture', 'browse&settings=look', async ({ page, button }) => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await page.locator('input[type=file]').setInputFiles({ name: 'bild.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await button('Entfernen').click()
    await until(() => button('Entfernen').count(), 0, 'Entfernt')
  }],
  ['sleep-timer', 'browse&settings=app', async ({ page, press, button, count }) => {
    const chosen = () => page.getByRole('radiogroup', { name: 'Sleep-Timer' }).locator('[aria-checked="true"]').textContent()
    await page.getByRole('radio', { name: '30 min' }).click()
    await press('Escape')
    await until(() => count('.modal'), 0, 'Geschlossen')
    await press('Control+,')
    await until(chosen, '30 min', 'Beim nächsten Öffnen')
    await press('Escape')
    await until(() => count('.modal'), 0, 'Wieder geschlossen')
    await button('Sleep-Timer ausschalten').click()
    await until(() => count('[aria-label="Sleep-Timer ausschalten"]'), 0, 'Ausgeschaltet')
  }],
  ['keyboard-stays-in-the-panel', 'browse&settings=keys', async ({ page, press }) => {
    for (const key of [...Array(9).fill('Tab'), ...Array(9).fill('Shift+Tab')]) {
      await press(key)
      same(await page.evaluate(() => !!document.activeElement?.closest('.modal')), true, `Fokus nach ${key}`)
    }
  }],
  ['jam', 'browse&jampanel', async ({ page, button, toast }) => {
    const link = page.getByLabel('Einladungslink')
    await link.fill('quatsch!')
    await button('Beitreten').click()
    await toast('Das ist keine Einladung in einen Jam.')
    await link.fill('https://spotify.link/nowhere')
    await button('Beitreten').click()
    await toast('Dieser Link führt in keinen Jam.')
    await link.fill('https://open.spotify.com/socialsession/Abcdef123')
    await link.press('Enter')
    await button('Jam verlassen').click()
    await button('Jam starten').click()
    await button('Jam für alle beenden').waitFor()
  }],
  ['position-bar-in-small-windows', 'browse', async ({ page }) => {
    for (const width of [940, 1061, 1181, 1280]) {
      await page.setViewportSize({ width, height: 600 })
      const bar = await page.getByRole('slider', { name: 'Position' }).boundingBox()
      same(bar !== null && bar.width >= 60, true, `Bei ${width} Pixeln ist der Regler (${Math.round(bar?.width ?? 0)} px) zu treffen`)
    }
  }],
  ['devices', 'browse', async ({ page, button }) => {
    await button('Geräte').click()
    await page.getByRole('menuitemradio', { name: 'Wohnzimmer' }).click()
    await until(() => button('Geräte').getAttribute('title'), 'Läuft auf Wohnzimmer', 'Anderes Gerät')
    await button('Geräte').click()
    await page.getByRole('menuitemradio', { name: 'Dieser Computer' }).click()
    await until(() => button('Geräte').getAttribute('title'), 'Geräte', 'Wieder hier')
  }],
  ['offline', 'browse&offline&open=spotify:album:mock0', async ({ page }) => page.locator('.view-status').getByRole('button', { name: 'Nochmal versuchen' }).waitFor({ timeout: 15_000 })],
  ['blocked', 'browse&blocked', async ({ button, page }) => {
    await button('Neu anmelden').click()
    await page.getByRole('heading', { name: 'Bei Spotify anmelden' }).waitFor()
  }],
  ['sound-needs-a-login', 'native&browse&sound=login', async ({ page, count }) => {
    const note = page.locator('.alert', { hasText: 'Für den Ton fehlt noch eine Anmeldung' })
    await note.getByRole('button', { name: 'Anmelden' }).click()
    await until(() => count('.alert'), 0, 'Angemeldet')
    same(await count('.toast'), 0, 'Beim Start ist es keine Neuigkeit')
  }],
  ['sound-from-spotifys-player', 'native&browse&sound=later', async ({ page, count }) => {
    await page.locator('.toast', { hasText: 'über Spotifys eigenen Player' }).waitFor({ timeout: 10_000 })
    same(await count('.alert'), 0, 'Nichts zu tun')
  }],
  ['update-offered', 'browse&update', async ({ page, button, count }) => {
    await page.getByText('Rustify 9.9.9 ist da').waitFor({ timeout: 10_000 })
    await button('Später').click()
    await until(() => count('.is-update'), 0, 'Später')
  }],
  ['login-web', 'login', async ({ page, button }) => {
    await button('Anmeldefenster öffnen').click()
    await page.getByRole('button', { name: 'Stattdessen die Rust-Engine verwenden' }).waitFor()
  }],
  ['login-native', 'native&login', async ({ page, button, count }) => {
    // Nobody's browser is opened without being asked for.
    await sleep(3000)
    await button('Im Browser anmelden').click()
    await button('Browser noch einmal öffnen').waitFor()
    await until(() => count('.setup'), 0, 'Angemeldet')
    await page.locator('.transport').waitFor()
  }],
  ['login-that-does-not-open', 'login&nologin', async ({ page }) => page.locator('.setup-problem', { hasText: 'Es wurde kein Browser gefunden.' }).waitFor()],
  ['no-connection', 'native&browse&problem=Kein%20Netz', async ({ page }) => page.locator('.connection-note', { hasText: 'Kein Netz' }).waitFor()],
  ['switch-the-engine', 'native&browse&settings=account', async ({ page, button }) => {
    const engine = page.getByRole('radiogroup', { name: 'Engine' })
    same(await engine.locator('[aria-checked="true"]').textContent(), 'Rust', 'Läuft')
    await engine.getByRole('radio', { name: 'Web-Player' }).click()
    await button('Neu starten').click()
    await until(() => engine.locator('[aria-checked="true"]').textContent(), 'Web-Player', 'Nach dem Neustart')
    same(await page.evaluate(() => JSON.parse(localStorage.getItem('reskin.settings')).engine), 'web', 'Gespeichert')
  }],
  ['logout', 'native&browse&settings=account', async ({ button, count }) => {
    await button('Abmelden').click()
    await button('Im Browser anmelden').waitFor()
    same(await count('.shell'), 0, 'Nichts vom Konto zu sehen')
  }]
]

const { chromium } = findPlaywright()
const only = process.argv.slice(2)
const checks = only.length > 0 ? CHECKS.filter(([name]) => only.includes(name)) : CHECKS
const server = await preview({ root: ROOT, configFile: false, logLevel: 'error', preview: { port: 0, host: '127.0.0.1' } })
const base = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch()
const failed = []
const begun = Date.now()

async function run([name, address, check, viewport = { width: 1360, height: 840 }]) {
  const context = await browser.newContext({ viewport, locale: 'de-DE', permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const complaints = []
  page.on('pageerror', (err) => complaints.push(`Unbehandelter Fehler: ${err.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') complaints.push(`Konsole: ${message.text()}`)
  })
  // Everything is made up here; the one picture that would come from outside, the code of a Jam, stays away.
  await page.route((url) => /^https?:$/.test(url.protocol) && url.origin !== new URL(base).origin, (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }))
  try {
    await page.goto(`${base}?${address}`)
    await page.waitForFunction(() => document.querySelector('.transport, .setup, .mini, .view'))
    // The browser throws away what is typed and clicked before it has shown the page for the first time.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await sleep(300)
    await check(helpers(page))
    if (complaints.length > 0) throw new Error(complaints.join('\n    '))
    console.log(`  ok      ${name}`)
  } catch (err) {
    failed.push(name)
    console.log(`  FEHLER  ${name}\n    ${err.message.split('\n').slice(0, 4).join('\n    ')}`)
    if (complaints.length > 0) console.log(`    ${complaints.join('\n    ')}`)
  } finally {
    await context.close()
  }
}

const waiting = [...checks]
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let next = waiting.shift(); next; next = waiting.shift()) await run(next)
}))
await browser.close()
await server.close()
console.log(`\n${checks.length - failed.length} von ${checks.length} in Ordnung, ${Math.round((Date.now() - begun) / 1000)} s`)
process.exit(failed.length > 0 ? 1 : 0)
