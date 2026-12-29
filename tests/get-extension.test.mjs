import test from 'node:test'
import assert from 'node:assert/strict'
import * as utils from '../utils.js'

var files = {
  'Pokemon Ruby.GBA': 'gba',
  'Pokemon Sapphire.GBA': 'gba',
  'new_Pokemon - Light Platinum.gba': 'gba',
  'Pokemon - Emerald Version (U) (1).gba': 'gba',
  'PokemonGold.gbc': 'gbc',
  'PokemonRed (2) (1).gbc': 'gbc'
}

test('testing file name detection', function() {
  for (var file in files) {
    assert.equal(utils.getExtension(file), files[file])
  }
})
