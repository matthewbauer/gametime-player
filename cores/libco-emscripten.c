// libco (the coroutines some libretro cores run their emulator in) for
// Emscripten, on Emscripten's fibers. WebAssembly can't switch stacks the way
// libco's setjmp fallback does, so this needs the core linked with -sASYNCIFY.

#include <emscripten/fiber.h>
#include <stdlib.h>

typedef struct {
  emscripten_fiber_t fiber;
  void (*entry)(void);
  void *c_stack;
  void *asyncify_stack;
} cothread;

typedef void *cothread_t;

// The size of Asyncify's record of a suspended call stack.
#define ASYNCIFY_STACK_SIZE (256 * 1024)

static cothread main_thread;
static char main_asyncify_stack[ASYNCIFY_STACK_SIZE];
static cothread *active;

cothread_t co_active(void) {
  if (!active) {
    emscripten_fiber_init_from_current_context(&main_thread.fiber, main_asyncify_stack, sizeof main_asyncify_stack);
    active = &main_thread;
  }
  return active;
}

static void start(void *arg) {
  ((cothread *)arg)->entry();
  abort(); // libco threads must never return
}

cothread_t co_create(unsigned int size, void (*entry)(void)) {
  co_active();
  cothread *thread = calloc(1, sizeof *thread);
  if (!thread) return 0;
  thread->entry = entry;
  thread->c_stack = malloc(size);
  thread->asyncify_stack = malloc(ASYNCIFY_STACK_SIZE);
  if (!thread->c_stack || !thread->asyncify_stack) {
    free(thread->c_stack);
    free(thread->asyncify_stack);
    free(thread);
    return 0;
  }
  emscripten_fiber_init(&thread->fiber, start, thread, thread->c_stack, size, thread->asyncify_stack, ASYNCIFY_STACK_SIZE);
  return thread;
}

void co_delete(cothread_t handle) {
  cothread *thread = handle;
  if (!thread || thread == &main_thread) return;
  free(thread->c_stack);
  free(thread->asyncify_stack);
  free(thread);
}

void co_switch(cothread_t handle) {
  cothread *previous = co_active();
  cothread *next = handle;
  if (next == previous) return;
  active = next;
  emscripten_fiber_swap(&previous->fiber, &next->fiber);
}
