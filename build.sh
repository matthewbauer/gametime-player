#!/usr/bin/env bash
# Puts the whole site in _site, ready to deploy. Needs Nix. `wrangler deploy` runs
# this (see wrangler.jsonc), and so does the deploy workflow.
set -euo pipefail
cd "$(dirname "$0")"

site=$(nix --extra-experimental-features 'nix-command flakes' build '.?submodules=1#site' --no-link --print-out-paths)
rm -rf _site
cp -rL "$site" _site
chmod -R u+w _site
# Wrangler is told to leave file names alone, so / needs pointing at the page.
echo '/ /index.html 200' > _site/_redirects
