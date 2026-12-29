/* global self, fetch, caches */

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
