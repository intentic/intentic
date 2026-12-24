// Windows' linker wants every function the program names, one it never calls there too. The other systems' linkers drop what
// is never called first. These are named by what runs on Linux alone.
#include "camera_linux.h"
#include "sound_linux.h"

int32_t itr_pulse_load(const uint8_t *name, size_t name_len, uint8_t *why, size_t why_len, uint64_t *why_used) {
  (void)name, (void)name_len, (void)why, (void)why_len;
  *why_used = 0;
  return 1;
}
itr_pulse *itr_pulse_connect(const uint8_t *client, size_t client_len, const uint8_t *server, size_t server_len) {
  (void)client, (void)client_len, (void)server, (void)server_len;
  return NULL;
}
int32_t itr_pulse_fd(itr_pulse *at) { return (void)at, -1; }
int32_t itr_pulse_step(itr_pulse *at, uint32_t *pause, uint8_t *why, size_t why_len, uint64_t *why_used) {
  (void)at, (void)why, (void)why_len;
  *pause = 0, *why_used = 0;
  return -1;
}
void itr_pulse_ask(itr_pulse *at, uint32_t what) { (void)at, (void)what; }
uint64_t itr_pulse_answer(itr_pulse *at, uint8_t *out, size_t out_len) { return (void)at, (void)out, (void)out_len, 0; }
void itr_pulse_record(itr_pulse *at, const uint8_t *source, size_t source_len, const uint8_t *expected, size_t expected_len,
                      const itr_pulse_format *format) {
  (void)at, (void)source, (void)source_len, (void)expected, (void)expected_len, (void)format;
}
int32_t itr_pulse_read(itr_pulse *at, int16_t *pcm, size_t pcm_len, uint8_t *why, size_t why_len, uint64_t *why_used) {
  (void)at, (void)pcm, (void)pcm_len, (void)why, (void)why_len;
  *why_used = 0;
  return -1;
}
void itr_pulse_close(itr_pulse *at) { (void)at; }

int32_t itr_video_open(const uint8_t *path, size_t path_len) { return (void)path, (void)path_len, -1; }
int32_t itr_video_call(int32_t fd, uint32_t request, uint8_t *arg, size_t arg_len) {
  return (void)fd, (void)request, (void)arg, (void)arg_len, 1;
}
int32_t itr_video_map(int32_t fd, uint64_t offset, uint64_t length, uint64_t *at) {
  (void)fd, (void)offset, (void)length;
  *at = 0;
  return 1;
}
void itr_video_copy(uint64_t at, uint8_t *out, size_t out_len) { (void)at, (void)out, (void)out_len; }
void itr_video_unmap(uint64_t at, uint64_t length) { (void)at, (void)length; }
int32_t itr_video_ready(int32_t fd) { return (void)fd, -1; }
void itr_video_close(int32_t fd) { (void)fd; }
uint64_t itr_video_words(int32_t error, uint8_t *out, size_t out_len) { return (void)error, (void)out, (void)out_len, 0; }
