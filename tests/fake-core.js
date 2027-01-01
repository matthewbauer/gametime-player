// A stand-in core for the browser tests. It has the same interface as the
// Emscripten builds (createCore() resolving to a module with _retro_* functions,
// heap views and addFunction), and tests steer it through globalThis.__fake:
//
//   format   '1555', '565' or '8888': the pixel format it draws in
//   fps      frames per second it reports (default 60)
//   crash    throw from retro_run
//   reject   refuse to load the game
//   badSave  refuse to load a save state
//   rumble   [strong, weak]: how hard to shake the first gamepad, 0-65535
//   readsPointer  read the mouse and pointer every frame
//   readsGun  read a light gun in the second port every frame
//   rotation  ask (with SET_ROTATION) for the picture turned this many quarter
//            turns counter-clockwise
//
// and read back runs, resets and input (the 16 joypad buttons it last saw),
// plus pointer, mouse and gun when it reads them.
export default async function createCore () {
  const st = globalThis.__fake || (globalThis.__fake = {})
  Object.assign(st, { runs: 0, resets: 0, format: '1555', ...st })
  const memory = new ArrayBuffer(1 << 20)
  const HEAPU8 = new Uint8Array(memory)
  const dv = new DataView(memory)
  const table = []
  const cb = {}
  let top = 1024
  const W = 160
  const H = 144
  const PAD = 16 // extra pixels per row, which the player must crop
  const m = {
    HEAPU8,
    HEAP16: new Int16Array(memory),
    addFunction: (f) => table.push(f),
    getValue (p, t) {
      return { i8: () => dv.getInt8(p), i32: () => dv.getInt32(p, true), '*': () => dv.getInt32(p, true), float: () => dv.getFloat32(p, true), double: () => dv.getFloat64(p, true) }[t]()
    },
    setValue (p, v, t) {
      ({ i8: () => dv.setInt8(p, v), i32: () => dv.setInt32(p, v, true), '*': () => dv.setInt32(p, v, true) })[t]()
    },
    lengthBytesUTF8: (s) => s.length,
    stringToUTF8 (s, p) {
      for (let i = 0; i < s.length; i++) HEAPU8[p + i] = s.charCodeAt(i)
      HEAPU8[p + s.length] = 0
    },
    UTF8ToString (p) {
      let s = ''
      while (HEAPU8[p]) s += String.fromCharCode(HEAPU8[p++])
      return s
    },
    FS: { writeFile () {} },
    _malloc: (n) => { const p = top; top += (n + 7) & ~7; return p },
    _free () {},
    _retro_set_environment: (i) => { cb.env = table[i - 1] },
    _retro_set_video_refresh: (i) => { cb.video = table[i - 1] },
    _retro_set_audio_sample: () => {},
    _retro_set_audio_sample_batch: (i) => { cb.audio = table[i - 1] },
    _retro_set_input_poll: (i) => { cb.poll = table[i - 1] },
    _retro_set_input_state: (i) => { cb.input = table[i - 1] },
    _retro_init () {},
    _retro_get_system_info (p) {
      const s = m._malloc(8)
      m.stringToUTF8('fake', s)
      for (const o of [0, 4, 8]) dv.setInt32(p + o, s, true)
      dv.setInt8(p + 12, 0)
    },
    _retro_load_game () {
      if (st.reject) return 0
      const p = m._malloc(4)
      dv.setInt32(p, { 1555: 0, 8888: 1, 565: 2 }[st.format], true)
      cb.env(10, p) // SET_PIXEL_FORMAT
      if (st.rotation) {
        dv.setInt32(p, st.rotation, true)
        cb.env(1, p) // SET_ROTATION
      }
      return 1
    },
    _retro_get_system_av_info (p) {
      dv.setFloat32(p + 16, 0, true)
      dv.setFloat64(p + 24, st.fps || 60, true)
      dv.setFloat64(p + 32, 44100, true)
    },
    _retro_run () {
      st.runs++
      if (st.crash) throw new Error('fake crash')
      cb.poll()
      if (st.rumble) {
        if (!st.setRumble) {
          const p = m._malloc(4)
          cb.env(23, p) // GET_RUMBLE_INTERFACE
          st.setRumble = table[dv.getInt32(p, true) - 1]
        }
        st.rumble.forEach((strength, effect) => st.setRumble(0, effect, strength))
      }
      st.input = [...Array(16)].map((_, id) => cb.input(0, 1, 0, id) ? 1 : 0)
      // Like a Sega Pico game: where the pen is and the mouse buttons, wheel
      // and movement. Only when a test asks, since reading them changes what
      // a right click does.
      if (st.readsPointer) {
        st.pointer = [0, 1, 2].map((id) => cb.input(0, 6, 0, id)) // x, y, pressed
        st.mouse = [0, 1, 2, 3, 4, 5].map((id) => cb.input(0, 2, 0, id)) // dx, dy, left, right, wheel up, wheel down
      }
      if (st.readsGun) {
        // x, y, off the screen, trigger, reload, second button, third, start
        st.gun = [13, 14, 15, 2, 16, 3, 4, 6].map((id) => cb.input(1, 4, 0, id))
      }
      const bpp = st.format === '8888' ? 4 : 2
      const pitch = (W + PAD) * bpp
      // Left half red, right half green, row padding blue; drawn once.
      if (st.frameFormat !== st.format) {
        st.frame = st.frame || m._malloc((W + PAD) * 4 * H)
        st.frameFormat = st.format
        const colors = { 1555: [0x7C00, 0x03E0, 0x001F], 565: [0xF800, 0x07E0, 0x001F], 8888: [[0, 0, 255, 0], [0, 255, 0, 0], [255, 0, 0, 0]] }[st.format]
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W + PAD; x++) {
            const c = colors[x >= W ? 2 : x < W / 2 ? 0 : 1]
            const o = st.frame + y * pitch + x * bpp
            if (bpp === 2) dv.setUint16(o, c, true)
            else c.forEach((b, i) => dv.setUint8(o + i, b))
          }
        }
      }
      cb.video(st.frame, W, H, pitch)
      const a = st.audioBuf || (st.audioBuf = m._malloc(735 * 4))
      cb.audio(a, 735)
    },
    _retro_reset () { st.resets++ },
    _retro_serialize_size: () => 3,
    _retro_serialize (p) { HEAPU8.set([9, 9, 9], p); return 1 },
    _retro_unserialize (p, size) {
      st.loadedState = [...HEAPU8.subarray(p, p + size)]
      return st.badSave ? 0 : 1
    },
    _retro_get_memory_data: () => 0,
    _retro_get_memory_size: () => 0
  }
  return m
}
