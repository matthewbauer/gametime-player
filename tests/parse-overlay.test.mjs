import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOverlay } from '../utils.js'

// Cut down from overlays/gamepads/snes/snes.cfg.
const cfg = `overlays = 3

overlay0_name = "landscape"
overlay0_range_mod = 1.5
overlay0_descs = 4
overlay0_desc0 = "a,0.9,0.8,radial,0.04,0.07"
overlay0_desc0_overlay = a.png
overlay0_desc1 = "left|down,0.1,0.9,radial,0.03,0.05"
overlay0_desc1_range_mod = 1
overlay0_desc2 = "menu_toggle,0.5,0.1,radial,0.025,0.04"
overlay0_desc2_overlay = rgui.png
overlay0_desc3 = "overlay_next,0.3,0.1,radial,0.025,0.04"
overlay0_desc3_overlay = rotate.png
overlay0_desc3_next_target = "portrait"

overlay1_name = "portrait"
overlay1_descs = 1
overlay1_desc0 = "nul,0.2,0.8,rect,0.2,0.1"
overlay1_desc0_overlay = dpad.png

overlay2_name = "menu"
overlay2_descs = 1
overlay2_desc0 = "load_state,270,90,rect,120,30"
`

test('reads the landscape and portrait layouts', function () {
  const { landscape, portrait, menu } = parseOverlay(cfg)
  assert.deepEqual(landscape, [
    { x: 0.9, y: 0.8, circle: true, width: 0.08, height: 0.14, ids: [1], rangeMod: 1.5, src: 'a.png' },
    { x: 0.1, y: 0.9, circle: true, width: 0.06, height: 0.1, ids: [14, 13], rangeMod: 1 },
    { x: 0.5, y: 0.1, circle: true, width: 0.05, height: 0.08, menu: true, src: 'rgui.png' }
  ])
  assert.deepEqual(portrait, [
    { x: 0.2, y: 0.8, circle: false, width: 0.4, height: 0.2, src: 'dpad.png' }
  ])
  assert.equal(menu, undefined)
})
