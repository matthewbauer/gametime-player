// Tests that run inside the page, driven by tests/browser.mjs. Each test gets a
// fresh browser profile. A test has one `run`, or several `steps` that run one
// after another on freshly loaded pages in the same profile (so saves carry
// over); whatever a step returns as `next` is passed to the following step.
//
// A test returns an object of checks; anything other than true is a failure.
// The helpers below are in scope for every test.

export const helpers = `
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const $ = (id) => document.getElementById(id)
const vis = (id) => !$(id).classList.contains('hidden')
const asking = () => $('options').classList.contains('behind')
const menuOpen = () => vis('menu') && !$('menu').classList.contains('closing')
const fixture = async (name) => new Uint8Array(await (await fetch('/fixtures/' + name)).arrayBuffer())
const storage = async () => (await import('./vendor/localforage.js')).default
// The state bytes of a stored snapshot (gzipped since snapshots got big).
async function snapshotState (snapshot) {
  if (!snapshot.gzip) return new Uint8Array(snapshot.state)
  const stream = new Blob([snapshot.state]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
const md5Of = async (data) => (await import('./vendor/spark-md5.js')).default.ArrayBuffer.hash(data)
async function ready () {
  for (let i = 0; i < 100 && $('draghint').classList.contains('hidden'); i++) await sleep(100)
}
function drop (data, name) {
  const files = new DataTransfer()
  files.items.add(new File([data], name))
  const event = new DragEvent('drop', { dataTransfer: files, cancelable: true, bubbles: true })
  window.dispatchEvent(event)
  return event
}
function key (type, name, which, extra) {
  const event = new KeyboardEvent(type, { key: name, cancelable: true, bubbles: true, ...extra })
  Object.defineProperty(event, 'which', { get: () => which })
  window.dispatchEvent(event)
  return event
}
// Waits for n animation frames. The page reads gamepads once a frame, so
// holding a button for a few frames is sure to be seen, however slow the
// machine.
function frames (n = 3) {
  return new Promise((resolve) => {
    const next = () => (--n > 0 ? requestAnimationFrame(next) : resolve())
    requestAnimationFrame(next)
  })
}
// A pretend gamepad: press(i, true/false), tap(i), and stick(y) for the
// left stick's vertical axis.
function gamepad () {
  const pad = { id: 'test', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: [...Array(17)].map(() => ({ pressed: false, value: 0 })) }
  navigator.getGamepads = () => [pad]
  const press = (i, down) => { pad.buttons[i].pressed = down; pad.buttons[i].value = down ? 1 : 0 }
  return {
    pad,
    press,
    tap: async (i) => { press(i, true); await frames(); press(i, false); await frames() },
    stick: async (y) => { pad.axes[1] = y; await frames(); pad.axes[1] = 0; await frames() }
  }
}
// Replaces requestAnimationFrame with a clock the test advances by hand, so
// frame counts don't depend on how fast the machine is. Callbacks already
// waiting on the real one move over the next time they ask for a frame.
function fakeFrames () {
  const real = { request: window.requestAnimationFrame, cancel: window.cancelAnimationFrame }
  let waiting = new Map()
  let id = 0
  let now = null // set on the first tick, after any real frames still in flight
  window.requestAnimationFrame = (callback) => { waiting.set(++id, callback); return id }
  window.cancelAnimationFrame = (frame) => waiting.delete(frame)
  return {
    async settle () { await sleep(100) },
    tick (ms) {
      now = (now ?? performance.now()) + ms
      const due = waiting
      waiting = new Map()
      for (const callback of due.values()) callback(now)
    },
    // Back to real frames, taking the waiting callbacks along.
    restore () {
      window.requestAnimationFrame = real.request
      window.cancelAnimationFrame = real.cancel
      for (const callback of waiting.values()) real.request.call(window, callback)
      waiting = new Map()
    }
  }
}
// The fake core counts frames; this says whether it's still running.
async function running () {
  const before = globalThis.__fake.runs
  await sleep(150)
  return globalThis.__fake.runs > before
}
// Where the game picture is drawn inside the canvas (object-fit: contain).
function picture () {
  const canvas = document.querySelector('canvas')
  const box = canvas.getBoundingClientRect()
  const scale = Math.min(box.width / canvas.width, box.height / canvas.height)
  const width = canvas.width * scale
  const height = canvas.height * scale
  const left = box.x + (box.width - width) / 2
  const top = box.y + (box.height - height) / 2
  return { left, top, right: left + width, bottom: top + height }
}

// Waits for a dropped game to start (the big cores take a while to load).
async function started () {
  for (let i = 0; i < 300 && vis('loading') && !vis('error'); i++) await sleep(100)
  await sleep(1500)
  return Boolean(document.querySelector('canvas')) && !vis('error')
}
// How many points across the middle of the N64 demo (cube.z64) are its yellow
// background. A core drawing with WebGL draws straight onto the canvas while it
// runs a frame, so copy it in that same task, before the browser clears it.
async function yellowSamples () {
  const clock = fakeFrames(); await clock.settle()
  clock.tick(1000 / 60)
  const canvas = document.querySelector('canvas')
  const copy = document.createElement('canvas')
  copy.width = canvas.width
  copy.height = canvas.height
  const context = copy.getContext('2d')
  context.drawImage(canvas, 0, 0)
  clock.restore()
  let yellow = 0
  for (let x = 40; x < 600; x += 40) {
    const [r, g, b] = context.getImageData(x, 240, 1, 1).data
    if (r > 200 && g > 200 && b < 80) yellow++
  }
  return yellow
}
// The screen is blank for a moment as the demo starts, and how long that takes
// depends on the machine, so give it up to ten seconds.
async function drawsYellow () {
  for (let i = 0; i < 50; i++) {
    if (await yellowSamples() >= 3) return true
    await sleep(100)
  }
  return false
}
// Waits up to ten seconds for a good part of the picture to be this colour.
async function shows (colour) {
  const canvas = document.querySelector('canvas')
  for (let i = 0; i < 50; i++) {
    const clock = fakeFrames(); await clock.settle()
    clock.tick(1000 / 60)
    const context = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
    context.drawImage(canvas, 0, 0)
    clock.restore()
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let at = 0; at < data.length; at += 4) if (colour.every((value, j) => Math.abs(data[at + j] - value) <= 8)) count++
    if (count > data.length / 4 / 100) return true
    await sleep(100)
  }
  return false
}
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
const centre = (el) => { const box = el.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2] }
// A finger on the touch screen, at x, y in page pixels.
function touch (type, pointerId, x, y) {
  const target = document.elementFromPoint(x, y) || document.body
  target.dispatchEvent(new PointerEvent(type, { pointerId, clientX: x, clientY: y, pointerType: 'touch', bubbles: true, cancelable: true }))
}
// The mouse at x, y in page pixels, with these buttons held (1 left, 2 right).
function mouse (type, x, y, buttons = 0) {
  const target = document.elementFromPoint(x, y) || document.body
  target.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, buttons, button: type === 'pointermove' ? -1 : 0, bubbles: true, cancelable: true }))
}
function tap (el) {
  touch('pointerdown', 1, ...centre(el))
  const pressed = el.classList.contains('pressed')
  touch('pointerup', 1, ...centre(el))
  return pressed && !el.classList.contains('pressed')
}
`

export const tests = []

tests.push({
  name: 'drop screen',
  async run () {
    await ready()
    let pickerOpened = false
    HTMLInputElement.prototype.click = () => { pickerOpened = true }
    const help = $('help-text')
    const hiddenAtFirst = getComputedStyle(help).visibility === 'hidden'
    $('help').focus()
    for (let i = 0; i < 40 && getComputedStyle(help).opacity !== '1'; i++) await sleep(50) // it fades in
    const shownOnFocus = getComputedStyle(help).visibility === 'visible'
    help.click()
    for (const id of ['help', 'about', 'sources']) {
      $(id).addEventListener('click', (event) => event.preventDefault(), { once: true })
      $(id).click()
    }
    // Everything the page plays should open from the desktop once installed,
    // except archives and types that mostly mean something else (Markdown,
    // certificates, Visual Basic, DICOM), so the app doesn't turn up under
    // "Open with" for those. The fake and gone types only exist in this test's
    // settings.
    const { extensions: cores } = await fetch('settings.json').then((response) => response.json())
    const extensions = Object.keys(cores).map((ext) => '.' + ext)
    const about = await fetch($('about').href)
    const aboutText = await about.text()
    const notHandled = ['.zip', '.7z', '.tar', '.gz', '.tgz', '.xz', '.txz', '.md', '.crt', '.vb', '.dcm']
    const manifest = await fetch(document.querySelector('link[rel=manifest]').href).then((response) => response.json())
    const handled = manifest.file_handlers.flatMap((handler) => Object.values(handler.accept).flat()).sort()
    const listed = extensions.filter((ext) => !/^\.(fake|gone)/.test(ext) && !notHandled.includes(ext)).sort()
    // Systems put white behind an app's icon where it's see-through.
    const solid = async function (url) {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob())
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
      context.drawImage(bitmap, 0, 0)
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data.every((value, i) => i % 4 !== 3 || value === 255)
    }
    const appIcons = [...manifest.icons.map(({ src }) => src), document.querySelector('link[rel=apple-touch-icon]').getAttribute('href')]
    return {
      'app icons are solid': (await Promise.all(appIcons.map(solid))).every(Boolean),
      'manifest opens every file type': JSON.stringify(handled) === JSON.stringify(listed),
      'the about page lists every file type': extensions.filter((ext) => !/^\.(fake|gone)/.test(ext) && !new RegExp('[ >]\\' + ext + '[ <]').test(aboutText)).join(' ') || true,
      'the ? opens the about page': $('help').href === $('about').href,
      'help shows on focus': hiddenAtFirst && shownOnFocus,
      'help, about and source links leave the file picker alone': !pickerOpened,
      'SOURCES.txt is there': (await fetch($('sources').href)).ok,
      'about page is there': about.ok,
      'and links to every free game': (await fetch('settings.json').then((response) => response.json())).freeGames.every(({ title, url, type }) => aboutText.includes(`href="./#${url}#${encodeURIComponent(type ? title + '.' + type : title)}"`))
    }
  }
})

for (const [size, window, room] of [['a big window', { width: 1000, height: 700 }, true], ['a small window', { width: 800, height: 400 }, false]]) {
  tests.push({
    name: `controls in ${size}`,
    window,
    args: { room },
    async run ({ room }) {
      await ready()
      globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
      drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
      const open = async () => {
        $('menu-button').click(); await sleep(300)
        await Promise.all(document.getAnimations().map((animation) => animation.finished)) // it slides in
      }
      await open()
      const top = () => $('game-title').getBoundingClientRect().top
      const bottom = () => $('controls').getBoundingClientRect().bottom
      const log = {}
      if (room) {
        const start = top()
        log['they show by themselves, all on the screen'] = vis('controls') && start >= 0 && bottom() <= innerHeight
        log['the two are centred together'] = Math.abs(start - (innerHeight - bottom())) <= 40
        $('show-controls').click()
        log['closing them moves nothing'] = !vis('controls') && top() === start
        $('resume').click(); await sleep(300)
        await open()
        log['and they stay closed'] = !vis('controls') && top() === start
        $('show-controls').click()
        log['until opened again'] = vis('controls') && top() === start
      } else {
        log['they wait to be asked, and the menu fits'] = !vis('controls') && top() >= 0 && $('menu').scrollHeight <= innerHeight
        $('show-controls').click(); await sleep(1000)
        log['then scroll into view'] = vis('controls') && bottom() <= innerHeight + 1
        $('menu').scrollTo({ top: 0, behavior: 'instant' })
        log['and back to the top'] = top() >= 0
      }
      return log
    }
  })
}

tests.push({
  name: 'controls on a phone (fake core)',
  touch: { width: 390, height: 664 },
  async run () {
    await ready()
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    $('menu-button').click(); await sleep(400)
    const there = () => $('show-controls').checkVisibility()
    const log = { 'no controls without a keyboard': !there() && !vis('controls') }
    const [left, right] = [$('reset'), $('delete-save')].map((el) => centre(el)[0])
    log['the bottom corners stay put'] = Math.abs(left + right - innerWidth) <= 1
    $('resume').click(); await sleep(300)
    key('keydown', 'a', 65); key('keyup', 'a', 65)
    $('menu-button').click(); await sleep(400)
    log['they are there once a key is pressed'] = there()
    return log
  }
})

tests.push({
  name: 'full screen (fake core)',
  async run () {
    await ready()
    // Needs a real click, so pretend.
    let full = null
    let refuse = false
    Object.defineProperty(document, 'fullscreenElement', { get: () => full })
    const set = (el) => { full = el; document.dispatchEvent(new Event('fullscreenchange')) }
    Element.prototype.requestFullscreen = async function () { if (refuse) throw new TypeError('no'); set(this) }
    document.exitFullscreen = async () => set(null)
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const log = { 'offered where it works': vis('fullscreen') }
    // The page again, in a frame that isn't allowed to.
    const frame = document.createElement('iframe')
    frame.allow = "fullscreen 'none'"
    frame.src = location.pathname
    document.body.append(frame)
    const inFrame = (id) => frame.contentDocument?.getElementById(id)?.classList.contains('hidden')
    for (let i = 0; i < 100 && inFrame('draghint') !== false; i++) await sleep(100)
    log['and not where it does not'] = inFrame('draghint') === false && inFrame('fullscreen') === true
    frame.remove()
    $('fullscreen').classList.remove('hidden')
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    const open = async () => { $('menu-button').click(); await sleep(300) }
    await open()
    const at = (id) => centre($(id))
    const grid = () => [['mute', 'fullscreen', 'eject'], ['save', 'resume', 'load'], ['reset', 'show-controls', 'delete-save']]
    const spread = (ns) => Math.max(...ns) - Math.min(...ns)
    log['a grid of three by three, with resume in the middle'] = grid().every((row, y) => spread(row.map((id) => $(id).querySelector('svg').getBoundingClientRect()).map((box) => box.top + box.height / 2)) <= (y === 1 ? 8 : 1)) &&
      [0, 1, 2].every((x) => spread(grid().map((row) => at(row[x])[0])) <= 1) && Math.abs(at('resume')[0] - innerWidth / 2) <= 1
    const corners = () => ['mute', 'eject', 'save'].map((id) => at(id).join()).join()
    const before = corners()
    $('fullscreen').classList.add('hidden')
    log['the rest stays put without it'] = corners() === before
    $('fullscreen').classList.remove('hidden')
    key('keydown', 'ArrowUp', 38)
    log['up goes to it'] = document.activeElement === $('fullscreen')

    refuse = true
    $('fullscreen').click(); await sleep(100)
    log['refused: says so, menu stays'] = menuOpen() && vis('toast')
    refuse = false
    $('fullscreen').click(); await sleep(400)
    log['fills the screen and carries on playing'] = full === document.documentElement && !menuOpen() && await running()
    set(null) // what the browser does on Esc
    key('keydown', 'Escape', 27); await sleep(100)
    log['Esc leaves it and opens the menu, once'] = menuOpen() && $('fullscreen').getAttribute('aria-pressed') === 'false'
    $('fullscreen').click(); await sleep(400)
    await open()
    $('fullscreen').click(); await sleep(400)
    log['the button leaves it too, and carries on'] = full === null && !menuOpen() && await running()
    await open()
    $('fullscreen').click(); await sleep(400)
    await open()
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    log['new game leaves it'] = full === null && vis('draghint') && !menuOpen()
    return log
  }
})

tests.push({
  name: 'keys on the start screen and F for full screen (fake core)',
  async run () {
    await ready()
    let full = null
    Object.defineProperty(document, 'fullscreenElement', { get: () => full })
    const set = (el) => { full = el; document.dispatchEvent(new Event('fullscreenchange')) }
    Element.prototype.requestFullscreen = async function () { set(this) }
    document.exitFullscreen = async () => set(null)
    let locked = null
    Object.defineProperty(navigator, 'keyboard', { value: { lock: async (keys) => { locked = keys }, unlock: () => { locked = null } } })
    let picked = 0
    HTMLInputElement.prototype.click = () => { picked++ }
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const realFetch = window.fetch
    window.fetch = (url, ...rest) => /^https:/.test(url) ? Promise.resolve(new Response(new Uint8Array([1, 2, 3]))) : realFetch(url, ...rest)
    const log = {}
    // The mouse moving about, every 100 ms by the event's own clock.
    let clock = 1e6
    const wiggle = (ms, target = $('draghint')) => {
      for (let i = 0; i < ms / 100; i++) {
        const event = new MouseEvent('mousemove', { bubbles: true })
        Object.defineProperty(event, 'timeStamp', { value: clock += 100 })
        target.dispatchEvent(event)
      }
    }
    const demo = $('demo')
    let offered = 0
    const count = (event) => { offered++; event.preventDefault(); event.stopImmediatePropagation() } // so it doesn't play
    demo.addEventListener('click', count, true)
    wiggle(11000); clock += 60000; wiggle(900)
    log['moving the mouse a while does nothing'] = offered === 0
    window.dispatchEvent(new MouseEvent('mousedown')); wiggle(11000)
    log['a click starts that over'] = offered === 0
    wiggle(2000)
    log['twelve seconds of it is enough'] = offered === 1
    demo.removeEventListener('click', count, true)
    key('keydown', '?', 191)
    for (let i = 0; i < 40 && getComputedStyle($('help-text')).opacity !== '1'; i++) await sleep(50)
    log['? shows the help'] = getComputedStyle($('help-text')).visibility === 'visible'
    key('keydown', '?', 191)
    for (let i = 0; i < 40 && getComputedStyle($('help-text')).visibility !== 'hidden'; i++) await sleep(50)
    log['and hides it'] = getComputedStyle($('help-text')).visibility === 'hidden'
    log['no install link unless the browser offers'] = !vis('install-offer')
    let asked = 0
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), { prompt: async () => { asked++ } }))
    const offeredInstall = vis('install-offer')
    $('install').click()
    log['the install link asks, once, and not for a file'] = offeredInstall && asked === 1 && !vis('install-offer') && picked === 0
    key('keydown', 'Enter', 13)
    log['Enter opens the file picker'] = picked === 1
    $('demo').setAttribute('href', '#https://example.com/a.fake#Free%20One')
    for (const letter of 'abcdefghi') key('keydown', letter, 0)
    await sleep(100)
    log['nine keys do nothing'] = vis('draghint') && full === null
    key('keydown', 'j', 0); await sleep(1200)
    log['the tenth plays the free game'] = await running() && picked === 1
    key('keydown', 'f', 70); await sleep(200)
    log['F fills the screen'] = full !== null && await running()
    log['keeping Esc for the menu'] = locked.join() === 'Escape'
    key('keydown', 'Escape', 27); await sleep(100)
    log['which it opens, still full'] = menuOpen() && full !== null
    key('keydown', 'Escape', 27); await sleep(300)
    key('keydown', 'Escape', 27); await sleep(500)
    for (let i = 0; i < 5; i++) key('keydown', 'Escape', 27, { repeat: true })
    log['holding Esc opens the menu once'] = menuOpen() && full !== null
    key('keyup', 'Escape', 27); await sleep(800)
    log['letting go in time stays full'] = full !== null
    key('keydown', 'Escape', 27); await sleep(1200); key('keyup', 'Escape', 27)
    log['holding it on leaves'] = full === null && await running()
    key('keydown', 'f', 70); await sleep(200)
    key('keydown', 'f', 70); await sleep(200)
    log['and leaves it, without the menu'] = full === null && !menuOpen() && await running() && locked === null
    key('keydown', 'Escape', 27); await sleep(300)
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    drop(new Uint8Array([6, 4]), 'g.fake64'); await sleep(1200)
    key('keydown', 'f', 70); await sleep(200)
    log['but not where F is a button (N64)'] = await running() && full === null
    return log
  }
})

tests.push({
  name: 'new game (fake core)',
  async run () {
    await ready()
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const log = {}
    history.replaceState(null, '', '#https://example.com/game.fake')
    drop(new Uint8Array([1, 2, 3]), 'one.fake'); await sleep(1000)
    key('keydown', 'Escape', 27); await sleep(300)
    $('eject').click()
    log['asks first'] = vis('confirm') && /Choose another game/.test($('confirm-question').textContent) && document.querySelectorAll('canvas').length === 1
    $('confirm-no').click()
    log['cancel goes back to the menu'] = !asking() && menuOpen() && document.activeElement === $('eject')
    // Lose the snapshot from opening the menu, to see that leaving writes one.
    const lf = await storage()
    const md5 = await md5Of(new Uint8Array([1, 2, 3]).buffer)
    await lf.removeItem(md5)
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    log['the tab has its own title back'] = /ROMs in Your Browser/.test(document.title)
    log['back at the start, with nothing running'] = vis('draghint') && !vis('menu') && !document.querySelector('canvas') && !(await running())
    log['the link is gone from the address'] = location.hash === ''
    const saved = await lf.getItem(md5)
    log['the game was saved on the way out'] = saved !== null && (await snapshotState(saved)).join() === '9,9,9'
    drop(new Uint8Array([4, 5]), 'two.fake'); await sleep(1000)
    log['another game plays'] = await running() && document.querySelectorAll('canvas').length === 1
    return log
  }
})

for (const [device, touch] of [['computer', undefined], ['phone', { width: 390, height: 664 }]]) {
  tests.push({
    name: `start screen wording (${device})`,
    touch,
    args: { phone: Boolean(touch) },
    async run ({ phone }) {
      await ready()
      return {
        'says how to open a game': $('draghint').querySelector('h1').innerText === (phone ? 'tap to choose a game' : 'drag a game here to play'),
        'the text fits': [...document.querySelectorAll('.dropzone > :not(svg)')].every((el) => el.scrollWidth <= innerWidth)
      }
    }
  })
}

tests.push({
  name: 'links to games (fake core)',
  async run () {
    await ready()
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    // No network in the tests, so answer for the other sites.
    const fetched = []
    const realFetch = window.fetch
    window.fetch = function (url, ...rest) {
      if (!/^https:/.test(url)) return realFetch.call(this, url, ...rest)
      fetched.push(url)
      if (/blocked/.test(url) && !(rest[0]?.mode === 'no-cors')) return Promise.reject(new TypeError('Failed to fetch'))
      if (/gone/.test(url)) return Promise.resolve(new Response('', { status: 404 }))
      if (/webpage/.test(url)) return Promise.resolve(new Response('<!DOCTYPE html><html></html>'))
      return /missing|jsdelivr/.test(url) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(new Uint8Array([1, 2, 3])))
    }
    let pickerOpened = false
    HTMLInputElement.prototype.click = () => { pickerOpened = true }
    const log = {}

    location.hash = '#nothing'; await sleep(200)
    log['other hashes do nothing'] = vis('draghint') && fetched.length === 0
    location.hash = '#https://example.com/missing.fake'; await sleep(500)
    log['Enter would try another game'] = document.activeElement === $('try-another') && $('try-another').matches(':focus-visible')
    log['a game that cannot be fetched says so'] = vis('error') && /Couldn't reach example.com/.test($('error-message').textContent)
    const says = async (hash) => {
      $('try-another').click(); await sleep(100)
      location.hash = hash; await sleep(700)
      return vis('error') ? $('error-message').textContent : 'no error'
    }
    log['or that the site does not allow it'] = /example.com doesn't let other sites.*CORS/.test(await says('#https://example.com/blocked.fake'))
    log['or that it is gone'] = /no file at that link.*404/.test(await says('#https://example.com/gone.fake'))
    log['or that it is a web page'] = /a web page/.test(await says('#https://example.com/webpage.fake'))
    log['or that it was cut short'] = /cut short/.test(await says('#data:;base64,A*#A.fake'))
    fetched.length = 0
    $('try-another').click(); await sleep(100)
    log['and going back clears the link'] = location.hash === '' && vis('draghint')

    const settings = await realFetch('settings.json').then((response) => response.json())
    log['the free games are pinned and playable'] = settings.freeGames.every(({ title, url, type }) =>
      /^https:\/\/github\.com\/[\w-]+\/[\w-]+\/blob\/[0-9a-f]{40}\//.test(url) &&
      settings.extensions[type || url.split('.').pop()] && !title.includes('#'))
    const offered = settings.freeGames.find(({ title }) => title === $('demo').textContent)
    log['one is offered'] = offered && $('demo').getAttribute('href') === '#' + offered.url + '#' + encodeURIComponent(offered.title + (offered.type ? '.' + offered.type : ''))
    const seen = new Set()
    for (let i = 0; i < 120; i++) { $('try-another').click(); seen.add($('demo').textContent) }
    log['all of them turn up'] = seen.size === settings.freeGames.length
    // jsDelivr is down in this test.
    $('demo').setAttribute('href', '#https://github.com/some/games/blob/1234/a/b.fake#Nice%20Title')
    fetched.length = 0
    const pages = history.length
    $('demo').click(); await sleep(1500)
    log['the demo link adds nothing to go back through'] = history.length === pages
    key('keydown', 'Escape', 27); await sleep(200)
    log['the demo link plays'] = document.querySelectorAll('canvas').length === 1 && !vis('draghint') && !vis('error')
    log['a GitHub page is fetched from jsDelivr, or else the raw file'] = fetched.join(' ') === 'https://cdn.jsdelivr.net/gh/some/games@1234/a/b.fake https://raw.githubusercontent.com/some/games/1234/a/b.fake'
    log['under its own title'] = $('game-title').textContent === 'Nice Title'
    log['loading said its name'] = $('loading-title').textContent === 'Nice Title' && !vis('loading')
    log['without opening the file picker'] = !pickerOpened
    location.hash = '#https://example.com/other.fake'; await sleep(300)
    log['a link while playing is ignored'] = fetched.length === 2
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    location.hash = '#https://example.com/game.bin#Some%20Game.fake'; await sleep(1200)
    log['a title can say what kind of game it is'] = document.querySelectorAll('canvas').length === 1 && !vis('error')
    // Links that an app has changed.
    for (const [hash, url, title] of [
      ['#https://example.com/%231.fake%23%23refresh', 'https://example.com/%231.fake', '#1'],
      ['#https://example.com/a.fake%23A%20Game%23refresh%2Cback', 'https://example.com/a.fake', 'A Game'],
      ['#https://example.com/Game%20%232.fake', 'https://example.com/Game%20%232.fake', 'Game #2']
    ]) {
      $('eject').click(); $('confirm-yes').click(); await sleep(500)
      fetched.length = 0
      location.hash = hash; await sleep(1200)
      key('keydown', 'Escape', 27); await sleep(200)
      log[hash] = fetched.join() === url && $('game-title').textContent === title || fetched.join() + ' ' + $('game-title').textContent
    }
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    fetched.length = 0
    location.hash = '#https://github.com/some/games/blob/main/b.fake##refresh'; await sleep(1200)
    log['refresh gets the raw file from GitHub, as jsDelivr can be behind'] = fetched.join(' ') === 'https://raw.githubusercontent.com/some/games/main/b.fake' && !vis('error')
    return log
  }
})

tests.push({
  name: 'a game in the link itself (gambatte)',
  async run () {
    await ready()
    const rom = await fixture('test.gb')
    const base64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    const zipped = new Uint8Array(await new Response(new Blob([rom]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
    const log = {}
    for (const [how, hash] of [['plain', `#data:;base64,${base64(rom)}#My%20Game.gb`], ['compressed', `#data:;base64,${base64(zipped)}#My%20Game.gb.gz`]]) {
      location.hash = hash; await sleep(100)
      const plays = await started()
      key('keydown', 'Escape', 27); await sleep(300)
      log[how] = plays && $('game-title').textContent === 'My Game'
      $('eject').click(); $('confirm-yes').click(); await sleep(500)
    }
    return log
  }
})

tests.push({
  name: "a link's title beats the ROM's (snes9x)",
  async run () {
    await ready()
    const rom = await fixture('test.sfc') // TEST SNES
    const realFetch = window.fetch
    window.fetch = (url, ...rest) => /^https:/.test(url) ? Promise.resolve(new Response(rom)) : realFetch(url, ...rest)
    const title = async () => { await started(); key('keydown', 'Escape', 27); await sleep(300); return $('game-title').textContent }
    location.hash = '#https://example.com/a.sfc#Better%20Name'; await sleep(100)
    const log = { 'with one': await title() === 'Better Name' }
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    location.hash = '#https://example.com/a.sfc'; await sleep(100)
    log['without'] = await title() === 'TEST SNES'
    return log
  }
})

tests.push({
  name: 'game flow (fake core)',
  async run () {
    await ready()
    const log = {}
    const check = (name, ok) => { log[name] = Boolean(ok) }
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const lf = await storage()

    drop(new Uint8Array([1, 2, 3]), 'notes.txt'); await sleep(300)
    check('unsupported file: message, no save options', vis('error') && /Files with .txt ending aren't recognized/.test($('error-message').textContent) && !vis('clear-save'))
    $('try-another').click(); await sleep(100)
    drop(new Uint8Array([1, 2, 3]), 'notes'); await sleep(300)
    check('no extension: says so', vis('error') && /has no extension/.test($('error-message').textContent))
    $('try-another').click(); await sleep(100)

    drop(new Uint8Array(0), 'game.fake'); await sleep(300)
    check('empty file: says so', /file is empty/.test($('error-message').textContent))
    $('try-another').click(); await sleep(100)
    st.reject = true
    drop(new Uint8Array([1, 2, 3]), 'game.fake')
    for (let i = 0; i < 100 && !vis('error'); i++) await sleep(100)
    check('rejected game: own message, no canvas', /rejected that game/.test($('error-message').textContent) && !vis('clear-save') && !document.querySelector('canvas'))
    st.reject = false
    $('try-another').click(); await sleep(100)

    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    check('plays: running, one canvas, menu button', await running() && document.querySelectorAll('canvas').length === 1 && vis('menu-button'))
    check('canvas sized to the frame (row padding cropped)', document.querySelector('canvas').width === 160 && document.querySelector('canvas').height === 144)

    key('keydown', 'a', 65); await sleep(100)
    check('A key presses libretro A', st.input[8] === 1 && st.input[0] === 0)
    key('keyup', 'a', 65); key('keydown', 'b', 66); await sleep(100)
    check('B key presses libretro B', st.input[0] === 1 && st.input[8] === 0)
    key('keyup', 'b', 66); key('keydown', 'Enter', 13); await sleep(100)
    check('Enter presses Start', st.input[3] === 1)
    key('keyup', 'Enter', 13); await sleep(100)
    check('keys released', st.input.every((v) => v === 0))
    check('browser shortcuts pass through', !key('keydown', 'r', 82, { metaKey: true }).defaultPrevented)

    const dropped = drop(new Uint8Array([4]), 'other.fake'); await sleep(300)
    check('dropping while playing is ignored', dropped.defaultPrevented && document.querySelectorAll('canvas').length === 1)

    key('keydown', 'Escape', 27); await sleep(50)
    check('Esc opens the menu and pauses', vis('menu') && !(await running()))
    key('keydown', 'Escape', 27); await sleep(250)
    check('Esc again resumes', !vis('menu') && await running())
    window.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true })); await sleep(50)
    check('right-click opens the menu', vis('menu') && !(await running()))
    $('resume').click(); await sleep(50)
    check('resume', await running() && vis('overlay'))

    $('menu-button').click(); $('mute').click(); await sleep(50)
    check('sound off keeps the menu open', $('mute').textContent === 'sound off' && menuOpen() && !(await running()))
    $('mute').click(); await sleep(50)
    check('sound on', $('mute').textContent === 'sound on')
    $('resume').click(); await sleep(250)

    $('menu-button').click(); $('reset').click(); await sleep(50)
    check('reset asks first', st.resets === 0 && vis('confirm') && /Restart the game/.test($('confirm-question').textContent))
    $('confirm-yes').click(); await sleep(250)
    check('reset', st.resets === 1 && await running())

    const clock = fakeFrames(); await clock.settle()
    const before = st.runs
    for (let i = 0; i < 60; i++) clock.tick(1000 / 60)
    const fps = st.runs - before
    check('one game loop: 60 frames in a second of 60 Hz refreshes (got ' + fps + ')', fps >= 58 && fps <= 61)
    clock.restore(); await sleep(100) // let the game loop pick up real frames again

    $('menu-button').click(); await sleep(300)
    const md5 = await md5Of(new Uint8Array([1, 2, 3]).buffer)
    const saved = await lf.getItem(md5)
    const savedState = saved && await snapshotState(saved)
    check('opening the menu saves a snapshot, tagged with its core', saved && saved.core === 'fake' && savedState.join() === '9,9,9' && saved.saved > 0)
    check('the snapshot is stored gzipped', saved && saved.gzip === true && saved.state[0] === 0x1F && saved.state[1] === 0x8B)
    const anchors = document.querySelectorAll('a').length
    $('save').click(); await sleep(50)
    check('a game that does not save gives a save state', /save state/.test($('toast').textContent) && !vis('confirm'))
    check('download save leaves no stray links', document.querySelectorAll('a').length === anchors)
    $('resume').click(); await sleep(250)

    const alerts = []
    window.alert = (message) => alerts.push(message)
    st.crash = true; await sleep(400)
    const atCrash = st.runs; await sleep(400)
    check('crash: error screen once, loop stopped, no alerts', /crashed/.test($('error-message').textContent) && st.runs === atCrash && alerts.length === 0 && vis('clear-save'))
    st.crash = false
    $('delete-and-retry').click(); await sleep(1000)
    check('restart from in-game save: running again', await running() && document.querySelectorAll('canvas').length === 1 && !vis('error'))

    st.crash = true; await sleep(300); st.crash = false
    $('try-another').click(); await sleep(100)
    check('try another game: canvas gone, drop zone back', !document.querySelector('canvas') && vis('draghint'))

    await lf.setItem(md5, new Uint8Array([1]))
    st.badSave = true
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    check('broken save state: restart and download offered', /can't be loaded/.test($('error-message').textContent) && vis('clear-save') && vis('download-snapshot') && !document.querySelector('canvas'))
    st.badSave = false
    $('delete-and-retry').click(); await sleep(1000)
    check('broken save state: restart runs', await running() && !vis('error'))
    check('broken save state: kept as .old', (await lf.getItem(md5 + '.old')) !== null && (await lf.getItem(md5)) === null)
    return log
  }
})

tests.push({
  name: 'gamepad extras (fake core)',
  touch: true,
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const { pad, press, tap } = gamepad()
    const log = {}
    let demos = 0
    $('demo').addEventListener('click', (event) => { event.preventDefault(); demos++ })
    for (let i = 0; i < 9; i++) await tap(i % 4)
    const early = demos
    await tap(2)
    log['ten presses on the start screen play the free game'] = early === 0 && demos === 1

    const shakes = []
    pad.vibrationActuator = { playEffect: async (type, how) => { shakes.push(how) }, reset: async () => { shakes.push('stop') } }
    drop(new Uint8Array([1, 2, 3]), 'game.fakesnes'); await started()
    const until = async (test) => { for (let i = 0; i < 50 && !test(); i++) await sleep(100); return Boolean(test()) }
    log['no rumble until the game asks'] = shakes.length === 0
    st.rumble = [0xffff, 0]
    log['rumbles'] = await until(() => shakes.some((how) => how.strongMagnitude === 1 && how.weakMagnitude === 0))
    st.rumble = [0, 0]
    log['and stops'] = await until(() => shakes.at(-1) === 'stop')

    const a = [...document.querySelectorAll('#overlay [data-ids="1"]')].find((el) => el.checkVisibility())
    press(1, true); await frames()
    const lit = a.classList.contains('pressed')
    press(1, false); await frames()
    log['touch buttons show what the gamepad presses'] = lit && !a.classList.contains('pressed')

    await tap(10); await sleep(200)
    log['clicking a stick opens the menu'] = menuOpen()
    press(0, true); await frames(2)
    log['and A pushes the button in'] = $('resume').classList.contains('pushed')
    press(0, false); await sleep(300)
    return log
  }
})

tests.push({
  name: 'N64 rumble, unless the game needs a memory card (mupen64plus_next)',
  async run () {
    await ready()
    const { pad } = gamepad()
    let shakes = 0
    pad.vibrationActuator = { playEffect: async () => { shakes++ }, reset: async () => {} }
    const log = {}
    for (const [file, rumbles] of [['card.z64', false], ['rumble.z64', true]]) {
      shakes = 0
      drop(await fixture(file), file)
      const plays = await started()
      for (let i = 0; i < (rumbles ? 100 : 20) && !shakes; i++) await sleep(100)
      log[file] = plays && shakes > 0 === rumbles || `plays ${plays}, shakes ${shakes}`
      key('keydown', 'Escape', 27); await sleep(300)
      $('eject').click(); $('confirm-yes').click(); await sleep(500)
    }
    return log
  }
})

tests.push({
  name: 'games on archive.org (fake core)',
  async run () {
    await ready()
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    let asked = []
    let broken = []
    const realFetch = window.fetch
    window.fetch = (url, ...rest) => {
      if (!/^https:/.test(url)) return realFetch(url, ...rest)
      if (rest[0]?.mode === 'no-cors') return Promise.resolve(new Response(''))
      asked.push(url)
      return broken.some((start) => url.startsWith(start)) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(new Uint8Array([1, 2, 3])))
    }
    const log = {}
    const open = async () => { asked = []; location.hash = '#https://archive.org/download/games/All.7z/A%2FA%20%26%20B.fake'; await sleep(1200) }
    const leave = async () => { key('keydown', 'Escape', 27); await sleep(300); $('eject').click(); $('confirm-yes').click(); await sleep(500) }

    await open()
    log['come from where other sites can fetch them'] = await running() && asked.join() === 'https://archive.org/cors/games/All.7z/A%2FA%20%26%20B.fake'
    await leave()
    broken = ['https://archive.org/cors/']
    await open()
    log['or else from the link itself'] = await running() && asked.length === 2 && asked[1] === 'https://archive.org/download/games/All.7z/A%2FA%20%26%20B.fake'
    await leave()
    broken = ['https://archive.org/']
    await open()
    log['if neither works, it does not blame CORS'] = vis('error') && /archive.org is having trouble/.test($('error-message').textContent)
    return log
  }
})

tests.push({
  name: 'a link that goes back (gambatte)',
  hash: (origin) => `#${origin}/fixtures/test.gb%23%23back`, // as some apps change it
  async run () {
    const log = { 'plays': await started() }
    const went = []
    history.go = (steps) => { went.push(steps) }
    location.hash = '#changed'; await sleep(100)
    location.hash = '#again'; await sleep(100)
    key('keydown', 'Escape', 27); await sleep(300)
    log['the menu says so'] = $('eject').textContent === 'go back'
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    log['leaving goes back, past changes to the link'] = went.join() === '-3'
    log['and the game is gone'] = !document.querySelector('canvas')
    for (let i = 0; i < 50 && !vis('draghint'); i++) await sleep(100)
    log['or to the start, if that went nowhere'] = vis('draghint') && !vis('loading') && location.hash === ''
    return log
  }
})

tests.push({
  name: 'a link that goes back to another page on the same site (gambatte)',
  hash: (origin) => `#${origin}/fixtures/test.gb##back`,
  async run () {
    await started()
    const went = []
    history.go = (steps) => { went.push(steps) }
    const here = location.href
    history.pushState(null, '', '/games/')
    history.pushState(null, '', here) // as if that page linked here
    location.hash = '#changed'; await sleep(100)
    key('keydown', 'Escape', 27); await sleep(300)
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    return { 'goes to that one': went.join() === '-2' }
  }
})

tests.push({
  name: 'a link that goes back from a tab of its own (gambatte)',
  hash: (origin) => `#${origin}/fixtures/test.gb##back`,
  async run () {
    await started()
    Object.defineProperty(history, 'length', { value: 1 })
    let closed = false
    Object.defineProperty(window, 'closed', { get: () => closed })
    window.close = () => { closed = true }
    key('keydown', 'Escape', 27); await sleep(300)
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    return { 'closes it': closed && !document.querySelector('canvas') }
  }
})

tests.push({
  name: 'the menu on a phone on its side (fake core)',
  touch: { width: 667, height: 320 },
  async run () {
    await ready()
    drop(new Uint8Array([1, 2, 3]), 'Some Game.fake'); await started()
    key('keydown', 'Escape', 27); await sleep(500)
    const boxes = [...document.querySelectorAll('.tile')].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect())
    return {
      'everything fits': boxes.every((box) => box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth) && $('game-title').getBoundingClientRect().top >= 0,
      'and nothing overlaps': !boxes.some((a, i) => boxes.some((b, j) => i < j && overlaps(a, b)))
    }
  }
})

tests.push({
  name: 'menu: keyboard, gamepad and confirmations (fake core)',
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const { press, tap, stick } = gamepad()
    drop(new Uint8Array([5, 6]), 'Some Game (USA).fake'); await sleep(1000)
    const log = {}

    log['the tab says what is playing'] = document.title === '\u25b6\ufe0e Some Game (USA) | gpemu'
    key('keydown', 'Escape', 27); await sleep(300)
    log['and that it is paused'] = document.title.startsWith('\u23f8')
    log['the picture is scaled up without blurring'] = getComputedStyle(document.querySelector('canvas')).imageRendering === 'pixelated'
    log['title is the file name'] = $('game-title').textContent === 'Some Game (USA)'
    log['resume focused'] = document.activeElement === $('resume')
    log['and looks it'] = $('resume').matches(':focus-visible')
    log['delete option shown once there is a save'] = vis('delete-save')
    const went = ['Down', 'Left', 'Up', 'Up', 'Right', 'Right', 'Down', 'Down', 'Left', 'Up'].map((way) => {
      key('keydown', 'Arrow' + way, 0)
      return document.activeElement.id
    })
    log['arrow keys move around the grid'] = went.join(' ') === 'show-controls reset save mute fullscreen eject load delete-save show-controls resume' || went.join(' ')
    const drawn = () => ['on', 'off'].filter((part) => $('mute').querySelector('.' + part).checkVisibility()).join()
    const before = drawn() + $('mute').textContent
    $('mute').click()
    log['sound shows whether it is on'] = before === 'onsound on' && drawn() + $('mute').textContent === 'offsound off'
    $('mute').click()
    const places = () => ['game-title', 'resume', 'mute', 'show-controls'].map((id) => $(id).getBoundingClientRect().top).join()
    if (vis('controls')) $('show-controls').click()
    const closed = places()
    $('show-controls').click()
    log['nothing moves when the controls open'] = places() === closed
    const [, meet] = [...$('controls').rows[0].cells].map((cell) => cell.getBoundingClientRect().left)
    log['their two halves meet in the middle'] = Math.abs(meet - innerWidth / 2) <= 10
    log['controls expand'] = vis('controls') && $('show-controls').getAttribute('aria-expanded') === 'true'

    const title = () => ['.title', '.subtitle'].map((part) => document.querySelector('#menu ' + part).getBoundingClientRect().top).join()
    const before2 = title()
    $('delete-save').click(); await sleep(50)
    log['the title stays put while it asks'] = title() === before2 && !$('mute').checkVisibility({ visibilityProperty: true })
    log['start over asks, cancel focused'] = vis('confirm') && /Start over/.test($('confirm-question').textContent) && $('confirm-yes').classList.contains('destructive') && document.activeElement.id === 'confirm-no'
    key('keydown', 'Escape', 27); await sleep(50)
    log['Esc backs out of the question'] = !asking() && !vis('confirm') && document.activeElement.id === 'delete-save' && menuOpen()
    key('keydown', 'Escape', 27); await sleep(300)
    log['Esc closes the menu'] = !menuOpen()

    await tap(16); await sleep(150)
    log['gamepad Home opens the menu'] = menuOpen() && document.activeElement.id === 'resume'
    await tap(13)
    const down = document.activeElement.id
    await stick(-1)
    log['D-pad and stick move'] = down === 'show-controls' && document.activeElement.id === 'resume'
    await tap(13); await tap(14); await tap(0); await sleep(50)
    log['A chooses (reset asks)'] = vis('confirm')
    await tap(1); await sleep(50)
    log['B backs out'] = !asking() && menuOpen() && st.resets === 0
    await tap(1); await sleep(250)
    log['B again resumes'] = !menuOpen()

    // Resume with the bottom button (libretro B) and keep holding it.
    await tap(16); await sleep(150)
    press(0, true); await frames(); await sleep(200)
    log['pressing on resume closes the menu'] = !menuOpen()
    log['the held button stays out of the game'] = st.input[0] === 0
    press(0, false); await frames(); await sleep(100); press(0, true); await frames(); await sleep(100)
    log['a fresh press reaches the game'] = st.input[0] === 1
    press(0, false); await sleep(100)

    press(8, true); press(9, true); await sleep(300); press(8, false); press(9, false); await sleep(200)
    log['a quick Select+Start does nothing'] = !menuOpen()
    press(8, true); press(9, true); await sleep(1300)
    log['holding Select+Start opens the menu'] = menuOpen()
    await tap(1); await sleep(1500)
    log['still holding it does not reopen'] = !menuOpen()
    press(8, false); press(9, false)
    return log
  }
})

tests.push({
  name: 'per-core key maps (Genesis layout on the fake core)',
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    drop(new Uint8Array([7]), 'g.fakegenesis'); await sleep(1000)
    // The game reads input once a frame; run two to be sure it has.
    const clock = fakeFrames(); await clock.settle()
    const pressed = (name, which) => {
      key('keydown', name, which)
      clock.tick(1000 / 60); clock.tick(1000 / 60)
      const ids = st.input.map((v, i) => v ? i : -1).filter((i) => i >= 0)
      key('keyup', name, which)
      return ids.join()
    }
    // libretro ids: B 0, Y 1, Select 2, Start 3, A 8, X 9, L 10, R 11
    const log = {
      'A key -> Genesis A (libretro Y)': pressed('a', 65) === '1',
      'B key -> Genesis B (libretro B)': pressed('b', 66) === '0',
      'C key -> Genesis C (libretro A)': pressed('c', 67) === '8',
      'X Y Z keys -> libretro L X R': [pressed('x', 88), pressed('y', 89), pressed('z', 90)].join(' ') === '10 9 11'
    }
    clock.restore()
    key('keydown', 'Escape', 27); await sleep(200)
    const keysOf = (row) => [...row.cells[1].querySelectorAll('.key')].map((el) => el.textContent).join('')
    log['drawn as buttons and keys'] = [...$('controls').rows].map(keysOf).join(' ') === 'ABC XYZ \u2190\u2191\u2193\u2192 Enter Shift' && $('controls').rows[0].querySelectorAll('.pad-key').length === 3 || [...$('controls').rows].map(keysOf).join(' ')
    log['Genesis labels'] = [...$('controls').rows].map((row) => row.cells[0].textContent).join(' | ') === 'A B C | X Y Z | D-pad | Start | Mode'
    return log
  }
})

// The player reads the core's frame rate when the game loads, so one game per
// rate. Each checks one second of screen refreshes at several screen rates.
for (const core of [75, 60, 50]) {
  tests.push({
    name: `frame pacing (fake core at ${core} fps)`,
    args: core,
    async run (core) {
      await ready()
      const clock = fakeFrames()
      const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555', fps: core }
      drop(new Uint8Array([8, core]), 'g.fake'); await sleep(1000)
      const log = {}
      for (const screen of [60, 120, 144]) {
        for (let i = 0; i < screen; i++) clock.tick(1000 / screen) // settle
        const before = st.runs
        for (let i = 0; i < screen; i++) clock.tick(1000 / screen)
        const ran = st.runs - before
        log[`${screen} Hz screen (ran ${ran})`] = Math.abs(ran - core) <= 2
      }
      return log
    }
  })
}

tests.push({
  name: 'the first visit is saved for offline',
  async run () {
    await ready()
    drop(await fixture('test.sfc'), 'test.sfc')
    const log = { 'the game starts': await started() }
    const cache = await caches.open('gametime-player')
    for (const file of ['./', 'index.js', 'index.css', 'player.js', 'retro.js', 'utils.js', 'settings.json', 'about.html', 'vendor/jszip.js', 'vendor/localforage.js', 'vendor/spark-md5.js', 'vendor/cores/snes9x.js', 'vendor/cores/snes9x.wasm']) {
      const saved = async () => (await cache.match(new URL(file, location.href)))?.ok
      for (let i = 0; i < 50 && !await saved(); i++) await sleep(100)
      log[file] = await saved() === true
    }
    log['and nothing it did not use'] = !(await cache.keys()).some(({ url }) => /mgba|gambatte/.test(url))
    return log
  }
})

for (const network of ['silent', 'stalls']) {
  tests.push({
    name: `a network that ${network === 'silent' ? 'never answers' : 'stalls halfway'}`,
    args: { network },
    steps: [
      async function ({ network }) {
        await ready()
        const rom = await fixture('test.sfc')
        drop(rom, 'test.sfc')
        const checks = { 'the game starts': await started() }
        const cache = await caches.open('gametime-player')
        for (let i = 0; i < 50 && !await cache.match('vendor/cores/snes9x.wasm'); i++) await sleep(100)
        await sleep(500)
        await fetch('/network/' + network, { method: 'POST' })
        return { checks, next: [...rom] }
      },
      async function (rom) {
        await ready()
        const checks = {}
        // About two seconds for the page; the rest doesn't wait again.
        const took = Math.round(performance.now())
        checks['the page comes from the copy, without long waits'] = vis('draghint') && took < 6000 || took + ' ms'
        drop(new Uint8Array(rom), 'test.sfc')
        checks['and the game plays'] = await started() && document.querySelectorAll('canvas').length === 1
        return { checks }
      }
    ]
  })
}

tests.push({
  name: 'an update arrives though the browser has the old file cached',
  async run () {
    await ready()
    await navigator.serviceWorker.ready
    await sleep(1000)
    await fetch('/network/updated', { method: 'POST' })
    const text = await fetch('utils.js').then((response) => response.text())
    return { 'the new file': text.endsWith('// updated') }
  }
})

tests.push({
  name: 'a linked game is only downloaded once',
  async run () {
    await ready()
    await navigator.serviceWorker.ready
    for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await sleep(100)
    const cache = await caches.open('gametime-player')
    const url = `http://localhost:${location.port}/fixtures/test.gb`
    const size = async () => (await (await fetch(url, { cache: 'no-store' })).arrayBuffer()).byteLength
    await cache.put(url, new Response('<html>', { headers: { 'content-type': 'text/html' } }))
    const real = (await fixture('test.gb')).length
    const log = { 'a saved web page is not taken for the game': await size() === real }
    for (let i = 0; i < 50 && /html/.test((await cache.match(url)).headers.get('content-type')); i++) await sleep(100)
    await fetch('/network/silent', { method: 'POST' })
    const start = performance.now()
    log['the saved game is used'] = await size() === real
    log['without asking the network'] = performance.now() - start < 1000
    await fetch('/network/fine', { method: 'POST' })
    return log
  }
})

tests.push({
  name: 'a link that downloads its game every time (gambatte)',
  hash: (origin) => `#${origin.replace('127.0.0.1', 'localhost')}/fixtures/test.gb##back,refresh`,
  async run () {
    const url = location.hash.slice(1).split('#')[0]
    const log = { 'plays': await started() }
    const cache = await caches.open('gametime-player')
    for (let i = 0; i < 50 && !await cache.match('vendor/cores/gambatte.wasm'); i++) await sleep(100)
    log['the game is not kept'] = Boolean(await cache.match('vendor/cores/gambatte.wasm')) && !await cache.match(url)
    history.go = () => {}
    key('keydown', 'Escape', 27); await sleep(300)
    log['and it goes back too'] = $('eject').textContent === 'go back'
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    await ready()

    // One kept from a link without it, which isn't even a game.
    for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await sleep(100)
    await cache.put(url, new Response('<html>', { headers: { 'content-type': 'application/octet-stream' } }))
    location.hash = `#${url}`; await sleep(700)
    log['a plain link gets the one that was kept'] = /a web page/.test($('error-message').textContent)
    $('try-another').click(); await sleep(100)
    location.hash = `#${url}##refresh`; await sleep(100)
    log['this one gets a new one'] = await started()
    return log
  }
})

tests.push({
  name: 'a slow network still brings updates',
  async run () {
    await ready()
    const cache = await caches.open('gametime-player')
    for (let i = 0; i < 50 && !await cache.match('utils.js'); i++) await sleep(100)
    await sleep(500)
    await cache.put('utils.js', new Response('old'))
    await fetch('/network/trickles', { method: 'POST' })
    const start = performance.now()
    const text = await fetch('utils.js').then((response) => response.text())
    const took = performance.now() - start
    await fetch('/network/fine', { method: 'POST' })
    await sleep(300)
    const saved = await cache.match('utils.js').then((response) => response.text())
    return { 'waits while it keeps coming': text.includes('export') && took > 2000, 'and saves it': saved === text }
  }
})

tests.push({
  name: 'a core that fails to download',
  async run () {
    await ready()
    drop(new Uint8Array([9]), 'g.gone'); await sleep(1500)
    return { 'Enter would try again': document.activeElement === $('retry'), 'download error with try again': /Couldn't download the emulator/.test($('error-message').textContent) && vis('retry') && !vis('clear-save') }
  }
})

tests.push({
  name: 'the error screen with a gamepad',
  async run () {
    await ready()
    const { press, tap } = gamepad()
    const log = {}
    press(0, true)
    drop(new Uint8Array([9]), 'g.gone'); await sleep(1500)
    log['a button still held from before does nothing'] = vis('error') && document.activeElement === $('retry')
    press(0, false); await frames()
    await tap(13)
    log['down moves to the next button'] = document.activeElement === $('try-another') && $('try-another').matches(':focus-visible')
    await tap(12)
    log['up moves back'] = document.activeElement === $('retry')
    let retried = false
    $('retry').addEventListener('click', () => { retried = true })
    await tap(0); await sleep(1500)
    log['A presses it'] = retried && vis('error')
    await tap(1)
    log['B goes to the start'] = vis('draghint') && !vis('error')
    return log
  }
})

// Every core, with its test program from tests/roms.mjs.
const coreFixtures = {
  'test.gb': 'gambatte',
  'test.gba': 'mgba',
  'test.nes': 'nestopia',
  'test.sfc': 'snes9x',
  'test.md': 'genesis_plus_gx',
  'test.pco': 'genesis_plus_gx',
  'test.32x': 'picodrive',
  'test.vec': 'vecx',
  'test.pce': 'beetle_pce_fast',
  'test.a26': 'stella2014',
  'test.a78': 'prosystem',
  'test.ngp': 'beetle_ngp',
  'test.ws': 'beetle_wswan',
  'test.vb': 'beetle_vb',
  'test.min': 'pokemini',
  'test.z80': 'fuse',
  'test.prg': 'vice_x64',
  'test.xex': 'atari800',
  'test.tic': 'tic80',
  'test.mgw': 'gw',
  // Downloaded by flake.nix: krom's public-domain N64 demo, and Gridlee, which
  // its rights holder lets MAME's developers give away.
  'cube.z64': 'mupen64plus_next',
  'gridlee.zip': 'mame2003_plus'
}

// A colour in the picture, for the programs that draw one. The others leave the
// screen blank, so for those it's only that frames keep coming.
const colours = {
  'test.vec': [255, 255, 255],
  'test.z80': [197, 0, 0],
  'test.prg': [132, 69, 58],
  'test.xex': [90, 40, 0],
  'test.tic': [48, 52, 109],
  'test.mgw': [255, 0, 0],
  'cube.z64': [255, 230, 0],
  'gridlee.zip': [255, 85, 16]
}

for (const [file, core] of Object.entries(coreFixtures)) {
  tests.push({
    name: `${core} runs ${file}`,
    args: { file, core, colour: colours[file] },
    async run ({ file, core, colour }) {
      await ready()
      let drawn = 0
      const { drawArrays } = WebGL2RenderingContext.prototype
      WebGL2RenderingContext.prototype.drawArrays = function (...args) { drawn++; return drawArrays.apply(this, args) }
      const data = await fixture(file)
      drop(data, file)
      const ok = await started()
      let draws = false
      let snapshot = null
      if (ok) {
        const before = drawn
        await frames(10)
        draws = colour ? await shows(colour) : drawn > before
        $('menu-button').click(); await sleep(400)
        snapshot = await (await storage()).getItem(await md5Of(data.buffer))
      }
      return {
        'plays': ok || 'error: ' + $('error-message').textContent,
        [colour ? 'draws its picture' : 'draws frames']: draws,
        ...(core === 'gw' // which has no save states
          ? { 'no snapshot': snapshot === null }
          : { 'snapshot saved, tagged with the core': Boolean(snapshot && snapshot.core === core && (await snapshotState(snapshot)).length > 0) })
      }
    }
  })
}

tests.push({
  name: 'a game without save states (gw)',
  async run () {
    await ready()
    drop(await fixture('test.mgw'), 'test.mgw'); await started()
    key('keydown', 'Escape', 27); await sleep(300)
    const log = { 'nothing to download, but a save can be loaded': $('save').disabled && !$('load').disabled }
    key('keydown', 'ArrowLeft', 37)
    log['the keys skip that button'] = document.activeElement !== $('save')
    $('eject').click()
    log['says that the place is lost'] = /can't save your place/.test($('confirm-detail').textContent)
    $('confirm-yes').click(); await sleep(500)

    let blob
    URL.createObjectURL = (b) => { blob = b; return 'blob:x' }
    HTMLAnchorElement.prototype.click = () => {}
    const data = await fixture('counter.mgw')
    drop(data, 'counter.mgw'); await started()
    key('keydown', 'Escape', 27); await sleep(300)
    log['one that saves has something'] = !$('save').disabled
    $('save').click()
    const save = new Uint8Array(await blob.arrayBuffer())
    const at = 8 + 8 * 32 // the first value, as text
    log['its count of starts'] = save[at] === 49 || String.fromCharCode(...save.subarray(at, at + 8))
    save[at] = 53 // 5
    const files = new DataTransfer()
    files.items.add(new File([save], 'counter.srm'))
    $('savechooser').files = files.files
    $('savechooser').dispatchEvent(new Event('change')); await sleep(300)
    log['the game starts again'] = await started() && !menuOpen()
    const battery = await (await storage()).getItem(await md5Of(data.buffer) + '.battery')
    log['from the save that was loaded'] = battery.sram[at] === 54 || String.fromCharCode(...battery.sram.subarray(at, at + 8))
    return log
  }
})

tests.push({
  name: 'in-game saves survive (gambatte)',
  steps: [
    async function () {
      await ready()
      drop(await fixture('counter.gb'), 'counter.gb'); await sleep(2000)
      const md5 = await md5Of((await fixture('counter.gb')).buffer)
      const battery = await (await storage()).getItem(md5 + '.battery')
      // fresh cartridge RAM is 0xFF, plus one wraps to 0
      return { checks: { 'first boot writes the in-game save': battery && battery.core === 'gambatte' && battery.sram.length === 8192 && battery.sram[0] === 0 }, next: md5 }
    },
    async function (md5) {
      await ready()
      await (await storage()).removeItem(md5) // just the snapshot
      drop(await fixture('counter.gb'), 'counter.gb'); await sleep(2000)
      const battery = await (await storage()).getItem(md5 + '.battery')
      return { checks: { 'without a snapshot, the game boots from its in-game save': battery && battery.sram[0] === 1 }, next: md5 }
    },
    async function (md5) {
      await ready()
      const lf = await storage()
      await lf.setItem(md5, { core: 'mgba', coreVersion: 'x', saved: 1, state: new Uint8Array(10) })
      drop(await fixture('counter.gb'), 'counter.gb'); await sleep(1500)
      const offered = /can't be loaded/.test($('error-message').textContent) && vis('clear-save') && vis('download-snapshot')
      $('delete-and-retry').click(); await sleep(2000)
      const battery = await lf.getItem(md5 + '.battery')
      return {
        checks: {
          'a snapshot from another core is refused, with options': offered,
          'restart from in-game save boots from it': battery && battery.sram[0] === 2 && !vis('error'),
          'the refused snapshot is kept': (await lf.getItem(md5 + '.old')) !== null
        },
        next: md5
      }
    },
    async function (md5) {
      await ready()
      drop(await fixture('counter.gb'), 'counter.gb'); await sleep(2000)
      $('menu-button').click(); await sleep(400)
      $('delete-save').click(); $('confirm-yes').click(); await sleep(2500)
      const lf = await storage()
      const battery = await lf.getItem(md5 + '.battery')
      return { checks: { 'start over deletes everything and boots fresh': battery && battery.sram[0] === 0 && (await lf.getItem(md5 + '.old')) === null && document.querySelectorAll('canvas').length === 1 }, next: md5 }
    },
    async function (md5) {
      await ready()
      const downloads = []
      const { createObjectURL } = URL
      let blob
      URL.createObjectURL = (b) => { blob = b; return createObjectURL.call(URL, b) }
      HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, blob }) }
      let persisted = 0
      navigator.storage.persist = async () => { persisted++; return true }
      const choose = async (data, name) => {
        const files = new DataTransfer()
        files.items.add(new File([data], name))
        $('savechooser').files = files.files
        $('savechooser').dispatchEvent(new Event('change')); await sleep(300)
      }
      drop(await fixture('counter.gb'), 'My Game (USA).gb'); await sleep(2000)
      $('menu-button').click(); await sleep(400)
      const checks = { 'asks the browser to keep the saves': persisted === 1 }
      $('save').click()
      const saved = new Uint8Array(await downloads[0].blob.arrayBuffer())
      checks['download save gives the plain memory, named like the game'] = downloads.length === 1 && downloads[0].name === 'My Game (USA).sav' && saved.length === 8192
      checks['and says what it is, without asking'] = /in-game save/.test($('toast').textContent) && !asking() && !vis('confirm')
      const state = await snapshotState(await (await storage()).getItem(md5))

      await choose(new Uint8Array(100), 'junk.sav')
      checks['a file that is neither is refused'] = vis('menu') && !vis('confirm') && vis('toast')
      // From another emulator, with a clock on the end. The game adds one when it starts.
      const other = new Uint8Array(8192 + 48).fill(7)
      other[0] = 41
      await choose(other, 'other.sav')
      await sleep(2500)
      const lf = await storage()
      const battery = await lf.getItem(md5 + '.battery')
      checks['the game starts from a loaded save'] = battery.sram[0] === 42 && battery.sram[1] === 7 && battery.sram.length === 8192 && !vis('menu') && document.querySelectorAll('canvas').length === 1
      checks['keeping the old snapshot'] = (await lf.getItem(md5 + '.old')) !== null
      $('menu-button').click(); await sleep(400)
      await choose(state, 'old-style-name.sav'); await sleep(200)
      checks['a save state still loads, even called .sav'] = !vis('menu') || $('menu').classList.contains('closing')
      return { checks }
    }
  ]
})

// Archives made by flake.nix with nixpkgs' zip, 7zz, tar, gzip and xz.
const archives = {
  'game.zip': true,
  'game.7z': true,
  'solid.7z': true,
  'game.tar': true,
  'game.tar.gz': true,
  'game.tgz': true,
  'game.tar.xz': true,
  'game.txz': true,
  'game.gb.gz': true,
  'game.gb.xz': true,
  'longname-gnu.tar': true,
  'longname-posix.tar': true,
  'norom.tar': false,
  'readme.txt.gz': false,
  'junk.gz': false,
  'junk.xz': false,
  'junk.7z': false
}

for (const [file, plays] of Object.entries(archives)) {
  tests.push({
    name: `${file} ${plays ? 'plays' : 'is turned down'}`,
    args: { file, plays },
    async run ({ file, plays }) {
      await ready()
      drop(await fixture(file), file); await sleep(2000)
      const played = Boolean(document.querySelector('canvas')) && !vis('error')
      return plays
        ? { 'plays the game inside': played || 'error: ' + $('error-message').textContent }
        : { 'says it is not a game': !played && /no game is recognized|couldn't be opened|aren't recognized/i.test($('error-message').textContent) }
    }
  })
}

tests.push({
  name: 'touch overlay (gambatte, phone-sized touch screen)',
  touch: true,
  async run () {
    await ready()
    drop(await fixture('test.gb'), 'test.gb'); await sleep(2500)
    const images = [...document.querySelectorAll('#overlay img')]
    const buttons = [...document.querySelectorAll('#overlay .pad-button')].filter((el) => el.checkVisibility())
    const icon = images.find((img) => img.classList.contains('pad-menu') && img.checkVisibility())
    const log = {
      'overlay images load': images.length > 0 && images.every((img) => img.naturalWidth > 0),
      'every button presses where it is drawn': buttons.length > 0 && buttons.every(tap),
      'the overlay menu icon replaces the ... button': Boolean(icon) && getComputedStyle($('menu-button')).display === 'none'
    }
    log['no double-tap zoom'] = getComputedStyle(document.documentElement).touchAction === 'manipulation' && getComputedStyle(document.querySelector('canvas')).touchAction === 'none'
    icon.click(); await sleep(300)
    log['the overlay menu icon opens the menu'] = menuOpen()
    return log
  }
})

tests.push({
  name: 'N64 draws with WebGL and resumes from its snapshot (mupen64plus_next)',
  steps: [
    async function () {
      await ready()
      const data = await fixture('cube.z64')
      drop(data, 'cube.z64')
      const checks = {
        'plays': await started() || 'error: ' + $('error-message').textContent,
        'the picture is drawn': await drawsYellow()
      }
      $('menu-button').click(); await sleep(1000)
      checks['the snapshot is saved'] = Boolean(await (await storage()).getItem(await md5Of(data.buffer)))
      return { checks }
    },
    async function () {
      await ready()
      drop(await fixture('cube.z64'), 'cube.z64')
      return {
        checks: {
          // The core only takes a state once it has run a frame.
          'resumes from the snapshot': await started() || 'error: ' + $('error-message').textContent,
          'and draws': await drawsYellow()
        }
      }
    }
  ]
})

// Stores a snapshot in one of the formats it has had, drops the game, and
// checks the core got the state; then hands the next format to the next step
// (each step is a fresh page).
async function resumeFrom (format) {
  await ready()
  const state = new Uint8Array([1, 2, 3])
  const snapshot = {
    gzip: async () => ({
      core: 'fake',
      coreVersion: 'x',
      saved: 1,
      gzip: true,
      state: new Uint8Array(await new Response(new Blob([state]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
    }),
    uncompressed: async () => ({ core: 'fake', coreVersion: 'x', saved: 1, state }),
    bare: async () => state // the oldest: just the bytes
  }[format]
  const game = new Uint8Array([4, 5, 6])
  await (await storage()).setItem(await md5Of(game.buffer), await snapshot())
  const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
  drop(game, 'resume.fake'); await sleep(1000)
  const resumed = await running() && !vis('error') && (st.loadedState || []).join() === '1,2,3'
  return { checks: { [`a ${format} snapshot resumes`]: resumed }, next: { gzip: 'uncompressed', uncompressed: 'bare' }[format] }
}

tests.push({
  name: 'snapshots resume, compressed or from before compression (fake core)',
  args: 'gzip',
  steps: [resumeFrom, resumeFrom, resumeFrom]
})

tests.push({
  name: 'picture turned for an upright arcade screen (fake core)',
  async run () {
    await ready()
    // The fake picture is red on the left, green on the right.
    globalThis.__fake = { runs: 0, resets: 0, format: '8888', rotation: 1 }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    const clock = fakeFrames(); await clock.settle()
    clock.tick(1000 / 60)
    // Copy the canvas in the same task as the frame, before the browser clears it.
    const canvas = document.querySelector('canvas')
    const copy = document.createElement('canvas')
    copy.width = canvas.width
    copy.height = canvas.height
    const context = copy.getContext('2d')
    context.drawImage(canvas, 0, 0)
    clock.restore()
    const colour = (x, y) => {
      const [r, g] = context.getImageData(x, y, 1, 1).data
      return r > 200 && g < 50 ? 'red' : g > 200 && r < 50 ? 'green' : `${r},${g}`
    }
    return {
      'upright canvas': canvas.width === 144 && canvas.height === 160,
      'a quarter turn counter-clockwise puts the left side at the bottom':
        colour(72, 150) === 'red' && colour(72, 10) === 'green'
    }
  }
})

tests.push({
  name: 'mouse and pointer (fake core)',
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555', readsPointer: true }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    const clock = fakeFrames(); await clock.settle()
    const frame = () => { clock.tick(1000 / 60); return { pointer: st.pointer, mouse: st.mouse } }
    const near = (a, b) => Math.abs(a - b) < 400 // within about 1% of the range
    const pic = picture()
    const midX = (pic.left + pic.right) / 2
    const midY = (pic.top + pic.bottom) / 2
    const log = {}

    mouse('pointermove', midX, midY)
    let f = frame()
    log['the middle of the picture is 0, 0'] = near(f.pointer[0], 0) && near(f.pointer[1], 0) && f.pointer[2] === 0
    mouse('pointermove', pic.left + 1, pic.bottom - 1)
    f = frame()
    log['the bottom left corner is -0x7fff, 0x7fff'] = near(f.pointer[0], -0x7fff) && near(f.pointer[1], 0x7fff)

    mouse('pointerdown', midX, midY, 1)
    f = frame()
    log['a left click presses the pointer and the left button'] = f.pointer[2] === 1 && f.mouse[2] === 1 && f.mouse[3] === 0
    mouse('pointerup', midX, midY, 0)
    f = frame()
    log['and lets go'] = f.pointer[2] === 0 && f.mouse[2] === 0

    // The picture is scaled up, so 50 page pixels are fewer game pixels.
    const gamePixels = 50 * document.querySelector('canvas').width / (pic.right - pic.left)
    frame()
    mouse('pointermove', midX + 50, midY)
    let moved = 0
    for (let i = 0; i < 3; i++) moved += frame().mouse[0]
    log['mouse movement arrives in game pixels'] = Math.abs(moved - gamePixels) <= 1

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, cancelable: true }))
    const wheel = frame().mouse[5]
    log['the wheel turns once'] = wheel === 1 && frame().mouse[5] === 0

    mouse('pointerdown', midX, midY, 2)
    const menuEvent = new MouseEvent('contextmenu', { clientX: midX, clientY: midY, bubbles: true, cancelable: true })
    window.dispatchEvent(menuEvent)
    f = frame()
    log['a right click is the right button, not the menu'] = f.mouse[3] === 1 && menuEvent.defaultPrevented && !menuOpen()
    mouse('pointerup', midX, midY, 0)

    mouse('pointerdown', pic.left - 5, midY, 1)
    f = frame()
    log['a click beside the picture is not a press'] = f.pointer[2] === 0 && f.mouse[2] === 0
    mouse('pointerup', pic.left - 5, midY, 0)
    clock.restore()
    return log
  }
})

tests.push({
  name: 'Pico pen (genesis_plus_gx)',
  async run () {
    await ready()
    // What the core hears about where the pen is: 0x7fff is 251 steps down.
    const { Player } = await import('./player.js')
    const { pointerState } = Player.prototype
    const pen = {}
    Player.prototype.pointerState = function (device, index, id) {
      const value = pointerState.call(this, device, index, id)
      if (device === 6) pen[id] = (value + 0x7fff) / 0xfffe
      return value
    }
    drop(await fixture('segatoys.md'), 'game.md')
    const log = { 'the game starts': await started() }
    const pic = picture()
    for (const [x, y] of [[0.5, 0], [0.25, 0.5], [0.75, 0.98]]) {
      mouse('pointermove', pic.left + (pic.right - pic.left) * x, pic.top + (pic.bottom - pic.top) * y); await frames(6)
      log[`at ${x}, ${y} it is on the pixel pointed at`] = (Math.abs(pen[0] * 320 - x * 320) <= 1 && Math.abs(pen[1] * 251 - y * document.querySelector('canvas').height) <= 1) || JSON.stringify([pen[0] * 320, pen[1] * 251])
    }
    return log
  }
})

tests.push({
  name: 'light gun (fake core)',
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555', readsGun: true }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    const clock = fakeFrames(); await clock.settle()
    const gun = () => {
      clock.tick(1000 / 60)
      const [x, y, offscreen, trigger, reload, second, third, start] = st.gun
      return { x, y, offscreen, trigger, reload, buttons: [second, third, start].join('') }
    }
    const pic = picture()
    const midY = (pic.top + pic.bottom) / 2
    const quarter = pic.left + (pic.right - pic.left) / 4
    const near = (a, b) => Math.abs(a - b) < 400
    const log = {}

    mouse('pointerdown', quarter, midY, 1)
    let g = gun()
    log['a click shoots there'] = near(g.x, -0x4000) && near(g.y, 0) && g.trigger === 1 && !g.offscreen && !g.reload
    mouse('pointerup', quarter, midY, 0)
    log['and lets go'] = gun().trigger === 0
    touch('pointerdown', 7, quarter, midY)
    g = gun()
    log['so does a tap'] = near(g.x, -0x4000) && g.trigger === 1
    touch('pointerup', 7, quarter, midY)

    mouse('pointerdown', pic.left - 5, midY, 1)
    g = gun()
    log['a click beside the picture shoots off the screen'] = g.offscreen === 1 && g.trigger === 1 && g.reload === 1
    mouse('pointerup', pic.left - 5, midY, 0)

    mouse('pointerdown', quarter, midY, 2)
    const menuEvent = new MouseEvent('contextmenu', { clientX: quarter, clientY: midY, bubbles: true, cancelable: true })
    window.dispatchEvent(menuEvent)
    g = gun()
    log['a right click is the second button, not a shot or the menu'] = g.buttons === '100' && g.trigger === 0 && !menuOpen()
    mouse('pointerup', quarter, midY, 0)
    key('keydown', 'a', 65)
    const a = gun().buttons
    key('keyup', 'a', 65); key('keydown', 'b', 66)
    const b = gun().buttons
    key('keyup', 'b', 66); key('keydown', 'Enter', 13)
    log['A, B and Start are the other buttons'] = [a, b, gun().buttons].join(' ') === '100 010 001'
    key('keyup', 'Enter', 13)
    clock.restore()
    return log
  }
})

tests.push({
  name: 'Super Scope (snes9x)',
  async run () {
    await ready()
    drop(await fixture('scope.sfc'), 'game.sfc')
    const log = { 'the game starts': await started() }
    const clock = fakeFrames(); await clock.settle()
    const screen = () => {
      for (let i = 0; i < 6; i++) clock.tick(1000 / 60)
      const copy = document.createElement('canvas')
      copy.width = copy.height = 1
      const context = copy.getContext('2d')
      context.drawImage(document.querySelector('canvas'), 0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const pic = picture()
    const midY = (pic.top + pic.bottom) / 2
    // Shoots this far across and says where the game saw it, from 0 to 1.
    const shoot = (across) => {
      const x = pic.left + (pic.right - pic.left) * across
      mouse('pointerdown', x, midY, 1)
      screen()
      mouse('pointerup', x, midY, 0)
      const [, g, b] = screen()
      return g > 40 ? b / 255 : 'no shot'
    }
    mouse('pointermove', pic.left + 10, pic.top + 10) // Snes9x draws a crosshair; keep it off the middle
    log['no shot yet'] = screen().every((v) => v === 0) || String(screen())
    for (const across of [0.25, 0.75]) {
      const seen = shoot(across)
      // The gun reads a little to the right, which games calibrate away.
      log[`a shot ${across} of the way across lands there`] = Math.abs(seen - across) < 0.2 || String(seen)
    }
    clock.restore()
    return log
  }
})

tests.push({
  name: 'Justifier (snes9x)',
  async run () {
    await ready()
    // What the core last heard about each of the gun's inputs.
    const { Player } = await import('./player.js')
    const { gunState } = Player.prototype
    const gun = {}
    Player.prototype.gunState = function (id) { return (gun[id] = gunState.call(this, id)) }
    drop(await fixture('justifier.sfc'), 'game.sfc')
    const log = { 'the game starts': await started() }
    const pic = picture()
    const y = (pic.top + pic.bottom) / 2
    mouse('pointerdown', pic.left + 10, y, 1); await frames(6)
    log['a click shoots'] = gun[2] === 1 && gun[15] === 0
    mouse('pointerup', pic.left + 10, y, 0)
    mouse('pointerdown', pic.left - 5, y, 1); await frames(6)
    log['a click beside the picture reloads'] = gun[16] === 1 && gun[15] === 1
    mouse('pointerup', pic.left - 5, y, 0)
    key('keydown', 'Enter', 13); await frames(6)
    log['Start is on the gun'] = gun[6] === 1
    key('keyup', 'Enter', 13)
    return log
  }
})

// These cores plug the gun in by themselves. Nestopia asks about it in every
// game, but that doesn't cost NES games the right-click menu.
for (const [file, usesPointer, system] of [['menacer.md', true, 'Genesis'], ['segatoys.md', true, 'Pico'], ['test.nes', false, 'NES'], ['test.md', false, 'Genesis'], ['test.pco', true, 'Pico']]) {
  tests.push({
    name: `right click in ${file}`,
    args: { file, usesPointer, system },
    async run ({ file, usesPointer, system }) {
      await ready()
      drop(await fixture(file), file)
      const log = { 'the game starts': await started() }
      const pic = picture()
      window.dispatchEvent(new MouseEvent('contextmenu', { clientX: (pic.left + pic.right) / 2, clientY: (pic.top + pic.bottom) / 2, bubbles: true, cancelable: true }))
      log[usesPointer ? 'goes to the game' : 'opens the menu'] = menuOpen() === !usesPointer
      const gun = file === 'menacer.md'
      if (!menuOpen()) key('keydown', 'Escape', 27)
      log['the controls start with the system'] = $('controls').firstElementChild.textContent === system
      log['the controls mention a gun if there is one'] = ($('controls').rows[0].cells[0].textContent === 'Gun') === gun
      $('resume').click(); await sleep(300)
      mouse('pointermove', (pic.left + pic.right) / 2, (pic.top + pic.bottom) / 2)
      log['whose crosshair replaces the pointer'] = (getComputedStyle($('overlay')).cursor === 'none') === gun
      return log
    }
  })
}

tests.push({
  name: 'SNES mouse (snes9x)',
  async run () {
    await ready()
    // Synthetic clicks can't really capture the mouse, so pretend.
    let captured = null
    let refuse = true
    let requests = 0
    Object.defineProperty(document, 'pointerLockElement', { get: () => captured })
    document.hasFocus = () => true
    const setCaptured = (el) => { captured = el; document.dispatchEvent(new Event('pointerlockchange')) }
    Element.prototype.requestPointerLock = function () {
      requests++
      if (refuse) document.dispatchEvent(new Event('pointerlockerror'))
      else setCaptured(this)
    }
    document.exitPointerLock = () => setCaptured(null)

    drop(await fixture('mouse.sfc'), 'some file.sfc')
    const log = { 'the game starts': await started() }
    const clock = fakeFrames(); await clock.settle()
    // The screen's colour as [r, g, b], a few frames from now.
    const screen = () => {
      for (let i = 0; i < 4; i++) clock.tick(1000 / 60)
      const copy = document.createElement('canvas')
      copy.width = copy.height = 1
      const context = copy.getContext('2d')
      context.drawImage(document.querySelector('canvas'), 0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    // Of 31, 0x0101 is red 1, green 8, blue 0; the left button adds green 2, blue 16.
    const is = ([r, g, b], blue) => r > 0 && g > 40 && (blue ? b > 100 : b < 20)
    const pic = picture()
    const at = [(pic.left + pic.right) / 2, (pic.top + pic.bottom) / 2]
    log['port 1 has a mouse'] = is(screen(), false) || String(screen())

    mouse('pointerdown', ...at, 1)
    log['if capturing is refused the click still counts'] = requests === 1 && is(screen(), true)
    mouse('pointerup', ...at, 0)
    refuse = false
    mouse('pointerdown', ...at, 1); mouse('pointerup', ...at, 0)
    log['the next click captures the mouse'] = requests === 2 && captured === document.querySelector('canvas')
    mouse('pointerdown', ...at, 1)
    log['clicks reach the game while captured'] = requests === 2 && is(screen(), true)
    mouse('pointerup', ...at, 0)
    log['and let go'] = is(screen(), false)

    // While captured the position stays put and only movementX and Y change.
    const { Player } = await import('./player.js')
    const { pointerState } = Player.prototype
    const moved = [0, 0]
    Player.prototype.pointerState = function (device, index, id) {
      const value = pointerState.call(this, device, index, id)
      if (device === 2 && id < 2) moved[id] += value
      return value
    }
    captured.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: at[0], clientY: at[1], movementX: 100, movementY: -50, bubbles: true }))
    screen()
    Player.prototype.pointerState = pointerState
    const [perX, perY] = [256 / (pic.right - pic.left), document.querySelector('canvas').height / (pic.bottom - pic.top)]
    log['captured movement reaches the game'] = (Math.abs(moved[0] - 100 * perX) <= 1 && Math.abs(moved[1] + 50 * perY) <= 1) || String(moved)

    setCaptured(null) // what the browser does on Esc
    key('keydown', 'Escape', 27) // some browsers send this as well
    log['Esc opens the menu, once'] = menuOpen()
    log['the menu has a nicer title than the header'] = $('game-title').textContent === 'Mario Paint'
    $('resume').click()
    mouse('pointerdown', ...at, 1)
    log['the click that captures the mouse stays out of the game'] = captured !== null && is(screen(), false)
    mouse('pointerup', ...at, 0)

    touch('pointerdown', 5, ...at)
    log['a finger moves the mouse without pressing'] = is(screen(), false)
    touch('pointerup', 5, ...at)
    key('keydown', 'a', 65)
    log['A is the left button'] = is(screen(), true)
    key('keyup', 'a', 65)
    clock.restore()
    return log
  }
})

tests.push({
  name: 'touch controls (fake core, SNES overlay)',
  touch: true,
  async run () {
    await ready()
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    drop(new Uint8Array([1, 2, 3]), 'game.fakesnes'); await sleep(1500)
    const button = (ids) => [...document.querySelectorAll(`#overlay [data-ids="${ids}"]`)].find((el) => el.checkVisibility())
    // libretro ids: B 0, Y 1, Select 2, Start 3, up 4, down 5, left 6, right 7, A 8, X 9
    // The game reads input once a frame; run two to be sure it has.
    const clock = fakeFrames(); await clock.settle()
    const held = () => {
      clock.tick(1000 / 60); clock.tick(1000 / 60)
      return st.input.flatMap((v, id) => v ? [id] : []).join(' ')
    }
    const log = {}
    const [ax, ay] = centre(button('1'))
    touch('pointerdown', 1, ax, ay)
    log['A presses libretro A'] = held() === '8'
    touch('pointerup', 1, ax, ay)
    log['and lets go'] = held() === ''

    touch('pointerdown', 1, ...centre(button('14')))
    const left = held()
    touch('pointermove', 1, ...centre(button('12')))
    log['sliding along the D-pad changes direction'] = left === '6' && held() === '4'
    touch('pointermove', 1, ...centre(button('12 14')))
    log['the corner presses both directions'] = held() === '4 6'
    touch('pointerup', 1, 0, 0)

    // range_mod is 1.5: a held button reaches 1.25 times its size, a new touch doesn't.
    const radius = button('1').getBoundingClientRect().height / 2
    touch('pointerdown', 1, ax, ay)
    touch('pointermove', 1, ax, ay - 1.25 * radius)
    log['a held button stays down when the finger drifts'] = held() === '8'
    touch('pointerup', 1, ax, ay - 1.25 * radius)
    touch('pointerdown', 1, ax, ay - 1.25 * radius)
    log['but a new touch there misses'] = held() === ''
    touch('pointerup', 1, ax, ay - 1.25 * radius)

    touch('pointerdown', 1, ax, ay)
    touch('pointerdown', 2, ...centre(button('0')))
    log['two fingers press two buttons'] = held() === '0 8'
    touch('pointerup', 1, ax, ay)
    log['lifting one keeps the other'] = held() === '0'
    const menuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    window.dispatchEvent(menuEvent)
    log['a long press on a button does not open the menu'] = menuEvent.defaultPrevented && !menuOpen()
    touch('pointercancel', 2, 0, 0)
    log['a cancelled touch lets go'] = held() === ''

    // Browsers sometimes never say that a finger was lifted.
    const touchEvent = (type, points, target = $('overlay')) => {
      const touches = points.map(([clientX, clientY], identifier) => new Touch({ identifier, target, clientX, clientY }))
      const event = new TouchEvent(type, { touches, bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      return event
    }
    const b = centre(button('0'))
    touch('pointerdown', 3, ax, ay); touchEvent('touchstart', [[ax, ay]])
    touch('pointerdown', 4, ...b)
    const gestures = touchEvent('touchstart', [[ax, ay], b])
    log['two real fingers both count'] = held() === '0 8'
    log['no system gestures on the buttons'] = gestures.defaultPrevented
    touchEvent('touchend', [b])
    log['a finger that went missing lets go, the other stays'] = held() === '0' && !button('1').classList.contains('pressed')
    touchEvent('touchend', [])
    log['and so does the last one'] = held() === ''
    touch('pointerdown', 5, ax, ay); touchEvent('touchstart', [[ax, ay]])
    touch('pointerdown', 6, ...b); touchEvent('touchstart', [b])
    log['the next touch frees a stuck button'] = held() === '0'
    touch('pointerup', 6, ...b); touchEvent('touchend', [])
    log['and the button works again'] = tap(button('1')) && held() === ''
    clock.restore()
    return log
  }
})

tests.push({
  name: 'touch stick and C buttons (fake core, N64 overlay)',
  touch: { width: 390, height: 664 },
  async run () {
    await ready()
    const { Player } = await import('./player.js')
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    let player
    const { start } = Player.prototype
    Player.prototype.start = function () { player = this; start.call(this) }
    drop(new Uint8Array([6, 4]), 'g.fake64'); await sleep(1500)
    const stick = [...document.querySelectorAll('#overlay > img')].find((el) => /thumbstick-pad/.test(el.src) && el.checkVisibility())
    const [x, y] = centre(stick)
    const where = () => [0, 1].map((axis) => Math.round(player.stickState(0, 0, axis) / 0x7fff * 10) / 10).join()
    const log = {}
    touch('pointerdown', 1, x, y)
    log['a finger in the middle does nothing'] = where() === '0,0'
    touch('pointermove', 1, x + stick.offsetWidth / 4, y)
    log['half way right'] = where() === '0.5,0'
    touch('pointermove', 1, x, y - 300)
    log['far up is all the way up, wherever the finger is'] = where() === '0,-1' || where()
    touch('pointerup', 1, x, y - 300)
    log['letting go centres it'] = where() === '0,0' && !stick.style.translate
    const button = (ids) => [...document.querySelectorAll(`#overlay [data-ids="${ids}"]`)].find((el) => el.checkVisibility())
    touch('pointerdown', 1, ...centre(button('right-stick-up')))
    log['C up is the right stick'] = player.stickState(0, 1, 1) === -0x7fff
    touch('pointerup', 1, ...centre(button('right-stick-up')))
    touch('pointerdown', 1, ...centre(button('0')))
    log['A is the N64 A (libretro B)'] = player.inputState(0, 1, 0, 0) === true
    touch('pointerup', 1, 0, 0)
    return log
  }
})

tests.push({
  name: 'Pico buttons for touch (genesis_plus_gx)',
  touch: { width: 390, height: 664 },
  async run () {
    await ready()
    const { Player } = await import('./player.js')
    const { pointerState } = Player.prototype
    let turned = 0
    const last = {}
    Player.prototype.pointerState = function (device, index, id) {
      const value = pointerState.call(this, device, index, id)
      if (device === 2) { last[id] = value; if (id === 4) turned -= value; if (id === 5) turned += value }
      return value
    }
    drop(await fixture('segatoys.md'), 'game.md')
    const log = { 'the game starts': await started() }
    const [back, next, red] = [...document.querySelectorAll('.mouse-button')].filter((el) => el.checkVisibility())
    const hold = async (el) => { touch('pointerdown', 1, ...centre(el)); await frames(20); const red = last[3]; touch('pointerup', 1, ...centre(el)); await frames(4); return red }
    await hold(next); await hold(next)
    log['each press turns one page'] = turned === 2 || turned
    await hold(back)
    log['and back'] = turned === 1
    log['the red button is the red button'] = await hold(red) === 1 && last[3] === 0
    const shown = [...$('overlay').children].filter((el) => el.checkVisibility())
    log['clear of the picture and the menu icon'] = shown.every((el) => !overlaps(el.getBoundingClientRect(), picture())) &&
      [back, next, red].every((el) => !overlaps(el.getBoundingClientRect(), document.querySelector('.pad-menu').getBoundingClientRect()))
    return log
  }
})

for (const [device, touch] of [['landscape phone', true], ['portrait phone', { width: 390, height: 844 }], ['landscape tablet', { width: 1180, height: 820 }]]) {
  tests.push({
    name: `mouse buttons for touch (snes9x, ${device})`,
    touch,
    args: { device },
    async run ({ device }) {
      await ready()
      const { Player } = await import('./player.js')
      const { pointerState, placeCursor } = Player.prototype
      let player
      Player.prototype.placeCursor = function () { player = this; placeCursor.call(this) }
      const mouseButtons = {}
      Player.prototype.pointerState = function (device, index, id) { return (mouseButtons[id] = pointerState.call(this, device, index, id)) }
      drop(await fixture('mouse.sfc'), 'game.sfc')
      const log = { 'the game starts': await started() }
      const shown = [...$('overlay').children].filter((el) => el.checkVisibility())
      const buttons = shown.filter((el) => el.classList.contains('mouse-button'))
      const [left, right] = buttons
      const pic = picture()
      const bodies = shown.filter((el) => el.classList.contains('mouse-body'))
      log['two mouse buttons on the mouse and the menu icon, nothing else'] = buttons.length === 2 && shown.length === 3 + bodies.length && left.textContent === 'L' &&
        buttons.every((el) => bodies.some((body) => { const a = el.getBoundingClientRect(); const b = body.getBoundingClientRect(); return a.left > b.left && a.right < b.right && a.top > b.top && a.bottom < b.bottom }))
      log['the buttons are the same size'] = Math.abs(left.offsetWidth - right.offsetWidth) <= 1 && left.offsetHeight === right.offsetHeight
      log['clear of the picture, the icon and each other'] = !overlaps(left.getBoundingClientRect(), right.getBoundingClientRect()) &&
        shown.every((el) => !overlaps(el.getBoundingClientRect(), pic)) &&
        bodies.every((el) => !overlaps(el.getBoundingClientRect(), shown.find((other) => other.classList.contains('pad-menu')).getBoundingClientRect()))
      log['on the screen'] = shown.every((el) => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight })

      touch('pointerdown', 1, ...centre(left)); await frames(6)
      const leftHeld = mouseButtons[2] === 1 && mouseButtons[3] === 0
      await sleep(100)
      log['a held button sinks'] = left.getBoundingClientRect().top - right.getBoundingClientRect().top === 7
      touch('pointerup', 1, ...centre(left))
      touch('pointerdown', 1, ...centre(right)); await frames(6)
      log['the right button is the right button'] = mouseButtons[2] === 0 && mouseButtons[3] === 1
      touch('pointerup', 1, ...centre(right))
      log['the left button is the left button'] = leftHeld
      if (device !== 'landscape phone') return log // the rest is the same on all of them

      // The other hand drags on the picture while one holds the button.
      touch('pointerdown', 1, ...centre(left)); await frames(6)
      const cursor = () => { const view = new DataView(player.core.memory(2).slice().buffer); return [view.getInt16(0x04DC, true), view.getInt16(0x04DE, true)] }
      const at = (x, y) => [pic.left + (pic.right - pic.left) * x, pic.top + (pic.bottom - pic.top) * y]
      const near = ([x, y], wantX, wantY) => (Math.abs(x - wantX) <= 1 && Math.abs(y - wantY) <= 1) || `${x}, ${y}`
      touch('pointerdown', 2, ...at(0.25, 0.75)); await frames(6)
      log['the cursor goes to the finger'] = near(cursor(), 64, 167)
      log['with the button still held'] = mouseButtons[2] === 1
      const went = [0, 0]
      Player.prototype.pointerState = function (device, index, id) {
        const value = pointerState.call(this, device, index, id)
        if (device === 2 && id < 2) went[id] += value
        return (mouseButtons[id] = value)
      }
      touch('pointermove', 2, ...at(0.75, 0.25)); await frames(6)
      log['dragging moves it as far as the finger'] = near(went, 128, -112)
      touch('pointerup', 2, ...at(0.75, 0.25))
      touch('pointerdown', 2, ...at(0.999, 0.001))
      log["but not past the game's limits"] = near(cursor(), 255, 9)
      touch('pointerup', 2, ...at(0.999, 0.001))
      player.core.memory(2).fill(0, 0x04D4, 0x04DC)
      touch('pointerdown', 2, ...at(0.5, 0.25))
      log['and anywhere if it has none, as on the title screen'] = near(cursor(), 128, 56)
      touch('pointerup', 2, ...at(0.5, 0.25))
      touch('pointerup', 1, ...centre(left))
      return log
    }
  })
}

tests.push({
  name: 'the screen stays on, and the page black, while playing (fake core)',
  async run () {
    await ready()
    const locks = []
    let refuse = false
    const request = async () => {
      await sleep(20)
      if (refuse) throw new DOMException('no', 'NotAllowedError')
      const lock = { released: false, release: async () => { lock.released = true } }
      locks.push(lock)
      return lock
    }
    Object.defineProperty(navigator, 'wakeLock', { value: { request } })
    const held = () => locks.filter((lock) => !lock.released).length
    const black = () => [document.documentElement, document.body].every((el) => getComputedStyle(el).backgroundColor === 'rgb(0, 0, 0)')
    const st = globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const log = { 'not on the start screen': !black() && locks.length === 0 }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    log['while playing'] = held() === 1 && black()
    key('keydown', 'a', 65); key('keyup', 'a', 65); await sleep(50)
    log['asking once is enough'] = locks.length === 1
    locks[0].released = true // what browsers do when the page is hidden
    document.dispatchEvent(new Event('visibilitychange')); await sleep(50)
    log['again when the page is back'] = held() === 1
    key('keydown', 'Escape', 27); await sleep(50)
    log['not in the menu'] = held() === 0
    $('resume').click(); key('keydown', 'Escape', 27); await sleep(100)
    log['nor if the menu opens before the answer'] = held() === 0 && menuOpen()
    refuse = true
    $('resume').click(); await sleep(100)
    log['a no does not stop the game'] = held() === 0 && await running()
    refuse = false
    key('keydown', 'a', 65); key('keyup', 'a', 65); await sleep(50)
    log['and the next key asks again'] = held() === 1
    st.crash = true; await sleep(300)
    log['not after a crash'] = held() === 0 && !black()
    return log
  }
})

tests.push({
  name: 'the same game in two tabs (fake core)',
  async run () {
    await ready()
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    const rom = new Uint8Array([1, 2, 3])
    const other = document.createElement('iframe') // the other tab
    other.src = location.pathname
    drop(rom, 'game.fake'); await sleep(1000)
    const log = { 'plays': await running() }
    document.body.append(other)
    const theirs = (id) => other.contentDocument?.getElementById(id)
    for (let i = 0; i < 100 && theirs('draghint')?.classList.contains('hidden') !== false; i++) await sleep(100)
    const files = new other.contentWindow.DataTransfer()
    files.items.add(new other.contentWindow.File([rom], 'game.fake'))
    other.contentWindow.dispatchEvent(new other.contentWindow.DragEvent('drop', { dataTransfer: files, cancelable: true }))
    await sleep(1500)
    log['the new one plays'] = Boolean(other.contentDocument.querySelector('canvas')) && theirs('error').classList.contains('hidden')
    log['the old one stops, and says why'] = !document.querySelector('canvas') && vis('error') && /another tab/.test($('error-message').textContent) && !(await running())
    const lf = await storage()
    const md5 = await md5Of(rom.buffer)
    await lf.setItem(md5, { core: 'fake', saved: 1, state: new Uint8Array([7, 7, 7]) })
    $('retry').click(); await sleep(1000)
    log['and can take it back, from the latest save'] = await running() && !vis('error') && globalThis.__fake.loadedState.join() === '7,7,7'
    log['which stops the other'] = !other.contentDocument.querySelector('canvas') && !theirs('error').classList.contains('hidden')
    key('keydown', 'Escape', 27); await sleep(300)
    $('delete-save').click(); $('confirm-yes').click(); await sleep(1000)
    log['starting over is not another tab'] = await running() && !vis('error')
    $('menu-button').click(); await sleep(300)
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    log['leaving lets go'] = (await navigator.locks.query()).held.length === 0 && vis('draghint')
    return log
  }
})

tests.push({
  name: 'a file shared to the app (gambatte)',
  async run () {
    await ready()
    await navigator.serviceWorker.ready
    for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await sleep(100)
    const { share_target: target } = await fetch('manifest.webmanifest').then((response) => response.json())
    const form = new FormData()
    form.append(target.params.files[0].name, new File([await fixture('test.gb')], 'Ünusual #1.gb'))
    const response = await fetch(target.action, { method: target.method, body: form })
    const log = { 'goes to the page': response.ok && new URL(response.url).pathname === location.pathname }
    location.hash = '#shared'; await sleep(100)
    log['plays'] = await started()
    key('keydown', 'Escape', 27); await sleep(300)
    log['under its own name'] = $('game-title').textContent === 'Ünusual #1'
    log['and is not left behind'] = location.hash === '' && !await (await caches.open('shared')).match('shared')
    $('eject').click(); $('confirm-yes').click(); await sleep(500)
    location.hash = '#shared'; await sleep(500)
    log['with nothing shared, the start screen'] = vis('draghint') && !vis('error') && !vis('loading')
    return log
  }
})

tests.push({
  name: 'sound starts again (fake core)',
  async run () {
    await ready()
    // An audio context like iOS's, which a call or a locked phone interrupts.
    let state = 'suspended'
    let resumed = 0
    let context
    const { resume } = AudioContext.prototype
    Object.defineProperty(AudioContext.prototype, 'state', { get: () => state })
    AudioContext.prototype.resume = function () { context = this; resumed++; return resume.call(this) }
    globalThis.__fake = { runs: 0, resets: 0, format: '1555' }
    drop(new Uint8Array([1, 2, 3]), 'game.fake'); await sleep(1000)
    const log = { 'tries when the game starts': resumed === 1 && Boolean(context) }
    const wakes = (act) => { const before = resumed; act(); return resumed > before }
    for (const paused of ['suspended', 'interrupted']) {
      state = paused
      log[`${paused}: at the end of a touch`] = wakes(() => window.dispatchEvent(new TouchEvent('touchend')))
      log[`${paused}: when the page is back`] = wakes(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    state = 'running'
    log['not when it is already playing'] = !wakes(() => window.dispatchEvent(new TouchEvent('touchend')))
    state = 'interrupted'
    key('keydown', 'Escape', 27); await sleep(100)
    log['nor while paused'] = !wakes(() => window.dispatchEvent(new TouchEvent('touchend')))
    log['resume starts it'] = wakes(() => $('resume').click())
    return log
  }
})

for (const [orientation, touch] of [['landscape', true], ['portrait', { width: 390, height: 844 }]]) {
  tests.push({
    name: `touch overlay layout (snes9x, ${orientation} phone)`,
    touch,
    args: { orientation },
    async run ({ orientation }) {
      await ready()
      drop(await fixture('test.sfc'), 'test.sfc'); await sleep(2500)
      const shown = [...$('overlay').children].filter((el) => el.checkVisibility())
      const icons = shown.filter((el) => el.classList.contains('pad-menu'))
      const icon = icons[0] && icons[0].getBoundingClientRect()
      const game = picture()
      const log = {
        [`only the ${orientation} layout shows`]: shown.length > 0 && shown.every((el) => el.classList.contains(orientation)),
        'one round menu icon': icons.length === 1 && icon.width === icon.height,
        'the menu icon is off the picture': icons.length === 1 && !overlaps(icon, game),
        'the menu icon is clear of the buttons': icons.length === 1 && shown.every((el) => el === icons[0] || !overlaps(icon, el.getBoundingClientRect())),
        'no RetroArch page switches': shown.every((el) => !/(rotate|next)\.png$/.test(el.getAttribute('src') || ''))
      }
      if (orientation === 'portrait') {
        log['the picture sits above the buttons'] = shown.filter((el) => el.classList.contains('pad-button')).every((el) => el.getBoundingClientRect().top >= game.bottom)
      }
      return log
    }
  })
}
