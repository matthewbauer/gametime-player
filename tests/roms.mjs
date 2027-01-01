// Tiny test programs, one per system: just enough header for each core to
// accept the file, and code that loops forever. Used by the browser tests.
// Each function returns the bytes.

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

// Has Mario Paint's title, so the page plugs in a mouse. The screen's colour is
// the low byte of what the console read from port 1, twice: black for a
// gamepad, 0x0101 for a mouse, plus 0x4040 with its left button down and
// 0x8080 with its right.
export function snesMouse () {
  const rom = snes()
  ascii(rom, 'MARIOPAINT           ', 0x7FC0)
  // Mario Paint's cursor limits: x from -16 to 272, y from 8 to 216.
  const setUp = [[0x04D4, 0xF0], [0x04D5, 0xFF], [0x04D6, 0x10], [0x04D7, 0x01], [0x04D8, 0x08], [0x04D9, 0], [0x04DA, 0xD8], [0x04DB, 0]]
    .flatMap(([at, value]) => [0xA9, value, 0x8D, at & 0xFF, at >> 8]) // lda #value; sta at
  rom.set([
    ...setUp,
    0xA9, 0x01, 0x8D, 0x00, 0x42, // lda #1; sta $4200 (read controllers every frame)
    0xA9, 0x0F, 0x8D, 0x00, 0x21, // lda #15; sta $2100 (screen on)
    0xAD, 0x12, 0x42, 0x10, 0xFB, // lda $4212; bpl -5 (wait for vblank)
    0xAD, 0x12, 0x42, 0x4A, 0xB0, 0xFA, // lda $4212; lsr; bcs -6 (and the read)
    0x9C, 0x21, 0x21, // stz $2121
    0xAD, 0x18, 0x42, // lda $4218
    0x8D, 0x22, 0x21, 0x8D, 0x22, 0x21, // sta $2122 twice
    0x80, 0xE7 // bra to the vblank wait
  ])
  return rom
}

// Has Super Scope 6's title, so the page plugs in a Super Scope. The screen is
// black until it fires, then green 8 with blue the shot's x (of 256) over 8.
export function snesScope () {
  const rom = snes()
  ascii(rom, 'SUPER SCOPE 6        ', 0x7FC0)
  rom.set([
    0x64, 0x00, // stz $00
    0xA9, 0x01, 0x8D, 0x00, 0x42, // lda #1; sta $4200 (read controllers every frame)
    0xA9, 0x80, 0x8D, 0x01, 0x42, // lda #$80; sta $4201 (let the gun latch its position)
    0xA9, 0x0F, 0x8D, 0x00, 0x21, // lda #15; sta $2100 (screen on)
    0xAD, 0x12, 0x42, 0x10, 0xFB, // lda $4212; bpl -5 (wait for vblank)
    0xAD, 0x12, 0x42, 0x4A, 0xB0, 0xFA, // lda $4212; lsr; bcs -6 (and the read)
    0xAD, 0x3F, 0x21, 0xAD, 0x3C, 0x21, 0x85, 0x02, // lda $213F; lda $213C; sta $02 (x)
    0xAD, 0x1B, 0x42, 0x10, 0x09, // lda $421B; bpl +9 (the fire button)
    0xA5, 0x02, 0x4A, 0x29, 0x7C, 0x09, 0x01, 0x85, 0x00, // lda $02; lsr; and #$7C; ora #1; sta $00
    0x9C, 0x21, 0x21, 0x9C, 0x22, 0x21, // stz $2121; stz $2122
    0xA5, 0x00, 0x8D, 0x22, 0x21, // lda $00; sta $2122
    0xAD, 0x12, 0x42, 0x30, 0xFB, // lda $4212; bmi -5 (once a frame)
    0x80, 0xCD // bra to the vblank wait
  ])
  return rom
}

// Has Lethal Enforcers' title, so the page plugs in a Justifier.
export function snesJustifier () {
  const rom = snes()
  ascii(rom, 'LETHAL ENFORCERS     ', 0x7FC0)
  return rom
}

// Genesis Plus GX knows a Pico by its header.
export function pico () {
  const rom = genesis()
  ascii(rom, 'SEGA PICO       ', 0x100)
  return rom
}

// Later ones say this, which it doesn't know.
export function picoToys () {
  const rom = genesis()
  ascii(rom, 'SEGATOYS PICO   ', 0x100)
  return rom
}

// ...and a Menacer game by its title.
export function menacer () {
  const rom = genesis()
  ascii(rom, 'MENACER 6-GAME CARTRIDGE', 0x150)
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

// A Game & Watch game: a tar file with a Lua program, main.bs, that paints the
// screen red. That's packed with a code for each Lua word, but there's also one
// for text as it is, up to a zero.
export function gameAndWatch (more = '') {
  const code = `local image = system.newimage()
image.picture.data = string.pack('>I2I2I4', 480, 320, 0) .. ('\\0'):rep(4 * 320) ..
  string.pack('>I2I2I2', 1, 1, 0x8000 | 480) .. string.pack('>I2', 0xF800):rep(480)
system.setbackground(image.picture)
${more}
return function() return true end
`
  const bits = '111' + [...ascii32(code), 0].map((byte) => byte.toString(2).padStart(8, '0')).join('') + '11011111111111001001011' // text, end
  const program = bits.match(/.{1,8}/g).map((byte) => parseInt(byte.padEnd(8, '0'), 2))
  const { rom } = bytes(512 + Math.ceil(program.length / 512) * 512 + 1024)
  ascii(rom, 'main.bs', 0)
  ascii(rom, program.length.toString(8).padStart(11, '0'), 124)
  rom.set(program, 512)
  return rom
}

// Counts how often it has started.
export const gameAndWatchCounter = () => gameAndWatch("system.savevalue('n', (system.loadvalue('n') or 0) + 1)")

// Keeps telling the first controller's Rumble Pak to shake, if it has one. The
// program is where a cartridge's boot code goes, which the console copies to
// 0xA4000040 and runs; the data after it is at 0xA4000200.
function n64Rumble (crc) {
  const { rom, view } = bytes(0x101000)
  const words = (at, list) => list.forEach((word, i) => view.setUint32(at + 4 * i, word))
  words(0, [0x80371240, 0, 0x80000400, 0, crc])
  ascii(rom, 'TEST N64', 0x20)
  words(0x40, [
    0x3C08A480, // lui t0,$A480         serial port registers
    0x3C09A400, // lui t1,$A400         the data, here
    0x3C0AA010, // lui t2,$A010         and in main memory
    0x240B0010, // li t3,16
    0x8D2C0200, // copy: lw t4,$200(t1)
    0xAD4C0000, // sw t4,0(t2)
    0x25290004, // addiu t1,4
    0x254A0004, // addiu t2,4
    0x256BFFFF, // addiu t3,-1
    0x1560FFFA, // bnez t3,copy
    0x00000000,
    0x3C09A400, // lui t1,$A400         set up the picture
    0x3C0AA440, // lui t2,$A440
    0x240B000E, // li t3,14
    0x8D2C0240, // video: lw t4,$240(t1)
    0xAD4C0000, // sw t4,0(t2)
    0x25290004, // addiu t1,4
    0x254A0004, // addiu t2,4
    0x256BFFFF, // addiu t3,-1
    0x1560FFFA, // bnez t3,video
    0x00000000,
    0x3C0D1FC0, // lui t5,$1FC0
    0x35AD07C0, // ori t5,$07C0         the controllers' memory
    0x3C0C0010, // send: lui t4,$0010
    0xAD0C0000, // sw t4,0(t0)
    0xAD0D0010, // sw t5,$10(t0)        send the command
    0x8D0C0018, // wait: lw t4,$18(t0)
    0x318C0003, // andi t4,3
    0x1580FFFD, // bnez t4,wait
    0x00000000,
    0x3C0C0020, // lui t4,$0020
    0xAD0C0000, // sw t4,0(t0)
    0xAD0D0004, // sw t5,4(t0)          fetch the answer, which carries it out
    0x8D0C0018, // wait2: lw t4,$18(t0)
    0x318C0003, // andi t4,3
    0x1580FFFD, // bnez t4,wait2
    0x00000000,
    0x3C0B0004, // lui t3,4             not too often
    0x256BFFFF, // rest: addiu t3,-1
    0x1560FFFE, // bnez t3,rest
    0x00000000,
    0x1000FFED, // b send
    0x00000000
  ])
  // Send 35 bytes, get one back: write (3) to $C000 (and its checksum) 32 ones.
  rom.set([35, 1, 3, 0xC0, 0x1B, ...Array(32).fill(1), 0, 0xFE], 0x200)
  rom[0x23F] = 1 // there's a command to carry out
  words(0x240, [0x3202, 0x100000, 320, 2, 0, 0x03E52239, 0x20D, 0xC15, 0x0C150C15, 0x006C02EC, 0x002501FF, 0x000E0204, 0x200, 0x400])
  return rom
}

// The browser tests' settings say that the first needs no memory card.
export const n64RumblePak = () => n64Rumble(0x0000ABCD)
export const n64MemoryCard = () => n64Rumble(0x0000DCBA)

// file name -> generator, for every core that can run a test program.
export const all = {
  'test.gb': gb,
  'counter.gb': gbCounter,
  'test.gba': gba,
  'test.nes': nes,
  'test.sfc': snes,
  'mouse.sfc': snesMouse,
  'scope.sfc': snesScope,
  'justifier.sfc': snesJustifier,
  'test.md': genesis,
  'test.pco': pico,
  'segatoys.md': picoToys,
  'menacer.md': menacer,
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
  'test.tic': tic80,
  'test.mgw': () => gameAndWatch(),
  'counter.mgw': gameAndWatchCounter,
  'rumble.z64': n64RumblePak,
  'card.z64': n64MemoryCard
}
