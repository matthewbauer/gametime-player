// Runs a libretro core on a canvas: video through WebGL, sound through Web
// Audio, input from the keyboard (via `keys`) and gamepads.
// Ported from matthewbauer/x-retro (player.coffee).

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
  constructor (canvas, core, rom) {
    this.canvas = canvas
    this.core = core
    this.running = false
    this.keys = {} // W3C button index -> pressed, set by the page
    this.pads = []
    this.pixelFormat = core.PIXEL_FORMAT_0RGB1555
    this.update = false
    this.overscan = false
    this.canDupe = true

    this.gl = canvas.getContext('webgl2')
    if (!this.gl) throw new Error('WebGL 2 is not available')
    this.initGL()

    core.print = (...args) => console.log(...args)
    core.printErr = (...args) => console.error(...args)
    core.set_environment(this.environment)
    core.set_video_refresh(this.videoRefresh)
    core.set_audio_sample(() => {})
    core.set_audio_sample_batch(this.audioSampleBatch)
    core.set_input_state(this.inputState)
    core.set_input_poll(this.inputPoll)
    core.init()

    if (!core.load_game(rom)) throw new GameRejected()

    this.avInfo = core.get_system_av_info()
    this.frameTime = 1000 / this.avInfo.timing.fps
    this.then = 0
    this.initAudio()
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

  initAudio () {
    this.audio = new AudioContext()
    const sampleRate = this.avInfo.timing.sample_rate
    const count = Math.max(2, Math.floor(LATENCY * sampleRate / (1000 * BUFFER_SIZE)))
    this.buffers = []
    for (let i = 0; i < count; i++) {
      this.buffers.push(this.audio.createBuffer(2, BUFFER_SIZE, sampleRate))
    }
    this.bufIndex = 0 // buffers before this one are queued
    this.bufOffset = 0 // frames already written into buffers[bufIndex]
    this.destination = this.audio.createGain()
    this.destination.connect(this.audio.destination)
  }

  videoRefresh = (data, width, height, pitch) => {
    if (!data) return
    const gl = this.gl
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
      gl.viewport(0, 0, width, height)
    }
    let format, type, pixels, bgr = false
    switch (this.pixelFormat) {
      case this.core.PIXEL_FORMAT_XRGB8888:
        // Little-endian XRGB is B, G, R, X in memory; the shader swaps it back.
        format = gl.RGBA
        type = gl.UNSIGNED_BYTE
        pixels = data
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, pitch / 4)
        bgr = true
        break
      case this.core.PIXEL_FORMAT_RGB565:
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

  audioSampleBatch = (left, right, frames) => {
    const now = this.audio.currentTime
    while (this.bufIndex > 0 && this.buffers[0].endTime <= now) {
      this.buffers.push(this.buffers.shift())
      this.bufIndex--
    }
    let count = 0
    while (count < frames && this.bufIndex < this.buffers.length) {
      const buffer = this.buffers[this.bufIndex]
      const fill = Math.min(BUFFER_SIZE - this.bufOffset, frames - count)
      buffer.copyToChannel(left.subarray(count, count + fill), 0, this.bufOffset)
      buffer.copyToChannel(right.subarray(count, count + fill), 1, this.bufOffset)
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
    return frames
  }

  inputPoll = () => {
    this.pads = navigator.getGamepads ? navigator.getGamepads() : []
  }

  inputState = (port, device, index, id) => {
    const pad = this.pads[port]
    if (pad) {
      const [x, y] = pad.axes
      if (id === this.core.DEVICE_ID_JOYPAD_LEFT && x < -0.5) return true
      if (id === this.core.DEVICE_ID_JOYPAD_RIGHT && x > 0.5) return true
      if (id === this.core.DEVICE_ID_JOYPAD_UP && y < -0.5) return true
      if (id === this.core.DEVICE_ID_JOYPAD_DOWN && y > 0.5) return true
    }
    const button = BUTTONS[id]
    return Boolean((port === 0 && this.keys[button]) || (pad && pad.buttons[button] && pad.buttons[button].pressed))
  }

  log = (level, msg) => console.log(msg)

  environment = (cmd, value) => {
    const core = this.core
    switch (cmd) {
      case core.ENVIRONMENT_GET_LOG_INTERFACE:
        return this.log
      case core.ENVIRONMENT_SET_PIXEL_FORMAT:
        this.pixelFormat = value
        return true
      case core.ENVIRONMENT_GET_VARIABLE_UPDATE:
        if (this.update) {
          this.update = false
          return true
        }
        return false
      case core.ENVIRONMENT_GET_OVERSCAN:
        return this.overscan
      case core.ENVIRONMENT_GET_CAN_DUPE:
        return this.canDupe
      case core.ENVIRONMENT_GET_VARIABLE:
        if (value.key === 'nestopia_palette' || value.key === 'nestopia_blargg_ntsc_filter') return 'rgb'
        return true
      case core.ENVIRONMENT_SET_PERFORMANCE_LEVEL:
      case core.ENVIRONMENT_SET_VARIABLES:
      case core.ENVIRONMENT_SET_MEMORY_MAPS:
        return true
      default:
        console.log('Unknown environment command ' + cmd)
        return true
    }
  }

  frame = (now) => {
    this.requestID = requestAnimationFrame(this.frame)
    const elapsed = now - this.then
    if (elapsed > this.frameTime) {
      this.then = now - (elapsed % this.frameTime)
      this.core.run()
    }
  }

  start () {
    if (this.running) return
    this.running = true
    this.audio.resume().catch(() => {})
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
    return new Uint8Array(data)
  }

  loadState (data) {
    if (!this.core.unserialize(data)) throw new Error("the core couldn't load this save")
  }

  // The cartridge's battery-backed memory (the game's own save) and its
  // clock, for the games that have them: { sram, rtc }, as copies.
  readBattery () {
    const battery = {}
    for (const [name, id] of this.batteryRegions()) {
      const memory = this.core.get_memory_data(id)
      if (memory.length) battery[name] = memory.slice()
    }
    return battery
  }

  writeBattery (battery) {
    for (const [name, id] of this.batteryRegions()) {
      const memory = this.core.get_memory_data(id)
      const saved = battery[name]
      if (saved && saved.length === memory.length) memory.set(saved)
    }
  }

  batteryRegions () {
    return [['sram', this.core.MEMORY_SAVE_RAM], ['rtc', this.core.MEMORY_RTC]]
  }

  destroy () {
    this.stop()
    this.audio.close().catch(() => {})
  }
}
