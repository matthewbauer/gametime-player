// A thin wrapper around a libretro core compiled with Emscripten (see
// flake.nix). It turns the C API into plain JS: the player sets the `on*`
// callbacks and calls run(), loadGame() and so on.
//
// Constants and struct layouts follow libretro.h, for wasm32 (4-byte pointers,
// 1-byte bools).

export const PIXEL_FORMAT_0RGB1555 = 0
export const PIXEL_FORMAT_XRGB8888 = 1
export const PIXEL_FORMAT_RGB565 = 2

export const DEVICE_JOYPAD = 1
export const JOYPAD_B = 0
export const JOYPAD_START = 3
export const JOYPAD_A = 8
export const JOYPAD_L = 10
export const JOYPAD_R = 11
export const JOYPAD_LEFT = 6
export const JOYPAD_RIGHT = 7
export const JOYPAD_UP = 4
export const JOYPAD_DOWN = 5

export const DEVICE_MOUSE = 2
export const MOUSE_X = 0
export const MOUSE_Y = 1
export const MOUSE_LEFT = 2
export const MOUSE_RIGHT = 3
export const MOUSE_WHEELUP = 4
export const MOUSE_WHEELDOWN = 5
export const MOUSE_MIDDLE = 6

export const DEVICE_LIGHTGUN = 4
export const LIGHTGUN_TRIGGER = 2
export const LIGHTGUN_AUX_A = 3
export const LIGHTGUN_AUX_B = 4
export const LIGHTGUN_START = 6
export const LIGHTGUN_SCREEN_X = 13
export const LIGHTGUN_SCREEN_Y = 14
export const LIGHTGUN_IS_OFFSCREEN = 15
export const LIGHTGUN_RELOAD = 16 // a shot off the screen

export const DEVICE_ANALOG = 5 // index 0 the left stick, 1 the right; id 0 x, 1 y

export const DEVICE_POINTER = 6
export const POINTER_X = 0
export const POINTER_Y = 1
export const POINTER_PRESSED = 2
export const POINTER_COUNT = 3

// What video_refresh gets from a core that draws with WebGL (see SET_HW_RENDER):
// the picture is already on the canvas.
export const HW_FRAME = Symbol('frame drawn by the core')

const HW_CONTEXT_OPENGLES2 = 2
const HW_CONTEXT_OPENGLES3 = 4
const HW_CONTEXT_OPENGLES_VERSION = 5

export const MEMORY_SAVE_RAM = 0
export const MEMORY_RTC = 1
export const MEMORY_SYSTEM_RAM = 2

const ENV = {
  SET_ROTATION: 1,
  GET_OVERSCAN: 2,
  GET_CAN_DUPE: 3,
  SET_MESSAGE: 6,
  SHUTDOWN: 7,
  SET_PERFORMANCE_LEVEL: 8,
  GET_SYSTEM_DIRECTORY: 9,
  SET_PIXEL_FORMAT: 10,
  SET_INPUT_DESCRIPTORS: 11,
  SET_HW_RENDER: 14,
  SET_FRAME_TIME_CALLBACK: 21,
  GET_VARIABLE: 15,
  SET_VARIABLES: 16,
  GET_VARIABLE_UPDATE: 17,
  SET_SUPPORT_NO_GAME: 18,
  GET_RUMBLE_INTERFACE: 23,
  GET_LOG_INTERFACE: 27,
  GET_SAVE_DIRECTORY: 31,
  SET_SYSTEM_AV_INFO: 32,
  SET_SUBSYSTEM_INFO: 34,
  SET_CONTROLLER_INFO: 35,
  SET_MEMORY_MAPS: 36 | 0x10000,
  SET_GEOMETRY: 37,
  GET_LANGUAGE: 39,
  SET_SUPPORT_ACHIEVEMENTS: 42 | 0x10000,
  SET_SERIALIZATION_QUIRKS: 44,
  GET_AUDIO_VIDEO_ENABLE: 47 | 0x10000,
  GET_CORE_OPTIONS_VERSION: 52,
  SET_CORE_OPTIONS: 53,
  SET_CORE_OPTIONS_INTL: 54,
  SET_CORE_OPTIONS_DISPLAY: 55,
  GET_INPUT_MAX_USERS: 61,
  SET_CORE_OPTIONS_V2: 67,
  SET_CORE_OPTIONS_V2_INTL: 68,
  SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK: 69
}

// Requests we accept but have nothing to do for.
const IGNORED = new Set([
  ENV.SET_MESSAGE, ENV.SET_PERFORMANCE_LEVEL, ENV.SET_INPUT_DESCRIPTORS,
  ENV.SET_SUPPORT_NO_GAME, ENV.SET_SUBSYSTEM_INFO, ENV.SET_CONTROLLER_INFO,
  ENV.SET_MEMORY_MAPS, ENV.SET_SUPPORT_ACHIEVEMENTS, ENV.SET_SERIALIZATION_QUIRKS,
  ENV.SET_CORE_OPTIONS, ENV.SET_CORE_OPTIONS_INTL, ENV.SET_CORE_OPTIONS_DISPLAY,
  ENV.SET_CORE_OPTIONS_V2, ENV.SET_CORE_OPTIONS_V2_INTL, ENV.SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK
])

const LOG_LEVELS = ['debug', 'info', 'warn', 'error']

// Enough printf for log messages. In wasm32, variadic arguments arrive as a
// pointer to a buffer where each argument is aligned to its own size.
function printf (m, format, args) {
  const take = (size) => {
    args = Math.ceil(args / size) * size
    const at = args
    args += size
    return at
  }
  return format.replace(/%([-0 +#]*)(\d*)(?:\.(\d+))?(hh|h|ll|l|z|j|t|L)?([diuxXcspfFeEgG%])/g,
    function (match, flags, width, precision, length, conversion) {
      let text
      const wide = length === 'll' || length === 'j'
      switch (conversion) {
        case '%': return '%'
        case 's': {
          const pointer = m.getValue(take(4), '*')
          text = pointer ? m.UTF8ToString(pointer) : '(null)'
          if (precision) text = text.slice(0, +precision)
          break
        }
        case 'c': text = String.fromCharCode(m.getValue(take(4), 'i32')); break
        case 'p': text = '0x' + (m.getValue(take(4), '*') >>> 0).toString(16); break
        case 'd': case 'i':
          text = String(wide ? m.getValue(take(8), 'i64') : m.getValue(take(4), 'i32'))
          break
        case 'u': case 'x': case 'X': {
          const value = wide ? BigInt.asUintN(64, BigInt(m.getValue(take(8), 'i64'))) : m.getValue(take(4), 'i32') >>> 0
          text = value.toString(conversion === 'u' ? 10 : 16)
          if (conversion === 'X') text = text.toUpperCase()
          break
        }
        default: { // floating point
          const value = m.getValue(take(8), 'double')
          text = /[fF]/.test(conversion) ? value.toFixed(precision ? +precision : 6) : String(value)
        }
      }
      return width ? text.padStart(+width, flags.includes('0') ? '0' : ' ') : text
    })
}

export class Core {
  // `options` overrides core options (see SET_VARIABLES), e.g. from settings.json.
  constructor (module, options = {}) {
    this.module = module
    this.options = options
    this.optionDefaults = {}
    this.optionValues = {} // key -> the string we handed the core, kept allocated
    this.pixelFormat = PIXEL_FORMAT_0RGB1555
    this.avInfo = null
    this.audio = [] // samples from the one-at-a-time callback, flushed after each frame
    this.onVideo = () => {}
    this.onAudio = () => {}
    this.onInputPoll = () => {}
    this.onInputState = () => 0
    this.onLog = (level, message) => console[LOG_LEVELS[level] || 'log'](message)
    this.onAvInfo = () => {}
    this.onRumble = () => {} // (port, effect, strength): effect 0 is the strong motor, 1 the weak; strength 0-65535
    this.hwRender = null // set if the core asks to draw with WebGL
    this.rotation = 0 // quarter turns counter-clockwise the core wants its picture shown at

    const m = module
    this.directory = this.string('/home/web_user')
    m._retro_set_environment(m.addFunction(this.environment, 'iii'))
    m._retro_set_video_refresh(m.addFunction((data, width, height, pitch) => {
      // A null pointer means "same frame as last time"; -1 that the core drew
      // it with WebGL.
      const frame = data === -1 ? HW_FRAME : data ? m.HEAPU8.subarray(data, data + height * pitch) : null
      this.onVideo(frame, width, height, pitch, this.pixelFormat)
    }, 'viiii'))
    m._retro_set_audio_sample(m.addFunction((left, right) => this.audio.push(left, right), 'vii'))
    m._retro_set_audio_sample_batch(m.addFunction((data, frames) => {
      this.onAudio(m.HEAP16.subarray(data >> 1, (data >> 1) + frames * 2), frames)
      return frames
    }, 'iii'))
    m._retro_set_input_poll(m.addFunction(() => this.onInputPoll(), 'v'))
    m._retro_set_input_state(m.addFunction((port, device, index, id) => Number(this.onInputState(port, device, index, id)), 'iiiii'))
    this.logFunction = m.addFunction((level, format, args) => {
      this.onLog(level, printf(m, m.UTF8ToString(format), args).trimEnd())
    }, 'viii')
  }

  string (text) {
    const m = this.module
    const size = m.lengthBytesUTF8(text) + 1
    const pointer = m._malloc(size)
    m.stringToUTF8(text, pointer, size)
    return pointer
  }

  environment = (cmd, data) => {
    const m = this.module
    switch (cmd) {
      case ENV.SET_PIXEL_FORMAT: {
        const format = m.getValue(data, 'i32')
        if (format < 0 || format > 2) return 0
        this.pixelFormat = format
        return 1
      }
      case ENV.GET_CAN_DUPE:
        m.setValue(data, 1, 'i8')
        return 1
      case ENV.GET_OVERSCAN:
      case ENV.GET_VARIABLE_UPDATE:
        m.setValue(data, 0, 'i8')
        return 1
      case ENV.GET_SYSTEM_DIRECTORY:
      case ENV.GET_SAVE_DIRECTORY:
        m.setValue(data, this.directory, '*')
        return 1
      case ENV.GET_LOG_INTERFACE:
        m.setValue(data, this.logFunction, '*')
        return 1
      case ENV.GET_RUMBLE_INTERFACE:
        this.rumbleFunction ??= m.addFunction((port, effect, strength) => {
          this.onRumble(port, effect, strength & 0xffff)
          return 1
        }, 'iiii')
        m.setValue(data, this.rumbleFunction, '*')
        return 1
      case ENV.GET_LANGUAGE:
        m.setValue(data, 0, 'i32') // English
        return 1
      case ENV.GET_AUDIO_VIDEO_ENABLE:
        m.setValue(data, 3, 'i32') // both
        return 1
      case ENV.GET_INPUT_MAX_USERS:
        m.setValue(data, 1, 'i32')
        return 1
      case ENV.GET_CORE_OPTIONS_VERSION:
        m.setValue(data, 0, 'i32') // so cores declare their options with SET_VARIABLES
        return 1
      case ENV.SET_VARIABLES:
        this.setVariables(data)
        return 1
      case ENV.GET_VARIABLE:
        return this.getVariable(data)
      case ENV.SET_SYSTEM_AV_INFO:
        this.avInfo = this.readAvInfo(data)
        this.onAvInfo(this.avInfo)
        return 1
      case ENV.SET_GEOMETRY:
        if (this.avInfo) {
          this.avInfo.geometry = this.readGeometry(data)
          this.onAvInfo(this.avInfo)
        }
        return 1
      case ENV.SHUTDOWN:
        return 1
      case ENV.SET_FRAME_TIME_CALLBACK:
        // { callback, reference }: call callback(microseconds) before each
        // frame. TIC-80 won't start without it. We always report one frame's
        // worth of time, the reference.
        this.frameTime = { callback: m.getValue(data, '*'), usec: BigInt(m.getValue(data + 8, 'i64')) }
        return 1
      case ENV.SET_ROTATION:
        this.rotation = m.getValue(data, 'i32') & 3
        return 1
      case ENV.SET_HW_RENDER:
        return this.setHwRender(data)
      default:
        // Saying no lets the core fall back to its defaults.
        return IGNORED.has(cmd) ? 1 : 0
    }
  }

  // A list of { key, value } ending in a null key, where each value reads
  // "Description; default|other|...". Some cores don't set their own defaults
  // and count on getting these back from GET_VARIABLE.
  setVariables (data) {
    const m = this.module
    for (let at = data; ; at += 8) {
      const key = m.getValue(at, '*')
      if (!key) break
      const value = m.UTF8ToString(m.getValue(at + 4, '*'))
      const choices = value.slice(value.indexOf(';') + 1).trim()
      this.optionDefaults[m.UTF8ToString(key)] = choices.split('|')[0]
    }
  }

  getVariable (data) {
    const m = this.module
    const key = m.UTF8ToString(m.getValue(data, '*'))
    const value = this.options[key] ?? this.optionDefaults[key]
    if (value === undefined) return 0
    if (!this.optionValues[key] || this.optionValues[key].value !== value) {
      this.optionValues[key] = { value, pointer: this.string(value) }
    }
    m.setValue(data + 4, this.optionValues[key].pointer, '*')
    return 1
  }

  // A core asking to draw with OpenGL ES. WebGL 2 is OpenGL ES 3.0 (which runs
  // ES 2 code too), so that's what we can offer, and only to cores built with
  // Emscripten's GL. Layout of retro_hw_render_callback in wasm32: type 0,
  // context_reset 4, get_current_framebuffer 8, get_proc_address 12, depth 16,
  // stencil 17, version_major 20, version_minor 24, context_destroy 32.
  setHwRender (data) {
    const m = this.module
    const type = m.getValue(data, 'i32')
    const major = m.getValue(data + 20, 'i32')
    const minor = m.getValue(data + 24, 'i32')
    const supported = type === HW_CONTEXT_OPENGLES2 || type === HW_CONTEXT_OPENGLES3 ||
      (type === HW_CONTEXT_OPENGLES_VERSION && (major < 3 || (major === 3 && minor === 0)))
    if (!supported || !m.GL) return 0
    this.hwRender = {
      reset: m.getValue(data + 4, '*'),
      destroy: m.getValue(data + 32, '*'),
      depth: m.getValue(data + 16, 'i8') !== 0,
      stencil: m.getValue(data + 17, 'i8') !== 0
    }
    // Framebuffer 0 is the canvas itself. The GL function lookup is C code
    // linked into the core (webgl-frontend.c).
    m.setValue(data + 8, m.addFunction(() => 0, 'i'), '*')
    m.setValue(data + 12, m._gametime_gl_get_proc_address ? m._gametime_gl_get_proc_address() : 0, '*')
    return 1
  }

  // Gives a core that asked for SET_HW_RENDER its WebGL context on `canvas`.
  // Call after loadGame and before the first run.
  startHwRender (canvas) {
    const m = this.module
    const { depth, stencil } = this.hwRender
    const context = m.GL.createContext(canvas, { majorVersion: 2, minorVersion: 0, depth, stencil, alpha: false, antialias: false })
    if (!context) throw new Error('WebGL 2 is not available')
    m.GL.makeContextCurrent(context)
    this.glContext = context
    if (this.hwRender.reset) m.dynCall('v', this.hwRender.reset)
  }

  stopHwRender () {
    const m = this.module
    if (!this.glContext) return
    if (this.hwRender.destroy) m.dynCall('v', this.hwRender.destroy)
    m.GL.deleteContext(this.glContext)
    this.glContext = null
  }

  readGeometry (pointer) {
    const m = this.module
    return {
      baseWidth: m.getValue(pointer, 'i32'),
      baseHeight: m.getValue(pointer + 4, 'i32'),
      maxWidth: m.getValue(pointer + 8, 'i32'),
      maxHeight: m.getValue(pointer + 12, 'i32'),
      aspectRatio: m.getValue(pointer + 16, 'float')
    }
  }

  readAvInfo (pointer) {
    const m = this.module
    return {
      geometry: this.readGeometry(pointer),
      fps: m.getValue(pointer + 24, 'double'),
      sampleRate: m.getValue(pointer + 32, 'double')
    }
  }

  systemInfo () {
    const m = this.module
    const pointer = m._malloc(16)
    m._retro_get_system_info(pointer)
    const info = {
      name: m.UTF8ToString(m.getValue(pointer, '*')),
      version: m.UTF8ToString(m.getValue(pointer + 4, '*')),
      extensions: m.UTF8ToString(m.getValue(pointer + 8, '*')),
      needFullpath: m.getValue(pointer + 12, 'i8') !== 0
    }
    m._free(pointer)
    return info
  }

  init () {
    this.module._retro_init()
  }

  // Cores that read the game from a file get it from Emscripten's in-memory
  // filesystem; the others get the bytes directly. The extension matters to
  // some cores (PicoDrive tells 32X from Mega Drive by it), and the name to
  // MAME (pacman.zip is Pac-Man).
  loadGame (rom, extension, title = 'game') {
    const m = this.module
    const path = '/home/web_user/' + title.replace(/[/\\]/g, '_') + '.' + extension
    m.FS.writeFile(path, rom)
    const info = m._malloc(16)
    const data = this.systemInfo().needFullpath ? 0 : m._malloc(rom.length)
    if (data) m.HEAPU8.set(rom, data)
    m.setValue(info, this.string(path), '*')
    m.setValue(info + 4, data, '*')
    m.setValue(info + 8, data ? rom.length : 0, 'i32')
    m.setValue(info + 12, 0, '*')
    if (!m._retro_load_game(info)) return false
    const av = m._malloc(40)
    m._retro_get_system_av_info(av)
    this.avInfo = this.readAvInfo(av)
    m._free(av)
    return true
  }

  // Plugs something other than a gamepad into a controller port. Call after
  // loadGame.
  setControllerPortDevice (port, device) {
    this.module._retro_set_controller_port_device(port, device)
  }

  run () {
    if (this.frameTime) this.module.dynCall('vj', this.frameTime.callback, [this.frameTime.usec])
    this.module._retro_run()
    if (this.audio.length) {
      this.onAudio(Int16Array.from(this.audio), this.audio.length / 2)
      this.audio.length = 0
    }
  }

  reset () {
    this.module._retro_reset()
  }

  // Cores that switch coroutines while saving (N64) lose return values on the
  // way back to JavaScript; for them, cores/fiber-results.c keeps the result.
  callForResult (name, ...args) {
    const m = this.module
    if (!m['_gametime_' + name]) return m['_retro_' + name](...args)
    m['_gametime_' + name](...args)
    return m._gametime_result()
  }

  stateSize () {
    return this.module._retro_serialize_size()
  }

  serialize () {
    const m = this.module
    const size = this.stateSize()
    const pointer = m._malloc(size)
    try {
      return this.callForResult('serialize', pointer, size) ? m.HEAPU8.slice(pointer, pointer + size) : null
    } finally {
      m._free(pointer)
    }
  }

  unserialize (state) {
    const m = this.module
    const pointer = m._malloc(state.length)
    m.HEAPU8.set(state, pointer)
    try {
      return Boolean(this.callForResult('unserialize', pointer, state.length))
    } finally {
      m._free(pointer)
    }
  }

  // A live view of one of the core's memory regions (empty if it has none).
  memory (id) {
    const m = this.module
    const pointer = m._retro_get_memory_data(id)
    const size = m._retro_get_memory_size(id)
    return pointer && size ? m.HEAPU8.subarray(pointer, pointer + size) : new Uint8Array(0)
  }
}
