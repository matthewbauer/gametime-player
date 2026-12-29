export function getExtension (filename) {
  var parts = filename.split('.')
  return parts[parts.length - 1].toLowerCase()
}

// RetroArch overlay .cfg files are plain `key = value` lines. Each file has
// numbered layouts; we use the ones named "landscape" and "portrait".
export function parseOverlay (text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  const layouts = {}
  for (let i = 0; i < Number(values.overlays); i++) {
    const name = values[`overlay${i}_name`]
    if (name !== 'landscape' && name !== 'portrait') continue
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
      const ids = action.split('|').map((part) => OVERLAY_BUTTONS[part])
      if (ids.every((id) => id !== undefined)) {
        button.ids = ids
        // While a finger holds the button, it counts as held this much
        // further out, so it doesn't drop when the finger drifts.
        button.rangeMod = Number(values[key + '_range_mod'] || rangeMod)
      }
      if (action === 'menu_toggle') button.menu = true
      if (values[key + '_overlay']) button.src = values[key + '_overlay']
      buttons.push(button)
    }
    layouts[name] = buttons
  }
  return layouts
}

// W3C standard gamepad button indexes for the names RetroArch overlays use.
const OVERLAY_BUTTONS = { b: 0, a: 1, y: 2, x: 3, l: 4, r: 5, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15 }
