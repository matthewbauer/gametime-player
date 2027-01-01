// Runs a libretro core (see retro.js) on a canvas: video through WebGL, sound
// through Web Audio, input from the keyboard (via `keys`), gamepads, and a
// mouse or touch screen (via `pointer` and `mouse`).
// Started as a port of matthewbauer/x-retro (player.coffee).

import {
  HW_FRAME, DEVICE_JOYPAD, JOYPAD_A, JOYPAD_B, JOYPAD_DOWN, JOYPAD_L, JOYPAD_LEFT, JOYPAD_R, JOYPAD_RIGHT, JOYPAD_START, JOYPAD_UP, MEMORY_RTC, MEMORY_SAVE_RAM, MEMORY_SYSTEM_RAM,
  PIXEL_FORMAT_RGB565, PIXEL_FORMAT_XRGB8888,
  DEVICE_ANALOG, DEVICE_MOUSE, MOUSE_X, MOUSE_Y, MOUSE_LEFT, MOUSE_RIGHT, MOUSE_MIDDLE, MOUSE_WHEELUP, MOUSE_WHEELDOWN,
  DEVICE_LIGHTGUN, LIGHTGUN_TRIGGER, LIGHTGUN_AUX_A, LIGHTGUN_AUX_B, LIGHTGUN_START,
  LIGHTGUN_SCREEN_X, LIGHTGUN_SCREEN_Y, LIGHTGUN_IS_OFFSCREEN, LIGHTGUN_RELOAD,
  DEVICE_POINTER, POINTER_X, POINTER_Y, POINTER_PRESSED, POINTER_COUNT
} from './retro.js'

// libretro joypad id -> W3C standard gamepad button index
const BUTTONS = [0, 2, 8, 9, 12, 13, 14, 15, 1, 3, 4, 5, 6, 7, 10, 11]

// Keys (in `keys`, like button numbers) that push a stick all the way:
// [stick][axis] -> [negative, positive].
const STICK_KEYS = [
  [['left-stick-left', 'left-stick-right'], ['left-stick-up', 'left-stick-down']],
  [['right-stick-left', 'right-stick-right'], ['right-stick-up', 'right-stick-down']]
]

const LATENCY = 90 // ms of audio to queue
const BUFFER_SIZE = 2480 // frames per audio buffer

// u_rotation turns the picture counter-clockwise by that many quarter turns
// (arcade games made for an upright screen ask for this).
const VERTEX_SHADER = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
uniform int u_rotation;
varying vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position, 0, 1);
  vec2 t = a_texCoord - 0.5;
  for (int i = 0; i < 3; i++) {
    if (i < u_rotation) t = vec2(t.y, -t.x);
  }
  v_texCoord = t + 0.5;
}`

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D u_image;
uniform bool u_bgr;
varying vec2 v_texCoord;
void main() {
  vec4 color = texture2D(u_image, v_texCoord);
  gl_FragColor = vec4(u_bgr ? color.bgr : color.rgb, 1.0);
}`

export class GameRejected extends Error {
  constructor () {
    super('the core rejected this game')
  }
}

export class Player {
  constructor (canvas, core, rom, extension, title) {
    this.canvas = canvas
    this.core = core
    this.running = false
    this.keys = {} // W3C button index -> pressed, set by the page
    this.pads = []
    this.stick = { x: 0, y: 0 } // the left stick on a touch screen, -1 to 1
    // Also set by the page. `pointer` is where on the picture the mouse or
    // finger is, from -1 to 1 across (`outside` if it's beside it); `mouse` adds up movement (in game
    // pixels) and wheel clicks until the core next polls.
    this.pointer = { x: 0, y: 0, down: false, outside: false }
    this.mouse = { buttons: 0, dx: 0, dy: 0, wheel: 0 }
    this.mouseFrame = { dx: 0, dy: 0, wheel: 0 }
    this.usesPointer = false // whether the core has asked about a mouse, pointer or gun with a second button
    this.isPico = false // set by the page
    this.usesGun = false // whether it has asked about a light gun
    this.hasMouse = false // whether a mouse is plugged in instead of the first gamepad
    this.usesSticks = false // whether it has asked about analog sticks
    this.rumble = [] // for each port: the motors' strength, and what the gamepad was last told

    core.onVideo = this.videoRefresh
    core.onAudio = this.audioSampleBatch
    core.onInputPoll = this.inputPoll
    core.onInputState = this.inputState
    core.onRumble = this.setRumble
    core.onAvInfo = (avInfo) => {
      this.frameTime = 1000 / avInfo.fps
      if (core.hwRender) this.sizeHwCanvas()
    }
    core.init()

    if (!core.loadGame(rom, extension, title)) throw new GameRejected()

    // Most cores hand over finished frames, which we draw. Some (N64) draw
    // with WebGL themselves, straight onto the canvas.
    if (core.hwRender) {
      this.sizeHwCanvas()
      core.startHwRender(canvas)
    } else {
      this.gl = canvas.getContext('webgl2')
      if (!this.gl) throw new Error('WebGL 2 is not available')
      this.initGL()
    }

    this.frameTime = 1000 / core.avInfo.fps
    this.initAudio(core.avInfo.sampleRate)
  }

  // Plugs in another controller, for games that can't be played with a
  // gamepad. `device` is a libretro device, or a core's own variant of one (the
  // kind of device is its low byte). With a mouse, A and B work as its left and
  // right buttons, so a phone can hold a button while a finger on the picture
  // moves the mouse. `cursor` says where the game keeps its mouse cursor, if
  // known (see placeCursor).
  plugIn (port, device, cursor) {
    this.cursor = cursor
    if ((device & 0xFF) === DEVICE_MOUSE) this.hasMouse = true
    this.core.setControllerPortDevice(port, device)
  }

  // Puts the game's own mouse cursor where the finger is. A mouse only says how
  // far it moved, so without this a finger drags the cursor along from wherever
  // it was. The game keeps each of x and y in memory as 16-bit numbers, in
  // pixels, along with the lowest and highest it allows: `cursor` is
  // { x: [address, lowest's address, highest's address], y: the same }.
  placeCursor () {
    if (!this.cursor) return
    const memory = this.core.memory(MEMORY_SYSTEM_RAM)
    if (!memory.length) return
    const view = new DataView(memory.buffer, memory.byteOffset, memory.length)
    const { baseWidth, baseHeight } = this.core.avInfo.geometry
    for (const [axis, size] of [['x', baseWidth], ['y', baseHeight]]) {
      const [at, lowest, highest] = this.cursor[axis]
      let low = view.getInt16(lowest, true)
      let high = view.getInt16(highest, true)
      // Mario Paint has none on its title screen.
      if (low >= high) [low, high] = [-1, size]
      // The game ignores a movement that would pass a limit, so stay inside.
      const position = Math.round((this.pointer[axis] + 1) / 2 * (size - 1))
      view.setInt16(at, Math.max(low + 1, Math.min(high - 1, position)), true)
    }
  }

  // A core drawing with WebGL draws at the size it reports.
  sizeHwCanvas () {
    const { baseWidth, baseHeight } = this.core.avInfo.geometry
    if (baseWidth > 0 && baseHeight > 0) {
      this.canvas.width = baseWidth
      this.canvas.height = baseHeight
    }
  }

  initGL () {
    const gl = this.gl
    const program = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    gl.useProgram(program)

    const quad = (name, points) => {
      const location = gl.getAttribLocation(program, name)
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW)
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
    }
    quad('a_position', [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1])
    quad('a_texCoord', [0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1])
    this.bgrLocation = gl.getUniformLocation(program, 'u_bgr')
    this.rotationLocation = gl.getUniformLocation(program, 'u_rotation')

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  }

  initAudio (sampleRate) {
    this.audio = new AudioContext()
    const count = Math.max(2, Math.floor(LATENCY * sampleRate / (1000 * BUFFER_SIZE)))
    this.buffers = []
    for (let i = 0; i < count; i++) {
      this.buffers.push(this.audio.createBuffer(2, BUFFER_SIZE, sampleRate))
    }
    this.bufIndex = 0 // buffers before this one are queued
    this.bufOffset = 0 // frames already written into buffers[bufIndex]
    this.left = new Float32Array(BUFFER_SIZE)
    this.right = new Float32Array(BUFFER_SIZE)
    this.destination = this.audio.createGain()
    this.destination.connect(this.audio.destination)
  }

  videoRefresh = (data, width, height, pitch, pixelFormat) => {
    if (!data || data === HW_FRAME) return // nothing new, or already on the canvas
    const gl = this.gl
    // Stretch to the shape the core asks for (NES and SNES pixels aren't
    // square). The aspect ratio is for the picture before any rotation.
    const aspect = this.core.avInfo && this.core.avInfo.geometry.aspectRatio
    const displayWidth = aspect > 0 ? Math.round(height * aspect) : width
    const rotation = this.core.rotation
    const [canvasWidth, canvasHeight] = rotation % 2 ? [height, displayWidth] : [displayWidth, height]
    if (this.canvas.width !== canvasWidth || this.canvas.height !== canvasHeight) {
      this.canvas.width = canvasWidth
      this.canvas.height = canvasHeight
      gl.viewport(0, 0, canvasWidth, canvasHeight)
    }
    gl.uniform1i(this.rotationLocation, rotation)
    let format, type, pixels, bgr = false
    switch (pixelFormat) {
      case PIXEL_FORMAT_XRGB8888:
        // Little-endian XRGB is B, G, R, X in memory; the shader swaps it back.
        format = gl.RGBA
        type = gl.UNSIGNED_BYTE
        pixels = data
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pitch / 4)
        bgr = true
        break
      case PIXEL_FORMAT_RGB565:
        format = gl.RGB
        type = gl.UNSIGNED_SHORT_5_6_5
        pixels = new Uint16Array(data.buffer, data.byteOffset, data.length / 2)
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pitch / 2)
        break
      default: { // 0RGB1555, which WebGL can't read directly: shift to RGBA5551
        format = gl.RGBA
        type = gl.UNSIGNED_SHORT_5_5_5_1
        const source = new Uint16Array(data.buffer, data.byteOffset, data.length / 2)
        if (!this.converted || this.converted.length !== source.length) {
          this.converted = new Uint16Array(source.length)
        }
        for (let i = 0; i < source.length; i++) this.converted[i] = (source[i] << 1) | 1
        pixels = this.converted
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pitch / 2)
      }
    }
    gl.uniform1i(this.bgrLocation, bgr)
    gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, format, type, pixels)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
  }

  // samples: interleaved left/right 16-bit PCM
  audioSampleBatch = (samples, frames) => {
    const now = this.audio.currentTime
    while (this.bufIndex > 0 && this.buffers[0].endTime <= now) {
      this.buffers.push(this.buffers.shift())
      this.bufIndex--
    }
    let count = 0
    while (count < frames && this.bufIndex < this.buffers.length) {
      const buffer = this.buffers[this.bufIndex]
      const fill = Math.min(BUFFER_SIZE - this.bufOffset, frames - count)
      for (let i = 0; i < fill; i++) {
        this.left[i] = samples[(count + i) * 2] / 0x8000
        this.right[i] = samples[(count + i) * 2 + 1] / 0x8000
      }
      buffer.copyToChannel(this.left.subarray(0, fill), 0, this.bufOffset)
      buffer.copyToChannel(this.right.subarray(0, fill), 1, this.bufOffset)
      this.bufOffset += fill
      count += fill
      if (this.bufOffset === BUFFER_SIZE) {
        const previous = this.bufIndex > 0 ? this.buffers[this.bufIndex - 1].endTime : 0
        const start = Math.max(previous, now)
        buffer.endTime = start + buffer.duration
        const source = this.audio.createBufferSource()
        source.buffer = buffer
        source.connect(this.destination)
        source.start(start)
        this.bufIndex++
        this.bufOffset = 0
      }
    }
  }

  inputPoll = () => {
    // Whole pixels go to the core now; the fractions wait for the next frame.
    const { mouse } = this
    this.mouseFrame = { dx: Math.trunc(mouse.dx), dy: Math.trunc(mouse.dy), wheel: mouse.wheel }
    mouse.dx -= this.mouseFrame.dx
    mouse.dy -= this.mouseFrame.dy
    mouse.wheel = 0
    if (this.isPico) this.turnPages()
    const pads = navigator.getGamepads ? [...navigator.getGamepads()] : []
    this.sendRumble(pads)
    if (this.padsHeld) {
      if (pads.some((pad) => pad && pad.buttons.some((button) => button.pressed))) {
        this.pads = []
        return
      }
      this.padsHeld = false
    }
    this.pads = pads
  }

  setRumble = (port, effect, strength) => {
    const motors = this.rumble[port] ??= { now: [0, 0], peak: [0, 0], sent: 0, on: false }
    motors.now[effect] = strength / 0xffff
    motors.peak[effect] = Math.max(motors.peak[effect], motors.now[effect])
  }

  // Games switch the motor on and off as fast as every frame, which is too much
  // for a gamepad. Tell it ten times a second, going by the strongest since the last
  // time, with effects long enough to run into each other.
  sendRumble (pads) {
    const now = performance.now()
    this.rumble.forEach(function (motors, port) {
      if (now - motors.sent < 100) return
      const [strongMagnitude, weakMagnitude] = motors.peak
      const on = strongMagnitude > 0 || weakMagnitude > 0
      motors.peak = [...motors.now]
      if (!on && !motors.on) return
      motors.sent = now
      motors.on = on
      const actuator = pads[port]?.vibrationActuator
      const done = on ? actuator?.playEffect?.('dual-rumble', { duration: 200, strongMagnitude, weakMagnitude }) : actuator?.reset?.()
      done?.catch(() => {}) // not every gamepad has motors
    })
  }

  stopRumble () {
    const pads = navigator.getGamepads ? navigator.getGamepads() : []
    this.rumble.forEach((motors, port) => { if (motors.on) pads[port]?.vibrationActuator?.reset?.()?.catch(() => {}) })
    this.rumble = []
  }

  // Ignore gamepad buttons until they're all let go, so the A press that
  // chose "resume" in the menu doesn't also reach the game.
  ignoreHeldButtons () {
    this.padsHeld = true
  }

  inputState = (port, device, index, id) => {
    if (device === DEVICE_MOUSE || device === DEVICE_POINTER) {
      // Only the first player has a mouse. (Nestopia asks about the second's in
      // every game, which shouldn't cost the page its right-click menu.)
      if (port === 0) this.usesPointer = true
      return port === 0 ? this.pointerState(device, index, id) : 0
    }
    if (device === DEVICE_LIGHTGUN) {
      this.usesGun = true
      if (id === LIGHTGUN_AUX_A) this.usesPointer = true // the right button does that
      return this.gunState(id) // whichever port the gun is in
    }
    if (device === DEVICE_ANALOG) {
      this.usesSticks = true
      return this.stickState(port, index, id)
    }
    if (device !== DEVICE_JOYPAD) return false
    const pad = this.pads[port]
    // For cores without sticks, the left stick works the D-pad too.
    if (pad && !this.usesSticks) {
      const [x, y] = pad.axes
      if (id === JOYPAD_LEFT && x < -0.5) return true
      if (id === JOYPAD_RIGHT && x > 0.5) return true
      if (id === JOYPAD_UP && y < -0.5) return true
      if (id === JOYPAD_DOWN && y > 0.5) return true
    }
    const button = BUTTONS[id]
    return Boolean((port === 0 && this.keys[button]) || (pad && pad.buttons[button] && pad.buttons[button].pressed))
  }

  stickState (port, index, id) {
    if (index > 1 || id > 1) return 0 // only the two sticks, not analog buttons
    const pad = this.pads[port]
    let value = (pad && pad.axes[index * 2 + id]) || 0
    if (port === 0) {
      if (index === 0) value += id === 0 ? this.stick.x : this.stick.y
      const [negative, positive] = STICK_KEYS[index][id]
      if (this.keys[negative]) value -= 1
      if (this.keys[positive]) value += 1
    }
    return Math.round(Math.max(-1, Math.min(1, value)) * 0x7fff)
  }

  pointerState (device, index, id) {
    const { pointer, mouse, mouseFrame } = this
    if (device === DEVICE_POINTER) {
      if (index > 0) return 0 // one finger only
      switch (id) {
        case POINTER_X: return Math.round(pointer.x * 0x7fff)
        case POINTER_Y: return Math.round(this.penY(pointer.y) * 0x7fff)
        case POINTER_PRESSED: return pointer.down ? 1 : 0
        case POINTER_COUNT: return pointer.down ? 1 : 0
      }
      return 0
    }
    switch (id) {
      case MOUSE_X: return mouseFrame.dx
      case MOUSE_Y: return mouseFrame.dy
      case MOUSE_LEFT: return (mouse.buttons & 1) || this.mouseButtonOnPad(JOYPAD_A)
      case MOUSE_RIGHT: return ((mouse.buttons >> 1) & 1) || (this.isPico ? this.padButton(JOYPAD_A) : this.mouseButtonOnPad(JOYPAD_B))
      case MOUSE_MIDDLE: return (mouse.buttons >> 2) & 1
      case MOUSE_WHEELUP: return mouseFrame.wheel < 0 ? 1 : 0
      case MOUSE_WHEELDOWN: return mouseFrame.wheel > 0 ? 1 : 0
    }
    return 0
  }

  // Genesis Plus GX turns a Pico's pages with the mouse wheel. L and R do too, once
  // for each press.
  turnPages () {
    const [back, on] = [this.padButton(JOYPAD_L), this.padButton(JOYPAD_R)]
    if (back && !this.pageKeys?.back) this.mouseFrame.wheel = -1
    if (on && !this.pageKeys?.on) this.mouseFrame.wheel = 1
    this.pageKeys = { back, on }
  }

  // A Pico's pen works on a pad 251 steps tall, and games draw their cursor one
  // pixel down for each. Genesis Plus GX spreads the pad over the whole picture,
  // which is shorter, so the cursor would end up below the pointer.
  penY (y) {
    if (!this.isPico) return y
    return (y + 1) * this.canvas.height / 251 - 1
  }

  padButton (id) {
    return this.inputState(0, DEVICE_JOYPAD, 0, id) ? 1 : 0
  }

  mouseButtonOnPad (id) {
    return this.hasMouse ? this.padButton(id) : 0
  }

  // A light gun aims where the mouse or finger is. Its other buttons are on the
  // gamepad (and the right mouse button), for touch screens.
  gunState (id) {
    const { pointer, mouse } = this
    const trigger = mouse.buttons & 1
    switch (id) {
      case LIGHTGUN_SCREEN_X: return Math.round(pointer.x * 0x7fff)
      case LIGHTGUN_SCREEN_Y: return Math.round(pointer.y * 0x7fff)
      case LIGHTGUN_IS_OFFSCREEN: return pointer.outside ? 1 : 0
      case LIGHTGUN_TRIGGER: return trigger
      case LIGHTGUN_RELOAD: return pointer.outside ? trigger : 0
      case LIGHTGUN_AUX_A: return ((mouse.buttons >> 1) & 1) || this.padButton(JOYPAD_A)
      case LIGHTGUN_AUX_B: return this.padButton(JOYPAD_B)
      case LIGHTGUN_START: return this.padButton(JOYPAD_START)
    }
    return 0
  }

  // Runs as many emulated frames as real time calls for. Usually that's one
  // per screen refresh, but WonderSwan (75 fps) and Pokémon Mini (72 fps) need
  // more than one on a 60 Hz screen, and a 120 Hz screen needs fewer.
  frame = (now) => {
    this.requestID = requestAnimationFrame(this.frame)
    if (this.then === null) this.then = now
    this.owed += now - this.then
    this.then = now
    // After a stall (a slow frame, the tab in the background) don't race to
    // catch up; just carry on.
    if (this.owed > 4 * this.frameTime) this.owed = this.frameTime
    while (this.owed >= this.frameTime) {
      this.owed -= this.frameTime
      this.core.run()
      this.ranOnce = true
    }
  }

  start () {
    if (this.running) return
    this.running = true
    this.wakeAudio()
    this.keepAwake()
    this.then = null
    this.owed = 0
    this.requestID = requestAnimationFrame(this.frame)
  }

  // Browsers keep audio off until the page gets a click or key press, and iOS
  // stops it ("interrupted", not "suspended") for calls, locking the phone or
  // switching apps, and doesn't always start it again.
  wakeAudio () {
    if (this.running && this.audio.state !== 'running') this.audio.resume().catch(() => {})
  }

  stop () {
    if (!this.running) return
    this.running = false
    cancelAnimationFrame(this.requestID)
    this.stopRumble()
    this.audio.suspend().catch(() => {})
    this.wakeLock?.release().catch(() => {})
    this.wakeLock = null
  }

  // Playing with a gamepad may not count as using a phone, whose screen would go
  // dark. Browsers let go of this when the page is hidden, and can say no, so the
  // page asks again along with wakeAudio.
  async keepAwake () {
    if (!this.running || !navigator.wakeLock || this.askingToWake || this.wakeLock?.released === false) return
    this.askingToWake = true
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (this.running) this.wakeLock = lock
      else await lock.release()
    } catch (e) {
      // The battery is low, say.
    } finally {
      this.askingToWake = false
    }
  }

  reset () {
    this.core.reset()
  }

  get muted () {
    return this.destination.gain.value === 0
  }

  set muted (muted) {
    this.destination.gain.value = muted ? 0 : 1
  }

  // Game & Watch can't.
  get canSaveState () {
    return this.core.stateSize() > 0
  }

  saveState () {
    const data = this.core.serialize()
    if (!data) throw new Error("the core couldn't save its state")
    return data
  }

  loadState (data) {
    if (this.core.unserialize(data)) return
    // Some cores (N64) can't take a state until they've run: try again after
    // a frame. The frame itself is overwritten by the state.
    if (!this.ranOnce) {
      this.core.run()
      this.ranOnce = true
      if (this.core.unserialize(data)) return
    }
    throw new Error("the core couldn't load this save")
  }

  // The cartridge's battery-backed memory (the game's own save) and its
  // clock, for the games that have them: { sram, rtc }, as copies.
  readBattery () {
    const battery = {}
    for (const [name, id] of [['sram', MEMORY_SAVE_RAM], ['rtc', MEMORY_RTC]]) {
      const memory = this.core.memory(id)
      if (memory.length) battery[name] = memory.slice()
    }
    return battery
  }

  writeBattery (battery) {
    for (const [name, id] of [['sram', MEMORY_SAVE_RAM], ['rtc', MEMORY_RTC]]) {
      const memory = this.core.memory(id)
      const saved = battery[name]
      if (saved && saved.length === memory.length) memory.set(saved)
    }
  }

  destroy () {
    this.stop()
    this.core.stopHwRender()
    this.audio.close().catch(() => {})
  }
}
