// What the program `cast-win` shows, hears and changes on a Windows computer to look at cast-win: a window of its own, a mode
// of a monitor for a moment, a tone.
#ifndef INTENTIC_CWP_STAGE_H
#define INTENTIC_CWP_STAGE_H
#include <stddef.h>
#include <stdint.h>
#ifdef _WIN32

typedef struct cwp_window cwp_window;

// A window without a border, on top of the others. It never takes the focus, unless `takes_focus`: then it keeps what is typed.
cwp_window *cwp_window_open(int32_t left, int32_t top, uint32_t w, uint32_t h, uint32_t takes_focus);
// Shows a BGRA picture of its size; 0 when it did.
int32_t cwp_window_show(cwp_window *win, const uint8_t *pixels, size_t len);
// Takes the UTF-16 typed into it since this was last asked; how many units.
uint32_t cwp_window_typed(cwp_window *win, uint16_t *out, size_t len);
void cwp_window_close(cwp_window *win);
// Writes a page of text into a BGRA picture, one line each `line` pixels.
int32_t cwp_page(uint8_t *pixels, size_t len, uint32_t w, uint32_t h, uint32_t line);
// Another mode for a monitor until this is called with no size, or the program ends: `turn` in quarters. 0, or why not
// (DISP_CHANGE_*).
int32_t cwp_mode(const uint16_t *gdi, size_t len, uint32_t w, uint32_t h, uint32_t turn);
// The monitor's size and turn now.
uint32_t cwp_mode_now(const uint16_t *gdi, size_t len, uint32_t *w, uint32_t *h, uint32_t *turn);
// Turns the displays off, as Windows does when nobody is there.
void cwp_display_off(void);
// Puts text on the clipboard as any other program would, and reads what is there: how many units, 0 without text.
int32_t cwp_copy(const uint16_t *text, size_t len);
uint32_t cwp_pasted(uint16_t *out, size_t len);
// How many keys and buttons are down.
uint32_t cwp_held(void);
uint32_t cwp_pid(void);
// Plays a WAV file held in memory, over and over, until it is called with nothing.
int32_t cwp_play(const uint8_t *wav, size_t len);

#endif
#endif
