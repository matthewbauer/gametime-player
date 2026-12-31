/* global self, fetch, caches, setTimeout, clearTimeout */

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
  if (event.request.method === 'GET') event.respondWith(answer(event))
})

// The network's answer if there is one, so the page is up to date. A connection
// can also be there and never answer (Wi-Fi on a plane), so don't wait for long
// when there's a copy.
async function answer ({ request, clientId, resultingClientId }) {
  const page = resultingClientId || clientId
  const cache = await caches.open('gametime-player')
  const copy = await cache.match(request)
  if (copy && usingCopies.has(page)) return copy
  try {
    const response = copy ? await arrives(request) : await fetch(request)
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
async function arrives (request) {
  const response = await soon(fetch(request))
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
