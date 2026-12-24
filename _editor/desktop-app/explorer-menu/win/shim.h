/* The half of this DLL that is C, because Windows asks for it in C's terms: COM objects, WinRT interfaces, and structures
 * that point at each other. What to do with them is decided in the Blood beside it. The SDK's headers declare every
 * interface and structure used here but the signer's, so the compiler checks each call and each vtable slot.
 *
 * Text crosses to and from Blood as UTF-16. A pointer alone is text that ends in a NUL; a pointer with a length has none.
 * A function that gives text back answers how many units it needs, and writes nothing when there is no room for them. */
#ifndef INTENTIC_EXPLORER_MENU_SHIM_H
#define INTENTIC_EXPLORER_MENU_SHIM_H

#define COBJMACROS
#include <windows.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Why a call was refused. src/machine.blood's `Failure` is the same structure, and turns it into words. */
typedef struct {
    int32_t code;
    uint32_t units; /* how much of `text` is filled */
    uint32_t bare;  /* `text` is not Windows' text for `code` but a deployment's own account of what happened */
    char step[32];
    uint16_t text[2048];
} Failure;

/* Each fills in `failure` and answers 0, so that a call that is refused ends in `return refused(...)`. */
int refused(Failure *failure, const char *step, HRESULT code);     /* a COM or WinRT call, which may have left more to say */
int refused_last(Failure *failure, const char *step);              /* a Win32 call: GetLastError */
int refused_code(Failure *failure, const char *step, HRESULT code); /* any other: the code is all there is */
int refused_bare(Failure *failure, const char *step, HRESULT code, const wchar_t *text, size_t units);

/* Copies `units` of `text` out when they fit, and answers `units`. */
uint32_t give(const wchar_t *text, size_t units, uint16_t *out, size_t room);

/* Ends whatever a registration that was cut short left behind: the signing key, when there still is one. */
void drop_certificate(void);

/* What Blood answers (src/exports.blood). */
uint32_t intentic_menu_title(uint16_t *out, size_t room);
uint32_t intentic_menu_icon(uint16_t *out, size_t room);
uint32_t intentic_menu_open(uint64_t items);
bool intentic_menu_install(bool install, const uint16_t *mode, size_t units);
bool intentic_menu_trust(const uint16_t *file, size_t units);
void intentic_menu_trapped(const uint8_t *said, size_t length);

/* Blood's runtime. A trap ends the call it happened in, which then answers zero, and this says that it was one. */
int32_t blood_cdylib_last_trap(void);
const char *blood_last_trap_msg(void);

#endif
