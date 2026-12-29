// Linked into cores that run their emulator in a coroutine on Emscripten
// fibers (cores/libco-emscripten.c). When a call from JavaScript switches
// fibers, Asyncify unwinds it and finishes it later inside its trampoline, so
// JavaScript gets back a meaningless return value. These wrappers keep the
// real result for retro.js to read afterwards.
#include <emscripten.h>
#include <stdbool.h>
#include <stddef.h>

bool retro_serialize(void *data, size_t size);
bool retro_unserialize(const void *data, size_t size);

static int result;

EMSCRIPTEN_KEEPALIVE void gametime_serialize(void *data, size_t size) {
  result = retro_serialize(data, size);
}

EMSCRIPTEN_KEEPALIVE void gametime_unserialize(const void *data, size_t size) {
  result = retro_unserialize(data, size);
}

EMSCRIPTEN_KEEPALIVE int gametime_result(void) {
  return result;
}
