/* global self, fetch, caches */

// Keeps a copy of everything the page loads, for when there's no network.

// Start right away, on pages that are already open too, rather than from the
// next visit. (index.js sees to what they loaded before this.)
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return
  event.respondWith(
    caches.open('gametime-player').then(function (cache) {
      return fetch(event.request).then(function (response) {
        if (response.ok) cache.put(event.request, response.clone())
        return response
      }).catch(function () {
        return cache.match(event.request)
      })
    })
  )
})
