// Linked into cores that draw with WebGL (SET_HW_RENDER). They look GL
// functions up by name through get_proc_address; in Emscripten that lookup has
// to happen in C, so the player asks for a pointer to this.
#include <emscripten.h>
#include <emscripten/html5_webgl.h>
#include <stdint.h>

static void *get_proc_address(const char *name) {
  return emscripten_webgl_get_proc_address(name);
}

EMSCRIPTEN_KEEPALIVE uintptr_t gametime_gl_get_proc_address(void) {
  return (uintptr_t)&get_proc_address;
}
