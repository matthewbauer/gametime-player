#!/usr/bin/env bash
# Writes the test files for tests/browser.mjs into $1: the test programs from
# tests/roms.mjs, and archives of them. Needs node, zip, 7zz, tar, gzip and xz
# (flake.nix provides them).
set -euo pipefail
out=$1
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"

node --input-type=module -e "
import fs from 'node:fs'
import { all } from '$here/roms.mjs'
for (const [name, make] of Object.entries(all)) fs.writeFileSync('$out/' + name, make())
"

work=$(mktemp -d)
mkdir -p "$work/dir"
cp "$out/test.gb" "$work/dir/game.gb"
echo 'not a game' > "$work/dir/readme.txt"
long="dir/$(printf 'a%.0s' $(seq 1 110))"
mkdir -p "$work/$long"
cp "$out/test.gb" "$work/$long/long name.gb"

cd "$work"
zip -q "$out/game.zip" dir/readme.txt dir/game.gb
7zz a -bso0 -bsp0 "$out/game.7z" dir/game.gb
7zz a -bso0 -bsp0 -ms=on "$out/solid.7z" dir/readme.txt dir/game.gb
tar -cf "$out/game.tar" dir/readme.txt dir/game.gb
tar -czf "$out/game.tar.gz" dir/readme.txt dir/game.gb
tar -czf "$out/game.tgz" dir/game.gb
tar -cJf "$out/game.tar.xz" dir/readme.txt dir/game.gb
tar -cJf "$out/game.txz" dir/game.gb
tar --format=gnu -cf "$out/longname-gnu.tar" "$long"
tar --format=posix -cf "$out/longname-posix.tar" "$long"
tar -cf "$out/norom.tar" dir/readme.txt
gzip -c dir/game.gb > "$out/game.gb.gz"
xz -c dir/game.gb > "$out/game.gb.xz"
gzip -c dir/readme.txt > "$out/readme.txt.gz"
printf 'not gzip' > "$out/junk.gz"
printf 'not xz' > "$out/junk.xz"
printf 'not 7z' > "$out/junk.7z"
rm -rf "$work"
