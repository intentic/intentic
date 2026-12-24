// What openh264's C++ asks of a C++ runtime, so that no program needs one: memory, a guard for its one static made at
// first use, and the end of a process that called a function nobody wrote. Compiled into the archive by build.sh, for
// Linux; Windows has them in its C runtime. Weak, so a program with a C++ runtime of its own keeps that one's.
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>

#define WEAK __attribute__((weak))

WEAK void *operator new(size_t size) {
  void *at = malloc(size ? size : 1);
  if (at == nullptr) abort();
  return at;
}
WEAK void *operator new[](size_t size) { return operator new(size); }
WEAK void operator delete(void *at) noexcept { free(at); }
WEAK void operator delete[](void *at) noexcept { free(at); }
WEAK void operator delete(void *at, size_t) noexcept { free(at); }
WEAK void operator delete[](void *at, size_t) noexcept { free(at); }

extern "C" {
WEAK void __cxa_pure_virtual() { abort(); }

// One lock for every guard: a static is made once, by one thread, and never while another static of its own thread is.
static pthread_mutex_t guards = PTHREAD_MUTEX_INITIALIZER;

WEAK int __cxa_guard_acquire(uint64_t *guard) {
  if (__atomic_load_n(reinterpret_cast<uint8_t *>(guard), __ATOMIC_ACQUIRE)) return 0;
  pthread_mutex_lock(&guards);
  if (__atomic_load_n(reinterpret_cast<uint8_t *>(guard), __ATOMIC_ACQUIRE)) {
    pthread_mutex_unlock(&guards);
    return 0;
  }
  return 1;
}
WEAK void __cxa_guard_release(uint64_t *guard) {
  __atomic_store_n(reinterpret_cast<uint8_t *>(guard), uint8_t(1), __ATOMIC_RELEASE);
  pthread_mutex_unlock(&guards);
}
WEAK void __cxa_guard_abort(uint64_t *) { pthread_mutex_unlock(&guards); }
}
