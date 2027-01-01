/* global self, fetch, caches, File, Response, URL, setTimeout, clearTimeout */

// Keeps a copy of everything the page loads, for when there's no network.

// Start right away, on pages that are already open too, rather than from the
// next visit. (index.js sees to what they loaded before this.)
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

const PATIENCE = 2000 // ms without hearing anything before using the copy

// Pages that have had to use a copy. The rest of what they load comes from there
// too: it's quicker, and new files might not work with old ones.
const usingCopies = new Set()

self.addEventListener('fetch', function (event) {
  const { method, cache, url } = event.request
  if (method === 'POST' && url === new URL('share', self.registration.scope).href) event.respondWith(receive(event.request))
  if (method !== 'GET') return
  // A link can ask for its game to be downloaded every time (index.js, "refresh").
  if (cache === 'reload' && new URL(url).origin !== self.location.origin) return
  event.respondWith(answer(event))
})

// A file shared to the app (share_target in manifest.webmanifest). Nothing on the
// server could take it, so leave it where index.js finds it.
async function receive (request) {
  const file = (await request.formData()).get('game')
  if (file instanceof File) {
    const cache = await caches.open('shared')
    await cache.put('shared', new Response(file, { headers: { 'x-name': encodeURIComponent(file.name) } }))
  }
  return Response.redirect('./#shared', 303)
}

// The network's answer if there is one, so the page is up to date. A connection
// can also be there and never answer (Wi-Fi on a plane), so don't wait for long
// when there's a copy.
async function answer ({ request, clientId, resultingClientId }) {
  const page = resultingClientId || clientId
  const cache = await caches.open('gametime-player')
  const copy = await cache.match(request)
  // Ask whether our own files have changed, rather than trust the browser's cache
  // for as long as the server allows. That could give a new index.js an old
  // utils.js, without something it needs.
  const ours = new URL(request.url).origin === self.location.origin
  const options = ours ? { cache: 'no-cache' } : undefined
  if (copy && usingCopies.has(page)) return copy
  // Everything from elsewhere is a game someone linked to. Those don't change, so
  // one we have is good. (A web page isn't a game: it's an error, or a login.)
  if (copy && !ours && !/^text\/html/.test(copy.headers.get('content-type'))) return copy
  try {
    const response = copy ? await arrives(request, options) : await fetch(request, options)
    if (response.ok) cache.put(request, response.clone()).catch(console.warn)
    return response
  } catch (e) {
    if (!copy) throw e
    if (page) usingCopies.add(page)
    return copy
  }
}

// Fetches all of something, giving up when nothing comes for a while. One that's
// slow but coming is fine.
async function arrives (request, options) {
  const response = await soon(fetch(request, options))
  const reader = response.clone().body?.getReader()
  while (reader && !(await soon(reader.read())).done);
  return response
}

function soon (promise) {
  let timer
  const tooLong = new Promise(function (resolve, reject) {
    timer = setTimeout(() => reject(new Error('nothing came')), PATIENCE)
  })
  return Promise.race([promise, tooLong]).finally(() => clearTimeout(timer))
}
