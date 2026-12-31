{
  description = "gametime-player: a small libretro frontend for the web";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      # snes9x, Genesis Plus GX, PicoDrive and MAME 2003-Plus are free for non-commercial use
      # only, which nixpkgs calls unfree. A free website is fine.
      nonCommercial = [ "snes9x" "genesis-plus-gx" "genesis_plus_gx" "picodrive" "mame2003-plus" "mame2003_plus" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f (import nixpkgs {
        inherit system;
        config.allowUnfreePredicate = pkg: builtins.elem (nixpkgs.lib.getName pkg) nonCommercial;
      }));

      packagesFor = pkgs:
        let
          inherit (pkgs) lib emscripten;

          # What retro.js calls. Everything else gets dropped by the linker.
          exportedFunctions = map (f: "_" + f) [
            "retro_init" "retro_deinit" "retro_api_version" "retro_get_system_info"
            "retro_get_system_av_info" "retro_set_environment" "retro_set_video_refresh"
            "retro_set_audio_sample" "retro_set_audio_sample_batch" "retro_set_input_poll"
            "retro_set_input_state" "retro_set_controller_port_device" "retro_reset" "retro_run"
            "retro_serialize_size" "retro_serialize" "retro_unserialize" "retro_load_game"
            "retro_unload_game" "retro_get_region" "retro_get_memory_data" "retro_get_memory_size"
            "malloc" "free"
          ];
          # For cores that draw with WebGL 2 themselves (see SET_HW_RENDER in retro.js).
          webglFlags = [ "-sMIN_WEBGL_VERSION=2" "-sMAX_WEBGL_VERSION=2" "-sFULL_ES3=1" "-sGL_ENABLE_GET_PROC_ADDRESS=1" ];

          runtimeMethods = [
            "addFunction" "getValue" "setValue" "UTF8ToString" "stringToUTF8" "lengthBytesUTF8"
            "FS" "HEAPU8" "HEAP16" "dynCall"
          ];

          # Each core becomes an ES module exporting `createCore()`, which
          # resolves to a fresh instance with its own memory.
          runtimeFlags = wasm: extraRuntimeMethods: [
            "-O3"
            "-sMODULARIZE" "-sEXPORT_ES6" "-sEXPORT_NAME=createCore"
            "-sENVIRONMENT=web,worker,node"
            "-sALLOW_MEMORY_GROWTH" "-sALLOW_TABLE_GROWTH" "-sSTACK_SIZE=1MB"
            "-sFORCE_FILESYSTEM" "-sEXIT_RUNTIME=0"
            "-sEXPORTED_RUNTIME_METHODS=${lib.concatStringsSep "," (runtimeMethods ++ extraRuntimeMethods)}"
          ] ++ lib.optional (!wasm) "-sWASM=0";
          linkFlags = wasm: extraRuntimeMethods: runtimeFlags wasm extraRuntimeMethods ++ [
            "-sEXPORTED_FUNCTIONS=${lib.concatStringsSep "," exportedFunctions}"
          ];

          # Emscripten's zlib, which some cores ask for (-sUSE_ZLIB). Emscripten
          # would download it; the build has no network, so the cache gets it here.
          zlibPort = pkgs.fetchurl {
            url = "https://github.com/madler/zlib/archive/refs/tags/v1.3.2.tar.gz";
            hash = "sha512-Fv6k3zB6aM8ANYWKvi/VUCUGGKl1kOICA3rNGKZm9Xr8EPiDbLvUctVKDnZTnQ5VjLJvBZ1T3lL/kGNLv09H1A==";
          };
          # Emscripten builds its libc and friends into a cache on first use. Do
          # that once here so every core doesn't repeat it.
          emscriptenCache = pkgs.runCommand "emscripten-cache" { nativeBuildInputs = [ emscripten ]; } ''
            export HOME=$TMPDIR EM_CACHE=$out
            cp -r ${emscripten}/share/emscripten/cache $out
            chmod -R u+w $out
            echo 'int main(void) { return 0; }' > c.c
            printf '#include <string>\nint main() { return std::string("x").size(); }\n' > cxx.cpp
            mkdir -p $out/ports/zlib
            tar xzf ${zlibPort} -C $out/ports/zlib
            echo https://github.com/madler/zlib/archive/refs/tags/v1.3.2.tar.gz > $out/ports/zlib/.emscripten_url
            emcc c.c -o c.js -sUSE_ZLIB=1 ${lib.escapeShellArgs (runtimeFlags true [ ])}
            em++ cxx.cpp -o cxx.js ${lib.escapeShellArgs (runtimeFlags true [ ])}
            em++ cxx.cpp -o cxx-js.js ${lib.escapeShellArgs (runtimeFlags false [ ])}
          '';

          # Builds a libretro core from the source nixpkgs uses for its native
          # build. The core's own Makefile does the compiling (platform=emscripten);
          # we stop it short of linking (`-r` makes one relocatable object) and do
          # the final link ourselves.
          mkCore = { name, nixName ? name, makefile ? "Makefile", dir ? ".", makeFlags ? [ ], cmakeFlags ? null, wasm ? true, extraInputs ? [ ], extraLinkFlags ? [ ], extraRuntimeMethods ? [ ], preBuild ? "", webgl ? false, fibers ? false }:
            let upstream = pkgs.libretro.${nixName}; in
            pkgs.stdenvNoCC.mkDerivation {
              pname = name + lib.optionalString (!wasm) "-asmjs";
              inherit (upstream) version src;
              nativeBuildInputs = [ emscripten pkgs.gnumake pkgs.python3 ] ++ extraInputs ++ lib.optional (cmakeFlags != null) pkgs.cmake;
              dontConfigure = true;
              buildPhase = ''
                runHook preBuild
                export HOME=$TMPDIR EM_CACHE=$TMPDIR/emscripten-cache
                cp -r ${emscriptenCache} $EM_CACHE
                chmod -R u+w $EM_CACHE
                cd ${dir}
                ${preBuild}
                ${if cmakeFlags != null then ''
                  emcmake cmake -B build -DCMAKE_BUILD_TYPE=Release ${lib.escapeShellArgs cmakeFlags}
                  cmake --build build --target ${name}_libretro -j$NIX_BUILD_CORES
                  # The core's archive whole (nothing in it is referenced yet), then
                  # the libraries it was built from.
                  core=$(find build -name '${name}_libretro*' \( -name '*.a' -o -name '*.bc' \) | head -1)
                  cp $core core.a # emcc would read a .bc name as bitcode
                  ar_inputs="-Wl,--whole-archive core.a -Wl,--no-whole-archive $(find build -name '*.a' ! -path "$core")"
                '' else ''
                  emmake make -f ${makefile} -j$NIX_BUILD_CORES \
                    platform=emscripten STATIC_LINKING=0 LD=em++ SHARED=-r TARGET=core.o \
                    ${lib.escapeShellArgs makeFlags}
                ''}
                # Some makefiles hand back an archive rather than one object.
                if [ -f core.o ] && head -c 7 core.o | grep -q '!<arch>'; then mv core.o core.a; ar_inputs="-Wl,--whole-archive core.a -Wl,--no-whole-archive"; fi
                emcc -c ${./cores/frontend-stubs.c} -o frontend-stubs.o
                ${lib.optionalString webgl "emcc -c ${./cores/webgl-frontend.c} -o webgl-frontend.o"}
                ${lib.optionalString fibers "emcc -c ${./cores/fiber-results.c} -o fiber-results.o"}
                em++ ''${ar_inputs:-core.o} frontend-stubs.o \
                  ${lib.optionalString webgl "webgl-frontend.o"} ${lib.optionalString fibers "fiber-results.o"} -o ${name}.js \
                  ${lib.escapeShellArgs (linkFlags wasm (extraRuntimeMethods ++ lib.optional webgl "GL")
                    ++ lib.optionals webgl webglFlags ++ lib.optional fibers "-sASYNCIFY" ++ extraLinkFlags)}
                runHook postBuild
              '';
              installPhase = ''
                mkdir -p $out
                cp ${name}.js $out/
                ${lib.optionalString wasm "cp ${name}.wasm $out/"}
              '';
              meta = { inherit (upstream.meta) license homepage; };
              passthru.upstreamSrc = upstream.src;
            };

          cores = {
            gambatte = mkCore { name = "gambatte"; makefile = "Makefile.libretro"; };
            mgba = mkCore {
              name = "mgba";
              cmakeFlags = [ "-DBUILD_LIBRETRO=ON" "-DLIBRETRO_STATIC=ON" "-DLIBMGBA_ONLY=ON" "-DUSE_ZLIB=OFF" "-DUSE_PNG=OFF" "-DUSE_SQLITE3=OFF" "-DUSE_LZMA=OFF" "-DUSE_ELF=OFF" ];
            };
            nestopia = mkCore { name = "nestopia"; dir = "libretro"; };
            snes9x = mkCore { name = "snes9x"; dir = "libretro"; };
            genesis_plus_gx = mkCore { name = "genesis_plus_gx"; nixName = "genesis-plus-gx"; makefile = "Makefile.libretro"; };
            picodrive = mkCore { name = "picodrive"; makefile = "Makefile.libretro"; };
            vecx = mkCore { name = "vecx"; makefile = "Makefile.libretro"; };
            gw = mkCore { name = "gw"; };
            beetle_pce_fast = mkCore { name = "beetle_pce_fast"; nixName = "beetle-pce-fast"; };
            stella2014 = mkCore { name = "stella2014"; };
            prosystem = mkCore { name = "prosystem"; };
            beetle_ngp = mkCore { name = "beetle_ngp"; nixName = "beetle-ngp"; };
            beetle_wswan = mkCore { name = "beetle_wswan"; nixName = "beetle-wswan"; };
            beetle_vb = mkCore { name = "beetle_vb"; nixName = "beetle-vb"; };
            pokemini = mkCore { name = "pokemini"; };
            fuse = mkCore { name = "fuse"; makefile = "Makefile.libretro"; };
            atari800 = mkCore { name = "atari800"; };
            vice_x64 = mkCore { name = "vice_x64"; nixName = "vice-x64"; makeFlags = [ "EMUTYPE=x64" "LDFLAGS=-r" ]; };
            mame2003_plus = mkCore { name = "mame2003_plus"; nixName = "mame2003-plus"; makeFlags = [ "LDFLAGS=-r" ]; };
            tic80 = mkCore {
              name = "tic80";
              dir = "core";
              cmakeFlags = [ "-DBUILD_LIBRETRO=ON" "-DLIBRETRO_STATIC=ON" "-DBUILD_PLAYER=OFF" "-DBUILD_SOKOL=OFF" "-DBUILD_SDL=OFF" "-DBUILD_DEMO_CARTS=OFF" ];
              # TIC-80 calls its clock callbacks with a void * argument these
              # don't declare: fine natively, a trap in wasm. (The grep fails the
              # build if the sed stops matching.)
              preBuild = ''
                sed -i 's/^static u64 tic80_libretro_\(counter\|frequency\)()$/static u64 tic80_libretro_\1(void *data)/' src/system/libretro/tic80_libretro.c
                grep -c 'tic80_libretro_.*(void \*data)' src/system/libretro/tic80_libretro.c
              '';
            };
            # N64. Draws with WebGL (GLideN64) rather than handing us frames.
            mupen64plus_next = mkCore {
              name = "mupen64plus_next";
              nixName = "mupen64plus";
              makeFlags = [ "GLES3=1" "HAVE_PARALLEL_RDP=0" "HAVE_PARALLEL_RSP=0" "HAVE_THR_AL=0" "LLE=0" "WITH_DYNAREC=" "LDFLAGS=-r" "GL_LIB=" ];
              webgl = true;
              fibers = true;
              extraLinkFlags = [ "-sUSE_ZLIB=1" ];
              preBuild = ''
                # clang 22 crashes on -fcommon globals (wasm has no common symbols).
                echo 'CFLAGS += -fno-common' >> Makefile
                # The emulator runs in a libco coroutine. libco's fallback for
                # unknown CPUs can't switch stacks in wasm; Emscripten's fibers
                # can (fibers = true).
                cp ${./cores/libco-emscripten.c} libretro-common/libco/emscripten.c
                sed -i 's|#include "sjlj.c"|#include "emscripten.c"|' libretro-common/libco/libco.c
                # It hands libco a void *(void *) function as void (void), which
                # works natively but traps in wasm; wrap it with the right type.
                sed -i 's|^static void\* EmuThreadFunction(void\* param)$|static void EmuThreadEntry(void);\n&|; s|(void (\*)(void))EmuThreadFunction|EmuThreadEntry|' libretro/libretro.c
                echo 'static void EmuThreadEntry(void) { EmuThreadFunction(NULL); }' >> libretro/libretro.c
              '';
            };
          };

          # A small .7z and .xz reader: sevenzip.c plus the public domain 7z and xz
          # decoders from the LZMA SDK, which is the C/ directory of the 7-Zip source.
          sevenzip = pkgs.stdenvNoCC.mkDerivation {
            pname = "sevenzip";
            inherit (pkgs._7zz) version src;
            nativeBuildInputs = [ emscripten ];
            dontConfigure = true;
            buildPhase = ''
              export HOME=$TMPDIR EM_CACHE=$TMPDIR/emscripten-cache
              cp -r ${emscriptenCache} $EM_CACHE
              chmod -R u+w $EM_CACHE
              emcc -O3 -DZ7_PPMD_SUPPORT -DZ7_EXTRACT_ONLY -IC ${./sevenzip.c} \
                ${lib.concatMapStringsSep " " (f: "C/${f}.c") [
                  "7zAlloc" "7zArcIn" "7zBuf" "7zBuf2" "7zCrc" "7zCrcOpt" "7zDec" "7zStream"
                  "Bcj2" "Bra" "Bra86" "BraIA64" "CpuArch" "Delta" "Lzma2Dec" "LzmaDec" "Ppmd7" "Ppmd7Dec"
                  "Xz" "XzDec" "XzCrc64" "XzCrc64Opt" "Sha256" "Sha256Opt"
                ]} \
                -o sevenzip.js \
                -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createSevenZip \
                -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH \
                -sEXPORTED_FUNCTIONS=_sevenzip_open,_sevenzip_name,_sevenzip_extract,_sevenzip_extracted_size,_sevenzip_close,_xz_decode,_xz_decoded_size,_malloc,_free \
                -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF16ToString
            '';
            installPhase = ''
              mkdir -p $out
              cp sevenzip.js sevenzip.wasm $out/
            '';
          };

          # The browser libraries, from npm, wrapped as ES modules.
          npm = { name, version, hash, file }: {
            inherit name file;
            tarball = pkgs.fetchurl { url = "https://registry.npmjs.org/${name}/-/${name}-${version}.tgz"; inherit hash; };
          };
          libraries = [
            (npm { name = "jszip"; version = "3.10.2"; hash = "sha256-TuFdyz9UM7c2pB0JG8rTf6zuSkqpb54hGUeJ2ohqwiY="; file = "dist/jszip.min.js"; })
            (npm { name = "localforage"; version = "1.10.0"; hash = "sha256-9w1u8+KvIkxv5/TzzEa2P9Tp9U5JXUIRl7/OiGXLJUc="; file = "dist/localforage.min.js"; })
            (npm { name = "spark-md5"; version = "3.0.2"; hash = "sha256-qZNHNwlPyUefc+n75lGx+T2n0a+PDxJt7gKNYrkq42A="; file = "spark-md5.min.js"; })
          ];
          libs = pkgs.runCommand "gametime-player-libs" { } ''
            mkdir -p $out
            ${lib.concatMapStrings (l: ''
              tar xzf ${l.tarball} package/${l.file}
              {
                echo '// ${baseNameOf l.tarball.url}, wrapped as an ES module by flake.nix.'
                echo 'const module = { exports: {} };'
                echo '(function (module, exports) {'
                cat package/${l.file}
                echo
                echo '}).call(globalThis, module, module.exports);'
                echo 'export default module.exports;'
              } > $out/${l.name}.js
              rm -r package
            '') libraries}
          '';

          # Where each core's source is, for anyone who wants it (and for the
          # GPL ones, because we have to say).
          sources = pkgs.writeText "SOURCES.txt" (''
            Emulator cores used by gametime-player, compiled to WebAssembly with
            Emscripten. Each is built unmodified from the source below; the build
            recipe is flake.nix in https://github.com/matthewbauer/gametime-player.

            sevenzip (reads .7z and .xz files): sevenzip.c in this repo, built with
            the 7z and xz decoders from 7-Zip ${pkgs._7zz.version}
              license: public domain (the LZMA SDK part of 7-Zip; see C/ in its source)
              source:  ${pkgs._7zz.src.url or "https://www.7-zip.org"}

          '' + lib.concatMapStrings (core:
            let
              src = core.upstreamSrc;
              license =
                if builtins.elem core.pname nonCommercial then "free for non-commercial use only (see the LICENSE in its source)"
                else lib.concatMapStringsSep ", " (l: l.spdxId or l.fullName) (lib.toList core.meta.license);
            in ''
              ${core.pname} ${core.version}
                license: ${license}
                source:  ${src.gitRepoUrl or src.url} at ${src.rev or "the URL above"}

            '') (lib.attrValues cores));

          # Everything the page loads from vendor/.
          vendor = pkgs.runCommand "gametime-player-vendor" { } ''
            mkdir -p $out/cores
            cp ${libs}/*.js $out/
            cp ${sources} $out/SOURCES.txt
            cp ${sevenzip}/* $out/
            ${lib.concatMapStrings (core: "cp ${core}/* $out/cores/\n") (lib.attrValues cores)}
          '';

          # The whole static site, ready to publish: the page, vendor/, and the
          # folders of the overlays settings.json uses. The overlays are a git submodule,
          # which flakes leave out unless asked: nix build '.?submodules=1#site'.
          mkSite = { requireOverlays }:
            let
              settings = builtins.fromJSON (builtins.readFile ./settings.json);
              overlays = map (cfg: dirOf (./. + "/${lib.removePrefix "./" cfg}"))
                (lib.unique (lib.attrValues settings.overlays));
              missing = builtins.filter (dir: !builtins.pathExists dir) overlays;
              files = lib.fileset.toSource {
                root = ./.;
                fileset = lib.fileset.unions ([
                  ./index.html ./about.html ./index.css ./index.js ./player.js ./retro.js ./utils.js
                  ./worker.js ./settings.json ./manifest.webmanifest ./icon ./og.png ./LICENSE
                ] ++ map lib.fileset.maybeMissing overlays);
              };
            in
            # Fail when building rather than evaluating, so `nix flake check`
            # still works without the submodule.
            pkgs.runCommand "gametime-player-site" { } (if requireOverlays && missing != [ ] then ''
              echo "the overlays submodule is missing; build with: nix build '.?submodules=1#site'" >&2
              exit 1
            '' else ''
              cp -r ${files} $out
              chmod -R u+w $out
              cp -r ${vendor} $out/vendor
            '');
          site = mkSite { requireOverlays = true; };

          # The browser tests (tests/browser.mjs) in headless Chromium, against
          # the site served at /gametime-player/. Without the overlays submodule
          # the touch overlay test is skipped.
          # Test programs we can't generate: krom's public-domain N64 demo, and
          # Gridlee, which its rights holder lets MAME's developers give away.
          downloadedFixtures = {
            "cube.z64" = pkgs.fetchurl {
              url = "https://raw.githubusercontent.com/PeterLemon/N64/7085543e4a19d8c539fc9e0a4d2869e788b4ed4b/RDP/16BPP/Triangle/Cube/FillTriangle320x240/CubeFillTriangle16BPP320X240.N64";
              hash = "sha256-iEolZjjgky6lYMoIXflG1lAu5W5k5uDq39OJm2YyYlk=";
            };
            "gridlee.zip" = pkgs.fetchurl {
              url = "https://www.mamedev.org/roms/gridlee/gridlee.zip";
              hash = "sha256-35d866CuHI0Oz0ia6EIzkP9cfHbOlfXua6m8iSsYBW4=";
            };
          };

          browserTests = pkgs.runCommand "gametime-player-browser-tests" {
            nativeBuildInputs = with pkgs; [ nodejs zip _7zz gnutar gzip xz ];
            chromium = pkgs.playwright-driver.browsers.override {
              withChromium = false;
              withChromiumHeadlessShell = true;
              withFirefox = false;
              withWebkit = false;
              withFfmpeg = false;
            };
          } ''
            export HOME=$TMPDIR
            bash ${./tests}/fixtures.sh $TMPDIR/fixtures
            ${lib.concatStrings (lib.mapAttrsToList (name: file: "cp ${file} $TMPDIR/fixtures/${name}
") downloadedFixtures)}
            node ${./tests}/browser.mjs ${mkSite { requireOverlays = false; }} $TMPDIR/fixtures \
              $(echo $chromium/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell)
            touch $out
          '';
        in
        cores // {
          inherit libs vendor sevenzip site browserTests;
          default = vendor;
          # asm.js (no WebAssembly) build of one core, to compare speed with.
          gambatte-asmjs = mkCore { name = "gambatte"; makefile = "Makefile.libretro"; wasm = false; };
        };
    in
    {
      packages = forAllSystems packagesFor;

      apps = forAllSystems (pkgs: {
        serve = {
          type = "app";
          program = nixpkgs.lib.getExe (pkgs.writeShellApplication {
            name = "serve";
            runtimeInputs = [ pkgs.python3 ];
            text = ''
              if [ ! -e vendor ]; then
                echo "No ./vendor yet. Build it first: nix build -o vendor" >&2
                exit 1
              fi
              exec python3 -m http.server "''${1:-8080}"
            '';
          });
        };
      });

      checks = forAllSystems (pkgs: {
        browser = self.packages.${pkgs.stdenv.hostPlatform.system}.browserTests;
        unit = pkgs.runCommand "gametime-player-unit-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
          mkdir tests
          cp ${./utils.js} utils.js
          cp ${./tests/get-extension.test.mjs} tests/get-extension.test.mjs
          cp ${./tests/parse-overlay.test.mjs} tests/parse-overlay.test.mjs
          cp ${./tests/titles.test.mjs} tests/titles.test.mjs
          cp ${./tests/battery.test.mjs} tests/battery.test.mjs
          node --test tests/*.test.mjs
          touch $out
        '';
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell { packages = [ pkgs.emscripten pkgs.nodejs pkgs.python3 ]; };
      });
    };
}
