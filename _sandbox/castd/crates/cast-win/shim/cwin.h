// The C surface Blood sees of Windows for a monitor's picture, input, clipboard and sound (cast.win.native). A pointer
// returned here is a handle Blood cannot look inside; every buffer comes with its length, and every function checks what it is
// given. This side owns each interface and each release; what is decided is decided in Blood.
//
// Nothing here blocks for long: a call from Blood holds one of its few threads. What waits is a thread of the thing itself, and
// it rings a port of this computer when it has something (cast.win.bell).
#ifndef INTENTIC_CWIN_H
#define INTENTIC_CWIN_H
#include <stddef.h>
#include <stdint.h>

typedef struct { int32_t left, top, right, bottom; } cwin_rect;

// ---- plain.c: what needs no Windows ----

// The part of `r` inside a picture of `w` by `h`; 0 when none of it is.
int32_t cwin_clip(const cwin_rect *r, uint32_t w, uint32_t h, cwin_rect *out);
// Marks in `tiles` (one byte each, row by row) the 64x32 tiles in which two BGRA pictures of `w` by `h` differ, copying each
// from `now` to `last`. How many; -1 for buffers too short for the size.
int64_t cwin_tiles(uint8_t *last, size_t last_len, const uint8_t *now, size_t now_len, uint32_t w, uint32_t h, uint8_t *tiles,
                   size_t tiles_len);

#ifdef _WIN32

// ---- desk.c: the monitors, the session, Windows' words ----

typedef struct {
  int64_t luid;
  uint32_t vendor;
  uint32_t software;
  uint16_t name[128];
} cwin_adapter;

typedef struct {
  cwin_adapter adapter;
  cwin_rect rect;
  uint64_t monitor;
  uint32_t dpi;
  uint16_t gdi[32];
} cwin_output;

typedef struct {
  uint16_t gdi[32];
  uint16_t friendly[64];
  uint16_t path[128];
  uint16_t edid_manufacturer;
  uint16_t edid_product;
  int32_t technology;
  uint32_t connector;
  uint32_t target;
} cwin_named;

typedef struct {
  uint32_t session, console;
  uint32_t remote, connected;
  int32_t locked;    // 1, 0, or -1 where Windows would not say
  uint32_t display;  // GUID_CONSOLE_DISPLAY_STATE; anything above 2 when it has not said yet
  uint64_t idle_ms;
  uint32_t has_desktop;
  uint16_t desktop[64];
} cwin_session;

// Blood reads these as bytes (cast.win.native).
_Static_assert(sizeof(cwin_adapter) == 272 && sizeof(cwin_output) == 368 && sizeof(cwin_named) == 464, "cast.win.native's sizes");

// What the process needs once: DPI awareness, sockets, the display's notification. A HRESULT of the DPI awareness.
int32_t cwin_start(void);
// Every output attached to the desktop, and every adapter. How many there are, which may be more than fit.
uint32_t cwin_outputs(uint8_t *out, size_t len);
uint32_t cwin_adapters(uint8_t *out, size_t len);
uint32_t cwin_named_sources(uint8_t *out, size_t len);
// Where a monitor is now; 0 when it is gone.
uint32_t cwin_monitor_rect(uint64_t monitor, cwin_rect *out);
void cwin_session_now(cwin_session *out);
uint32_t cwin_display(void);
// Whether the display's notification rings `port`.
void cwin_display_ring(uint16_t port, uint32_t on);
// The text of a Win32 error or a HRESULT, UTF-16; how much of `out` it took.
uint32_t cwin_message(uint32_t code, uint16_t *out, size_t len);
uint64_t cwin_cpu_100ns(void);

// ---- gpu.c: Direct3D 11 ----

typedef struct cwin_gpu cwin_gpu;
typedef struct cwin_mirror cwin_mirror;

// Which call failed, beside its HRESULT. The order is Blood's too (cast.win.gpu).
enum {
  CWIN_STEP_FACTORY = 1,
  CWIN_STEP_ADAPTER,
  CWIN_STEP_DEVICE,
  CWIN_STEP_TEXTURE,
  CWIN_STEP_SHARE,
  CWIN_STEP_OPEN_SHARED,
  CWIN_STEP_STAGING,
  CWIN_STEP_SYNC,
  CWIN_STEP_MAP,
  CWIN_STEP_THREAD,
};
typedef struct { int32_t step; uint32_t code; } cwin_fault;

cwin_gpu *cwin_gpu_open(int64_t luid, cwin_fault *fault);
void cwin_gpu_close(cwin_gpu *g);
uint32_t cwin_gpu_removed(cwin_gpu *g);
// The ID3D11Device itself, for an encoder that opens a session on it.
uint64_t cwin_gpu_device(cwin_gpu *g);
// A BGRA texture in video memory: an ID3D11Texture2D.
uint64_t cwin_texture(cwin_gpu *g, uint32_t w, uint32_t h, cwin_fault *fault);
void cwin_texture_free(uint64_t texture);
// Writes rows [y0, y1) of a picture in memory, `stride` bytes apart, into the same rows of a texture.
int32_t cwin_upload(cwin_gpu *g, uint64_t texture, const uint8_t *pixels, size_t len, uint32_t stride, uint32_t w, uint32_t y0,
                    uint32_t y1);
// Opens the texture behind an NT handle, which stays the caller's.
cwin_mirror *cwin_mirror_open(cwin_gpu *g, uint64_t handle, cwin_fault *fault);
void cwin_mirror_close(cwin_mirror *m);
void cwin_handle_close(uint64_t handle);
// Copies `w` columns of rows [y0, y1) of the mirror into a texture of its device.
int32_t cwin_mirror_copy(cwin_mirror *m, uint64_t texture, uint32_t w, uint32_t y0, uint32_t y1, cwin_fault *fault);
// Reads them into memory, `stride` bytes a row, row y0 at the start of `out`.
int32_t cwin_mirror_read(cwin_mirror *m, uint8_t *out, size_t len, uint32_t stride, uint32_t w, uint32_t y0, uint32_t y1,
                         cwin_fault *fault);

// ---- dup.c: desktop duplication ----

typedef struct cwin_dup cwin_dup;
typedef struct { uint32_t code, width, height; } cwin_answer;
typedef struct { uint32_t kind, width, height, pitch; int32_t hot_x, hot_y; } cwin_form;
typedef struct {
  uint32_t is_visible;
  int32_t x, y;
  uint32_t css;
  uint32_t bytes;
  cwin_form form;
} cwin_look;

// The run of pictures was halted; a picture could not be copied into the mirror; the output is turned, and duplication would
// give its picture unturned.
#define CWIN_HALTED 1u
#define CWIN_NOT_COPIED 2u
#define CWIN_TURNED 3u

cwin_dup *cwin_dup_open(int64_t luid, uint32_t follows, uint16_t port, cwin_fault *fault);
void cwin_dup_duplicate(cwin_dup *d, const uint16_t *gdi, size_t len);
void cwin_dup_take(cwin_dup *d);
void cwin_dup_nap(cwin_dup *d, uint32_t ms);
void cwin_dup_halt(cwin_dup *d);
uint32_t cwin_dup_answer(cwin_dup *d, cwin_answer *out);
// Takes what changed; how many rectangles `out` was given.
uint32_t cwin_dup_areas(cwin_dup *d, uint8_t *out, size_t len);
uint32_t cwin_dup_pointer(cwin_dup *d, cwin_look *out);
// The pointer's picture; how many bytes, 0 when `out` is too short for it.
uint32_t cwin_dup_shape(cwin_dup *d, uint8_t *out, size_t len);
uint64_t cwin_dup_mirror(cwin_dup *d, uint32_t w, uint32_t h, cwin_fault *fault);
// Writes a whole BGRA picture of the mirror's size into it.
int32_t cwin_dup_paint(cwin_dup *d, const uint8_t *pixels, size_t len);
uint32_t cwin_dup_removed(cwin_dup *d);
void cwin_dup_close(cwin_dup *d);
// Whether an output can be duplicated now: one made and let go of at once, on a device of its own.
uint32_t cwin_dup_works(int64_t luid, const uint16_t *gdi, size_t len);

// ---- gdi.c: the screen read with GDI, words drawn with it ----

typedef struct cwin_shots cwin_shots;
typedef struct {
  uint32_t failures;  // reads that failed in a row; 0 while the screen can be read
  uint32_t is_dead;   // no surface could be made
  uint32_t changed;   // tiles marked
} cwin_shot;
typedef struct {
  uint32_t is_visible;
  int32_t x, y;      // on the virtual desktop
  uint32_t css;
  uint32_t is_new;   // another cursor than when this was last asked: its bitmaps are here
  uint32_t hot_x, hot_y;
  uint32_t color_w, color_h, mask_w, mask_h;
} cwin_icon;
typedef struct { int32_t size; cwin_rect box; uint32_t is_line; } cwin_layout;

cwin_shots *cwin_shots_open(int32_t left, int32_t top, uint32_t w, uint32_t h, uint32_t every_ms, uint16_t port);
void cwin_shots_take(cwin_shots *s, uint8_t *tiles, size_t len, cwin_shot *out);
int32_t cwin_shots_rows(cwin_shots *s, uint32_t y0, uint32_t y1, uint8_t *out, size_t len);
uint32_t cwin_shots_pointer(cwin_shots *s, cwin_icon *out);
uint32_t cwin_shots_bitmap(cwin_shots *s, uint32_t is_mask, uint8_t *out, size_t len);
void cwin_shots_move(cwin_shots *s, int32_t left, int32_t top);
void cwin_shots_close(cwin_shots *s);
void cwin_draw_words(uint8_t *picture, size_t len, uint32_t w, uint32_t h, const uint16_t *text, size_t text_len,
                     const cwin_layout *layout);

// ---- input.c ----

typedef struct { uint32_t is_key; uint16_t vk, scan; uint32_t flags; int32_t dx, dy, data; } cwin_stroke;
typedef struct { uint64_t layout; uint32_t caps; int32_t left, top, width, height; } cwin_surroundings;

// `follows` puts the call on the desktop that takes input for its length, the secure one included, which only SYSTEM may.
void cwin_surroundings_now(uint32_t follows, cwin_surroundings *out);
int32_t cwin_key_of(uint16_t unit, uint64_t layout);
uint32_t cwin_scan_of(uint16_t vk, uint64_t layout);
uint32_t cwin_vk_of(uint32_t scan, uint64_t layout);
// How many of the strokes went in; `code` is why the next one did not.
uint32_t cwin_send(const uint8_t *strokes, size_t len, uint32_t *code);

// ---- clip.c: the clipboard ----

typedef struct cwin_watch cwin_watch;
#define CWIN_HELD 5u

uint32_t cwin_clip_put(const uint16_t *text, size_t text_len, const uint8_t *html, size_t html_len, const uint8_t *png,
                       size_t png_len, const uint8_t *dib, size_t dib_len);
cwin_watch *cwin_watch_open(uint16_t port, uint64_t most, uint32_t *code);
// Whether there is a change to take, and its formats' lengths: text, HTML, PNG, DIB.
uint32_t cwin_watch_sizes(cwin_watch *w, uint64_t *text, uint64_t *html, uint64_t *png, uint64_t *dib);
uint32_t cwin_watch_take(cwin_watch *w, uint8_t *text, size_t text_len, uint8_t *html, size_t html_len, uint8_t *png,
                         size_t png_len, uint8_t *dib, size_t dib_len);
void cwin_watch_close(cwin_watch *w);

// ---- mft.c: Media Foundation's hardware H.264 encoder ----

typedef struct cwin_mft cwin_mft;
typedef struct {
  uint32_t width, height, fps;
  uint32_t bps, peak_bps;
  uint32_t min_qp;
  uint32_t nv12;  // even where the encoder reads BGRA
} cwin_mft_setup;
typedef struct {
  uint32_t is_async, is_low_delay, is_nv12, has_min_qp;
  uint16_t name[128];
} cwin_mft_info;

// Which call failed. The order is Blood's too (cast.win.mft).
enum {
  CWIN_MFT_LIBRARY = 1,
  CWIN_MFT_STARTUP,
  CWIN_MFT_NONE,  // no hardware encoder on this adapter
  CWIN_MFT_ACTIVATE,
  CWIN_MFT_ATTRIBUTES,
  CWIN_MFT_UNLOCK,
  CWIN_MFT_MANAGER,
  CWIN_MFT_DEVICE,
  CWIN_MFT_D3D,
  CWIN_MFT_TYPE,
  CWIN_MFT_OUTPUT_TYPE,
  CWIN_MFT_INPUT_TYPE,
  CWIN_MFT_CONVERTER,
  CWIN_MFT_BEGIN,
  CWIN_MFT_CONVERT,
  CWIN_MFT_SAMPLE,
  CWIN_MFT_INPUT,
  CWIN_MFT_OUTPUT,
  CWIN_MFT_READ,
  CWIN_MFT_EVENT,
};
enum { CWIN_MFT_SET_BITRATE = 1, CWIN_MFT_SET_MIN_QP, CWIN_MFT_SET_KEYFRAME };

// How many hardware H.264 encoders the adapter has, and the name of the one Media Foundation prefers.
uint32_t cwin_mft_count(int64_t luid, uint16_t *name, size_t len);
// The first of them, on the device frames are textures of.
cwin_mft *cwin_mft_open(cwin_gpu *g, int64_t luid, const cwin_mft_setup *setup, cwin_mft_info *info, cwin_fault *fault);
void cwin_mft_close(cwin_mft *m);
// SPS and PPS as the output type has them; how many bytes there are, 0 while it has none.
uint32_t cwin_mft_header(cwin_mft *m, uint8_t *out, size_t len);
// Whether the encoder took it.
uint32_t cwin_mft_set(cwin_mft *m, uint32_t what, uint32_t value);
// Waits until the encoder asks for input, or has output, for `ms` at most: 1 when it does, 0 when the time is up, -1 for a
// failure. An encoder that is not asynchronous is always ready.
int32_t cwin_mft_wait(cwin_mft *m, uint32_t for_output, uint32_t ms, cwin_fault *fault);
int32_t cwin_mft_give(cwin_mft *m, uint64_t texture, int64_t time_100ns, int64_t length_100ns, cwin_fault *fault);
// Takes one access unit from the encoder and keeps it: 1 with its size, 0 when there is none after all, -1 for a failure.
int32_t cwin_mft_output(cwin_mft *m, uint32_t *size, uint32_t *is_key, cwin_fault *fault);
int32_t cwin_mft_take(cwin_mft *m, uint8_t *out, size_t len, cwin_fault *fault);

// ---- sound.c: WASAPI ----

typedef struct cwin_sound cwin_sound;
// What is heard: an output's sound, a microphone, a process and those it started, everything but them.
enum { CWIN_SOUND_LOOPBACK = 1, CWIN_SOUND_MICROPHONE, CWIN_SOUND_TREE, CWIN_SOUND_ALL_BUT_TREE };
typedef struct { uint32_t kind, pid, backlog_ms; } cwin_sound_setup;
typedef struct {
  uint32_t channels;       // of what WASAPI delivers
  uint32_t buffer_frames;  // how much it holds; 0 when it does not say
  uint32_t unwatched;      // why Windows will not say when the device changes, 0 when it will
} cwin_sound_info;
typedef struct {
  uint32_t frames;
  uint32_t is_silent, is_discontinuity;
  uint64_t start_100ns;  // when its first frame was captured, 0 when not known
} cwin_packet;
// Where an opening stopped, beside its HRESULT. The order is Blood's too (cast.win.sound).
enum { CWIN_SOUND_FAILED = 1, CWIN_SOUND_NOT_CONNECTED, CWIN_SOUND_NO_PROCESS, CWIN_SOUND_PROCESS, CWIN_SOUND_NO_CLIENT };
enum { CWIN_SOUND_DEVICE_GONE = 1, CWIN_SOUND_PROCESS_GONE = 2 };

// `device` is Windows' id of one device, empty for the default. Process loopback is activated by a thread of Windows' own.
cwin_sound *cwin_sound_open(const cwin_sound_setup *setup, const uint16_t *device, size_t len, cwin_fault *fault);
// Starts it once it is activated, waiting `ms` at most: 1 when it runs, 0 when it is not activated yet, -1 for a failure.
int32_t cwin_sound_start(cwin_sound *s, uint32_t ms, cwin_sound_info *info, cwin_fault *fault);
// What went, as CWIN_SOUND_*_GONE bits.
uint32_t cwin_sound_gone(cwin_sound *s);
// Takes one packet: 1 with it, 0 when there is none, -1 for a failure, -2 when `pcm` is too short for its `frames`.
int32_t cwin_sound_packet(cwin_sound *s, int16_t *pcm, size_t len, cwin_packet *out, uint32_t *code);
// Until a packet is there, or it is time to look, for `ms` at most (10 or less).
void cwin_sound_wait(cwin_sound *s, uint32_t ms);
void cwin_sound_close(cwin_sound *s);
uint32_t cwin_windows_build(void);

typedef struct {
  uint32_t is_default;
  uint16_t id[256];
  uint16_t label[256];
} cwin_endpoint;
typedef struct {
  uint32_t pid;
  uint32_t active;
  uint16_t name[256];
} cwin_playing;
_Static_assert(sizeof(cwin_endpoint) == 1028 && sizeof(cwin_playing) == 520, "cast.win.native's sizes");
// The active outputs (or microphones), and the sessions of the default output that have not expired.
uint32_t cwin_endpoints(uint32_t microphones, uint8_t *out, size_t len);
uint32_t cwin_playings(uint8_t *out, size_t len);
// The default device's name: 1, or 0 when there is no such device. A device that has no name leaves it empty.
uint32_t cwin_default_name(uint32_t microphones, uint16_t *out, size_t len);
// A process's program and the FileDescription in it: 1, 0 where Windows will not say, -1 when there is no such process.
int32_t cwin_program(uint32_t pid, uint16_t *path, size_t path_len, uint16_t *description, size_t description_len);

// ---- peer.c: the process at the other end of the helper's pipe ----

// A process of this session, to put handles into; 0 and why not.
uint64_t cwin_peer_open(uint32_t pid, uint32_t *code);
// Puts a handle of this process's into it as well, with the same rights: its number there, 0 and why not.
uint64_t cwin_peer_give(uint64_t process, uint64_t handle, uint32_t *code);
void cwin_peer_close(uint64_t process);

// ---- notice.c: the strip on the secure desktop ----

typedef struct cwin_notice cwin_notice;
// A strip with `text` at the top of the primary monitor, on the desktop that takes input now, until it is closed.
cwin_notice *cwin_notice_open(const uint16_t *text, size_t len);
void cwin_notice_close(cwin_notice *n);

#endif
#endif
