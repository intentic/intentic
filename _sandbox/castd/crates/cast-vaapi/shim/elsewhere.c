// The shim's functions, for a program built for Windows, which has no VA-API here.
// The Windows linker wants every function a program names, those of a branch for another system too, before it leaves the
// branch out. Nothing calls these there: one that did would end the program.
#include <stdlib.h>

#define ELSEWHERE(name) \
  void name(void) { abort(); }

ELSEWHERE(itv_display_attribute) ELSEWHERE(itv_display_close) ELSEWHERE(itv_display_entrypoints)
ELSEWHERE(itv_display_messages) ELSEWHERE(itv_display_open) ELSEWHERE(itv_display_start) ELSEWHERE(itv_display_vendor)
ELSEWHERE(itv_encoder_close) ELSEWHERE(itv_encoder_convert) ELSEWHERE(itv_encoder_encode) ELSEWHERE(itv_encoder_open)
ELSEWHERE(itv_encoder_take) ELSEWHERE(itv_encoder_upload_bgrx) ELSEWHERE(itv_encoder_upload_i420) ELSEWHERE(itv_load)
