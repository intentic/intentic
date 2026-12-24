// What the service's C files share.
#ifndef INTENTIC_REMOTED_SERVICE_WINDOWS_H
#define INTENTIC_REMOTED_SERVICE_WINDOWS_H
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>

#include "service.h"

static inline HANDLE handle_of(uint64_t number) { return (HANDLE)(uintptr_t)number; }
static inline uint64_t number_of(HANDLE handle) { return (uint64_t)(uintptr_t)handle; }

// Text with its NUL, NULL for none of it. Blood's `u16` is `wchar_t` here.
static inline const wchar_t *text_of(const uint16_t *text, size_t units) {
  return units == 0 || text[units - 1] != 0 ? NULL : (const wchar_t *)text;
}

// A failure that sets no error number is still one.
static inline uint32_t failure(void) {
  DWORD code = GetLastError();
  return code == 0 ? ERROR_GEN_FAILURE : code;
}

// rights_windows.c
uint32_t itr_say(const wchar_t *text, size_t len, uint16_t *out, size_t out_units, uint32_t *used);
uint32_t itr_say_sid(void *sid, uint16_t *out, size_t out_units, uint32_t *used);
// A security descriptor from SDDL, freed with LocalFree. NULL for none of it.
uint32_t itr_descriptor(const uint16_t *sddl, size_t units, void **made);
#endif
#endif
