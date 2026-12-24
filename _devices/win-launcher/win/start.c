/* What this program needs of a Windows executable that Blood's manifest and start-up code do not give it. */
#include <windows.h>

/* A WINDOWS-subsystem program: Windows gives it no console, so nothing flashes on the desktop when a logon task or the Run
 * key starts it. The manifest's `ld_flags` refuse a subsystem, and the linker reads both of these from an object file. The
 * entry point is named because it otherwise looks for WinMain in a program of this subsystem. */
#pragma comment(linker, "/SUBSYSTEM:WINDOWS")
#pragma comment(linker, "/ENTRY:mainCRTStartup")

/* A child inherits its parent's error mode, and Blood sets one before `main` runs: 3, under which a program that crashes or
 * lacks a DLL says nothing on the screen and leaves no crash report. That would be the agent's and every program it starts.
 * So the mode this process was given is read by a C initializer, which runs first, and `main` puts it back. */
static UINT given;
static void remember(void) { given = GetErrorMode(); }
#pragma section(".CRT$XCU", read)
__declspec(allocate(".CRT$XCU")) void (*const intentic_launch_remember)(void) = remember;

UINT intentic_launch_given_error_mode(void) { return given; }
