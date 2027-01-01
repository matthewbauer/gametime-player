import test from 'node:test'
import assert from 'node:assert/strict'
import * as utils from '../utils.js'

var files = {
  'Pokemon Ruby.GBA': 'gba',
  'Dr. Mario (Rev 1.1).gb': 'gb'
}

test('testing file name detection', function() {
  for (var file in files) {
    assert.equal(utils.getExtension(file), files[file])
  }
})
