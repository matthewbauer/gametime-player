import test from 'node:test'
import assert from 'node:assert/strict'
import { forGenesisPlus, genesisTitle, isPico, n64Crc, n64Title, nesCrc, romTitle, snesTitle, tidyTitle } from '../utils.js'

// A ROM with a header at `at`. `title` is a string or bytes.
function rom ({ size = 0x10000, at = 0x7FC0, mode = 0x20, title = 'TEST', checksum = true }) {
  const data = new Uint8Array(size)
  const view = new DataView(data.buffer)
  data.fill(0x20, at, at + 21)
  data.set(typeof title === 'string' ? [...title].map((c) => c.charCodeAt(0)) : title, at)
  data[at + 0x15] = mode
  if (checksum) {
    view.setUint16(at + 0x1C, 0xEDCB, true)
    view.setUint16(at + 0x1E, 0x1234, true)
  }
  view.setUint16(at + 0x3C, 0x8000, true)
  return data
}

test('finds the title however the cartridge maps its memory', function () {
  assert.equal(snesTitle(rom({ title: 'MARIOPAINT' })), 'MARIOPAINT')
  assert.equal(snesTitle(rom({ at: 0xFFC0, mode: 0x31, size: 0x20000, title: 'HIROM GAME' })), 'HIROM GAME')
  assert.equal(snesTitle(rom({ at: 0x40FFC0, mode: 0x35, size: 0x600000, title: 'BIG GAME' })), 'BIG GAME')
})

test('skips a copier header', function () {
  const plain = rom({ title: 'MARIOPAINT' })
  const copied = new Uint8Array(plain.length + 512)
  copied.set(plain, 512)
  assert.equal(snesTitle(copied), 'MARIOPAINT')
})

test('reads half-width katakana', function () {
  assert.equal(snesTitle(rom({ title: [0xCF, 0xD8, 0xB5] })), 'マリオ')
})

test('accepts homebrew without a checksum', function () {
  assert.equal(snesTitle(rom({ title: 'HOMEBREW', checksum: false })), 'HOMEBREW')
})

test('gives up without a readable title', function () {
  assert.equal(snesTitle(new Uint8Array(0x10000)), null)
  assert.equal(snesTitle(new Uint8Array(3)), null)
  assert.equal(snesTitle(rom({ title: ' ' })), null)
  assert.equal(snesTitle(rom({ title: [1, 2, 3] })), null)
})

const put = (data, at, text) => data.set([...text].map((c) => c.charCodeAt(0)), at)

function genesis (overseas, domestic = 'JAPANESE NAME') {
  const data = new Uint8Array(0x8000)
  data.fill(0x20, 0x100, 0x200)
  put(data, 0x100, 'SEGA MEGA DRIVE')
  put(data, 0x120, domestic)
  put(data, 0x150, overseas)
  return data
}

test('reads Genesis titles', function () {
  assert.equal(genesisTitle(genesis('SONIC THE               HEDGEHOG')), 'SONIC THE HEDGEHOG')
  assert.equal(genesisTitle(genesis('')), 'JAPANESE NAME')
  assert.equal(genesisTitle(new Uint8Array(0x8000)), null) // Master System, say
  assert.equal(genesisTitle(new Uint8Array(3)), null)
})

test('reads interleaved .smd files', function () {
  const plain = genesis('SONIC THE HEDGEHOG')
  const smd = new Uint8Array(512 + plain.length)
  for (let block = 0; block < plain.length; block += 16384) {
    for (let i = 0; i < 8192; i++) {
      smd[512 + block + i] = plain[block + 2 * i + 1]
      smd[512 + block + 8192 + i] = plain[block + 2 * i]
    }
  }
  assert.equal(genesisTitle(smd), 'SONIC THE HEDGEHOG')
})

test('reads N64 titles in every byte order', function () {
  const z64 = new Uint8Array(0x1000)
  z64.set([0x80, 0x37, 0x12, 0x40])
  put(z64, 0x20, 'SUPER MARIO 64      ')
  for (const swap of [0, 1, 3]) assert.equal(n64Title(z64.map((_, i) => z64[i ^ swap])), 'SUPER MARIO 64')
  assert.equal(n64Title(new Uint8Array(0x1000)), null)
})

test('leaves other systems to their file names', function () {
  assert.equal(romTitle('gambatte', new Uint8Array(0x8000)), null)
})

test('tidies titles', function () {
  for (const [from, to] of [
    ['SUPER MARIO ALL_STARS', 'SUPER MARIO ALL STARS'],
    ['Mario&Wario', 'Mario&Wario'],
    ['Some_Game_(USA)', 'Some Game (USA)'],
    ['Super.Mario.World.v1.1', 'Super Mario World v1.1'],
    ['Dr. Mario (USA) (Rev 1.1)', 'Dr. Mario (USA) (Rev 1.1)'],
    ['___', '___']
  ]) assert.equal(tidyTitle(from), to)
})

test('knows a Pico game, whoever made it', function () {
  const header = (text) => { const data = new Uint8Array(0x400); put(data, 0x100, text); return data }
  const said = (rom) => String.fromCharCode(...rom.subarray(0x100, 0x110))
  for (const name of ['SEGA PICO', 'SEGATOYS PICO', 'SAMSUNG PICO']) {
    assert.equal(isPico('md', header(name)), true)
    assert.equal(said(forGenesisPlus('md', header(name))), 'SEGA PICO       ')
  }
  const original = header('SEGATOYS PICO')
  forGenesisPlus('md', original)
  assert.match(said(original), /^SEGATOYS/) // saves go by the file's own hash
  assert.equal(said(forGenesisPlus('pco', header('?'))), 'SEGA PICO       ')
  const genesisGame = header('SEGA MEGA DRIVE')
  assert.equal(forGenesisPlus('md', genesisGame), genesisGame)
  assert.equal(isPico('md', new Uint8Array(3)), false)
})

test('checksums NES games without the header', function () {
  const rom = new Uint8Array(16 + 9)
  put(rom, 0, 'NES header here!')
  put(rom, 16, '123456789')
  assert.equal(nesCrc(rom), 'CBF43926')
})

test('n64Crc reads the checksum in any byte order', () => {
  const z64 = new Uint8Array(0x1000)
  z64.set([0x80, 0x37, 0x12, 0x40])
  z64.set([0x0a, 0xB4, 0xC5, 0xD6], 0x10)
  for (const swap of [0, 1, 3]) assert.equal(n64Crc(z64.map((_, i) => z64[i ^ swap])), '0AB4C5D6')
  assert.equal(n64Crc(new Uint8Array(0x1000)), null)
})
