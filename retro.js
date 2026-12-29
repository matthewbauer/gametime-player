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
export const JOYPAD_LEFT = 6
export const JOYPAD_RIGHT = 7
export const JOYPAD_UP = 4
export const JOYPAD_DOWN = 5

export const MEMORY_SAVE_RAM = 0
export const MEMORY_RTC = 1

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
  GET_VARIABLE: 15,
  SET_VARIABLES: 16,
  GET_VARIABLE_UPDATE: 17,
  SET_SUPPORT_NO_GAME: 18,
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
  ENV.SET_ROTATION, ENV.SET_MESSAGE, ENV.SET_PERFORMANCE_LEVEL, ENV.SET_INPUT_DESCRIPTORS,
  ENV.SET_VARIABLES, ENV.SET_SUPPORT_NO_GAME, ENV.SET_SUBSYSTEM_INFO, ENV.SET_CONTROLLER_INFO,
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
  constructor (module) {
    this.module = module
    this.pixelFormat = PIXEL_FORMAT_0RGB1555
    this.avInfo = null
    this.audio = [] // samples from the one-at-a-time callback, flushed after each frame
    this.onVideo = () => {}
    this.onAudio = () => {}
    this.onInputPoll = () => {}
    this.onInputState = () => 0
    this.onLog = (level, message) => console[LOG_LEVELS[level] || 'log'](message)
    this.onAvInfo = () => {}

    const m = module
    this.directory = this.string('/home/web_user')
    m._retro_set_environment(m.addFunction(this.environment, 'iii'))
    m._retro_set_video_refresh(m.addFunction((data, width, height, pitch) => {
      // A null pointer means "same frame as last time".
      this.onVideo(data ? m.HEAPU8.subarray(data, data + height * pitch) : null, width, height, pitch, this.pixelFormat)
    }, 'viiii'))
    m._retro_set_audio_sample(m.addFunction((left, right) => this.audio.push(left, right), 'vii'))
    m._retro_set_audio_sample_batch(m.addFunction((data, frames) => {
      this.onAudio(m.HEAP16.subarray(data >> 1, (data >> 1) + frames * 2), frames)
      return frames
    }, 'iii'))
    m._retro_set_input_poll(m.addFunction(() => this.onInputPoll(), 'v'))
    m._retro_set_input_state(m.addFunction((port, device, index, id) => this.onInputState(port, device, index, id) ? 1 : 0, 'iiiii'))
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
        m.setValue(data, 0, 'i32') // cores fall back to SET_VARIABLES, whose defaults we keep
        return 1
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
      default:
        // Saying no lets the core fall back to its defaults. GET_VARIABLE lands
        // here too: no value means "use the default".
        return IGNORED.has(cmd) ? 1 : 0
    }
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
  // some cores (PicoDrive tells 32X from Mega Drive by it).
  loadGame (rom, extension) {
    const m = this.module
    const path = '/home/web_user/game.' + extension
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

  run () {
    this.module._retro_run()
    if (this.audio.length) {
      this.onAudio(Int16Array.from(this.audio), this.audio.length / 2)
      this.audio.length = 0
    }
  }

  reset () {
    this.module._retro_reset()
  }

  serialize () {
    const m = this.module
    const size = m._retro_serialize_size()
    const pointer = m._malloc(size)
    try {
      return m._retro_serialize(pointer, size) ? m.HEAPU8.slice(pointer, pointer + size) : null
    } finally {
      m._free(pointer)
    }
  }

  unserialize (state) {
    const m = this.module
    const pointer = m._malloc(state.length)
    m.HEAPU8.set(state, pointer)
    try {
      return Boolean(m._retro_unserialize(pointer, state.length))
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
