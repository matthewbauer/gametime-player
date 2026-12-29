// Functions libretro-common expects the frontend to provide when built with
// Emscripten (RetroArch's web build has them). Weak, so a core's own wins.

// The browser can't block the main thread; cores call this while waiting.
__attribute__((weak)) void retro_sleep(unsigned msec) { (void)msec; }

// Emscripten's libc leaves this out without threads. Only GLideN64's threaded
// renderer (N64) uses it, and that's off here: with one thread, nothing could
// post the semaphore anyway.
#include <errno.h>
#include <semaphore.h>
#include <time.h>
__attribute__((weak)) int sem_timedwait(sem_t *sem, const struct timespec *timeout) {
  (void)sem; (void)timeout;
  errno = ETIMEDOUT;
  return -1;
}
