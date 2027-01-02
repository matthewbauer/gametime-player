import SparkMD5 from './vendor/spark-md5.js'
import JSZip from './vendor/jszip.js'
import localForage from './vendor/localforage.js'
import { Core } from './retro.js'
import { Player, GameRejected } from './player.js'
import { batteryFile, batteryFromFile, forGenesisPlus, getExtension, hasBattery, isPico, n64Crc, nesCrc, parseOverlay, romTitle, tidyTitle } from './utils.js'

const settings = await fetch('settings.json').then((response) => response.json())

const $ = (id) => document.getElementById(id)
const draghint = $('draghint')
const loading = $('loading')
const errorScreen = $('error')
const overlay = $('overlay')
const menu = $('menu')
const menuButton = $('menu-button')
const chooser = $('chooser')
const savechooser = $('savechooser')

// The game that's loaded: { player, canvas, md5, name }
let game = null
let autosaver = 0
let lastGame = null
let toastTimer = 0

function show (el) { el.classList.remove('hidden') }
function hide (el) { el.classList.add('hidden') }
function hidden (el) { return el.classList.contains('hidden') }

function toast (message) {
  const el = $('toast')
  el.textContent = message
  show(el)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => hide(el), 4000)
}

const playing = () => game && hidden(errorScreen)

const ARCHIVES = ['zip', '7z', 'tar', 'gz', 'tgz', 'xz', 'txz']

const FORMATS = Object.keys(settings.extensions).concat(ARCHIVES).map((ext) => '.' + ext).join(' ')

// Cores can have their own key map, list of controls and button colours
// (settings.controls). Genesis Plus GX, for one, reads Genesis A, B and C from
// the libretro Y, B and A buttons, so its A key has to press libretro Y.
const keysFor = (core) => ({ ...settings.keys, ...settings.controls[core]?.keys })

function showControls () {
  const controls = settings.controls[game.name] || {}
  const labels = controls.labels || settings.controls.default.labels
  let list = labels[game.extension] || labels.default
  if (game.player.hasMouse) list = [['Left button', 'click'], ['Right button', 'right-click']]
  else if (gunInUse()) list = [['Gun', 'click'], ...list]
  const table = $('controls')
  table.textContent = ''
  if (game.system) table.createCaption().textContent = game.system
  for (const [button, key] of list) {
    const row = table.insertRow()
    drawButtons(row.insertCell(), button, controls.colors)
    drawKeys(row.insertCell(), key)
  }
}

// Puts each word in `cell` as a small picture of a button or key.
function draw (cell, words, className) {
  words.forEach(function (word, i) {
    if (i > 0) cell.append(' ')
    const el = document.createElement('span')
    el.className = className
    el.textContent = word
    cell.append(el)
  })
}

const isLetters = (words) => words.every((word) => word.length === 1)

// "A B" are two round buttons; anything we have no picture for stays as text.
function drawButtons (cell, label, colors = {}) {
  const words = label.split(' ')
  if (label === 'L R') draw(cell, words, 'pad-key shoulder')
  else if (isLetters(words)) draw(cell, words, 'pad-key')
  else if (['Start', 'Select', 'Pause', 'Mode'].includes(label)) draw(cell, words, 'pad-key pill')
  else if (label === 'D-pad') draw(cell, [label], 'pad-key cross')
  else if (label === 'Control stick') draw(cell, [label], 'pad-key stick')
  else if (label === 'C buttons') draw(cell, ['\u2191', '\u2190', '\u2193', '\u2192'], 'pad-key c-button') // in the order of their keys, I J K L
  else cell.textContent = label
  for (const el of cell.children) if (colors[el.textContent]) el.style.background = colors[el.textContent]
}

function drawKeys (cell, label) {
  const words = label.replace(/ keys?$/, '').split(' ')
  if (label === 'arrow keys') draw(cell, ['\u2190', '\u2191', '\u2193', '\u2192'], 'key')
  else if (isLetters(words) || ['Enter', 'Shift'].includes(label)) draw(cell, words, 'key')
  else cell.textContent = label
}

// Game loading

class CoreDownloadFailed extends Error {}

// Something wrong that we can explain: the message is for the player.
class Problem extends Error {}

// Another tab took this game over (see claim).
class OpenedElsewhere extends Error {}

// The saved snapshot can't be loaded: it's from another emulator, or the
// core rejected it.
class SnapshotUnusable extends Error {}

// Focuses a button and shows it, so it's clear what Enter does. Browsers wouldn't
// after a click. Phones have no Enter, unless there's a keyboard.
function select (button) {
  const phone = matchMedia('(hover: none) and (pointer: coarse)').matches && !document.body.classList.contains('has-keys')
  button.focus({ preventScroll: true, focusVisible: !phone })
}

function showError (message, { restart = false, retry = false } = {}) {
  hide(loading)
  hide(draghint)
  hide(menu)
  hide(overlay)
  hide(menuButton)
  document.documentElement.classList.remove('playing')
  $('error-message').textContent = message
  hide($('clear-save'))
  $('retry').classList.toggle('hidden', !retry)
  show(errorScreen)
  $('try-another').textContent = goesBack ? 'go back' : 'try another game'
  select($(retry ? 'retry' : 'try-another'))
  // Restarting from the in-game save means setting the snapshot aside, so only
  // offer it when there is one.
  if (restart && lastGame) {
    localForage.getItem(lastGame.md5).then(function (snapshot) {
      if (snapshot != null && !hidden(errorScreen)) show($('clear-save'))
    }, console.error)
  }
}

// What's playing goes in the tab's title. (The last character asks for the plain
// symbol, not an emoji.)
const pageTitle = document.title
function nameTab () {
  document.title = game ? `${game.player.running ? '\u25b6' : '\u23f8'}\ufe0e ${game.title} | gpemu` : pageTitle
}

function stopGame () {
  clearInterval(autosaver)
  document.documentElement.classList.remove('playing')
  if (game) {
    game.player.destroy()
    game.canvas.remove()
    game = null
    nameTab()
  }
  release()
  overlay.textContent = ''
  overlayButtons = []
  releaseKeys()
  document.body.classList.remove('overlay-menu', 'portrait-overlay', 'mouse-overlay', 'pico-overlay')
}

// Two tabs with the same game would save over each other, even with one in the
// background. So the newest tab takes the game, and the other one stops.
let holding = null

function claim (md5) {
  const lock = { lost: false, release () {} }
  holding = lock
  if (!navigator.locks) return lock
  return new Promise(function (resolve) {
    navigator.locks.request('game ' + md5, { steal: true }, function () {
      resolve(lock)
      return new Promise((done) => { lock.release = done })
    }).catch(function (e) {
      resolve(lock)
      if (holding !== lock || e.name !== 'AbortError') return // not ours any more, or locks don't work here
      lock.lost = true
      if (!game) return // still loading; play looks at this
      stopGame()
      showError(OPENED_ELSEWHERE, { retry: true })
    })
  })
}

const OPENED_ELSEWHERE = 'This game was opened in another tab. Try again to play it here instead.'

function release () {
  holding?.release()
  holding = null
}

// Each game's saves are keyed by the ROM's MD5:
//   <md5>          a snapshot of the whole emulator, to resume where you left
//                  off: { core, coreVersion, saved, state, gzip }, with the
//                  state gzipped when gzip is true (an N64 state is 16 MB,
//                  mostly zeros). Older versions of this site stored the state
//                  uncompressed, or just the state bytes.
//   <md5>.battery  the cartridge's own save memory: { core, sram, rtc },
//                  written only when it changes
//   <md5>.old      a snapshot that couldn't be loaded, or that a loaded save file
//                  replaced, kept so it isn't lost
// If a snapshot goes bad, the game can still start from its in-game save.
const batteryKey = (md5) => md5 + '.battery'
const oldKey = (md5) => md5 + '.old'
const SNAPSHOT_INTERVAL = 15000

// The state bytes of a stored snapshot, whichever form it's in.
async function stateOf (snapshot) {
  if (ArrayBuffer.isView(snapshot)) return snapshot
  return snapshot.gzip ? gunzip(snapshot.state) : snapshot.state
}

function gzip (bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Response(stream).arrayBuffer().then((data) => new Uint8Array(data))
}

function hasSave (md5) {
  return Promise.all([md5, batteryKey(md5), oldKey(md5)].map((key) => localForage.getItem(key)))
    .then((saves) => saves.some((save) => save != null))
}

function sameBattery (a, b) {
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!a[name] || !b[name] || a[name].length !== b[name].length) return false
    for (let i = 0; i < a[name].length; i++) if (a[name][i] !== b[name][i]) return false
  }
  return true
}

// Browsers may delete a site's data when space runs low, unless it asks them
// not to. Firefox asks the player, so wait until there's something to lose.
let askedToKeep = false
function keepSaves () {
  if (askedToKeep || !navigator.storage?.persist) return
  askedToKeep = true
  navigator.storage.persisted().then((kept) => kept || navigator.storage.persist()).catch(console.error)
}

function writeBattery () {
  const battery = game.player.readBattery()
  if (!Object.keys(battery).length || sameBattery(battery, game.battery)) return
  game.battery = battery
  keepSaves()
  return localForage.setItem(batteryKey(game.md5), { core: game.name, ...battery })
}

function writeSnapshot () {
  game.snapshotAt = Date.now()
  const snapshot = {
    core: game.name,
    coreVersion: game.coreVersion,
    saved: game.snapshotAt,
    gzip: true
  }
  const { md5 } = game
  // Take the state now; compressing it finishes later.
  return gzip(game.player.saveState()).then((state) => localForage.setItem(md5, { ...snapshot, state }))
}

function save (snapshot) {
  return Promise.resolve()
    .then(() => Promise.all([writeBattery(), snapshot && game.player.canSaveState && writeSnapshot()]))
    .catch(console.error)
}

// The in-game save is checked every second (it's small); the snapshot, which
// can be a megabyte, is written every 15 seconds and when the game pauses or
// the tab is hidden.
function autosave () {
  if (!game.player.running) return
  save(Date.now() - game.snapshotAt >= SNAPSHOT_INTERVAL)
}

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden' && playing() && game.player.running) save(true)
})

// Moves the snapshot to <md5>.old rather than deleting it.
function setSnapshotAside (md5) {
  return localForage.getItem(md5)
    .then((snapshot) => snapshot != null && localForage.setItem(oldKey(md5), snapshot))
    .then(() => localForage.removeItem(md5))
    .catch(console.error)
}

function removeAllSaves (md5) {
  return Promise.all([md5, batteryKey(md5), oldKey(md5)].map((key) => localForage.removeItem(key)))
    .catch(console.error)
}

function download (data, filename) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}

let linkedTitle = null // a title a link gave, which beats the one in the ROM

// An N64 controller holds a memory card or a Rumble Pak, and the emulator puts in
// a card. These games rumble and save to the cartridge, so they don't need one.
function rumblePak (name, rom) {
  if (name !== 'mupen64plus_next' || !settings.rumblePakGames.includes(n64Crc(new Uint8Array(rom)))) return {}
  return Object.fromEntries([1, 2, 3, 4].map((port) => [`mupen64plus-pak${port}`, 'rumble']))
}

async function play (rom, extension, title) {
  const name = coreFor(extension)
  const md5 = SparkMD5.ArrayBuffer.hash(rom)
  lastGame = { rom, extension, md5, title }
  const lock = await claim(md5) // before reading the saves
  const headerTitle = romTitle(name, new Uint8Array(rom))
  // Some well-known games have bad names for themselves, like SUPER MARIOWORLD.
  const ownTitle = settings.niceTitles?.[name]?.[headerTitle?.toUpperCase()] || headerTitle
  const shownTitle = tidyTitle((title !== linkedTitle && ownTitle) || title)
  $('loading-title').textContent = shownTitle
  const overlayPath = settings.overlays[name]
  const [createCore, snapshot, battery, layouts] = await Promise.all([
    import(`./vendor/cores/${name}.js`).then((module) => module.default, function (e) {
      throw new CoreDownloadFailed(e.message)
    }),
    localForage.getItem(md5),
    localForage.getItem(batteryKey(md5)),
    overlayPath && 'ontouchstart' in window
      ? fetch(overlayPath).then((response) => response.text()).then((text) => parseOverlay(text, settings.overlayKinds?.[name], settings.overlayKeys?.[name])).catch(function (e) {
        // Not worth stopping the game over; it just plays without touch controls.
        console.error(e)
      })
      : undefined
  ])
  const canvas = document.createElement('canvas')
  document.body.appendChild(canvas)
  canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false })
  let player
  try {
    // Each game gets a fresh instance of the core, with its own memory.
    const module = await createCore().catch(function (e) {
      throw new CoreDownloadFailed(e.message) // the .wasm file is fetched here
    })
    // MAME finds out which game it is from the file's name, so keep it.
    const romForCore = name === 'genesis_plus_gx' ? forGenesisPlus(extension, rom) : rom
    player = new Player(canvas, new Core(module, { ...settings.options?.[name], ...rumblePak(name, rom) }), romForCore, extension, title)
    player.isPico = name === 'genesis_plus_gx' && isPico(extension, rom)
    // Before loading a snapshot, so the game never sees a gamepad there.
    for (const { port, device, games, cursors } of settings.controllers?.[name] || []) {
      const match = games.find((title) => title.toLowerCase() === headerTitle?.toLowerCase())
      if (match) player.plugIn(port, device, cursors?.[match])
    }
    // In-game saves are raw cartridge memory, the same for any emulator of
    // the system, so they load whatever core wrote them (if the size matches).
    if (battery) player.writeBattery(battery)
    if (snapshot != null) {
      if (snapshot.core && snapshot.core !== name) throw new SnapshotUnusable('saved by ' + snapshot.core)
      try {
        player.loadState(new Uint8Array(await stateOf(snapshot)))
      } catch (e) {
        throw new SnapshotUnusable(e.message)
      }
    }
    if (lock.lost) throw new OpenedElsewhere()
  } catch (e) {
    if (player) player.destroy()
    canvas.remove()
    throw e
  }
  game = {
    canvas,
    md5,
    name,
    title: shownTitle, // in the menu
    player,
    coreVersion: player.core.systemInfo().version.trim(),
    battery: player.readBattery(),
    snapshotAt: Date.now(),
    keys: keysFor(name),
    extension,
    system: settings.systems[isPico(extension, rom) ? 'pco' : extension] || '',
    zapper: name === 'nestopia' && settings.zapperGames.includes(nesCrc(rom))
  }
  if (layouts) createOverlay(player.hasMouse ? bigButtons(MOUSE_BUTTONS, layouts) : player.isPico ? bigButtons(PICO_BUTTONS, layouts) : layouts, overlayPath.replace(/[^/]*$/, ''))
  hide(loading)
  show(overlay)
  show(menuButton)
  document.documentElement.classList.add('playing')
  autosaver = setInterval(autosave, 1000)
  game.player.start()
  nameTab()
}

// "Games/Super Mario Land (World).gb" -> "Super Mario Land (World)"
const titleOf = (filename) => filename.split(/[\\/]/).pop().replace(/\.[^.]*$/, '')

function playOrFail (rom, extension, title) {
  return play(rom, extension, title).catch(function (e) {
    console.error(e)
    release()
    if (e instanceof OpenedElsewhere) {
      showError(OPENED_ELSEWHERE, { retry: true })
    } else if (e instanceof GameRejected) {
      showError(extension === 'zip'
        ? 'No game is recognized in the .zip file.'
        : `The ${settings.systems[extension] || extension} emulator rejected that game. The file might be damaged, or for another system.`)
    } else if (e instanceof CoreDownloadFailed) {
      showError("Couldn't download the emulator for this game. Check your connection and try again.", { retry: true })
    } else if (e instanceof SnapshotUnusable) {
      showError("This game's save state can't be loaded. It may be from another emulator or an older version of this site.", { restart: true })
    } else {
      showError("The game couldn't be started.", { restart: true })
    }
  })
}

// The game in a zip; or, if there's nothing we know inside, the zip itself as
// an arcade game (MAME's games are zips of chip dumps).
async function unzip (buffer) {
  const zip = await JSZip.loadAsync(buffer)
  for (const file of zip.file(/.*/)) {
    const extension = getExtension(file.name)
    if (settings.extensions[extension]) {
      return { rom: await file.async('uint8array'), extension, name: file.name }
    }
  }
  return { rom: settings.arcade ? buffer : null, extension: 'zip' }
}

const coreFor = (extension) => extension === 'zip' ? settings.arcade : settings.extensions[extension]

// The 7z reader (sevenzip.c, built by flake.nix) is only fetched when needed.
async function loadSevenZip () {
  const { default: createSevenZip } = await import('./vendor/sevenzip.js').catch(function (e) {
    throw new CoreDownloadFailed(e.message)
  })
  return createSevenZip().catch(function (e) {
    throw new CoreDownloadFailed(e.message)
  })
}

async function un7z (buffer) {
  const m = await loadSevenZip()
  const archive = m._malloc(buffer.length)
  try {
    m.HEAPU8.set(buffer, archive)
    const count = m._sevenzip_open(archive, buffer.length)
    for (let i = 0; i < count; i++) {
      const name = m._sevenzip_name(i)
      if (!name) continue // a folder
      const filename = m.UTF16ToString(name)
      const extension = getExtension(filename)
      if (!settings.extensions[extension]) continue
      const data = m._sevenzip_extract(i)
      if (!data) break // e.g. a password-protected archive
      return { rom: m.HEAPU8.slice(data, data + m._sevenzip_extracted_size()), extension, name: filename }
    }
    return { rom: null }
  } finally {
    m._sevenzip_close()
    m._free(archive)
  }
}

async function unxz (buffer) {
  const m = await loadSevenZip()
  const input = m._malloc(buffer.length)
  try {
    m.HEAPU8.set(buffer, input)
    const output = m._xz_decode(input, buffer.length)
    if (!output) throw new Error('not a valid .xz file')
    return m.HEAPU8.slice(output, output + m._xz_decoded_size())
  } finally {
    m._free(input)
  }
}

// Browsers can gunzip by themselves.
function gunzip (buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).arrayBuffer().then((data) => new Uint8Array(data))
}

// The first game in a tar file. Names longer than 100 characters come in a
// GNU 'L' entry or a pax 'x' header just before the file they belong to.
function untar (buffer) {
  const text = (start, length) => {
    const bytes = buffer.subarray(start, start + length)
    const end = bytes.indexOf(0)
    return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
  }
  let longName = null
  for (let at = 0; at + 512 <= buffer.length;) {
    const name = text(at, 100)
    if (!name) break // the zero blocks at the end
    const size = parseInt(text(at + 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(buffer[at + 156] || 48) // '\0' means a file too
    const data = buffer.subarray(at + 512, at + 512 + size)
    if (type === 'L') {
      longName = text(at + 512, size)
    } else if (type === 'x') {
      const path = new TextDecoder().decode(data).match(/\d+ path=([^\n]*)\n/)
      if (path) longName = path[1]
    } else {
      const prefix = text(at + 345, 155)
      const filename = longName || (prefix ? prefix + '/' + name : name)
      longName = null
      const extension = getExtension(filename)
      if (type === '0' && settings.extensions[extension]) return { rom: data.slice(), extension, name: filename }
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return { rom: null }
}

// Finds the game in what was dropped: the file itself, or the first game in an
// archive. game.nes.gz is a gzipped .nes; .tgz and .txz are compressed tars.
async function unpack (filename, data) {
  const extension = getExtension(filename)
  if (!data.length) throw new Problem('That file is empty. The download may not have finished.')
  if (settings.extensions[extension]) return { rom: data, extension, name: filename }
  const inner = /^t.z$/.test(extension) ? filename.replace(/\.[^.]*$/, '.tar') : filename.replace(/\.[^.]*$/, '')
  switch (extension) {
    case 'zip': return unzip(data)
    case '7z': return un7z(data)
    case 'tar': return untar(data)
    case 'gz': case 'tgz': return unpack(inner, await gunzip(data))
    case 'xz': case 'txz': return unpack(inner, await unxz(data))
    default: throw new Problem(filename.includes('.') ? `Files with .${extension} ending aren't recognized.` : "That file's name has no extension, so I can't tell what it's for.")
  }
}

const isArchive = (filename) => ARCHIVES.includes(getExtension(filename))

function loadData (filename, buffer) {
  hide(draghint)
  show(loading)
  return unpack(filename, buffer).then(function ({ rom, extension, name }) {
    if (!rom) throw new Problem(`No game is recognized in the .${getExtension(filename)} file.`)
    return playOrFail(rom, extension, titleOf(name || filename))
  }).catch(function (e) {
    console.error(e)
    showError(e instanceof Problem
      ? e.message
      : e instanceof CoreDownloadFailed
        ? "Couldn't download what's needed to open this file. Check your connection and try again."
        : isArchive(filename)
          ? `That .${getExtension(filename)} file couldn't be opened. It may be damaged, or not have finished downloading.`
          : "That file couldn't be opened.")
  })
}

function load (file) {
  if (!(file instanceof Blob)) return
  $('loading-title').textContent = tidyTitle(titleOf(file.name))
  hide(draghint)
  show(loading)
  const reader = new FileReader()
  reader.addEventListener('load', () => loadData(file.name, new Uint8Array(reader.result)))
  reader.addEventListener('error', () => showError("Couldn't read that file."))
  reader.readAsArrayBuffer(file)
}

// Where to fetch a game from, best first. GitHub's own pages don't let other
// sites fetch files, but jsDelivr and GitHub's raw file server do. jsDelivr is
// made for this, but turns some files down (from big repositories, for one).
// archive.org's downloads can come from a mirror that doesn't let other sites
// fetch files. Its /cors/ addresses don't.
function sourcesOf (url) {
  const archived = url.match(/^https?:\/\/(?:www\.)?archive\.org\/download\/(.+)/)
  if (archived) return [`https://archive.org/cors/${archived[1]}`, url]
  const file = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|raw)\/([^/]+)\/([^?]+)/)
  if (!file) return [url]
  const [, repo, version, path] = file
  return [
    `https://cdn.jsdelivr.net/gh/${repo}@${version}/${path}`,
    `https://raw.githubusercontent.com/${repo}/${version}/${path}`
  ]
}

const notKept = new Set() // addresses of games to download every time

async function fetchGame (url, refresh) {
  let failure
  // jsDelivr can be days behind when a link is to a branch, so it goes last.
  const sources = refresh ? sourcesOf(url).reverse() : sourcesOf(url)
  if (refresh) for (const source of sources) notKept.add(new URL(source).href)
  for (const source of sources) {
    try {
      // worker.js leaves "reload" alone.
      const response = await fetch(source, refresh ? { cache: 'reload' } : undefined)
      if (response.ok) return new Uint8Array(await response.arrayBuffer())
      failure = { source, status: response.status }
    } catch (e) {
      failure = { source }
    }
  }
  throw new Problem(await whyNot(failure))
}

// Browsers only say that a fetch failed, but the reasons can be told apart.
async function whyNot ({ source, status }) {
  if (source.startsWith('data:')) return "The game in that link couldn't be read. The link may have been cut short."
  const { host, protocol } = new URL(source)
  if (status === 404 || status === 410) return `There's no file at that link any more (${host} says ${status}).`
  if (status === 401 || status === 403) return `${host} won't give out that file (${status}).`
  if (status) return `${host} had a problem sending that file (${status}). Try again later.`
  if (!navigator.onLine) return "You're offline, and that game isn't saved on this device."
  if (protocol === 'http:' && location.protocol === 'https:') return 'That link starts with http://, which browsers block here. Try it with https://.'
  // A request whose answer we don't get to see works even where CORS doesn't.
  const reached = await fetch(source, { mode: 'no-cors', method: 'HEAD' }).then(() => true, () => false)
  if (reached && /(^|\.)archive\.org$/.test(host)) return `${host} is having trouble sending that file. Try again later.`
  return reached
    ? `${host} doesn't let other sites load its files (CORS). Download the game yourself, then open it here.`
    : `Couldn't reach ${host}. Check the link and your connection.`
}

function loadFromUrl (url, filename, refresh = false) {
  $('loading-title').textContent = tidyTitle(titleOf(filename))
  hide(draghint)
  show(loading)
  fetchGame(url, refresh)
    .then(function (data) {
      if (/^\s*<(!doctype|html)/i.test(String.fromCharCode(...data.subarray(0, 64)))) throw new Problem('That link goes to a web page, not to a game file.')
      return loadData(filename, data)
    })
    .catch(function (e) {
      console.error(e)
      showError(e instanceof Problem ? e.message : "Couldn't download " + filename + '.')
    })
}

// Links can name a game to play: index.html#https://example.com/game.gb (or ?
// instead of #). A second # gives it a nicer title than its file name:
// #https://example.com/game.gb#My%20Game. The site it's on has to allow other
// pages to fetch it (CORS). "back" after a third # makes leaving the game go back
// to the page the link was on: #https://example.com/game.gb##back. "refresh" there
// downloads the game again every time, and "back,refresh" does both.
let goesBack = false
function decode (text) {
  try {
    return decodeURIComponent(text)
  } catch (e) {
    return text // a stray %
  }
}

// The start screen offers one of the free games in settings.json, a different one
// each time you come back to it.
function offerFreeGame () {
  const link = $('demo')
  const others = settings.freeGames.filter(({ title }) => title !== link.textContent)
  if (!others.length) return
  const { title, url, type } = others[Math.floor(Math.random() * others.length)]
  link.textContent = title
  link.href = '#' + url + '#' + encodeURIComponent(type ? title + '.' + type : title)
}

offerFreeGame()

// A file shared to the app on Android, which worker.js left for us.
async function loadShared () {
  history.replaceState(null, '', location.pathname)
  const cache = await caches.open('shared')
  const shared = await cache.match('shared')
  if (!shared) return toStart()
  await cache.delete('shared')
  load(new File([await shared.blob()], decode(shared.headers.get('x-name'))))
}

function loadFromHash () {
  // Some apps turn every # but the first into %23. One can be in a file's name as
  // well, so only put them back when the link ends in something we know.
  const link = location.hash.slice(1).replace(/^([^#]*?)(?:%23|#)((?:(?!%23)[^#])*)%23((?:back|refresh)(?:(?:,|%2C)(?:back|refresh))*)$/i, '$1#$2#$3')
  const [url, title, after = ''] = link.split('#')
  const options = decode(after).split(',')
  if (url === 'shared') {
    loadShared()
    return true
  }
  goesBack = options.includes('back')
  // A small game can be in the link itself, with its type at the end of the title:
  // #data:;base64,AAAA#My%20Game.gb, or .gb.gz if it's compressed.
  if (url.startsWith('data:')) {
    const file = decode(title || 'game')
    linkedTitle = titleOf(file.replace(/\.[gx]z$/i, ''))
    loadFromUrl(url, file)
    return true
  }
  if (!/^https?:\/\//.test(url)) return false
  const filename = decode(url.split('?')[0].split('/').pop())
  // The title can end in the kind of game it is, for files that don't say
  // (.bin): #https://example.com/game.bin#My%20Game.md
  const name = title && decode(title)
  const typed = name && settings.extensions[getExtension(name)]
  const file = !name ? filename : typed ? name : name + '.' + getExtension(filename)
  linkedTitle = name ? titleOf(file) : null
  loadFromUrl(url, file, options.includes('refresh'))
  return true
}

// Following such a link on the drop screen only changes the hash.
window.addEventListener('hashchange', function () {
  if (hidden(draghint)) return
  loadFromHash()
  goesBack = false // the page before is this one
})

if (loadFromHash()) {
  // the link's game is on its way
} else if (location.search.length > 1) {
  const url = location.search.slice(1)
  loadFromUrl(url, url.split('/').pop())
} else {
  hide(loading)
  show(draghint)
}

// worker.js keeps a copy of what the page loads, to work offline. On the first
// visit it starts too late to see most of that, so save it from here: whatever
// has loaded so far, and whatever was on its way.
if (navigator.serviceWorker) {
  const firstVisit = !navigator.serviceWorker.controller
  navigator.serviceWorker.register('worker.js').catch(console.error)
  if (firstVisit) {
    const keep = async function (url) {
      const cache = await caches.open('gametime-player')
      if (!await cache.match(url)) await cache.add(url)
    }
    const keepAll = (urls) => navigator.serviceWorker.ready.then(() => urls.forEach((url) => keep(url).catch(console.warn)))
    keepAll([location.pathname, 'about.html'])
    new PerformanceObserver((list) => keepAll(list.getEntries().map((entry) => entry.name).filter((url) => url.startsWith('http') && !notKept.has(url))))
      .observe({ type: 'resource', buffered: true })
  }
}

// Opening a game from the desktop when the site is installed as an app (the
// file_handlers in manifest.webmanifest). Each opens in a fresh window.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async function (params) {
    if (params.files.length > 0) load(await params.files[0].getFile())
  })
}

// Input

function onkey (event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (!game || !game.player.running || !game.keys.hasOwnProperty(event.which)) return
  game.player.keys[game.keys[event.which]] = event.type === 'keydown'
  event.preventDefault()
}

window.addEventListener('keydown', onkey)
window.addEventListener('keydown', () => document.body.classList.add('has-keys'), { once: true })
window.addEventListener('keyup', onkey)

// Key-ups that happen while paused or in another window never reach onkey, so
// forget what was held rather than leave buttons stuck down.
function releaseKeys () {
  if (game) game.player.keys = {}
  touches.clear()
  letGoOfStick()
  updateOverlayKeys()
  releasePointer()
}

window.addEventListener('blur', releaseKeys)

// Dropping a file doesn't count as a click, so audio may still be off when the
// game starts (see wakeAudio). Which of these count as one varies: on iOS the
// start of a touch doesn't, only its end.
function wakeAudio () {
  if (!game) return
  game.player.wakeAudio()
  game.player.keepAwake()
}

for (const type of ['keydown', 'pointerdown', 'pointerup', 'touchend', 'click', 'focus', 'pageshow']) {
  window.addEventListener(type, wakeAudio)
}

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible') wakeAudio()
  else releaseKeys() // switching apps on a tablet doesn't always cause a blur
})

// The overlay has a landscape and (usually) a portrait layout; CSS shows the
// one that fits the screen.
let overlayButtons = [] // the buttons you can press, with their elements

function createOverlay (layouts, prefix) {
  overlayButtons = []
  document.body.classList.toggle('portrait-overlay', Boolean(layouts.portrait))
  for (const [orientation, buttons] of Object.entries(layouts)) {
    for (const button of buttons) {
      const el = createOverlayElement(button, prefix)
      if (!el) continue
      el.classList.add(orientation)
      overlay.appendChild(el)
      if (button.ids || button.stick) overlayButtons.push({ ids: [], ...button, orientation, el })
    }
  }
}

// Touch controls for games played with a mouse: a SNES mouse, with buttons big
// enough to hold without looking, in place of the gamepad. They press A and B,
// which the player turns into mouse buttons. Upright there's room for the whole
// mouse; sideways it's a button on each side. The menu icon stays where it was.
const MOUSE_BUTTONS = {
  landscape: [
    { art: 'mouse-body', x: 0.09, y: 0.685, width: 0.172, height: 0.6 },
    { art: 'mouse-body', x: 0.91, y: 0.685, width: 0.172, height: 0.6 },
    { ids: [1], label: 'L', x: 0.09, y: 0.675, width: 0.148, height: 0.53 },
    { ids: [0], label: 'R', x: 0.91, y: 0.675, width: 0.148, height: 0.53 }
  ],
  portrait: [
    { art: 'mouse-body', x: 0.5, y: 0.7925, width: 0.96, height: 0.385 },
    { ids: [1], label: 'L', x: 0.265, y: 0.77, width: 0.45, height: 0.3 },
    { ids: [0], label: 'R', x: 0.735, y: 0.77, width: 0.45, height: 0.3 }
  ]
}

// A Pico needs its pages turned and has a red button; the pen is the finger.
const PICO_BUTTONS = {
  landscape: [
    { art: 'mouse-body', x: 0.09, y: 0.685, width: 0.172, height: 0.6 },
    { art: 'mouse-body', x: 0.91, y: 0.685, width: 0.172, height: 0.6 },
    { ids: [4], label: 'page back', x: 0.09, y: 0.675, width: 0.148, height: 0.53 },
    { ids: [5], label: 'next page', x: 0.91, y: 0.54, width: 0.148, height: 0.25 },
    { ids: [1], label: 'red', x: 0.91, y: 0.82, width: 0.148, height: 0.24 }
  ],
  portrait: [
    { art: 'mouse-body', x: 0.5, y: 0.805, width: 0.96, height: 0.36 },
    { ids: [4], label: 'page back', x: 0.265, y: 0.71, width: 0.45, height: 0.14 },
    { ids: [5], label: 'next page', x: 0.735, y: 0.71, width: 0.45, height: 0.14 },
    { ids: [1], label: 'red', x: 0.5, y: 0.88, width: 0.92, height: 0.12 }
  ]
}

function bigButtons (layout, layouts) {
  document.body.classList.add('mouse-overlay')
  document.body.classList.toggle('pico-overlay', layout === PICO_BUTTONS)
  return Object.fromEntries(Object.entries(layout).map(([orientation, buttons]) => [
    orientation,
    [...(layouts[orientation] || []).filter((button) => button.menu), ...buttons.map((button) => ({ ...button, rangeMod: 1.1 }))]
  ]))
}

function createOverlayElement (button, prefix) {
  if (!button.src && !button.ids && !button.art) return
  const el = document.createElement(button.src ? 'img' : 'div')
  if (button.src) {
    el.setAttribute('src', prefix + button.src)
    el.draggable = false
  }
  el.style.left = 100 * button.x + '%'
  el.style.top = 100 * button.y + '%'
  // The overlay's own menu icon opens our menu and replaces the ⋯ button,
  // which would otherwise cover the R button. CSS sizes it.
  if (button.menu) {
    el.classList.add('pad-menu')
    el.addEventListener('click', function (event) {
      event.stopPropagation()
      openMenu()
    })
    document.body.classList.add('overlay-menu')
    return el
  }
  el.style.width = 100 * button.width + '%'
  el.style.height = 100 * button.height + '%'
  if (button.circle && !button.src) el.style['border-radius'] = '100%'
  el.classList.add(button.ids ? 'pad-button' : 'pad-art')
  if (button.label) {
    el.classList.add('mouse-button')
    el.textContent = button.label
  }
  if (button.art) {
    el.classList.add(button.art)
  }
  if (button.ids) el.dataset.ids = button.ids.join(' ')
  return el
}

// Touch controls work like RetroArch's: each finger presses every button
// under it, so you can slide along the D-pad or press two buttons where they
// meet. A button a finger already holds reaches further (rangeMod), so it
// doesn't drop when the finger drifts.
const touches = new Map() // pointer id -> the buttons it holds
let padsBefore = {} // the gamepad buttons that were down when last checked
let overlayKeys = new Set() // the gamepad buttons the overlay holds down

function insideButton (button, x, y, reach) {
  const dx = (x - button.x) / (button.width / 2 * reach)
  const dy = (y - button.y) / (button.height / 2 * reach)
  return button.circle ? dx * dx + dy * dy <= 1 : Math.abs(dx) <= 1 && Math.abs(dy) <= 1
}

// The stick goes with the finger that started on it, however far that strays.
let stickFinger = null // { id, button }

function moveStick (x, y) {
  const { el, width, height, x: middleX, y: middleY } = stickFinger.button
  let [dx, dy] = [(x - middleX) / (width / 2), (y - middleY) / (height / 2)]
  const far = Math.max(1, Math.hypot(dx, dy))
  game.player.stick = { x: dx / far, y: dy / far }
  el.style.translate = `${-50 + 50 * dx / far}% ${-50 + 50 * dy / far}%`
}

function letGoOfStick () {
  if (!stickFinger) return
  stickFinger.button.el.style.translate = ''
  stickFinger = null
  if (game) game.player.stick = { x: 0, y: 0 }
}

function onOverlayPointer (event) {
  if (event.type === 'pointerdown') {
    if (!overlayButtons.length || !game || !game.player.running || event.target.closest('.pad-menu')) return
    touches.set(event.pointerId, new Set())
  }
  const held = touches.get(event.pointerId)
  if (!held) return
  if (event.type === 'pointerup' || event.type === 'pointercancel') {
    touches.delete(event.pointerId)
    if (stickFinger?.id === event.pointerId) letGoOfStick()
  } else {
    const box = overlay.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width
    const y = (event.clientY - box.top) / box.height
    const orientation = document.body.classList.contains('portrait-overlay') && box.height > box.width ? 'portrait' : 'landscape'
    const under = overlayButtons.filter((button) =>
      button.orientation === orientation && insideButton(button, x, y, held.has(button) ? button.rangeMod : 1))
    const stick = under.find((button) => button.stick)
    if (stick && event.type === 'pointerdown' && !stickFinger) stickFinger = { id: event.pointerId, button: stick }
    if (stickFinger?.id === event.pointerId) {
      moveStick(x, y)
      touches.set(event.pointerId, new Set([stickFinger.button]))
    } else {
      touches.set(event.pointerId, new Set(under.filter((button) => !button.stick)))
    }
  }
  updateOverlayKeys()
}

function updateOverlayKeys () {
  const pressed = new Set()
  for (const buttons of touches.values()) for (const button of buttons) pressed.add(button)
  for (const button of overlayButtons) {
    const onPad = button.ids.length > 0 && button.ids.every((id) => padsBefore[id])
    button.el.classList.toggle('pressed', (pressed.has(button) || onPad) && !button.stick)
  }
  const keys = new Set([...pressed].flatMap((button) => button.ids))
  if (game) {
    for (const id of overlayKeys) if (!keys.has(id)) game.player.keys[id] = false
    for (const id of keys) game.player.keys[id] = true
  }
  overlayKeys = keys
}

for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
  window.addEventListener(type, onOverlayPointer)
}

const overlayHeld = () => overlayKeys.size > 0

// Keep the system's own gestures (the magnifier, text selection, double taps)
// off the buttons: on iOS they can take a touch over.
overlay.addEventListener('touchstart', function (event) {
  if (!event.target.closest('.pad-menu')) event.preventDefault()
}, { passive: false })

// A browser can fail to say that a finger was lifted, which would hold its
// button down for good. Touch events list every finger really on the screen, so
// when we know of more than that, let go of the ones furthest from any of them.
const fingers = new Map() // pointer id -> where it was last

function trackFinger (event) {
  if (event.pointerType !== 'touch') return
  if (event.type === 'pointerup' || event.type === 'pointercancel') fingers.delete(event.pointerId)
  else fingers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY })
}

function dropLostFingers (event) {
  const real = [...event.touches]
  const distance = ([, at]) => Math.min(...real.map((touch) => Math.hypot(touch.clientX - at.clientX, touch.clientY - at.clientY)))
  const lost = [...fingers].sort((a, b) => distance(a) - distance(b)).slice(real.length)
  for (const [pointerId, at] of lost) {
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId, pointerType: 'touch', ...at }))
  }
}

for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
  window.addEventListener(type, trackFinger, true)
}

for (const type of ['touchstart', 'touchend', 'touchcancel']) {
  window.addEventListener(type, dropLostFingers, { capture: true, passive: true })
}

// The mouse, or a finger on the game picture, for cores that read a mouse,
// light gun or pointer (the Sega Pico's pen, for one). Only one press counts at a time.
let gamePointer = null // id of the pointer pressing on the picture
let lastPointer = null // where it was, for working out mouse movement

// Games played with a mouse (player.hasMouse) move their own cursor by however
// far the mouse moves, so the two drift apart unless the page captures the
// mouse. The first click on the picture does that and doesn't reach the game.
// If the browser refuses, clicks go through and each one tries again.
let captureRefused = false
let releasedAt = -Infinity // when the browser last let go of the mouse
const mouseCaptured = () => Boolean(game && document.pointerLockElement === game.canvas)

function captureMouse () {
  // Refusals are handled by pointerlockerror; not every browser returns a promise.
  Promise.resolve(game.canvas.requestPointerLock()).catch(() => {})
}

document.addEventListener('pointerlockerror', () => { captureRefused = true })

document.addEventListener('pointerlockchange', function () {
  lastPointer = null
  if (mouseCaptured()) {
    captureRefused = false
    if (!game.player.running) document.exitPointerLock() // the menu opened meanwhile
    return
  }
  // Esc releases the mouse, and most browsers don't tell the page about the
  // key, so open the menu from here. Switching windows also releases it.
  if (game && playing() && game.player.running && document.hasFocus()) {
    releasedAt = performance.now()
    openMenu(true)
  }
})

// Where x, y is on the game picture, from -1 to 1 across and down, and how many
// of the game's pixels there are to one of the page's each way.
function pictureAt (x, y) {
  const { canvas } = game
  const box = canvas.getBoundingClientRect()
  const scale = Math.min(box.width / canvas.width, box.height / canvas.height)
  const width = canvas.width * scale
  const height = canvas.height * scale
  // How many of the game's own pixels that is across. The canvas can be wider,
  // as it has square pixels and a SNES doesn't.
  const across = game.player.core.avInfo.geometry.baseWidth || canvas.width
  const px = (x - box.left - (box.width - width) / 2) / width * 2 - 1
  const py = (y - box.top - (box.height - height) / 2) / height * 2 - 1
  return { x: px, y: py, inside: Math.abs(px) <= 1 && Math.abs(py) <= 1, perX: across / width, perY: canvas.height / height }
}

// Every NES game gets asked about a light gun, so go by Nestopia's list for those.
// The other cores only ask when there is one.
function gunInUse () {
  return game.name === 'nestopia' ? game.zapper : game.player.usesGun
}

function onGamePointer (event) {
  if (!game || !game.player.running) return
  const { player } = game
  const at = pictureAt(event.clientX, event.clientY)
  // The emulators draw a crosshair for a gun, so the mouse's own pointer is in
  // the way of it.
  overlay.classList.toggle('no-pointer', at.inside && gunInUse())
  if (event.type === 'pointerdown' && gamePointer === null) {
    const onButton = touches.get(event.pointerId)?.size > 0
    // A gun can shoot beside the picture; many games reload that way.
    if (!(at.inside || player.usesGun) || onButton || event.target.closest('.pad-menu, .menu-button')) return
    if (player.hasMouse && event.pointerType === 'mouse' && !mouseCaptured() && game.canvas.requestPointerLock) {
      captureMouse()
      if (!captureRefused) return
    }
    gamePointer = event.pointerId
    lastPointer = null
  }
  // A mouse counts whenever it moves; a finger only while it presses.
  const following = event.pointerType === 'mouse' ? gamePointer === null || gamePointer === event.pointerId : gamePointer === event.pointerId
  if (!following) return
  player.pointer.x = Math.max(-1, Math.min(1, at.x))
  player.pointer.y = Math.max(-1, Math.min(1, at.y))
  player.pointer.outside = !at.inside
  if (event.type === 'pointerdown' && event.pointerType !== 'mouse') player.placeCursor()
  if (mouseCaptured() && event.pointerType === 'mouse') {
    // The position stays put while captured; only the movement is reported.
    player.mouse.dx += event.movementX * at.perX
    player.mouse.dy += event.movementY * at.perY
  } else if (lastPointer) {
    player.mouse.dx += (event.clientX - lastPointer.x) * at.perX
    player.mouse.dy += (event.clientY - lastPointer.y) * at.perY
  }
  lastPointer = { x: event.clientX, y: event.clientY }
  if (event.type === 'pointerup' || event.type === 'pointercancel') {
    gamePointer = null
    if (event.pointerType !== 'mouse') lastPointer = null
  }
  player.pointer.down = gamePointer !== null
  // With a mouse plugged in, a finger only moves it, like on a trackpad.
  const fingerButtons = player.hasMouse ? 0 : 1
  player.mouse.buttons = gamePointer === null ? 0 : event.pointerType === 'mouse' ? event.buttons : fingerButtons
}

for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
  window.addEventListener(type, onGamePointer)
}

window.addEventListener('wheel', function (event) {
  if (!game || !game.player.running || !game.player.usesPointer) return
  event.preventDefault()
  game.player.mouse.wheel += Math.sign(event.deltaY)
}, { passive: false })

function releasePointer () {
  gamePointer = null
  lastPointer = null
  if (game) {
    game.player.pointer.down = false
    game.player.mouse.buttons = 0
  }
}

// Menu

let closeTimer = 0
const menuOpen = () => !hidden(menu) && !menu.classList.contains('closing')

// `navigating` is true when the menu was opened from the keyboard or a
// gamepad, so the focused item gets highlighted.
function openMenu (navigating) {
  game.player.stop()
  if (mouseCaptured()) document.exitPointerLock()
  releaseKeys()
  hide(overlay)
  hide(menuButton)
  clearTimeout(closeTimer)
  menu.classList.remove('closing')
  menu.classList.toggle('navigating', Boolean(navigating))
  $('game-title').textContent = game.title
  $('eject').querySelector('span').textContent = goesBack ? 'go back' : 'new game'
  showControls()
  nameTab()
  setMuteLabel()
  $('options').classList.remove('behind')
  hide($('confirm'))
  hide($('delete-save'))
  const { sram } = game.player.readBattery()
  $('save').disabled = !game.player.canSaveState && !hasBattery(sram)
  $('load').disabled = !game.player.canSaveState && !sram
  show(menu)
  fitControls()
  select($('resume'))
  // The snapshot written just above may be the game's first save, so check
  // once it's stored.
  const { md5 } = game
  keepSaves()
  save(true).then(() => hasSave(md5)).then(function (has) {
    if (has && game && game.md5 === md5) show($('delete-save'))
  }, console.error)
}

function resume () {
  menu.classList.add('closing')
  clearTimeout(closeTimer)
  closeTimer = setTimeout(function () {
    hide(menu)
    menu.classList.remove('closing')
  }, 150)
  document.activeElement.blur()
  show(overlay)
  show(menuButton)
  game.player.ignoreHeldButtons()
  game.player.start()
  nameTab()
}

function toggleMenu (navigating) {
  if (menuOpen()) resume()
  else openMenu(navigating)
}

function setMuteLabel () {
  $('mute').querySelector('span').textContent = game.player.muted ? 'sound off' : 'sound on'
  $('mute').setAttribute('aria-pressed', String(game.player.muted))
}

function setControlsOpen (open) {
  $('controls').classList.toggle('hidden', !open)
  $('show-controls').setAttribute('aria-expanded', String(open))
}

// Shows the controls with the menu when there's room for both, centring the two
// together. That room stays when they're closed, so nothing moves. Without it,
// or on a touch screen, which has no keys, the menu has the middle to itself.
let wantsControls = true // until the player closes them
function fitControls () {
  const panel = menu.querySelector('.panel')
  panel.style.paddingBottom = ''
  setControlsOpen(true)
  const useful = $('show-controls').offsetParent !== null
  const room = useful && panel.offsetHeight + $('controls').offsetHeight <= innerHeight
  if (room) panel.style.paddingBottom = $('controls').offsetHeight + 'px'
  setControlsOpen(room && wantsControls)
}

window.addEventListener('resize', function () {
  if (menuOpen()) fitControls()
})

// The buttons you can move between on the error screen, or in whichever part of
// the menu is showing.
function menuButtons () {
  const part = !hidden(errorScreen) ? errorScreen : hidden($('confirm')) ? $('options') : $('confirm')
  return [...part.querySelectorAll('button')].filter((button) => button.offsetParent !== null && !button.disabled)
}

// Moves the focus to the closest button that way, favouring those straight ahead.
// Left and right carry on to the button before or after at the end of a row.
function moveFocus (dx, dy) {
  menu.classList.add('navigating')
  const buttons = menuButtons()
  const from = document.activeElement
  const at = buttons.indexOf(from)
  let next = at === -1 ? buttons.find((button) => button === $('resume')) || buttons[0] : null
  if (at !== -1) {
    const middle = (button) => {
      const box = button.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }
    const start = middle(from)
    const away = function (button) {
      const [x, y] = [middle(button).x - start.x, middle(button).y - start.y]
      return dx ? { button, ahead: x * dx, aside: Math.abs(y) } : { button, ahead: y * dy, aside: Math.abs(x) }
    }
    const distance = ({ ahead, aside }) => ahead + 2 * aside
    next = buttons.map(away).filter(({ ahead }) => ahead > 5).sort((a, b) => distance(a) - distance(b))[0]?.button
    if (!next && dx) next = buttons[at + dx]
  }
  if (next) next.focus({ preventScroll: true })
}

// Back out one step: from the delete confirmation to the menu, from the menu
// to the game.
function menuBack () {
  if (!hidden($('confirm'))) $('confirm-no').click()
  else resume()
}

menu.addEventListener('pointermove', () => menu.classList.remove('navigating'))

// Buttons push in when a finger or the mouse presses them (:active). Do it for
// gamepads and keys too.
menu.addEventListener('click', function (event) {
  const button = event.target.closest('button')
  if (!button) return
  button.classList.add('pushed')
  setTimeout(() => button.classList.remove('pushed'), 120)
})

window.addEventListener('keydown', function (event) {
  if (!menuOpen()) return
  const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key]
  if (step) {
    event.preventDefault()
    moveFocus(...step)
  }
})

window.addEventListener('contextmenu', function (event) {
  // A long press on a touch button is just holding it.
  if (overlayHeld()) {
    event.preventDefault()
    return
  }
  // Games with a mouse use the right button themselves; Esc or ⋯ open the menu.
  if (playing() && !menuOpen() && game.player.usesPointer && pictureAt(event.clientX, event.clientY).inside) {
    event.preventDefault()
    return
  }
  if (playing()) {
    event.preventDefault()
    toggleMenu()
  }
})

window.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && playing()) {
    event.preventDefault()
    if (event.repeat) return // or holding it would open and close the menu
    // This same press may have just released the mouse and opened the menu.
    if (performance.now() - releasedAt < 200) return
    if (menuOpen()) menuBack()
    else openMenu(true)
  }
})

// Gamepads: Home, or Select+Start held for a second, opens the menu. (Not a
// plain Select+Start press: some games use it, like the GBA Pokémon soft
// reset.) Apple's systems keep Home for themselves, so clicking a stick does it
// too, in games that don't use the sticks. In the menu the D-pad or stick moves,
// A chooses and B goes back.
const PAD = { A: 0, B: 1, SELECT: 8, START: 9, LEFT_STICK: 10, RIGHT_STICK: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, HOME: 16 }
let comboSince = null
let hadFailed = false // whether the error screen was up when last checked

function readPads () {
  const down = {}
  for (const pad of navigator.getGamepads ? navigator.getGamepads() : []) {
    if (!pad) continue
    pad.buttons.forEach((button, i) => { if (button.pressed) down[i] = true })
    if (pad.axes[1] < -0.5) down[PAD.UP] = true
    if (pad.axes[1] > 0.5) down[PAD.DOWN] = true
    if (pad.axes[0] < -0.5) down[PAD.LEFT] = true
    if (pad.axes[0] > 0.5) down[PAD.RIGHT] = true
  }
  return down
}

function pollPads (now) {
  requestAnimationFrame(pollPads)
  const starting = !hidden(draghint)
  const failed = !hidden(errorScreen)
  const down = starting || failed || playing() ? readPads() : {}
  // The A that picked the game may still be down when it turns out not to load.
  const before = failed && !hadFailed ? down : padsBefore
  hadFailed = failed
  const pressed = (button) => down[button] && !before[button]
  padsBefore = down
  if (starting) {
    for (const button in down) if (pressed(button)) countPress()
    return
  }
  if (failed) {
    const buttons = menuButtons()
    const at = buttons.indexOf(document.activeElement)
    if (pressed(PAD.UP) || pressed(PAD.LEFT)) buttons[at - 1]?.focus({ focusVisible: true })
    if (pressed(PAD.DOWN) || pressed(PAD.RIGHT)) buttons[at + 1]?.focus({ focusVisible: true })
    if (pressed(PAD.A) && errorScreen.contains(document.activeElement)) document.activeElement.click()
    if (pressed(PAD.B)) $('try-another').click()
    return
  }
  if (!playing()) return
  const menuPressed = pressed(PAD.HOME) || (!game.player.usesSticks && (pressed(PAD.LEFT_STICK) || pressed(PAD.RIGHT_STICK)))
  if (menuOpen()) {
    if (pressed(PAD.UP)) moveFocus(0, -1)
    if (pressed(PAD.DOWN)) moveFocus(0, 1)
    if (pressed(PAD.LEFT)) moveFocus(-1, 0)
    if (pressed(PAD.RIGHT)) moveFocus(1, 0)
    if (pressed(PAD.A) && menu.contains(document.activeElement)) document.activeElement.click()
    if (pressed(PAD.B)) menuBack()
    if (menuPressed) resume()
    comboSince = Infinity // Select+Start has to be let go before it counts again
  } else if (game.player.running) {
    // The touch buttons show what the gamepad presses.
    if (Object.keys({ ...down, ...before }).some((button) => down[button] !== before[button])) updateOverlayKeys()
    if (menuPressed) openMenu(true)
    if (down[PAD.SELECT] && down[PAD.START]) {
      if (comboSince === null) comboSince = now
      else if (now - comboSince > 1000) {
        comboSince = Infinity // until they let go
        openMenu(true)
      }
    } else {
      comboSince = null
    }
  }
}

requestAnimationFrame(pollPads)

menuButton.addEventListener('click', (event) => {
  event.stopPropagation()
  openMenu()
})

let fadeTimer = 0
window.addEventListener('mousemove', function () {
  if (hidden(menuButton)) return
  menuButton.classList.add('visible')
  clearTimeout(fadeTimer)
  fadeTimer = setTimeout(() => menuButton.classList.remove('visible'), 2000)
})

function reset () {
  game.player.reset()
  resume()
}

$('resume').addEventListener('click', resume)
// Reset and start over ask first. The question replaces the menu's options,
// with cancel focused; cancel (or Esc, or B) goes back to the button.
let confirmed = null
let askedFrom = null

function ask (from, question, detail, answer, destructive, action) {
  askedFrom = from
  confirmed = action
  $('confirm-question').textContent = question
  $('confirm-detail').textContent = detail
  $('confirm-yes').textContent = answer
  $('confirm-yes').classList.toggle('destructive', destructive)
  $('options').classList.add('behind')
  show($('confirm'))
  select($('confirm-no'))
}

$('confirm-no').addEventListener('click', function () {
  hide($('confirm'))
  $('options').classList.remove('behind')
  select(askedFrom)
})

$('confirm-yes').addEventListener('click', () => confirmed())

$('reset').addEventListener('click', function () {
  ask(this, 'Restart the game?', "Anything since the last save will be lost.", 'reset', false, reset)
})

$('delete-save').addEventListener('click', function () {
  ask(this, 'Start over?', "This deletes all saves for this game, including its in-game save, and can't be undone.", 'start over', true, function () {
    const { rom, extension, md5 } = lastGame
    hide(menu)
    show(loading)
    stopGame()
    removeAllSaves(md5).then(() => playOrFail(rom, extension, lastGame.title))
  })
})

$('mute').addEventListener('click', function () {
  game.player.muted = !game.player.muted
  setMuteLabel()
})

$('show-controls').addEventListener('click', function () {
  wantsControls = hidden($('controls'))
  setControlsOpen(wantsControls)
  // They may be below the end of the screen.
  if (wantsControls) menu.scrollTo({ top: menu.scrollHeight, behavior: 'smooth' })
})

function downloadState () {
  download(game.player.saveState(), `${lastGame.title}.${game.name}.state`)
}

$('save').addEventListener('click', function () {
  const { sram } = game.player.readBattery()
  if (!hasBattery(sram)) {
    downloadState()
    toast('Downloaded a save state.')
    return
  }
  // Other emulators look for a save named like the ROM.
  const extension = ['gambatte', 'mgba', 'nestopia'].includes(game.name) ? '.sav' : '.srm'
  download(batteryFile(game.name, sram, lastGame.rom), lastGame.title + extension)
  toast('Downloaded the in-game save.')
})

$('load').addEventListener('click', () => savechooser.click())

// Games read their save memory when they start, so put the save where the next
// start finds it, with no snapshot to resume instead.
function loadBattery (sram) {
  const { rom, extension, md5, title } = lastGame
  const battery = { core: game.name, ...game.player.readBattery(), sram }
  hide(menu)
  show(loading)
  stopGame()
  localForage.setItem(batteryKey(md5), battery)
    .then(() => setSnapshotAside(md5))
    .then(() => playOrFail(rom, extension, title), function (e) {
      console.error(e)
      showError("Couldn't store that save.")
    })
}

savechooser.addEventListener('change', function () {
  const file = this.files[0]
  this.value = ''
  if (!file) return
  const reader = new FileReader()
  reader.addEventListener('load', function () {
    const data = new Uint8Array(reader.result)
    try {
      // An in-game save or a save state? Downloaded states used to be called
      // .sav as well, so go by size.
      const { sram } = game.player.readBattery()
      const isState = game.player.canSaveState && data.length === game.player.saveState().length
      const battery = sram && !isState && batteryFromFile(data, sram.length)
      if (battery) {
        loadBattery(battery)
        return
      }
      game.player.loadState(data)
      resume()
    } catch (e) {
      console.error(e)
      toast("That save file didn't work with this game.")
    }
  })
  reader.readAsArrayBuffer(file)
})

// Error screen

// A key still held from the game shouldn't press the button it finds here.
errorScreen.addEventListener('keydown', function (event) {
  if (event.repeat) event.preventDefault()
})

$('retry').addEventListener('click', function () {
  stopGame()
  hide(errorScreen)
  show(loading)
  playOrFail(lastGame.rom, lastGame.extension, lastGame.title)
})

$('try-another').addEventListener('click', leave)

// Full screen, for browsers that let a page do that. iPhones only let videos.
if (document.fullscreenEnabled) show($('fullscreen'))

let leavingFullscreen = false // because the player asked us to

function toggleFullscreen () {
  leavingFullscreen = Boolean(document.fullscreenElement)
  const change = leavingFullscreen
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen({ navigationUI: 'hide' })
  return change.catch(function (e) {
    console.error(e)
    toast("Your browser didn't allow full screen.")
    throw e
  })
}

// With Esc kept for the menu (see fullscreenchange), holding it is the way out.
// Chrome has its own hold of a second and a half, which doesn't seem to always work.
let holdTimer = 0
window.addEventListener('keydown', function (event) {
  if (event.key !== 'Escape' || event.repeat || !document.fullscreenElement) return
  clearTimeout(holdTimer)
  holdTimer = setTimeout(() => { if (document.fullscreenElement) toggleFullscreen().catch(() => {}) }, 1000)
})
window.addEventListener('keyup', (event) => { if (event.key === 'Escape') clearTimeout(holdTimer) })
window.addEventListener('blur', () => clearTimeout(holdTimer))

$('fullscreen').addEventListener('click', () => toggleFullscreen().then(resume, () => {}))

// F does the same, unless it's one of the game's own keys (N64).
window.addEventListener('keydown', function (event) {
  if (event.key.toLowerCase() !== 'f' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
  if (!document.fullscreenEnabled || !game || !playing() || game.keys.hasOwnProperty(event.which)) return
  event.preventDefault()
  toggleFullscreen().catch(() => {})
})

document.addEventListener('fullscreenchange', function () {
  const full = Boolean(document.fullscreenElement)
  $('fullscreen').setAttribute('aria-pressed', String(full))
  // Where it can (Chrome), Esc opens the menu without leaving full screen. Holding
  // it still leaves.
  if (full) navigator.keyboard?.lock?.(['Escape']).catch(console.warn)
  else navigator.keyboard?.unlock?.()
  // Esc leaves full screen without the page hearing of the key, as when it
  // releases the mouse; so does going back on a phone. Open the menu for both.
  if (!full && !leavingFullscreen && game && playing() && game.player.running) {
    releasedAt = performance.now()
    openMenu(true)
  }
  leavingFullscreen = false
})

$('eject').addEventListener('click', function () {
  // Opening the menu saved the game as well, but be sure it's finished.
  const [question, answer] = goesBack ? ['Leave the game?', 'go back'] : ['Choose another game?', 'new game']
  const kept = game.player.canSaveState
    ? 'Your current place is saved to your browser.'
    : "This game can't save your place, only what it saves itself."
  ask(this, question, kept, answer, false, () => save(true).then(leave))
})

// How far back the last page that isn't gpemu is, past any changes to the # since,
// or 0 if there isn't one. Pages can only see the history of their own site, so
// anything before that is another one. (A page in another folder isn't gpemu.)
function stepsBack () {
  if (!window.navigation) return history.length > 1 ? 1 : 0 // older browsers
  const folder = (url) => new URL('.', url).href
  const entries = window.navigation.entries()
  const at = window.navigation.currentEntry.index
  const other = entries.slice(0, at).findLastIndex(({ url }) => !url || folder(url) !== folder(location.href))
  if (other !== -1) return at - other
  return history.length > entries.length ? at + 1 : 0
}

function leave () {
  if (!goesBack) return toStart()
  if (document.fullscreenElement) document.exitFullscreen().catch(console.error)
  stopGame()
  hide(errorScreen)
  hide(menu)
  show(loading)
  // Going back keeps the other page's place. A link that opened a new tab has
  // nothing to go back to, but closing the tab shows the page again. If that isn't
  // allowed, there's the address it came from (often just the site).
  const steps = stepsBack()
  if (steps) {
    history.go(-steps)
  } else {
    window.close()
    if (window.closed) return
    if (!document.referrer) return toStart()
    location.href = document.referrer
  }
  setTimeout(toStart, 2000) // in case that went nowhere
}

// Coming forward again, browsers may show the page as it was left: without a game.
window.addEventListener('pageshow', function (event) {
  if (event.persisted && goesBack && !game) location.reload()
})

function toStart () {
  if (document.fullscreenElement) document.exitFullscreen().catch(console.error)
  stopGame()
  hide(errorScreen)
  hide(menu)
  history.replaceState(null, '', location.pathname)
  goesBack = false
  hide(loading)
  keysHit = 0
  mouseMoved = 0
  offerFreeGame()
  show(draghint)
}

$('delete-and-retry').addEventListener('click', function () {
  const { rom, extension, md5 } = lastGame
  stopGame()
  hide(errorScreen)
  show(loading)
  setSnapshotAside(md5).then(() => playOrFail(rom, extension, lastGame.title))
})

$('download-snapshot').addEventListener('click', function () {
  const { md5, title } = lastGame
  localForage.getItem(md5).then(async function (snapshot) {
    if (snapshot == null) return
    download(await stateOf(snapshot), `${title}.${snapshot.core || 'old'}.state`)
  }).catch(console.error)
})

// Picking a game

chooser.addEventListener('change', function () {
  draghint.classList.remove('hover')
  const file = this.files[0]
  this.value = ''
  load(file)
})

// Chrome and Edge say when the site can be installed, and let us ask. Safari only
// has its own menu for that.
let installOffer = null
window.addEventListener('beforeinstallprompt', function (event) {
  installOffer = event
  show($('install-offer'))
})

$('install').addEventListener('click', function () {
  installOffer.prompt().catch(console.error)
  hide($('install-offer')) // it can only be asked once; the browser offers again if it's turned down
})

window.addEventListener('appinstalled', () => hide($('install-offer')))

// Clicks on these shouldn't open the file picker like the rest of the drop zone.
for (const id of ['about', 'sources', 'help', 'help-text', 'demo']) {
  $(id).addEventListener('click', (event) => event.stopPropagation())
}

// Going back from the free game shouldn't take an extra step.
$('demo').addEventListener('click', function (event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return // opens elsewhere
  event.preventDefault()
  location.replace(this.href)
})

// Enter opens the file picker too. And anyone just hitting keys, or a gamepad's
// buttons, to see what happens gets the free game after ten.
let keysHit = 0
window.addEventListener('keydown', function (event) {
  if (hidden(draghint) || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Enter') {
    if (event.target.closest?.('a, button')) return
    event.preventDefault()
    draghint.click()
  } else if (event.key === '?') {
    if (document.activeElement === $('help')) $('help').blur()
    else $('help').focus({ focusVisible: true }) // which shows its tooltip
  } else if (event.key.length === 1) {
    countPress()
  }
})

function countPress () {
  if (++keysHit < 10) return
  keysHit = 0
  $('demo').click()
}

// So does anyone who keeps moving the mouse about for twelve seconds without
// clicking or dragging anything.
let mouseMoved = 0 // ms spent moving
let lastMove = 0
window.addEventListener('mousemove', function (event) {
  if (hidden(draghint)) return
  const gap = event.timeStamp - lastMove
  lastMove = event.timeStamp
  if (event.target.closest?.('a, .help-text')) return
  if (gap < 200) mouseMoved += gap
  if (mouseMoved > 12000) {
    mouseMoved = 0
    $('demo').click()
  }
})

for (const type of ['mousedown', 'dragover']) {
  window.addEventListener(type, () => { mouseMoved = 0 })
}

draghint.addEventListener('click', function () {
  draghint.classList.add('hover')
  chooser.click()
})

// Stretch the outline's dash pattern (32 on, 18 off) to go round a whole number
// of times, so there's no odd short dash where it starts and ends.
for (const outline of document.querySelectorAll('.outline rect')) {
  new ResizeObserver(function () {
    const repeats = Math.round(outline.getTotalLength() / 50)
    if (repeats > 0) outline.setAttribute('pathLength', repeats * 50)
  }).observe(outline.parentNode)
}

window.addEventListener('drop', function (event) {
  event.preventDefault()
  draghint.classList.remove('hover')
  if (hidden(draghint)) return
  if (event.dataTransfer.files.length > 0) load(event.dataTransfer.files[0])
})

window.addEventListener('dragover', function (event) {
  event.preventDefault()
  if (!hidden(draghint)) draghint.classList.add('hover')
})

window.addEventListener('dragleave', function (event) {
  event.preventDefault()
  draghint.classList.remove('hover')
})

window.addEventListener('focus', () => draghint.classList.remove('hover'))

// Anything uncaught while a game runs usually means the core crashed. Stop it
// so the error doesn't repeat every frame.
window.addEventListener('error', function (event) {
  console.error(event.error || event.message)
  if (game && hidden(errorScreen)) {
    game.player.stop()
    clearInterval(autosaver)
    showError('The game crashed.', { restart: true })
  } else {
    toast('Something went wrong. Check the console for details.')
  }
})
