// What a Linux computer's screens call, for a program built for Windows.
// The Windows linker wants every function a program names, those of a branch for another system too, before it leaves the
// branch out. Nothing calls these there: one that did would end the program.
#include <stdlib.h>

#define ELSEWHERE(name) \
  void name(void) { abort(); }

ELSEWHERE(itr_bus_close) ELSEWHERE(itr_bus_dial) ELSEWHERE(itr_bus_read) ELSEWHERE(itr_bus_write)
ELSEWHERE(itr_cast_answer) ELSEWHERE(itr_cast_bell) ELSEWHERE(itr_cast_cursor) ELSEWHERE(itr_cast_damage)
ELSEWHERE(itr_cast_format) ELSEWHERE(itr_cast_free) ELSEWHERE(itr_cast_heard) ELSEWHERE(itr_cast_load)
ELSEWHERE(itr_cast_open) ELSEWHERE(itr_cast_row) ELSEWHERE(itr_cast_rows) ELSEWHERE(itr_cast_since)
ELSEWHERE(itr_cast_state) ELSEWHERE(itr_desk_folder) ELSEWHERE(itr_desk_forget) ELSEWHERE(itr_desk_give_back)
ELSEWHERE(itr_desk_owner) ELSEWHERE(itr_desk_signal) ELSEWHERE(itr_desk_start) ELSEWHERE(itr_desk_uid) ELSEWHERE(itr_desk_wait)
