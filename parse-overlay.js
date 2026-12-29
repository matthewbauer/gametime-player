#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

// RetroArch overlay .cfg files are plain `key = value` lines.
function parseCfg (text) {
  var values = {}
  for (var line of text.split(/\r?\n/)) {
    var match = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  return values
}

var filename = process.argv[2]

var overlays = parseCfg(fs.readFileSync(filename, 'utf-8'))
var buttons = []

var i = 0
for (var j = 0; j < overlays['overlay' + i + '_descs']; j++) {
  var button = {}
  var data = overlays['overlay' + i + '_desc' + j].split(',')
  var id = {
    "left": 14,
    "right": 15,
    "up": 12,
    "down": 13,
    "start": 9,
    "select": 8,
    "a": 1,
    "b": 0,
    "l": 4,
    "r": 5,
    "x": 3,
    "y": 2
  }[data[0]]
  if (id !== undefined) {
    button.id = id
  }
  button.x = parseFloat(data[1])
  button.y = parseFloat(data[2])
  button.circle = data[3] === 'radial'
  button.width = parseFloat(data[4])
  button.height = parseFloat(data[5])
  if (overlays['overlay' + i + '_desc' + j + '_overlay']) {
    button.src = overlays['overlay' + i + '_desc' + j + '_overlay']
  }
  buttons.push(button)
}

fs.writeFileSync(path.join(path.dirname(filename), 'index.json'), JSON.stringify(buttons, null, '  '))
