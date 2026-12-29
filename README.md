# gametime-player

A super simple JavaScript based libretro frontend.

## Demo

A running demo is available at https://matthewbauer.us/gametime-player/. There's also a Chrome App (built from the chrome branch) available at https://chrome.google.com/webstore/detail/gpemu/jhficiigpnhhaojldmanflihieepanbb.

## Installing

The easiest way requires Node and Git.

```sh
git clone https://github.com/matthewbauer/gametime-player.git
cd gametime-player
npm install
npm start
```

That opens [localhost:8080](http://localhost:8080) in your browser.

There's no build step. `npm install` copies the libraries and emulator cores
into `vendor/` as ES modules (see `scripts/vendor.js`), and the page loads them
directly. To deploy, publish the repo as-is along with `vendor/`.
