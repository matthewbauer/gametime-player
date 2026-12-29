const sparkmd5 = require('sparkmd5')
const JSZip = require('jszip')
const localForage = require('localforage')
require('x-retro')

const settings = require('./settings.json!')
const utils = require('./utils')

const $ = (id) => document.getElementById(id)
const draghint = $('draghint')
const loading = $('loading')
const errorScreen = $('error')
const overlay = $('overlay')
const menu = $('menu')
const menuButton = $('menu-button')
const chooser = $('chooser')
const savechooser = $('savechooser')

let retro = null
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

const playing = () => retro && retro.player && hidden(errorScreen)

$('formats').textContent = Object.keys(settings.extensions).concat('zip').map((ext) => '.' + ext).join(' ')

// Game loading

function showError (message, canDeleteSave) {
  hide(loading)
  hide(draghint)
  hide(menu)
  hide(overlay)
  hide(menuButton)
  $('error-message').textContent = message
  $('clear-save').classList.toggle('hidden', !canDeleteSave)
  show(errorScreen)
}

function stopGame () {
  clearInterval(autosaver)
  window.removeEventListener('keydown', onkey)
  window.removeEventListener('keyup', onkey)
  if (retro) {
    if (retro.player && retro.running) retro.stop()
    retro.remove()
  }
  overlay.textContent = ''
}

function writeSave () {
  return Promise.resolve()
    .then(() => localForage.setItem(retro.md5, new Uint8Array(retro.core.serialize())))
    .catch(console.error)
}

function removeSave () {
  return localForage.removeItem(retro.md5).catch(console.error)
}

function play (rom, extension) {
  return Promise.resolve().then(function () {
    if (!rom) throw new Error('no rom!')
    lastGame = { rom, extension }
    window.retro = retro = document.createElement('canvas', 'x-retro')
    document.body.appendChild(retro)
    retro.md5 = sparkmd5.ArrayBuffer.hash(rom)
    retro.name = settings.extensions[extension]
    const overlayPath = settings.overlays[retro.name]
    return Promise.all([
      System.import(retro.name),
      localForage.getItem(retro.md5),
      overlayPath && 'ontouchstart' in window ? System.import(overlayPath + 'index.json!') : undefined
    ]).then(function ([core, save, buttons]) {
      if (buttons) createOverlay(buttons, overlayPath)
      retro.core = core
      retro.game = rom
      if (save != null) core.unserialize(new Uint8Array(save))
      core.set_input_poll(function () {
        const gamepads = navigator.getGamepads ? navigator.getGamepads() : null
        if (gamepads && gamepads[0]) retro.player.inputs = gamepads
      })
      retro.player.inputs = [{ buttons: {} }]
      retro.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false })
      hide(loading)
      show(overlay)
      show(menuButton)
      autosaver = setInterval(writeSave, 1000)
      window.addEventListener('keydown', onkey)
      window.addEventListener('keyup', onkey)
      retro.start()
    })
  }).catch(function (e) {
    console.error(e)
    if (!rom) {
      showError("That file doesn't look like a game I can play. Supported: " + $('formats').textContent)
    } else {
      showError("The game couldn't be started.", true)
    }
  })
}

async function unzip (buffer) {
  const zip = await JSZip.loadAsync(buffer)
  for (const file of zip.file(/.*/)) {
    const extension = utils.getExtension(file.name)
    if (settings.extensions[extension]) {
      return { rom: await file.async('uint8array'), extension }
    }
  }
  return { rom: null, extension: 'zip' }
}

function loadData (filename, buffer) {
  hide(draghint)
  show(loading)
  const extension = utils.getExtension(filename)
  let found
  if (extension === 'zip') {
    found = unzip(buffer).catch(function (e) {
      console.error(e)
      return { rom: null }
    })
  } else {
    found = Promise.resolve({ rom: settings.extensions[extension] ? buffer : null, extension })
  }
  return found.then(({ rom, extension }) => play(rom, extension))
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
  window.url = location.search.substr(1)
  window.filename = window.url.split('/').pop()
  if (settings.urlPrefix && window.url.startsWith('http')) {
    window.url = settings.urlPrefix + window.url
  }
}

if (window.url && window.filename) {
  loadFromUrl(window.url, window.filename)
} else {
  hide(loading)
  show(draghint)
}

if (navigator.serviceWorker) {
  navigator.serviceWorker.register('worker.js')
}

// Input

function setButton (id, pressed) {
  const buttons = retro.player.inputs[0].buttons
  if (buttons[id] == null) buttons[id] = {}
  buttons[id].pressed = pressed
}

function onkey (event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (!retro.running || !settings.keys.hasOwnProperty(event.which)) return
  setButton(settings.keys[event.which], event.type === 'keydown')
  event.preventDefault()
}

function createOverlay (buttons, prefix) {
  buttons.forEach(function (button) {
    let el
    if (button.src) {
      el = document.createElement('img')
      el.setAttribute('src', prefix + button.src)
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
      const press = function (event) {
        if (retro.player) {
          setButton(button.id, event.type === 'mousedown' || event.type === 'touchstart')
          event.preventDefault()
        }
      }
      for (const type of ['mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend']) {
        el.addEventListener(type, press, { passive: false })
      }
    }
    overlay.appendChild(el)
  })
}

// Menu

function openMenu () {
  if (retro.running) retro.stop()
  hide(overlay)
  hide(menuButton)
  show(menu)
}

function resume () {
  hide(menu)
  show(overlay)
  show(menuButton)
  if (!retro.running) retro.start()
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
  if (retro.running) retro.stop()
  retro.core.reset()
  resume()
}

$('resume').addEventListener('click', resume)
$('reset').addEventListener('click', reset)

$('delete-save').addEventListener('click', function () {
  removeSave().then(reset)
})

$('mute').addEventListener('click', function () {
  const gain = retro.player.destination.gain
  const muted = gain.value === 0
  gain.value = muted ? 1 : 0
  this.textContent = muted ? 'mute' : 'unmute'
  resume()
})

$('save').addEventListener('click', function () {
  const blob = new Blob([new Uint8Array(retro.core.serialize())], { type: 'application/octet-stream' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = retro.md5 + '.' + retro.name + '.sav'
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
      retro.core.unserialize(new Uint8Array(reader.result))
      resume()
    } catch (e) {
      console.error(e)
      toast("That save file didn't work with this game.")
    }
  })
  reader.readAsArrayBuffer(file)
})

// Error screen

$('try-another').addEventListener('click', function () {
  stopGame()
  retro = window.retro = null
  hide(errorScreen)
  history.replaceState(null, '', location.pathname)
  show(draghint)
})

$('delete-and-retry').addEventListener('click', function () {
  const { rom, extension } = lastGame
  removeSave().then(function () {
    stopGame()
    hide(errorScreen)
    show(loading)
    play(rom, extension)
  })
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
  if (retro && retro.player && hidden(errorScreen)) {
    if (retro.running) retro.stop()
    clearInterval(autosaver)
    showError('The game crashed.', true)
  } else {
    toast('Something went wrong. Check the console for details.')
  }
})
