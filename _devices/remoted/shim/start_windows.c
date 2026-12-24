#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <stdint.h>

// A child inherits its parent's error mode, and Blood sets one before `main` runs: 3, under which a program that crashes or
// lacks a DLL says nothing on the screen and leaves no crash report. That would be every terminal's and every command's. So the
// mode this process was given is read by a C initializer, which runs first, and `main` puts it back.
static UINT given;
static void remember(void) { given = GetErrorMode(); }
#pragma section(".CRT$XCU", read)
__declspec(allocate(".CRT$XCU")) void (*const itr_remember)(void) = remember;

void itr_restore_error_mode(void);
void itr_restore_error_mode(void) { SetErrorMode(given); }

// Ends this process with all 32 bits of an exit code: Blood's `main` returns one byte.
void itr_exit(uint32_t code);
void itr_exit(uint32_t code) { ExitProcess(code); }
#endif
