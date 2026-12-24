#include "load.h"

#include <string.h>

static void say(uint8_t *why, size_t size, const char *text) {
  if (size == 0) return;
  size_t length = strnlen(text, size - 1);
  memcpy(why, text, length);
  why[length] = 0;
}

#ifdef _WIN32
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <stdio.h>

// Windows' words for the last error, with its number as a HRESULT.
static void say_error(uint8_t *why, size_t size) {
  DWORD error = GetLastError();
  WCHAR wide[256];
  char text[600] = "", full[640];
  DWORD n = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, error, 0, wide, 256, NULL);
  while (n > 0 && (wide[n - 1] == L'\n' || wide[n - 1] == L'\r' || wide[n - 1] == L' ')) n--;
  int used = n > 0 ? WideCharToMultiByte(CP_UTF8, 0, wide, (int)n, text, sizeof(text) - 1, NULL, NULL) : 0;
  text[used > 0 ? used : 0] = 0;
  if (used > 0) snprintf(full, sizeof(full), "%s (0x%08lX)", text, HRESULT_FROM_WIN32(error));
  else snprintf(full, sizeof(full), "0x%08lX", HRESULT_FROM_WIN32(error));
  say(why, size, full);
}

void *itn_library_open(const char *name, uint8_t *why, size_t size) {
  HMODULE library = LoadLibraryExA(name, NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (library == NULL) say_error(why, size);
  return library;
}

void *itn_library_find(void *library, const char *name, uint8_t *why, size_t size) {
  void *symbol = (void *)GetProcAddress((HMODULE)library, name);
  if (symbol == NULL) {
    char text[128];
    snprintf(text, sizeof(text), "%s has no %s", ITN_ENCODE_LIBRARY, name);
    say(why, size, text);
  }
  return symbol;
}

void itn_library_close(void *library) { FreeLibrary((HMODULE)library); }

int itn_texture_on(void *texture, void *device, uint32_t *width, uint32_t *height) {
  ID3D11Texture2D *t = texture;
  ID3D11Device *of = NULL;
  D3D11_TEXTURE2D_DESC desc;
  ID3D11Texture2D_GetDevice(t, &of);
  int is = (void *)of == device;
  if (of != NULL) ID3D11Device_Release(of);
  ID3D11Texture2D_GetDesc(t, &desc);
  *width = desc.Width;
  *height = desc.Height;
  return is;
}

void itn_object_keep(void *object) { IUnknown_AddRef((IUnknown *)object); }
void itn_object_free(void *object) { IUnknown_Release((IUnknown *)object); }
#else
#include <dlfcn.h>

void *itn_library_open(const char *name, uint8_t *why, size_t size) {
  void *library = dlopen(name, RTLD_LAZY | RTLD_LOCAL);
  if (library == NULL) {
    const char *said = dlerror();
    say(why, size, said != NULL ? said : "dlopen failed, but system did not report the error");
  }
  return library;
}

void *itn_library_find(void *library, const char *name, uint8_t *why, size_t size) {
  (void)dlerror();
  void *symbol = dlsym(library, name);
  if (symbol == NULL) {
    const char *said = dlerror();
    say(why, size, said != NULL ? said : "dlsym failed, but system did not report the error");
  }
  return symbol;
}

void itn_library_close(void *library) { dlclose(library); }
#endif
