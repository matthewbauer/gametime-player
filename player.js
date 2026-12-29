// Runs a libretro core (see retro.js) on a canvas: video through WebGL, sound
// through Web Audio, input from the keyboard (via `keys`) and gamepads.
// Started as a port of matthewbauer/x-retro (player.coffee).

import {
  DEVICE_JOYPAD, JOYPAD_DOWN, JOYPAD_LEFT, JOYPAD_RIGHT, JOYPAD_UP, MEMORY_RTC, MEMORY_SAVE_RAM,
  PIXEL_FORMAT_RGB565, PIXEL_FORMAT_XRGB8888
} from './retro.js'

// libretro joypad id -> W3C standard gamepad button index
const BUTTONS = [0, 2, 8, 9, 12, 13, 14, 15, 1, 3, 4, 5, 6, 7, 10, 11]

const LATENCY = 90 // ms of audio to queue
const BUFFER_SIZE = 2480 // frames per audio buffer

const VERTEX_SHADER = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
varying vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position, 0, 1);
  v_texCoord = a_texCoord;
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
  constructor (canvas, core, rom, extension) {
    this.canvas = canvas
    this.core = core
    this.running = false
    this.keys = {} // W3C button index -> pressed, set by the page
    this.pads = []

    this.gl = canvas.getContext('webgl2')
    if (!this.gl) throw new Error('WebGL 2 is not available')
    this.initGL()

    core.onVideo = this.videoRefresh
    core.onAudio = this.audioSampleBatch
    core.onInputPoll = this.inputPoll
    core.onInputState = this.inputState
    core.onAvInfo = (avInfo) => { this.frameTime = 1000 / avInfo.fps }
    core.init()

    if (!core.loadGame(rom, extension)) throw new GameRejected()

    this.frameTime = 1000 / core.avInfo.fps
    this.initAudio(core.avInfo.sampleRate)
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
    if (!data) return
    const gl = this.gl
    // Stretch to the shape the core asks for (NES and SNES pixels aren't square).
    const aspect = this.core.avInfo && this.core.avInfo.geometry.aspectRatio
    const displayWidth = aspect > 0 ? Math.round(height * aspect) : width
    if (this.canvas.width !== displayWidth || this.canvas.height !== height) {
      this.canvas.width = displayWidth
      this.canvas.height = height
      gl.viewport(0, 0, displayWidth, height)
    }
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
    const pads = navigator.getGamepads ? [...navigator.getGamepads()] : []
    if (this.padsHeld) {
      if (pads.some((pad) => pad && pad.buttons.some((button) => button.pressed))) {
        this.pads = []
        return
      }
      this.padsHeld = false
    }
    this.pads = pads
  }

  // Ignore gamepad buttons until they're all let go, so the A press that
  // chose "resume" in the menu doesn't also reach the game.
  ignoreHeldButtons () {
    this.padsHeld = true
  }

  inputState = (port, device, index, id) => {
    if (device !== DEVICE_JOYPAD) return false
    const pad = this.pads[port]
    if (pad) {
      const [x, y] = pad.axes
      if (id === JOYPAD_LEFT && x < -0.5) return true
      if (id === JOYPAD_RIGHT && x > 0.5) return true
      if (id === JOYPAD_UP && y < -0.5) return true
      if (id === JOYPAD_DOWN && y > 0.5) return true
    }
    const button = BUTTONS[id]
    return Boolean((port === 0 && this.keys[button]) || (pad && pad.buttons[button] && pad.buttons[button].pressed))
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
    }
  }

  start () {
    if (this.running) return
    this.running = true
    this.audio.resume().catch(() => {})
    this.then = null
    this.owed = 0
    this.requestID = requestAnimationFrame(this.frame)
  }

  stop () {
    if (!this.running) return
    this.running = false
    cancelAnimationFrame(this.requestID)
    this.audio.suspend().catch(() => {})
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

  saveState () {
    const data = this.core.serialize()
    if (!data) throw new Error("the core couldn't save its state")
    return data
  }

  loadState (data) {
    if (!this.core.unserialize(data)) throw new Error("the core couldn't load this save")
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
    this.audio.close().catch(() => {})
  }
}
