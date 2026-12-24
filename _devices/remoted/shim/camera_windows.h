// Windows' cameras through Media Foundation, for remoted.camera.media_foundation. A handle is one camera, or one listing of
// them; what is decided is decided in Blood.
//
// A driver may take seconds for anything, and a call from Blood holds one of its few threads. So each job runs on a thread of
// its own, one at a time, and frames come on a thread of Media Foundation's; both ring a port of this computer when there is
// something.
#ifndef INTENTIC_CAMERA_WINDOWS_H
#define INTENTIC_CAMERA_WINDOWS_H
#include <stddef.h>
#include <stdint.h>

enum {
  ITR_CAMERA_LIST = 1,      // answers an itr_camera_found for each camera, webcams before sensor cameras
  ITR_CAMERA_OPEN = 2,      // the camera whose symbolic link (UTF-16) it is given. S_FALSE when there is none
  ITR_CAMERA_FORMATS = 3,   // answers an itr_camera_type for each native type, and the current one
  ITR_CAMERA_CONTROLS = 4,  // of each itr_camera_property it is given, answers an itr_camera_control
  ITR_CAMERA_SET = 5,       // one itr_camera_property
  ITR_CAMERA_START = 6,     // in the native type it is given. S_FALSE when there is none like it
  ITR_CAMERA_STOP = 7,      // the light off. What comes next begins afresh
};

typedef struct {
  uint32_t is_sensor;
  uint16_t name[256];
  uint16_t link[1024];
} itr_camera_found;

typedef struct {
  uint32_t width, height, numerator, denominator;
  uint32_t subtype;  // the first field of a GUID that ends as every FOURCC's does
  uint32_t is_current;
} itr_camera_type;

typedef struct {
  uint32_t is_camera_control;  // of IAMCameraControl; else of IAMVideoProcAmp
  int32_t property, value, flags;
} itr_camera_property;

typedef struct {
  uint32_t is_there;
  int32_t min, max, step, default_value, caps, value, flags;
} itr_camera_control;

typedef struct {
  int64_t time;    // in 100 ns, on Media Foundation's clock
  uint32_t code;   // the HRESULT it came with
  uint32_t flags;  // MF_SOURCE_READER_FLAG
  uint32_t length;
  uint32_t width, height, subtype;  // what the camera sends from here on, when it changed. Else 0
} itr_camera_frame;

// 0 without memory.
uint64_t itr_camera_new(void);
// Starts a job. 0, or the Win32 error that kept it from starting: ERROR_BUSY while another one runs.
uint32_t itr_camera_begin(uint64_t camera, uint32_t job, const uint8_t *in, size_t len, uint16_t port);
// Whether no job runs. `code` is then the last one's HRESULT, `is_opening` whether the camera did not even open for it, and
// `len` how long its answer is.
uint32_t itr_camera_done(uint64_t camera, uint32_t *code, uint32_t *is_opening, uint64_t *len);
void itr_camera_answer(uint64_t camera, uint8_t *out, size_t len);
// Takes what came last from a started camera, and asks for the next: 1 when there is something, 0 when `port` will be rung.
uint32_t itr_camera_take(uint64_t camera, uint16_t port, itr_camera_frame *out);
// Copies the frame taken: `rows` of `row` bytes each, or with no rows its first `len` bytes. 0 when the frame has not so much.
uint32_t itr_camera_copy(uint64_t camera, uint8_t *out, size_t len, uint32_t row, uint32_t rows, uint32_t *code);
// Stops it, if it is not, here and now.
void itr_camera_free(uint64_t camera);
// What Windows' camera privacy setting says ("Allow", "Deny"): 0 for the computer, 1 for the user, 2 for desktop programs.
// Its length in UTF-16 units, 0 where it says nothing.
uint32_t itr_camera_consent(uint32_t which, uint16_t *out, size_t len);

#endif
