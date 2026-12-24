// The shim's functions, for a program built for Windows, which has no X11.
// The Windows linker wants every function a program names, those of a branch for another system too, before it leaves the
// branch out. Nothing calls these there: one that did would end the program.
#include <stdlib.h>

#define ELSEWHERE(name) \
  void name(void) { abort(); }

ELSEWHERE(cast_x11_blank) ELSEWHERE(cast_x11_connect) ELSEWHERE(cast_x11_own_file) ELSEWHERE(cast_x11_segment_new)
ELSEWHERE(cast_x11_segment_over) ELSEWHERE(cast_x11_segment_remove) ELSEWHERE(cast_x11_segment_size)
