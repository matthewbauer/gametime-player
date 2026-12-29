// Tiny test programs, one per system: just enough header for each core to
// accept the file, and code that loops forever. Used by the browser tests and
// bench.html. Each function returns the bytes.

function bytes (size) {
  const rom = new Uint8Array(size)
  return { rom, view: new DataView(rom.buffer) }
}

function ascii (rom, text, at) {
  rom.set([...text].map((c) => c.charCodeAt(0)), at)
}

function gameBoy (cartridgeType = 0, ramSize = 0, code = [0x18, 0xFE]) {
  const { rom } = bytes(32768)
  rom.set([0x00, 0xC3, 0x50, 0x01], 0x100) // nop; jp $0150
  ascii(rom, 'TEST', 0x134)
  rom[0x147] = cartridgeType
  rom[0x149] = ramSize
  rom.set(code, 0x150)
  let x = 0
  for (let i = 0x134; i <= 0x14C; i++) x = (x - rom[i] - 1) & 0xFF
  rom[0x14D] = x
  return rom
}

// Loops forever (jr -2).
export const gb = () => gameBoy()

// MBC1 with battery-backed RAM. Each boot adds one to the first byte of the
// cartridge RAM, so the byte counts boots that kept their in-game save.
export const gbCounter = () => gameBoy(0x03, 0x02, [
  0x3E, 0x0A, 0xEA, 0x00, 0x00, // ld a,$0A ; ld ($0000),a  (enable RAM)
  0xFA, 0x00, 0xA0, 0x3C, 0xEA, 0x00, 0xA0, // ld a,($A000) ; inc a ; ld ($A000),a
  0x18, 0xFE // jr -2
])

export function gba () {
  const { rom, view } = bytes(1024)
  view.setUint32(0, 0xEA00002E, true) // b $C0
  rom[0xB2] = 0x96
  let x = 0
  for (let i = 0xA0; i <= 0xBC; i++) x = (x - rom[i]) & 0xFF
  rom[0xBD] = (x - 0x19) & 0xFF
  view.setUint32(0xC0, 0xEAFFFFFE, true) // b .
  return rom
}

export function nes () {
  const { rom } = bytes(16 + 16384 + 8192)
  rom.set([0x4E, 0x45, 0x53, 0x1A, 1, 1]) // iNES, 16 KB PRG, 8 KB CHR
  rom.set([0x4C, 0x00, 0xC0], 16) // jmp $C000
  rom.set([0x00, 0xC0, 0x00, 0xC0, 0x00, 0xC0], 16 + 0x3FFA) // vectors
  return rom
}

export function snes () {
  const { rom, view } = bytes(32768)
  ascii(rom, 'TEST SNES', 0x7FC0)
  rom[0x7FD5] = 0x20 // LoROM
  rom[0x7FD7] = 0x08
  view.setUint16(0x7FFC, 0x8000, true) // reset vector
  rom.set([0x80, 0xFE]) // bra -2
  return rom
}

export function genesis () {
  const { rom, view } = bytes(0x10000)
  view.setUint32(0, 0x00FFFE00) // stack
  view.setUint32(4, 0x200) // entry
  ascii(rom, 'SEGA MEGA DRIVE ', 0x100)
  view.setUint16(0x200, 0x60FE) // bra.s *
  return rom
}

// A blank cartridge: the Vectrex runs its built-in game.
export const vectrex = () => new Uint8Array(4096)

export function pce () {
  const { rom, view } = bytes(8192)
  rom.set([0x80, 0xFE]) // bra -2 at $E000
  for (const at of [0x1FF6, 0x1FF8, 0x1FFA, 0x1FFC, 0x1FFE]) view.setUint16(at, 0xE000, true)
  return rom
}

export function atari2600 () {
  const { rom, view } = bytes(4096)
  rom.set([0x78, 0xD8, 0x4C, 0x02, 0xF0]) // sei; cld; jmp $F002
  view.setUint16(0xFFC, 0xF000, true)
  view.setUint16(0xFFE, 0xF000, true)
  return rom
}

export function atari7800 () {
  const { rom, view } = bytes(128 + 16384)
  rom[0] = 1
  ascii(rom, 'ATARI7800', 1)
  ascii(rom, 'TEST', 17)
  view.setUint32(49, 16384)
  rom[55] = 1
  rom[56] = 1
  ascii(rom, 'ACTUAL CART DATA STARTS HERE', 100)
  rom.set([0x78, 0xD8, 0x4C, 0x02, 0xC0], 128) // sei; cld; jmp $C002
  for (const at of [0x3FFA, 0x3FFC, 0x3FFE]) view.setUint16(128 + at, 0xC000, true)
  return rom
}

export function neoGeoPocket () {
  const { rom, view } = bytes(0x80000)
  ascii(rom, 'COPYRIGHT BY SNK CORPORATION', 0)
  view.setUint32(0x1C, 0x200040, true) // entry
  rom[0x23] = 0x10 // color
  ascii(rom, 'TEST', 0x24)
  rom.set([0x68, 0xFE], 0x40) // jr T,*
  return rom
}

export function wonderSwan () {
  const { rom, view } = bytes(0x20000)
  rom.set([0xFA, 0xEB, 0xFE], 0x10000) // cli; jmp $ (F000:0000)
  rom.set([0xEA, 0x00, 0x00, 0x00, 0xF0, 0, 0, 0, 0, 0, 0x00, 0x00, 0x04], 0x1FFF0) // jmp far F000:0000
  let sum = 0
  for (let i = 0; i < rom.length - 2; i++) sum = (sum + rom[i]) & 0xFFFF
  view.setUint16(0x1FFFE, sum, true)
  return rom
}

export function virtualBoy () {
  const { rom, view } = bytes(0x80000)
  view.setUint16(0x80000 - 16, 0x8A00, true) // br *
  return rom
}

export function pokemonMini () {
  const { rom } = bytes(0x8000)
  ascii(rom, 'MN', 0x2100)
  rom.set([0xF1, 0xFE], 0x2102) // jrs *
  ascii(rom, 'NINTENDO', 0x21A4)
  ascii(rom, 'MTST', 0x21AC)
  return rom
}

// A .z80 snapshot: jr * at 0x8000, and the screen's colour memory in stripes.
export function zxSpectrum () {
  const header = new Uint8Array(30)
  const view = new DataView(header.buffer)
  view.setUint16(6, 0x8000, true) // PC
  view.setUint16(8, 0xFF00, true) // SP
  header[12] = 0x02 << 1 // red border
  const memory = new Uint8Array(49152)
  memory.set([0x18, 0xFE], 0x4000)
  for (let i = 0; i < 768; i++) memory[0x1800 + i] = (((i >> 5) % 8) << 3) | 0x40
  const rom = new Uint8Array(header.length + memory.length)
  rom.set(header)
  rom.set(memory, header.length)
  return rom
}

// A Commodore 64 BASIC program: 10 POKE 53280,2:POKE 53281,2:GOTO 10 (a red
// screen), as a .prg: load address, then the tokenised lines.
export function c64 () {
  const start = 0x0801
  const line = [0x0A, 0x00, 0x97, ...ascii32(' 53280,2:'), 0x97, ...ascii32(' 53281,2:'), 0x89, ...ascii32(' 10'), 0x00]
  const next = start + 2 + line.length
  return new Uint8Array([start & 0xFF, start >> 8, next & 0xFF, next >> 8, ...line, 0x00, 0x00])
}

function ascii32 (text) {
  return [...text].map((c) => c.charCodeAt(0))
}

// An Atari 8-bit .xex: LDA #$34; STA 712 (the border colour); JMP to itself,
// with a run address.
export function atari800 () {
  const code = [0xA9, 0x34, 0x8D, 0xC8, 0x02, 0x4C, 0x05, 0x20]
  const end = 0x2000 + code.length - 1
  return new Uint8Array([
    0xFF, 0xFF, 0x00, 0x20, end & 0xFF, end >> 8, ...code,
    0xE0, 0x02, 0xE1, 0x02, 0x00, 0x20
  ])
}

// A TIC-80 cartridge with one chunk, the Lua code (chunk type 5).
export function tic80 () {
  const code = ascii32('-- script: lua\nfunction TIC() cls(2) end\n')
  return new Uint8Array([5, code.length & 0xFF, code.length >> 8, 0, ...code])
}

// file name -> generator, for every core that can run a test program.
export const all = {
  'test.gb': gb,
  'counter.gb': gbCounter,
  'test.gba': gba,
  'test.nes': nes,
  'test.sfc': snes,
  'test.md': genesis,
  'test.32x': genesis,
  'test.vec': vectrex,
  'test.pce': pce,
  'test.a26': atari2600,
  'test.a78': atari7800,
  'test.ngp': neoGeoPocket,
  'test.ws': wonderSwan,
  'test.vb': virtualBoy,
  'test.min': pokemonMini,
  'test.z80': zxSpectrum,
  'test.prg': c64,
  'test.xex': atari800,
  'test.tic': tic80
}
