// WHAT A SANDBOX HEARS AND SEES OF THIS PC (../README.md, "Microphone and camera"). One process of the session, started by `ic
// os screen serve` (_hosts/ic/src/os/recording.blood), which decides who may: it writes a line for each thing to do, and reads
// a line each time a program in a sandbox begins to listen or look, or is through with it.
//
//   intentic-capture [pipe]             where the lines to do come from, which whoever writes them holds open; else the input
//
//   serve <slug> <folder> <name>        two pipes in this folder, which is the sandbox's: `microphone`, 48 kHz 16-bit stereo
//                                       as sound comes, and `microphone-wanted`, held open in there while somebody records
//   camera <slug> <device>              the video device that is the camera in there, or `-`
//   open <slug> microphone|camera       it gets what the PC's own hears or sees
//   shut <slug> microphone|camera       it gets silence, or a picture with a crossed-out camera on it
//   end <slug>
//
//   wants <slug> microphone|camera      somebody in there records
//   rests <slug> microphone|camera      nobody does any more
//
// Nothing of the PC's sound server reaches a sandbox, as with what it plays (_hosts/ic/src/os/screen/sound.blood): what goes in
// is samples and pictures and nothing else. The PC's microphone and camera are open only while somebody in a sandbox records
// and was let: before and after, this process is not even connected to the sound server. Whoever records is never left waiting.
// A program that hears nothing at all takes the microphone for broken, so there is silence and a picture from the first moment,
// while the person is asked, when the answer is no, and when there is no microphone or camera, until one is plugged in.
//
// WHICH ONE is the sound server's to say, as for every program of the PC: its default microphone, and its camera. When that is
// unplugged or another is chosen, the stream moves there by itself, and nothing in the sandbox notices but the sound.
//
// THE CAMERA is a device of the kernel's with two ends (v4l2loopback, ../kernel/build-camera.sh). This process holds the one
// pictures go into, from before anybody looks: without a writer, a program does not take it for a camera. Every picture goes in
// at one size and in the one format every program reads (YUYV), so that the PC's camera can change under it.
//
//   intentic-capture own                the camera of a laptop that only the sound server can show, for the PC's own programs
//
// That is another process of the session, on a PC with such a camera and on no other (../base/built_in_camera.blood). It does
// the same for the browser, which opens video devices too: a device for each sensor, which the base made, and in it what
// libcamera makes of that sensor while somebody looks. Nobody is asked here. The browser asks for each page, as for a webcam.

#include <errno.h>
#include <fcntl.h>
#include <libyuv.h>
#include <limits.h>
#include <linux/videodev2.h>
#include <pipewire/pipewire.h>
#include <signal.h>
#include <spa/debug/types.h>
#include <spa/param/audio/format-utils.h>
#include <spa/param/video/format-utils.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

// ---- sizes and times

enum { RATE = 48000, CHANNELS = 2, FRAME = CHANNELS * 2 };
#define BYTES(ms) ((ms) * RATE / 1000 * FRAME)
// What may wait in a sandbox's pipe. What comes after that is let go, so that a sandbox that was slow hears now and not then.
#define HELD BYTES(40)
// How much the PC's microphone is read at a time: 512 samples, 11 ms, half of what PipeWire takes by itself.
#define QUANTUM "512/48000"
// Silence goes in this often, and begins once nothing came from the microphone for this long.
#define BEAT 10
#define STALLS 60

enum { WIDTH = 1280, HEIGHT = 720, PICTURE = WIDTH * HEIGHT * 2, PER_SECOND = 30 };
// The picture of no camera, this often, and once nothing came from the camera for this long.
#define STILL 100
#define STARES 700
// How much longer a laptop's own camera has for its first picture: a sensor wakes, and libcamera finds out how bright it is.
#define WAKES 1500
// A stream that ended, or never found a microphone or a camera, is made again after this.
#define AGAIN 1000

// v4l2loopback's event that somebody looks, or nobody does (its v4l2loopback.h), and how a loop is asked for a device's events
// (EPOLLPRI), which PipeWire's has no name for.
#define SOMEBODY_LOOKS (V4L2_EVENT_PRIVATE_START + 0x08E00000 + 1)
#define EVENTS (1u << 1)

static uint64_t now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// ---- what there is

enum sense { MICROPHONE, CAMERA };
static const char *const SENSES[] = { "microphone", "camera" };

struct box;
// A sandbox's one of either.
struct end {
    struct box *box;
    enum sense sense;
    // Somebody in there records, and is let.
    bool wanted, open;
    struct pw_stream *stream;
    struct spa_hook hook;
    // When the stream is made again, 0 while it stands.
    uint64_t again;
    // When something last came out of it, and when something last went in, of either kind.
    _Atomic uint64_t came;
    uint64_t went;
    // Where it goes: the pipe, or the device.
    int out;
    struct spa_source *heard;
    // The camera's format now.
    struct spa_video_info format;
};

struct box {
    struct box *next;
    char slug[64], name[128], folder[512];
    struct end ends[2];
    // Of a laptop's own camera: its path in the sound server, and its name there, while it is there.
    char path[512], node[256];
    bool kept;
};

static struct box *boxes;
static struct pw_main_loop *loop;
static struct spa_source *beat;
static int rhythm;
static struct pw_context *context;
static struct pw_core *core;
static struct spa_hook core_hook;
// The sound server is gone, and what was had of it with it.
static bool lost;
static uint8_t none[PICTURE], picture[PICTURE];
// This is the process for a laptop's own camera.
static bool own;

static void say(const char *what, const struct end *e) {
    printf("%s %s %s\n", what, e->box->slug, SENSES[e->sense]);
    fflush(stdout);
}

// ---- the picture of no camera: dark, with a camera crossed out. No words, since it does not know the person's language.

static void put(int x, int y, uint8_t light) {
    if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) none[(y * WIDTH + x) * 2] = light;
}

static void draw_none(void) {
    for (int i = 0; i < PICTURE; i += 2) none[i] = 28, none[i + 1] = 128;
    const int cx = WIDTH / 2, cy = HEIGHT / 2;
    for (int y = -52; y <= 52; y++) {
        for (int x = -90; x <= 110; x++) {
            int body = x >= -90 && x <= 40 && !((x < -78 || x > 28) && abs(y) > 40);
            int lens = x >= 52 && x <= 104 && abs(y) <= 14 + (x - 52) / 2;
            if (body || lens) put(cx + x, cy + y, 110);
        }
    }
    for (int i = -104; i <= 104; i++) {
        for (int w = -13; w <= 13; w++) put(cx + i, cy + i * 3 / 4 + w, abs(w) > 6 ? 28 : 200);
    }
}

// ---- what goes into a sandbox

// What waits in a pipe is let go. This end reads too.
static void emptied(int fd) {
    char left[4096];
    for (int i = 0; fd >= 0 && i < 16 && read(fd, left, sizeof left) > 0; i++) {}
}

// Sound, whole or not at all. Both the sound server's own thread and ours come here, and the kernel keeps writes of this size
// whole.
static void sound_in(struct end *e, const uint8_t *bytes, size_t len) {
    while (len > 0) {
        int waits = 0;
        size_t part = len > 4096 ? 4096 : len;
        if (ioctl(e->out, FIONREAD, &waits) < 0 || waits + (int)part > HELD) return;
        if (write(e->out, bytes, part) < 0) return;
        bytes += part;
        len -= part;
    }
}

static void picture_in(struct end *e, const uint8_t *bytes) {
    if (e->out >= 0 && write(e->out, bytes, PICTURE) < 0 && errno != EAGAIN && errno != EINTR)
        fprintf(stderr, "capture: %s's camera takes no picture: %s\n", e->box->slug, strerror(errno));
    e->went = now_ms();
}

// ---- what comes from the PC

static void let_go(struct end *e);

static void microphone_heard(void *data) {
    struct end *e = data;
    struct pw_buffer *b = pw_stream_dequeue_buffer(e->stream);
    if (b == NULL) return;
    const struct spa_data *d = &b->buffer->datas[0];
    if (d->data != NULL && d->chunk->size > 0) {
        uint32_t from = SPA_MIN(d->chunk->offset, d->maxsize);
        sound_in(e, SPA_PTROFF(d->data, from, uint8_t), SPA_MIN(d->chunk->size, d->maxsize - from) / FRAME * FRAME);
        atomic_store(&e->came, now_ms());
    }
    pw_stream_queue_buffer(e->stream, b);
}

// What each of PipeWire's formats is to libyuv, whose names are of the order in a register, and how many bytes wide its first
// row is for each pixel.
static const struct kind { enum spa_video_format ours; uint32_t theirs; int wide; } KINDS[] = {
    { SPA_VIDEO_FORMAT_YUY2, FOURCC_YUY2, 2 }, { SPA_VIDEO_FORMAT_UYVY, FOURCC_UYVY, 2 },
    { SPA_VIDEO_FORMAT_NV12, FOURCC_NV12, 1 }, { SPA_VIDEO_FORMAT_NV21, FOURCC_NV21, 1 },
    { SPA_VIDEO_FORMAT_I420, FOURCC_I420, 1 }, { SPA_VIDEO_FORMAT_YV12, FOURCC_YV12, 1 },
    { SPA_VIDEO_FORMAT_BGRx, FOURCC_ARGB, 4 }, { SPA_VIDEO_FORMAT_BGRA, FOURCC_ARGB, 4 },
    { SPA_VIDEO_FORMAT_RGBx, FOURCC_ABGR, 4 }, { SPA_VIDEO_FORMAT_RGBA, FOURCC_ABGR, 4 },
    { SPA_VIDEO_FORMAT_xRGB, FOURCC_BGRA, 4 }, { SPA_VIDEO_FORMAT_xBGR, FOURCC_RGBA, 4 },
    { SPA_VIDEO_FORMAT_BGR, FOURCC_24BG, 3 }, { SPA_VIDEO_FORMAT_RGB, FOURCC_RAW, 3 },
};
enum { KNOWN = sizeof KINDS / sizeof *KINDS };

// A whole picture in the one size, with black beside it where the camera's has another shape. Two planes of it are kept between
// pictures: what libyuv reads everything into, and that in our size.
struct planes { uint8_t *y, *u, *v; int width, height; };

static bool planes_of(struct planes *p, int width, int height) {
    if (p->y != NULL && p->width == width && p->height == height) return true;
    free(p->y);
    size_t whole = (size_t)width * height, half = (size_t)((width + 1) / 2) * ((height + 1) / 2);
    p->y = malloc(whole + 2 * half);
    if (p->y == NULL) return false;
    p->u = p->y + whole;
    p->v = p->u + half;
    p->width = width;
    p->height = height;
    return true;
}

static bool drawn(const struct end *e, const uint8_t *bytes, size_t len, int stride) {
    static struct planes read, ours;
    int width, height, across;
    uint32_t fourcc = FOURCC_MJPG;
    if (e->format.media_subtype == SPA_MEDIA_SUBTYPE_mjpg) {
        width = across = (int)e->format.info.mjpg.size.width;
        height = (int)e->format.info.mjpg.size.height;
    } else {
        const struct kind *kind = NULL;
        for (int i = 0; i < KNOWN; i++) if (KINDS[i].ours == e->format.info.raw.format) kind = &KINDS[i];
        if (kind == NULL) return false;
        width = (int)e->format.info.raw.size.width;
        height = (int)e->format.info.raw.size.height;
        across = stride > 0 ? stride / kind->wide : width;
        fourcc = kind->theirs;
        // A picture cut off on its way is read past its end otherwise.
        size_t planar = fourcc == FOURCC_NV12 || fourcc == FOURCC_NV21 || fourcc == FOURCC_I420 || fourcc == FOURCC_YV12;
        if (across < width || len < (size_t)across * kind->wide * height * (planar ? 3 : 2) / 2) return false;
    }
    if (width < 16 || height < 16 || width > 8192 || height > 8192 || !planes_of(&read, width, height)) return false;
    if (ConvertToI420(bytes, len, read.y, width, read.u, (width + 1) / 2, read.v, (width + 1) / 2, 0, 0, across, height, width, height, kRotate0, fourcc) != 0) return false;
    // JPEG uses every shade there is, and who reads our format expects the darkest and the brightest left out.
    if (fourcc == FOURCC_MJPG)
        J420ToI420(read.y, width, read.u, (width + 1) / 2, read.v, (width + 1) / 2, read.y, width, read.u, (width + 1) / 2, read.v, (width + 1) / 2, width, height);

    // The largest that fits, on even places.
    int wide = WIDTH, high = HEIGHT;
    if ((int64_t)width * HEIGHT > (int64_t)height * WIDTH) high = (int)((int64_t)height * WIDTH / width) & ~1;
    else wide = (int)((int64_t)width * HEIGHT / height) & ~1;
    // A sensor has a few rows more than its shape. Nobody sees a picture that is a hundredth wider, and everybody a black line.
    if (WIDTH - wide <= WIDTH / 50) wide = WIDTH;
    if (HEIGHT - high <= HEIGHT / 50) high = HEIGHT;
    const struct planes *from = &read;
    if (wide != width || high != height) {
        if (!planes_of(&ours, wide, high)) return false;
        I420Scale(read.y, width, read.u, (width + 1) / 2, read.v, (width + 1) / 2, width, height, ours.y, wide, ours.u, wide / 2, ours.v, wide / 2, wide, high, kFilterBox);
        from = &ours;
    }
    int left = ((WIDTH - wide) / 2) & ~1, top = ((HEIGHT - high) / 2) & ~1;
    if (wide < WIDTH || high < HEIGHT) for (int i = 0; i < PICTURE; i += 2) picture[i] = 16, picture[i + 1] = 128;
    return I420ToYUY2(from->y, wide, from->u, (wide + 1) / 2, from->v, (wide + 1) / 2, picture + (top * WIDTH + left) * 2, WIDTH * 2, wide, high) == 0;
}

static void camera_saw(void *data) {
    struct end *e = data;
    struct pw_buffer *b = NULL, *next;
    // Of several only the newest: the others are what was.
    while ((next = pw_stream_dequeue_buffer(e->stream)) != NULL) {
        if (b != NULL) pw_stream_queue_buffer(e->stream, b);
        b = next;
    }
    if (b == NULL) return;
    const struct spa_data *d = &b->buffer->datas[0];
    if (d->data != NULL && d->chunk->size > 0 && !(d->chunk->flags & SPA_CHUNK_FLAG_CORRUPTED)) {
        uint32_t from = SPA_MIN(d->chunk->offset, d->maxsize);
        if (drawn(e, SPA_PTROFF(d->data, from, uint8_t), SPA_MIN(d->chunk->size, d->maxsize - from), d->chunk->stride)) {
            picture_in(e, picture);
            atomic_store(&e->came, now_ms());
        }
    }
    pw_stream_queue_buffer(e->stream, b);
}

static void camera_is(void *data, uint32_t id, const struct spa_pod *param) {
    struct end *e = data;
    if (param == NULL || id != SPA_PARAM_Format) return;
    struct spa_video_info is = { 0 };
    if (spa_format_parse(param, &is.media_type, &is.media_subtype) < 0 || is.media_type != SPA_MEDIA_TYPE_video) return;
    int read = is.media_subtype == SPA_MEDIA_SUBTYPE_mjpg ? spa_format_video_mjpg_parse(param, &is.info.mjpg) : spa_format_video_raw_parse(param, &is.info.raw);
    if (read < 0) return;
    e->format = is;
    uint8_t room[512];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(room, sizeof room);
    const struct spa_pod *ask = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers,
        SPA_PARAM_BUFFERS_buffers, SPA_POD_CHOICE_RANGE_Int(4, 2, 8),
        // Memory to read, never the graphics card's.
        SPA_PARAM_BUFFERS_dataType, SPA_POD_CHOICE_FLAGS_Int((1 << SPA_DATA_MemPtr) | (1 << SPA_DATA_MemFd)));
    pw_stream_update_params(e->stream, &ask, 1);
}

static void stream_is(void *data, enum pw_stream_state was, enum pw_stream_state is, const char *error) {
    struct end *e = data;
    (void)was;
    if (is != PW_STREAM_STATE_ERROR && is != PW_STREAM_STATE_UNCONNECTED) return;
    if (error != NULL && e->again == 0) fprintf(stderr, "capture: the %s for %s: %s\n", SENSES[e->sense], e->box->slug, error);
    // It is not taken apart from inside itself: the beat does that.
    if (e->again == 0) e->again = now_ms() + AGAIN;
}

static const struct pw_stream_events HEARS = { PW_VERSION_STREAM_EVENTS, .state_changed = stream_is, .process = microphone_heard };
static const struct pw_stream_events SEES = { PW_VERSION_STREAM_EVENTS, .state_changed = stream_is, .param_changed = camera_is, .process = camera_saw };

static void core_lost(void *data, uint32_t id, int seq, int res, const char *message) {
    (void)data, (void)seq, (void)message;
    if (id != PW_ID_CORE || res != -EPIPE) return;
    lost = true;
    // It is started again, as the sound server is.
    if (own) pw_main_loop_quit(loop);
}
static const struct pw_core_events CORE = { PW_VERSION_CORE_EVENTS, .error = core_lost };

static bool connected(void) {
    if (core != NULL) return true;
    if (context == NULL) context = pw_context_new(pw_main_loop_get_loop(loop), NULL, 0);
    core = context == NULL ? NULL : pw_context_connect(context, NULL, 0);
    if (core == NULL) return false;
    pw_core_add_listener(core, &core_hook, &CORE, NULL);
    return true;
}

static void disconnect(void) {
    if (core != NULL) {
        spa_hook_remove(&core_hook);
        pw_core_disconnect(core);
        core = NULL;
    }
    if (context != NULL) {
        pw_context_destroy(context);
        context = NULL;
    }
}

#define SIZES(least, best, most) SPA_POD_CHOICE_RANGE_Rectangle(&best, &least, &most)

// The formats asked for, the best first: our own size at full speed, then the camera's first that is larger. Most cameras have
// those only as JPEG, and give a few pictures a second in any other.
enum { FORMATS = 8 };
static uint32_t formats(struct spa_pod_builder *b, const struct spa_pod **into) {
    const struct spa_rectangle ours = { WIDTH, HEIGHT }, least = { 160, 120 }, most = { 4608, 3456 };
    const struct spa_fraction full = { PER_SECOND, 1 }, quick = { 20, 1 }, any = { 0, 1 }, fastest = { 60, 1 };
    uint32_t count = 0;
    for (int pass = 0; pass < FORMATS; pass++) {
        const struct spa_rectangle smallest = pass < 4 ? ours : least, largest = pass < 2 ? ours : most;
        const struct spa_fraction slowest = pass < 6 ? quick : any;
        struct spa_pod_frame object, choice;
        spa_pod_builder_push_object(b, &object, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat);
        spa_pod_builder_add(b, SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video),
            SPA_FORMAT_mediaSubtype, SPA_POD_Id(pass % 2 == 0 ? SPA_MEDIA_SUBTYPE_raw : SPA_MEDIA_SUBTYPE_mjpg), 0);
        if (pass % 2 == 0) {
            spa_pod_builder_prop(b, SPA_FORMAT_VIDEO_format, 0);
            spa_pod_builder_push_choice(b, &choice, SPA_CHOICE_Enum, 0);
            // The first is the one wished for, and stands among them again.
            spa_pod_builder_id(b, KINDS[0].ours);
            for (int i = 0; i < KNOWN; i++) spa_pod_builder_id(b, KINDS[i].ours);
            spa_pod_builder_pop(b, &choice);
        }
        spa_pod_builder_add(b, SPA_FORMAT_VIDEO_size, SIZES(smallest, ours, largest),
            SPA_FORMAT_VIDEO_framerate, SPA_POD_CHOICE_RANGE_Fraction(&full, &slowest, &fastest), 0);
        into[count++] = spa_pod_builder_pop(b, &object);
    }
    return count;
}

static void take(struct end *e) {
    e->again = now_ms() + AGAIN;
    if (!connected()) return;
    bool hears = e->sense == MICROPHONE;
    struct pw_properties *p = pw_properties_new(PW_KEY_MEDIA_TYPE, hears ? "Audio" : "Video", PW_KEY_MEDIA_CATEGORY, "Capture",
        PW_KEY_MEDIA_ROLE, hears ? "Communication" : "Camera", PW_KEY_APP_NAME, e->box->name, PW_KEY_MEDIA_NAME, e->box->name,
        PW_KEY_NODE_DESCRIPTION, e->box->name, NULL);
    pw_properties_setf(p, PW_KEY_NODE_NAME, "intentic-%s-%s-%s", own ? "own" : "sandbox", e->box->slug, SENSES[e->sense]);
    if (own) {
        // That sensor and no other camera, also when it goes.
        pw_properties_set(p, PW_KEY_TARGET_OBJECT, e->box->node);
        pw_properties_set(p, "node.dont-fallback", "true");
    }
    if (hears) pw_properties_set(p, PW_KEY_NODE_LATENCY, QUANTUM);
    e->stream = pw_stream_new(core, e->box->name, p);
    if (e->stream == NULL) return;
    pw_stream_add_listener(e->stream, &e->hook, hears ? &HEARS : &SEES, e);
    uint8_t room[8192];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(room, sizeof room);
    const struct spa_pod *params[FORMATS];
    uint32_t count = 1;
    if (hears) {
        struct spa_audio_info_raw is = SPA_AUDIO_INFO_RAW_INIT(.format = SPA_AUDIO_FORMAT_S16_LE, .rate = RATE, .channels = CHANNELS,
            .position = { SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR });
        params[0] = spa_format_audio_raw_build(&b, SPA_PARAM_EnumFormat, &is);
    } else {
        count = formats(&b, params);
    }
    atomic_store(&e->came, now_ms() + (own ? WAKES : 0));
    enum pw_stream_flags how = PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS;
    if (hears) how |= PW_STREAM_FLAG_RT_PROCESS;
    if (pw_stream_connect(e->stream, PW_DIRECTION_INPUT, PW_ID_ANY, how, params, count) == 0) e->again = 0;
}

static void let_go(struct end *e) {
    if (e->stream != NULL) {
        spa_hook_remove(&e->hook);
        pw_stream_destroy(e->stream);
        e->stream = NULL;
    }
    e->again = 0;
}

// ---- the beat: silence, the still picture, and streams that are to be made again. None while nobody records.

static bool is_still(const struct end *e, uint64_t now) {
    return e->stream == NULL || now >= atomic_load(&e->came) + (e->sense == MICROPHONE ? STALLS : STARES);
}

static void keep_rhythm(void) {
    int want = 0;
    uint64_t now = now_ms();
    bool live = false;
    for (struct box *b = boxes; b != NULL; b = b->next) {
        for (int i = 0; i < 2; i++) {
            const struct end *e = &b->ends[i];
            if (e->wanted && e->open) live = true;
            if (!e->wanted) continue;
            int mine = i == CAMERA ? STILL : is_still(e, now) ? BEAT : STALLS / 2;
            if (want == 0 || mine < want) want = mine;
        }
    }
    // Nobody hears or sees: not even connected, but to be told when a laptop's own camera comes or goes.
    if (!live && !own) disconnect();
    if (want == rhythm) return;
    rhythm = want;
    struct timespec every = { .tv_nsec = (long)want * 1000000 }, soon = { .tv_nsec = want == 0 ? 0 : 1 };
    pw_loop_update_timer(pw_main_loop_get_loop(loop), beat, want == 0 ? NULL : &soon, want == 0 ? NULL : &every, false);
}

static void beats(void *data, uint64_t times) {
    static const uint8_t silence[BYTES(STALLS)];
    (void)data, (void)times;
    uint64_t now = now_ms();
    if (lost) {
        for (struct box *b = boxes; b != NULL; b = b->next) {
            for (int i = 0; i < 2; i++) {
                let_go(&b->ends[i]);
                b->ends[i].again = now + AGAIN;
            }
        }
        disconnect();
        lost = false;
    }
    for (struct box *b = boxes; b != NULL; b = b->next) {
        for (int i = 0; i < 2; i++) {
            struct end *e = &b->ends[i];
            if (!e->wanted) continue;
            if (e->open && e->again != 0 && now >= e->again) {
                let_go(e);
                take(e);
            }
            if (!is_still(e, now)) {
                if (i == MICROPHONE) e->went = now;
                continue;
            }
            if (i == MICROPHONE) {
                uint64_t gap = SPA_MIN(now - e->went, (uint64_t)STALLS);
                sound_in(e, silence, BYTES(gap));
                e->went = now;
            } else if (now >= e->went + STILL - BEAT) {
                picture_in(e, none);
            }
        }
    }
    keep_rhythm();
}

// What somebody wants and may have, squared with what there is.
static void square(struct end *e) {
    bool live = e->wanted && e->open;
    if (live && e->stream == NULL) take(e);
    if (!live && e->stream != NULL) {
        let_go(e);
        // What was heard or seen last is there to read until something else is.
        if (e->sense == MICROPHONE) emptied(e->out);
        else for (int i = 0; i < 4; i++) picture_in(e, none);
    }
    keep_rhythm();
}

static void wants(struct end *e, bool is) {
    if (e->wanted == is) return;
    e->wanted = is;
    e->went = now_ms();
    // Let anew each time, by who decides.
    e->open = is && own;
    // There is a picture while that takes its time.
    if (is && e->sense == CAMERA && !own) picture_in(e, none);
    square(e);
    if (!own) say(is ? "wants" : "rests", e);
}

// ---- the microphone's two pipes

static int pipe_at(const struct box *b, const char *name, int how, bool fresh) {
    char path[640];
    snprintf(path, sizeof path, "%s/%s", b->folder, name);
    if (fresh) {
        unlink(path);
        if (mkfifo(path, 0600) < 0) fprintf(stderr, "capture: %s: %s\n", path, strerror(errno));
    }
    int fd = open(path, how | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    struct stat is;
    if (fd >= 0 && (fstat(fd, &is) < 0 || !S_ISFIFO(is.st_mode))) {
        close(fd);
        return -1;
    }
    return fd;
}

// Somebody holds it open in there, and said so with a byte: only then is there something to hear of.
static void wanted_heard(void *data, int fd, uint32_t mask) {
    struct end *e = data;
    struct pw_loop *l = pw_main_loop_get_loop(loop);
    if (mask & (SPA_IO_HUP | SPA_IO_ERR)) {
        // Nobody does any more. This end would say so for ever, so another takes its place, from before it goes.
        emptied(fd);
        int next = pipe_at(e->box, "microphone-wanted", O_RDONLY, false);
        pw_loop_destroy_source(l, e->heard);
        e->heard = next < 0 ? NULL : pw_loop_add_io(l, next, SPA_IO_IN | SPA_IO_HUP, true, wanted_heard, e);
        wants(e, false);
        return;
    }
    if (mask & SPA_IO_IN) {
        // Whatever else is written there is nothing to us, and is not read.
        pw_loop_update_io(l, e->heard, SPA_IO_HUP);
        wants(e, true);
    }
}

static void microphone_ready(struct box *b) {
    struct end *e = &b->ends[MICROPHONE];
    int in = pipe_at(b, "microphone-wanted", O_RDONLY, true);
    if (in >= 0) e->heard = pw_loop_add_io(pw_main_loop_get_loop(loop), in, SPA_IO_IN | SPA_IO_HUP, true, wanted_heard, e);
    // Last, since this is the one the sandbox looks for. For reading too, so that it takes what nobody is there to read yet.
    e->out = pipe_at(b, "microphone", O_RDWR, true);
    if (e->out >= 0) (void)fcntl(e->out, F_SETPIPE_SZ, 16384);
}

// ---- the camera's device

static void camera_watched(void *data, int fd, uint32_t mask) {
    struct end *e = data;
    if (!(mask & EVENTS)) return;
    struct v4l2_event said = { 0 };
    int count = -1;
    while (ioctl(fd, VIDIOC_DQEVENT, &said) == 0) {
        if (said.type == SOMEBODY_LOOKS) memcpy(&count, said.u.data, sizeof count);
        if (said.pending == 0) break;
    }
    if (count >= 0) wants(e, count > 0);
}

static void camera_shut(struct end *e) {
    wants(e, false);
    if (e->heard != NULL) pw_loop_destroy_source(pw_main_loop_get_loop(loop), e->heard);
    e->heard = NULL;
    if (e->out >= 0) close(e->out);
    e->out = -1;
}

static void camera_ready(struct box *b, const char *device) {
    struct end *e = &b->ends[CAMERA];
    camera_shut(e);
    if (strcmp(device, "-") == 0) return;
    int fd = open(device, O_RDWR | O_NONBLOCK | O_CLOEXEC);
    struct v4l2_format format = { .type = V4L2_BUF_TYPE_VIDEO_OUTPUT, .fmt.pix = { .width = WIDTH, .height = HEIGHT,
        .pixelformat = V4L2_PIX_FMT_YUYV, .field = V4L2_FIELD_NONE, .bytesperline = WIDTH * 2, .sizeimage = PICTURE, .colorspace = V4L2_COLORSPACE_SRGB } };
    struct v4l2_streamparm speed = { .type = V4L2_BUF_TYPE_VIDEO_OUTPUT, .parm.output.timeperframe = { 1, PER_SECOND } };
    struct v4l2_event_subscription looks = { .type = SOMEBODY_LOOKS, .flags = V4L2_EVENT_SUB_FL_SEND_INITIAL };
    if (fd < 0 || ioctl(fd, VIDIOC_S_FMT, &format) < 0 || ioctl(fd, VIDIOC_S_PARM, &speed) < 0 || ioctl(fd, VIDIOC_SUBSCRIBE_EVENT, &looks) < 0 ||
        write(fd, none, PICTURE) != PICTURE) {
        fprintf(stderr, "capture: %s is no camera for %s: %s\n", device, b->slug, strerror(errno));
        if (fd >= 0) close(fd);
        return;
    }
    e->out = fd;
    e->heard = pw_loop_add_io(pw_main_loop_get_loop(loop), fd, EVENTS, false, camera_watched, e);
}

// ---- what it is told

static struct box *box_of(const char *slug) {
    for (struct box *b = boxes; b != NULL; b = b->next) if (strcmp(b->slug, slug) == 0) return b;
    return NULL;
}

static void end_box(const char *slug) {
    for (struct box **at = &boxes; *at != NULL; at = &(*at)->next) {
        struct box *b = *at;
        if (strcmp(b->slug, slug) != 0) continue;
        struct end *mic = &b->ends[MICROPHONE];
        camera_shut(&b->ends[CAMERA]);
        wants(mic, false);
        if (mic->heard != NULL) pw_loop_destroy_source(pw_main_loop_get_loop(loop), mic->heard);
        if (mic->out >= 0) close(mic->out);
        static const char *const PIPES[] = { "microphone", "microphone-wanted" };
        for (int i = 0; i < 2; i++) {
            char path[640];
            snprintf(path, sizeof path, "%s/%s", b->folder, PIPES[i]);
            unlink(path);
        }
        *at = b->next;
        free(b);
        return;
    }
}

static struct box *box_new(const char *slug, const char *name) {
    struct box *b = calloc(1, sizeof *b);
    if (b == NULL) return NULL;
    snprintf(b->slug, sizeof b->slug, "%s", slug);
    snprintf(b->name, sizeof b->name, "%s", name);
    for (int i = 0; i < 2; i++) b->ends[i] = (struct end){ .box = b, .sense = (enum sense)i, .out = -1 };
    b->next = boxes;
    boxes = b;
    return b;
}

static void serve(const char *slug, const char *folder, const char *name) {
    end_box(slug);
    struct box *b = box_new(slug, name);
    if (b == NULL) return;
    snprintf(b->folder, sizeof b->folder, "%s", folder);
    microphone_ready(b);
}

static void told(char *line) {
    char *what = strsep(&line, " "), *slug = strsep(&line, " ");
    if (slug == NULL) return;
    if (strcmp(what, "end") == 0) return end_box(slug);
    if (strcmp(what, "serve") == 0) {
        char *folder = strsep(&line, " ");
        if (folder != NULL) serve(slug, folder, line == NULL || *line == 0 ? slug : line);
        return;
    }
    struct box *b = box_of(slug);
    if (b == NULL || line == NULL) return;
    if (strcmp(what, "camera") == 0) return camera_ready(b, line);
    struct end *e = &b->ends[strcmp(line, "camera") == 0 ? CAMERA : MICROPHONE];
    if (strcmp(what, "open") == 0) e->open = e->wanted;
    else if (strcmp(what, "shut") == 0) e->open = false;
    square(e);
}

static void input(void *data, int fd, uint32_t mask) {
    static char held[4096];
    static size_t len;
    (void)data;
    ssize_t got = mask & (SPA_IO_IN | SPA_IO_HUP) ? read(fd, held + len, sizeof held - 1 - len) : 0;
    if (got < 0 && (errno == EAGAIN || errno == EINTR)) return;
    if (got <= 0) {
        pw_main_loop_quit(loop);
        return;
    }
    len += (size_t)got;
    char *from = held, *end;
    while ((end = memchr(from, '\n', len - (size_t)(from - held))) != NULL) {
        *end = 0;
        told(from);
        from = end + 1;
    }
    len -= (size_t)(from - held);
    memmove(held, from, len);
    // A line that never ends is nobody's.
    if (len == sizeof held - 1) len = 0;
}

// ---- a laptop's own camera

// What the base made: `32 81:130` a line, the number of a video device and the sensor it is for.
#define OWN_FOLDER "/run/os"
#define OWN_FILE "cameras"
// What the base finds when libcamera knew none of the sensors, and how long that is waited for.
#define NO_PICTURE "camera-without-picture"
#define PATIENCE 40

// The cameras libcamera gave the sound server.
static struct seen { uint32_t id; char path[512], node[256]; } seen[8];
static struct spa_source *patience;
static struct pw_registry *registry;
static struct spa_hook registry_hook;

// Each video device is a camera while there is something to show in it, and until then none to any program.
static void square_own(void) {
    bool any = false, missing = false;
    for (struct box *b = boxes; b != NULL; b = b->next) {
        const struct seen *its = NULL;
        for (size_t i = 0; i < SPA_N_ELEMENTS(seen); i++) if (seen[i].id != 0 && strcmp(seen[i].path, b->path) == 0) its = &seen[i];
        bool open = b->ends[CAMERA].out >= 0;
        snprintf(b->node, sizeof b->node, "%s", its == NULL ? "" : its->node);
        char device[80];
        snprintf(device, sizeof device, "/dev/video%s", b->slug);
        if (its != NULL && !open) camera_ready(b, device);
        if (its == NULL && open) camera_shut(&b->ends[CAMERA]);
        if (its == NULL) missing = true;
        else any = true;
    }
    char note[512];
    snprintf(note, sizeof note, "%s/" NO_PICTURE, getenv("XDG_RUNTIME_DIR"));
    if (any) unlink(note);
    struct timespec once = { .tv_sec = !any && missing ? PATIENCE : 0 };
    pw_loop_update_timer(pw_main_loop_get_loop(loop), patience, &once, NULL, false);
}

static void gave_up(void *data, uint64_t times) {
    (void)data, (void)times;
    fprintf(stderr, "capture: libcamera has no picture of this laptop's camera\n");
    char note[512];
    snprintf(note, sizeof note, "%s/" NO_PICTURE, getenv("XDG_RUNTIME_DIR"));
    int fd = open(note, O_WRONLY | O_CREAT | O_CLOEXEC, 0644);
    if (fd >= 0) close(fd);
}

static void came(void *data, uint32_t id, uint32_t permissions, const char *type, uint32_t version, const struct spa_dict *is) {
    (void)data, (void)permissions, (void)version;
    if (is == NULL || strcmp(type, PW_TYPE_INTERFACE_Node) != 0) return;
    const char *path = spa_dict_lookup(is, PW_KEY_OBJECT_PATH), *name = spa_dict_lookup(is, PW_KEY_NODE_NAME);
    if (path == NULL || name == NULL || strncmp(path, "libcamera:", 10) != 0) return;
    for (size_t i = 0; i < SPA_N_ELEMENTS(seen); i++) {
        if (seen[i].id != 0) continue;
        seen[i].id = id;
        snprintf(seen[i].path, sizeof seen[i].path, "%s", path);
        snprintf(seen[i].node, sizeof seen[i].node, "%s", name);
        break;
    }
    square_own();
}

static void went(void *data, uint32_t id) {
    (void)data;
    for (size_t i = 0; i < SPA_N_ELEMENTS(seen); i++) {
        if (seen[i].id != id) continue;
        seen[i].id = 0;
        square_own();
    }
}

static const struct pw_registry_events REGISTRY = { PW_VERSION_REGISTRY_EVENTS, .global = came, .global_remove = went };

static void first_line(const char *path, char *into, size_t room) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    ssize_t len = fd < 0 ? 0 : read(fd, into, room - 1);
    if (fd >= 0) close(fd);
    into[len < 0 ? 0 : len] = 0;
    into[strcspn(into, "\n")] = 0;
}

// What libcamera calls a sensor: where it is in the firmware's tree, or in the kernel's where the firmware has none, as the
// tests' made-up one is.
static void name_sensor(struct box *b, const char *sensor) {
    char at[128], real[PATH_MAX], name[128];
    strcpy(b->path, "libcamera:");
    snprintf(at, sizeof at, "/sys/dev/char/%s/device/firmware_node/path", sensor);
    first_line(at, b->path + 10, sizeof b->path - 10);
    if (b->path[10] != 0) return;
    snprintf(at, sizeof at, "/sys/dev/char/%s/name", sensor);
    first_line(at, name, sizeof name);
    snprintf(at, sizeof at, "/sys/dev/char/%s/device", sensor);
    if (realpath(at, real) == NULL || strncmp(real, "/sys/devices/", 13) != 0) return;
    snprintf(b->path, sizeof b->path, "libcamera:%.300s %s", real + 13, name);
}

static void read_own(void) {
    FILE *f = fopen(OWN_FOLDER "/" OWN_FILE, "re");
    if (f == NULL) return;
    for (struct box *b = boxes; b != NULL; b = b->next) b->kept = false;
    char line[128], number[16], sensor[32];
    while (fgets(line, sizeof line, f) != NULL) {
        if (sscanf(line, "%15[0-9] %31[0-9:]", number, sensor) != 2) continue;
        struct box *b = box_of(number);
        if (b == NULL) b = box_new(number, "Built-in camera");
        if (b == NULL) continue;
        name_sensor(b, sensor);
        b->kept = true;
    }
    fclose(f);
    for (struct box *b = boxes, *next; b != NULL; b = next) {
        next = b->next;
        if (!b->kept) end_box(b->slug);
    }
    square_own();
}

static void own_changed(void *data, int fd, uint32_t mask) {
    (void)data, (void)mask;
    _Alignas(struct inotify_event) char said[4096];
    bool ours = false;
    for (ssize_t len; (len = read(fd, said, sizeof said)) > 0;) {
        for (char *at = said; at < said + len; at += sizeof(struct inotify_event) + ((struct inotify_event *)at)->len) {
            const struct inotify_event *e = (const struct inotify_event *)at;
            if (e->len > 0 && strcmp(e->name, OWN_FILE) == 0) ours = true;
        }
    }
    if (ours) read_own();
}

static int show_own(void) {
    struct pw_loop *l = pw_main_loop_get_loop(loop);
    int changes = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    if (getenv("XDG_RUNTIME_DIR") == NULL || changes < 0 || inotify_add_watch(changes, OWN_FOLDER, IN_CLOSE_WRITE | IN_MOVED_TO) < 0 || !connected()) {
        fprintf(stderr, "capture: a laptop's own camera needs a session with its sound server\n");
        return 1;
    }
    patience = pw_loop_add_timer(l, gave_up, NULL);
    pw_loop_add_io(l, changes, SPA_IO_IN, true, own_changed, NULL);
    read_own();
    registry = pw_core_get_registry(core, PW_VERSION_REGISTRY, 0);
    pw_registry_add_listener(registry, &registry_hook, &REGISTRY, NULL);
    pw_main_loop_run(loop);
    spa_hook_remove(&registry_hook);
    pw_proxy_destroy((struct pw_proxy *)registry);
    return lost ? 1 : 0;
}

int main(int argc, char **argv) {
    own = argc > 1 && strcmp(argv[1], "own") == 0;
    int commands = own ? -1 : argc > 1 ? open(argv[1], O_RDONLY | O_NONBLOCK | O_CLOEXEC) : STDIN_FILENO;
    if (commands < 0 && !own) {
        fprintf(stderr, "capture: %s: %s\n", argv[1], strerror(errno));
        return 1;
    }
    signal(SIGPIPE, SIG_IGN);
    pw_init(&argc, &argv);
    draw_none();
    loop = pw_main_loop_new(NULL);
    if (loop == NULL) return 1;
    struct pw_loop *l = pw_main_loop_get_loop(loop);
    beat = pw_loop_add_timer(l, beats, NULL);
    int result = 0;
    if (own) {
        result = show_own();
    } else {
        pw_loop_add_io(l, commands, SPA_IO_IN | SPA_IO_HUP, false, input, NULL);
        pw_main_loop_run(loop);
    }
    while (boxes != NULL) end_box(boxes->slug);
    disconnect();
    pw_main_loop_destroy(loop);
    pw_deinit();
    return result;
}
