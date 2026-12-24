// What differs between the systems the shim runs on: the driver's library and, on Windows, Direct3D's objects.
#ifndef INTENTIC_NVENC_LOAD_H
#define INTENTIC_NVENC_LOAD_H
#include <stddef.h>
#include <stdint.h>

// NVENC's library: libnvidia-encode.so.1, or nvEncodeAPI64.dll out of System32 and nowhere else.
#ifdef _WIN32
#define ITN_ENCODE_LIBRARY "nvEncodeAPI64.dll"
#define ITN_STEP_LIBRARY ITN_STEP_ENCODE_DLL
#else
#define ITN_ENCODE_LIBRARY "libnvidia-encode.so.1"
#define ITN_STEP_LIBRARY ITN_STEP_ENCODE_LIBRARY
#endif

// NULL when it does not open or lacks the function, with the system's own words in `why`.
void *itn_library_open(const char *name, uint8_t *why, size_t size);
void *itn_library_find(void *library, const char *name, uint8_t *why, size_t size);
void itn_library_close(void *library);

#ifdef _WIN32
// Whether `texture` (an ID3D11Texture2D) is one of `device`'s, and how large it is.
int itn_texture_on(void *texture, void *device, uint32_t *width, uint32_t *height);
void itn_object_keep(void *object);
void itn_object_free(void *object);
#endif
#endif
