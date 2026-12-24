/* Ctrl+C on Windows as an event to wait on: the console tells a program by a call on a thread of its own, which is C's to
   take. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

/* Set by the console's thread, cleared by the wait that sees it: one that comes while nobody waits is kept. */
static HANDLE heard;

/* Ctrl+C, Ctrl+Break and the console's end-of-session events. Handled: the event does not end the process by itself. */
static BOOL WINAPI on_event(DWORD kind) {
    (void)kind;
    SetEvent(heard);
    return TRUE;
}

/* Catches them from here on. Each call is undone by one ic_ctrl_c_release. Called from the program's first thread. */
int32_t ic_ctrl_c_arm(void) {
    if (!heard) heard = CreateEventW(NULL, FALSE, FALSE, NULL);
    return heard && SetConsoleCtrlHandler(on_event, TRUE);
}

/* Whether one came within `ms` milliseconds, or before this was asked. */
int32_t ic_ctrl_c_wait(uint32_t ms) { return heard && WaitForSingleObject(heard, ms) == WAIT_OBJECT_0; }

void ic_ctrl_c_release(void) { SetConsoleCtrlHandler(on_event, FALSE); }
