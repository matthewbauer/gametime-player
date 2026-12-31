import test from 'node:test'
import assert from 'node:assert/strict'
import { batteryFile, batteryFromFile, hasBattery } from '../utils.js'

const gba = (kind) => new TextEncoder().encode('....' + kind + '....')

test('GBA saves are cut to the size of the game\'s chip', function () {
  const sram = new Uint8Array(131072)
  for (const [kind, size] of [['FLASH1M_V103', 131072], ['FLASH512_V131', 65536], ['FLASH_V126', 65536], ['SRAM_V113', 32768], ['SRAM_F_V102', 32768], ['EEPROM_V124', 8192], ['nothing', 131072]]) {
    assert.equal(batteryFile('mgba', sram, gba(kind)).length, size, kind)
  }
  assert.equal(batteryFile('snes9x', new Uint8Array(2048), gba('SRAM_V113')).length, 2048)
})

test('a blank chip is not a save', function () {
  assert.equal(hasBattery(undefined), false)
  assert.equal(hasBattery(new Uint8Array(0)), false)
  assert.equal(hasBattery(new Uint8Array(8).fill(0xFF)), false)
  assert.equal(hasBattery(new Uint8Array([0xFF, 1])), true)
})

test('reads save files from other emulators', function () {
  assert.equal(batteryFromFile(new Uint8Array(32768), 32768).length, 32768)
  assert.equal(batteryFromFile(new Uint8Array(32768 + 48), 32768).length, 32768) // with a clock
  const padded = batteryFromFile(new Uint8Array(32768), 131072)
  assert.deepEqual([padded.length, padded[32767], padded[32768]], [131072, 0, 0xFF])
  assert.equal(batteryFromFile(new Uint8Array(100), 32768), null)
  assert.equal(batteryFromFile(new Uint8Array(700000), 131072), null)
  assert.equal(batteryFromFile(new Uint8Array(0), 0), null)
})
