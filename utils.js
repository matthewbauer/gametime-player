export function getExtension (filename) {
  var parts = filename.split('.')
  return parts[parts.length - 1].toLowerCase()
}

// Text from a ROM header, or null if it's blank or not text. Japanese titles are
// often in half-width katakana; NFKC makes it full-width.
function headerText (bytes) {
  const text = new TextDecoder('shift_jis').decode(bytes)
    .replace(/\0/g, ' ').normalize('NFKC').replace(/\s+/g, ' ').trim()
  return text && !/[\p{C}\uFFFD]/u.test(text) ? text : null
}

// The title in a SNES cartridge's header, or null if there isn't a readable
// one. Where the header is depends on how the cartridge maps its memory, so
// look in each place and take the most convincing.
export function snesTitle (rom) {
  // Copier devices put 512 bytes of their own first.
  const data = rom.length % 1024 === 512 ? rom.subarray(512) : rom
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  let best = null
  let bestScore = 2
  for (const [at, modes] of [[0x7FC0, [0, 2, 3]], [0xFFC0, [1, 10]], [0x40FFC0, [5]]]) {
    if (at + 64 > data.length) continue
    const mode = data[at + 0x15]
    let score = 0
    if ((mode & 0xE0) === 0x20 && modes.includes(mode & 0x0F)) score += 2
    if ((view.getUint16(at + 0x1C, true) ^ view.getUint16(at + 0x1E, true)) === 0xFFFF) score += 4 // checksum and its complement
    if (view.getUint16(at + 0x3C, true) >= 0x8000) score += 1 // the reset vector points into ROM
    if (score <= bestScore) continue
    const title = headerText(data.subarray(at, at + 21))
    if (!title) continue
    best = title
    bestScore = score
  }
  return best
}

// The title in a Genesis, 32X or Pico cartridge's header: the overseas one, or
// failing that the Japanese one.
export function genesisTitle (rom) {
  const isHeader = (data) => /^.?SEGA/.test(String.fromCharCode(...data.subarray(0x100, 0x105)))
  let data = rom
  if (!isHeader(data) && rom.length >= 512 + 16384) {
    // .smd files have 512 bytes of the copier's own, then blocks of 16 KB with
    // the odd bytes first and the even ones after. The header is in the first.
    data = new Uint8Array(16384)
    for (let i = 0; i < 8192; i++) {
      data[2 * i + 1] = rom[512 + i]
      data[2 * i] = rom[512 + 8192 + i]
    }
  }
  if (!isHeader(data)) return null
  return headerText(data.subarray(0x150, 0x180)) || headerText(data.subarray(0x120, 0x150))
}

// The CRC-32 of an NES game without its file header, which is how Nestopia knows
// the games it has details of, as upper case hex.
export function nesCrc (rom) {
  let crc = ~0
  for (let i = 16; i < rom.length; i++) {
    crc ^= rom[i]
    for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 && 0xEDB88320)
  }
  return (~crc >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

// Whether a game is for the Pico, by its file type or by the console its header
// names: "SEGA PICO", "SEGATOYS PICO" and so on.
export function isPico (extension, rom) {
  return extension === 'pco' || String.fromCharCode(...rom.subarray(0x100, 0x110)).includes('PICO')
}

// Genesis Plus GX only knows a Pico game by "SEGA PICO", and runs the rest as
// Genesis games, with no pen. Gives those a header it knows.
export function forGenesisPlus (extension, rom) {
  const name = 'SEGA PICO       '
  if (rom.length < 0x200 || !isPico(extension, rom)) return rom
  const copy = rom.slice()
  for (let i = 0; i < name.length; i++) copy[0x100 + i] = name.charCodeAt(i)
  return copy
}

// The title in an N64 cartridge's header. Dumps come in three byte orders,
// which the first byte tells apart.
export function n64Title (rom) {
  const bytes = n64Header(rom, 0x20, 20)
  return bytes && headerText(bytes)
}

// The checksum in the header, which tells N64 games and their versions apart, as
// upper case hex.
export function n64Crc (rom) {
  const bytes = n64Header(rom, 0x10, 4)
  return bytes && Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function n64Header (rom, start, length) {
  const swap = { 0x80: 0, 0x37: 1, 0x40: 3 }[rom[0]]
  if (swap === undefined || rom.length < 0x40) return null
  return Uint8Array.from({ length }, (_, i) => rom[(start + i) ^ swap])
}

// The title in the ROM itself, for the cores whose systems have good ones.
// (Game Boy and GBA have them too, but cut so short that the file name is better.)
export function romTitle (core, rom) {
  const read = { snes9x: snesTitle, genesis_plus_gx: genesisTitle, picodrive: genesisTitle, mupen64plus_next: n64Title }[core]
  return read ? read(rom) : null
}

// Makes a title from a ROM or a file name nicer to read: underscores (and dots,
// in names without spaces) become spaces.
export function tidyTitle (title) {
  let text = title.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text.includes(' ')) text = text.replace(/(?<!\d)\.|\.(?!\d)/g, ' ').trim()
  return text || title
}

// In-game saves as files other emulators read: the cartridge's memory as it is.
// mGBA always gives us room for the biggest kind of GBA save, so cut it to the
// size of the kind the game has, which the ROM names.
export function batteryFile (core, sram, rom) {
  if (core !== 'mgba') return sram
  const kind = new TextDecoder('latin1').decode(rom).match(/(FLASH1M|FLASH512|FLASH|SRAM|EEPROM)(_F)?_V\d/)
  const size = kind && { FLASH1M: 131072, FLASH512: 65536, FLASH: 65536, SRAM: 32768, EEPROM: 8192 }[kind[1]]
  return size ? sram.subarray(0, size) : sram
}

// Whether there's an in-game save in this memory, rather than a blank chip.
export const hasBattery = (sram) => Boolean(sram) && sram.some((byte) => byte !== sram[0])

// What a save file from another emulator means for a cartridge with `size` bytes
// of save memory, or null if it isn't one. Some emulators add a clock at the end.
export function batteryFromFile (data, size) {
  if (!size) return null
  if (data.length >= size && data.length - size <= 64) return data.slice(0, size)
  if (size === 131072 && [512, 8192, 32768, 65536].includes(data.length)) { // GBA; see batteryFile
    const sram = new Uint8Array(size).fill(0xFF)
    sram.set(data)
    return sram
  }
  return null
}

// RetroArch overlay .cfg files are plain `key = value` lines. Each file has
// numbered layouts; we use the ones named "landscape" and "portrait", or with
// `kind` "3-button", "3-button-landscape" and "3-button-portrait". `keys` says what
// some buttons press, for cores that read them differently from RetroArch.
export function parseOverlay (text, kind, keys = {}) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  const layouts = {}
  for (let i = 0; i < Number(values.overlays); i++) {
    const name = ['landscape', 'portrait'].find((name) => values[`overlay${i}_name`] === (kind ? kind + '-' + name : name))
    if (!name) continue
    const buttons = []
    const rangeMod = Number(values[`overlay${i}_range_mod`] || 1)
    for (let j = 0; j < Number(values[`overlay${i}_descs`]); j++) {
      const key = `overlay${i}_desc${j}`
      const [action, x, y, shape, width, height] = values[key].split(',')
      // Switching between RetroArch's own overlay pages means nothing here.
      if (action === 'overlay_next') continue
      // The file gives half the width and height (a radius for round ones).
      const button = {
        x: parseFloat(x),
        y: parseFloat(y),
        circle: shape === 'radial',
        width: 2 * parseFloat(width),
        height: 2 * parseFloat(height)
      }
      // Gamepad button indexes; "left|down" is a diagonal that presses both.
      const ids = action in keys ? [keys[action]] : action.split('|').map((part) => OVERLAY_BUTTONS[part])
      if (ids.every((id) => id !== undefined)) {
        button.ids = ids
        // While a finger holds the button, it counts as held this much
        // further out, so it doesn't drop when the finger drifts.
        button.rangeMod = Number(values[key + '_range_mod'] || rangeMod)
      }
      if (action === 'menu_toggle') button.menu = true
      if (action === 'analog_left') button.stick = true
      if (values[key + '_overlay']) button.src = values[key + '_overlay']
      buttons.push(button)
    }
    layouts[name] = buttons
  }
  return layouts
}

// W3C standard gamepad button indexes for the names RetroArch overlays use.
const OVERLAY_BUTTONS = { b: 0, a: 1, y: 2, x: 3, l: 4, r: 5, l2: 6, r2: 7, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15 }
