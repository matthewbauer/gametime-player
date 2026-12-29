import SparkMD5 from './vendor/spark-md5.js'
import JSZip from './vendor/jszip.js'
import localForage from './vendor/localforage.js'
import { wrapCore } from './retro.js'
import { Player, GameRejected } from './player.js'
import { getExtension } from './utils.js'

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

$('formats').textContent = Object.keys(settings.extensions).concat('zip').map((ext) => '.' + ext).join(' ')

// Game loading

class CoreDownloadFailed extends Error {}

function showError (message, { deleteSave = false, retry = false } = {}) {
  hide(loading)
  hide(draghint)
  hide(menu)
  hide(overlay)
  hide(menuButton)
  $('error-message').textContent = message
  $('clear-save').classList.toggle('hidden', !deleteSave)
  $('retry').classList.toggle('hidden', !retry)
  show(errorScreen)
}

function stopGame () {
  clearInterval(autosaver)
  if (game) {
    game.player.destroy()
    game.canvas.remove()
    game = null
  }
  overlay.textContent = ''
  document.body.classList.remove('overlay-menu')
}

// Each game has two saves, both keyed by the ROM's MD5:
//   <md5>          a snapshot of the whole emulator, to resume where you left off
//   <md5>.battery  the cartridge's own save memory, written only when it changes
// If a snapshot goes bad, the game can still start from its in-game save.
const batteryKey = (md5) => md5 + '.battery'

function sameBattery (a, b) {
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!a[name] || !b[name] || a[name].length !== b[name].length) return false
    for (let i = 0; i < a[name].length; i++) if (a[name][i] !== b[name][i]) return false
  }
  return true
}

function writeSave () {
  const { md5, player } = game
  const writes = [localForage.setItem(md5, player.saveState())]
  const battery = player.readBattery()
  if (Object.keys(battery).length && !sameBattery(battery, game.battery)) {
    game.battery = battery
    writes.push(localForage.setItem(batteryKey(md5), battery))
  }
  return Promise.all(writes)
}

function autosave () {
  Promise.resolve().then(writeSave).catch(console.error)
}

// Catch the last second before the tab goes away or into the background.
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden' && playing() && game.player.running) autosave()
})

function removeSnapshot (md5) {
  return localForage.removeItem(md5).catch(console.error)
}

function removeAllSaves (md5) {
  return Promise.all([localForage.removeItem(md5), localForage.removeItem(batteryKey(md5))]).catch(console.error)
}

async function play (rom, extension) {
  const name = settings.extensions[extension]
  const md5 = SparkMD5.ArrayBuffer.hash(rom)
  lastGame = { rom, extension, md5 }
  const overlayPath = settings.overlays[name]
  const [createCore, save, battery, buttons] = await Promise.all([
    import(`./vendor/cores/${name}.js`).then((module) => module.default, function (e) {
      throw new CoreDownloadFailed(e.message)
    }),
    localForage.getItem(md5),
    localForage.getItem(batteryKey(md5)),
    overlayPath && 'ontouchstart' in window
      ? fetch(overlayPath + 'index.json').then((response) => response.json()).catch(function (e) {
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
    player = new Player(canvas, wrapCore(createCore()), rom)
    if (battery) player.writeBattery(battery)
    if (save != null) player.loadState(new Uint8Array(save))
  } catch (e) {
    if (player) player.destroy()
    canvas.remove()
    throw e
  }
  game = { canvas, md5, name, player, battery: player.readBattery() }
  if (buttons) createOverlay(buttons, overlayPath)
  hide(loading)
  show(overlay)
  show(menuButton)
  autosaver = setInterval(autosave, 1000)
  game.player.start()
}

function playOrFail (rom, extension) {
  if (!rom) {
    showError("That file doesn't look like a game I can play. Supported: " + $('formats').textContent)
    return
  }
  return play(rom, extension).catch(function (e) {
    console.error(e)
    if (e instanceof GameRejected) {
      showError("That game didn't load. The file might be damaged, or it's for a different system.")
    } else if (e instanceof CoreDownloadFailed) {
      showError("Couldn't download the emulator for this game. Check your connection and try again.", { retry: true })
    } else {
      showError("The game couldn't be started.", { deleteSave: true })
    }
  })
}

async function unzip (buffer) {
  const zip = await JSZip.loadAsync(buffer)
  for (const file of zip.file(/.*/)) {
    const extension = getExtension(file.name)
    if (settings.extensions[extension]) {
      return { rom: await file.async('uint8array'), extension }
    }
  }
  return { rom: null }
}

function loadData (filename, buffer) {
  hide(draghint)
  show(loading)
  const extension = getExtension(filename)
  let found
  if (extension === 'zip') {
    found = unzip(buffer).catch(function (e) {
      console.error(e)
      return { rom: null }
    })
  } else {
    found = Promise.resolve({ rom: settings.extensions[extension] ? buffer : null, extension })
  }
  return found.then(({ rom, extension }) => playOrFail(rom, extension))
}

function load (file) {
  if (!(file instanceof Blob)) return
  hide(draghint)
  show(loading)
  const reader = new FileReader()
  reader.addEventListener('load', () => loadData(file.name, new Uint8Array(reader.result)))
  reader.addEventListener('error', () => showError("Couldn't read that file."))
  reader.readAsArrayBuffer(file)
}

function loadFromUrl (url, filename) {
  hide(draghint)
  show(loading)
  fetch(url)
    .then(function (response) {
      if (!response.ok) throw new Error(response.status + ' ' + response.statusText)
      return response.arrayBuffer()
    })
    .then((buffer) => loadData(filename, new Uint8Array(buffer)))
    .catch(function (e) {
      console.error(e)
      showError("Couldn't download " + filename + '.')
    })
}

if (location.search.length > 1) {
  let url = location.search.substr(1)
  const filename = url.split('/').pop()
  if (settings.urlPrefix && url.startsWith('http')) {
    url = settings.urlPrefix + url
  }
  loadFromUrl(url, filename)
} else {
  hide(loading)
  show(draghint)
}

if (navigator.serviceWorker) {
  navigator.serviceWorker.register('worker.js')
}

// Input

function onkey (event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (!game || !game.player.running || !settings.keys.hasOwnProperty(event.which)) return
  game.player.keys[settings.keys[event.which]] = event.type === 'keydown'
  event.preventDefault()
}

window.addEventListener('keydown', onkey)
window.addEventListener('keyup', onkey)

// Key-ups that happen while paused or in another window never reach onkey, so
// forget what was held rather than leave buttons stuck down.
function releaseKeys () {
  if (game) game.player.keys = {}
}

window.addEventListener('blur', releaseKeys)

// Browsers keep audio off until the page gets a click or key press, and
// dropping a file doesn't count.
for (const type of ['keydown', 'pointerdown', 'touchend']) {
  window.addEventListener(type, function () {
    if (game && game.player.running && game.player.audio.state === 'suspended') game.player.audio.resume().catch(() => {})
  })
}

function createOverlay (buttons, prefix) {
  buttons.forEach(function (button) {
    let el
    if (button.src) {
      el = document.createElement('img')
      el.setAttribute('src', prefix + button.src)
      el.draggable = false
      // The overlay's own menu icon has no button id; it opens our menu and
      // replaces the ⋯ button, which would otherwise cover the R button.
      if (button.src === 'rgui.png') {
        el.style.cursor = 'pointer'
        el.addEventListener('click', function (event) {
          event.stopPropagation()
          openMenu()
        })
        document.body.classList.add('overlay-menu')
      }
    } else {
      el = document.createElement('div')
    }
    el.style['z-index'] = 1
    el.style.position = 'absolute'
    el.style.transform = 'translate(-50%, -50%)'
    el.style.left = 100 * button.x + '%'
    el.style.top = 100 * button.y + '%'
    el.style.width = 100 * button.width + '%'
    el.style.height = 100 * button.height + '%'
    if (button.circle) {
      el.style['border-radius'] = '100%'
    }
    if (button.id != null) {
      el.style['z-index'] = 2
      // A button stays down until every finger (or the mouse) on it lets go.
      const pointers = new Set()
      el.addEventListener('pointerdown', function (event) {
        event.preventDefault()
        pointers.add(event.pointerId)
        if (game) game.player.keys[button.id] = true
        el.setPointerCapture(event.pointerId)
      })
      const release = function (event) {
        pointers.delete(event.pointerId)
        if (game && pointers.size === 0) game.player.keys[button.id] = false
      }
      el.addEventListener('pointerup', release)
      el.addEventListener('pointercancel', release)
      // A long press fires contextmenu, which would otherwise open our menu.
      el.addEventListener('contextmenu', function (event) {
        event.preventDefault()
        event.stopPropagation()
      })
    }
    overlay.appendChild(el)
  })
}

// Menu

function openMenu () {
  game.player.stop()
  releaseKeys()
  hide(overlay)
  hide(menuButton)
  show(menu)
}

function resume () {
  hide(menu)
  show(overlay)
  show(menuButton)
  game.player.start()
}

function toggleMenu () {
  if (hidden(menu)) openMenu()
  else resume()
}

window.addEventListener('contextmenu', function (event) {
  if (playing()) {
    event.preventDefault()
    toggleMenu()
  }
})

window.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && playing()) {
    event.preventDefault()
    toggleMenu()
  }
})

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
$('reset').addEventListener('click', reset)

$('delete-save').addEventListener('click', function () {
  const { rom, extension, md5 } = lastGame
  hide(menu)
  show(loading)
  stopGame()
  removeAllSaves(md5).then(() => playOrFail(rom, extension))
})

$('mute').addEventListener('click', function () {
  game.player.muted = !game.player.muted
  this.textContent = game.player.muted ? 'unmute' : 'mute'
  resume()
})

$('save').addEventListener('click', function () {
  const blob = new Blob([game.player.saveState()], { type: 'application/octet-stream' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = game.md5 + '.' + game.name + '.sav'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
})

$('load').addEventListener('click', () => savechooser.click())

savechooser.addEventListener('change', function () {
  const file = this.files[0]
  this.value = ''
  if (!file) return
  const reader = new FileReader()
  reader.addEventListener('load', function () {
    try {
      game.player.loadState(new Uint8Array(reader.result))
      resume()
    } catch (e) {
      console.error(e)
      toast("That save file didn't work with this game.")
    }
  })
  reader.readAsArrayBuffer(file)
})

// Error screen

$('retry').addEventListener('click', function () {
  stopGame()
  hide(errorScreen)
  show(loading)
  playOrFail(lastGame.rom, lastGame.extension)
})

$('try-another').addEventListener('click', function () {
  stopGame()
  hide(errorScreen)
  history.replaceState(null, '', location.pathname)
  show(draghint)
})

$('delete-and-retry').addEventListener('click', function () {
  const { rom, extension, md5 } = lastGame
  stopGame()
  hide(errorScreen)
  show(loading)
  removeSnapshot(md5).then(() => playOrFail(rom, extension))
})

// Picking a game

chooser.addEventListener('change', function () {
  draghint.classList.remove('hover')
  const file = this.files[0]
  this.value = ''
  load(file)
})

draghint.addEventListener('click', function () {
  draghint.classList.add('hover')
  chooser.click()
})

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
    showError('The game crashed.', { deleteSave: true })
  } else {
    toast('Something went wrong. Check the console for details.')
  }
})
