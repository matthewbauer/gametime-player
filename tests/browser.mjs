#!/usr/bin/env node
// Runs tests/page.mjs against a built site in headless Chromium.
//
//   node tests/browser.mjs <site> <fixtures> <chrome-headless-shell> [name filter]
//
// It serves the site at /gametime-player/ (like the real deployment) and the
// test files at /fixtures/, and fails if the page asks for anything else.
// Chromium is driven over the DevTools protocol with Node's own WebSocket, so
// there's nothing to install. flake.nix runs this as the `browser` check.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { helpers, tests } from './page.mjs'

const [site, fixtures, chrome, filter] = process.argv.slice(2)
if (!site || !fixtures || !chrome) {
  console.error('usage: node tests/browser.mjs <site> <fixtures> <chrome-headless-shell> [name filter]')
  process.exit(2)
}
const here = path.dirname(new URL(import.meta.url).pathname)
const PREFIX = '/gametime-player/'

// settings.json plus file types for the fake core (tests/fake-core.js) and for
// a core that doesn't exist.
const settings = JSON.parse(fs.readFileSync(path.join(site, 'settings.json'), 'utf8'))
Object.assign(settings.extensions, { fake: 'fake', fakegenesis: 'fakegenesis', fakesnes: 'fakesnes', fake64: 'fake64', gone: 'gone' })
settings.controls.fake64 = settings.controls.mupen64plus_next
settings.controls.fakegenesis = settings.controls.genesis_plus_gx
settings.rumblePakGames.push('0000ABCD') // rumble.z64
settings.overlays.fakesnes = settings.overlays.snes9x
for (const name of ['overlays', 'overlayKinds', 'overlayKeys']) settings[name].fake64 = settings[name].mupen64plus_next

// The web server.
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' }
const strayRequests = []
// How a test makes the network go bad: POST /network/<state>.
//   silent   requests get no answer
//   stalls   they get half of one
//   trickles they get it all, slowly
//   updated  utils.js has changed
let network = 'fine'
const server = http.createServer(function (request, response) {
  const url = decodeURIComponent(new URL(request.url, 'http://x').pathname)
  if (url.startsWith('/network/')) {
    if (request.method === 'POST') network = url.slice('/network/'.length)
    return response.end()
  }
  if (network === 'silent') return
  let file = null
  if (url === PREFIX + 'settings.json') {
    response.writeHead(200, { 'content-type': 'application/json' })
    return response.end(JSON.stringify(settings))
  } else if (/^\/gametime-player\/vendor\/cores\/fake\w*\.js$/.test(url)) {
    file = path.join(here, 'fake-core.js')
  } else if (url.startsWith(PREFIX)) {
    file = path.join(site, url.slice(PREFIX.length) || 'index.html')
  } else if (url.startsWith('/fixtures/')) {
    file = path.join(fixtures, url.slice('/fixtures/'.length))
  } else if (url !== '/favicon.ico') { // browsers ask for that on their own
    strayRequests.push(url)
  }
  if (network === 'updated' && url === PREFIX + 'utils.js') {
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=600' })
    return response.end(fs.readFileSync(file) + '\n// updated')
  }
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  if (!file || !fs.existsSync(file)) {
    response.writeHead(404)
    return response.end()
  }
  // Cached for 10 minutes, like on GitHub Pages. Fixtures can be fetched from
  // localhost too, which is another site than 127.0.0.1.
  const shared = url.startsWith('/fixtures/') ? { 'access-control-allow-origin': '*' } : {}
  response.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600', ...shared })
  if (network === 'stalls' || network === 'trickles') {
    const data = fs.readFileSync(file)
    const half = Math.ceil(data.length / 2)
    response.write(data.subarray(0, half))
    // Longer than worker.js waits in all, but never silent for that long.
    if (network === 'trickles') setTimeout(() => { response.write(data.subarray(half, half + 1)); setTimeout(() => response.end(data.subarray(half + 1)), 1200) }, 1200)
    return
  }
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}${PREFIX}`

// Chromium, with WebGL in software so no GPU is needed.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gametime-chrome-'))
const browser = spawn(chrome, [
  '--headless',
  '--no-sandbox',
  '--no-first-run',
  '--remote-debugging-port=0',
  `--user-data-dir=${profile}`,
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--autoplay-policy=no-user-gesture-required',
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] })
const endpoint = await new Promise(function (resolve, reject) {
  let output = ''
  browser.stderr.on('data', function (chunk) {
    output += chunk
    const match = output.match(/DevTools listening on (ws:\/\/\S+)/)
    if (match) resolve(match[1])
  })
  browser.on('exit', (code) => reject(new Error(`Chromium exited (${code}):\n${output}`)))
  setTimeout(() => reject(new Error('Chromium did not start:\n' + output)), 30000)
})

// A small DevTools protocol client.
const socket = new WebSocket(endpoint)
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
let nextId = 0
const pending = new Map()
const listeners = new Set()
socket.onmessage = function ({ data }) {
  const message = JSON.parse(data)
  if (message.id !== undefined) {
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  } else {
    for (const listener of listeners) listener(message)
  }
}
function send (method, params = {}, sessionId) {
  const id = ++nextId
  socket.send(JSON.stringify({ id, method, params, sessionId }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
function waitFor (method, sessionId, timeout = 30000) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`timed out waiting for ${method}`)) }, timeout)
    const listener = function (message) {
      if (message.method === method && message.sessionId === sessionId) {
        clearTimeout(timer)
        listeners.delete(listener)
        resolve(message.params)
      }
    }
    listeners.add(listener)
  })
}

// `async run () {}` (method shorthand) isn't an expression on its own.
function asFunction (fn) {
  const source = fn.toString()
  return /^(async\s+)?(function\b|\()/.test(source) ? source : 'async function ' + source.replace(/^async\s+/, '')
}

// One test: a fresh profile, a page per step.
async function runTest (test) {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const errors = []
  const onMessage = function (message) {
    if (message.sessionId !== sessionId) return
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
  }
  listeners.add(onMessage)
  try {
    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    if (test.touch) {
      await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, ...test.touch, deviceScaleFactor: 1, mobile: true }, sessionId)
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId)
    }
    if (test.window) await send('Emulation.setDeviceMetricsOverride', { ...test.window, deviceScaleFactor: 1, mobile: false }, sessionId)
    const steps = test.steps || [test.run]
    const checks = {}
    let carry = test.args
    for (const step of steps) {
      const loaded = waitFor('Page.loadEventFired', sessionId)
      await send('Page.navigate', { url: base + (test.hash?.(new URL(base).origin) ?? '') }, sessionId)
      await loaded
      const expression = `(async () => {\n${helpers}\nreturn await (${asFunction(step)})(${JSON.stringify(carry ?? null)})\n})()`
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 }, sessionId)
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
      const value = result.value || {}
      Object.assign(checks, test.steps ? value.checks : value)
      carry = test.steps ? value.next : carry
    }
    return { checks, errors }
  } catch (e) {
    return { checks: { 'ran without throwing': e.message }, errors }
  } finally {
    network = 'fine'
    listeners.delete(onMessage)
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {})
  }
}

let failures = 0
let skipped = 0
// The overlays are a git submodule; without them there's no touch overlay.
const haveOverlays = fs.existsSync(path.join(site, 'overlays'))
const selected = tests.filter((test) => !filter || test.name.includes(filter))
for (const test of selected) {
  if (test.touch && !haveOverlays) {
    console.log(`- ${test.name}: skipped (no overlays; build with '.?submodules=1')`)
    skipped++
    continue
  }
  const started = Date.now()
  const { checks, errors } = await runTest(test)
  const failed = Object.entries(checks).filter(([, ok]) => ok !== true)
  failures += failed.length
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`${failed.length ? '✘' : '✔'} ${test.name} (${Object.keys(checks).length} checks, ${seconds}s)`)
  for (const [name, why] of failed) console.log(`    ✘ ${name}${why === false ? '' : ': ' + why}`)
  if (failed.length && errors.length) console.log('    console errors:\n      ' + errors.slice(0, 5).join('\n      '))
}
if (strayRequests.length) {
  failures++
  console.log('✘ requests outside ' + PREFIX + ':\n    ' + [...new Set(strayRequests)].join('\n    '))
} else {
  console.log(`✔ every request stayed under ${PREFIX}`)
}
console.log(failures ? `${failures} failed` : `all ${selected.length - skipped} tests passed` + (skipped ? `, ${skipped} skipped` : ''))

socket.close()
const exited = new Promise((resolve) => browser.once('exit', resolve))
browser.kill()
await exited
server.close()
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
process.exit(failures ? 1 : 0)
