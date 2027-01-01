# gametime-player

A super simple JavaScript based libretro frontend.

[![The gametime-player drop screen](screenshot.png)](https://gpemu.com/)

**[Play it now](https://gpemu.com/)**: drop a ROM on the page. Runs Game Boy, GBA, NES, SNES, N64, Genesis and more in the browser, with no install.

## Demo

A running demo is available at https://gpemu.com/.

## Cores

| System | Core |
|---|---|
| Game Boy, Game Boy Color | Gambatte |
| Game Boy Advance | mGBA |
| NES | Nestopia |
| SNES | Snes9x |
| Master System, Game Gear, Genesis / Mega Drive, Pico | Genesis Plus GX |
| 32X | PicoDrive |
| Game & Watch | gw |
| Vectrex | vecx |
| PC Engine / TurboGrafx-16 | Beetle PCE Fast |
| Atari 2600 | Stella 2014 |
| Atari 7800 | ProSystem |
| Neo Geo Pocket (Color) | Beetle NeoPop |
| WonderSwan (Color) | Beetle WonderSwan |
| Virtual Boy | Beetle VB |
| Pokémon Mini | PokeMini |
| ZX Spectrum | Fuse |
| Nintendo 64 | Mupen64Plus-Next |
| Commodore 64 | VICE |
| Atari 400/800/XL/XE | Atari800 |
| Arcade (zips of MAME 0.78 romsets) | MAME 2003-Plus |
| TIC-80 | TIC-80 |

A zip with no game for the other systems inside is taken to be an arcade game;
MAME goes by its name (`pacman.zip`), so keep the romset's name.

Mario Paint and Mario & Wario need a SNES mouse to play so it is
configured by default, based on name in ROM header. Seperate buttons
are provided on touch screens to click. Light gun games work
similarly. Again, detection of a light gun game is based on the ROM
header.

Snes9x, Genesis Plus GX, PicoDrive and MAME 2003-Plus are free for
non-commercial use only.
The build writes `vendor/SOURCES.txt`, which lists each core's license and the
exact upstream source it was built from; the page links to it.

## Linking to a game

Put a ROM's address after a `#` to link straight to it, and a title after a
second `#` if you like:

    https://gpemu.com/#https://example.com/game.gb#My%20Game

If the file's name doesn't say what kind of game it is, add that to the title:
`#https://example.com/game.bin#My%20Game.md` is a Genesis game.

A small game can be in the link itself, in base64, with its type at the end of the
title. Nothing is fetched then. Chrome allows links of up to 2 MB, Firefox 1 MB.

    echo "https://gpemu.com/#data:;base64,$(gzip -9c game.gb | base64 | tr -d '\n')#My%20Game.gb.gz"

A link to a file on GitHub works as it is. Any other site has to let other pages
fetch from it (CORS).

## Installing

You need [Nix](https://nixos.org) with flakes.

```sh
git clone --recursive https://github.com/matthewbauer/gametime-player.git
cd gametime-player
nix build -o vendor
nix run .#serve
```

Then open [localhost:8080](http://localhost:8080).

`nix build` compiles the emulator cores to WebAssembly with Emscripten, using
the sources nixpkgs pins for its own libretro cores, and puts them in `vendor/`
along with the few JavaScript libraries the page uses. The page itself has no
build step.

To deploy, build the whole site (the page, `vendor/` and the overlays it
uses) and publish the result:

```sh
nix build '.?submodules=1#site'   # the overlays are a git submodule
cp -rL result <somewhere to publish>
```

Pushing to `master` does that with GitHub Actions, for both Cloudflare (gpemu.com)
and GitHub Pages. Cloudflare needs two secrets in the repository:
`CLOUDFLARE_API_TOKEN`, made from Cloudflare's "Edit Cloudflare Workers" template,
and `CLOUDFLARE_ACCOUNT_ID`. To deploy there by hand, run `npx wrangler deploy`,
which builds the site with `build.sh` first.

Other useful commands:

```sh
nix build .#mgba     # just one core
nix flake check      # run the tests, including tests/ in headless Chromium
nix develop          # a shell with emscripten, node and python
```

The browser tests (`tests/browser.mjs`) serve the built site at
`/gametime-player/`, load it in headless Chromium from nixpkgs (software WebGL,
no display needed), and play test programs from `tests/roms.mjs` on every core,
plus a fake core for the menus, saves and errors. With the overlays submodule
checked out (`nix flake check '.?submodules=1'`) they test the touch overlay too.
To run them by hand against a build:

```sh
nix build '.?submodules=1#site'
tests/fixtures.sh /tmp/fixtures
node tests/browser.mjs result /tmp/fixtures path/to/chrome-headless-shell [name filter]
```

The N64 and arcade tests use two files `fixtures.sh` can't make, which the
flake downloads (see `downloadedFixtures` in `flake.nix`); copy them into the
fixtures folder as `cube.z64` and `gridlee.zip` to run those tests by hand.

`bench.html` times each core (open it while `nix run .#serve` is running).
`nix build .#gambatte-asmjs` builds Gambatte as plain JavaScript instead of
WebAssembly, for comparison.
