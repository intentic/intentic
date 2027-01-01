/* Both sides of a call, for system.py. Every picture and every beep says when it was made, so that whoever gets it knows how
   long it took.

     call camera               a webcam of this machine's, 1280x720 at 30 pictures a second, until its input ends
     call beeps <loudness>     what a microphone hears, as it does: a beep at every full second, 48 kHz 16-bit mono
     call looks <device>       a program that looks into a camera
     call listens <channels>   and one that listens to its input, 48 kHz 16-bit

   The last two go on for ever, and say what they got every second, as a line of JSON. Of a picture they say its light and its
   two colours at the middle of eight columns too, which is what a made-up sensor shows (../kernel/patches/04). */
#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <math.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

enum { WIDTH = 1280, HEIGHT = 720, PICTURE = WIDTH * HEIGHT * 2, RATE = 48000, MOST = 1000, BITS = 32, BUFFERS = 4 };

static int64_t now_us(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000LL + t.tv_nsec / 1000;
}

static void sleep_until(int64_t us) {
    struct timespec t = {us / 1000000, us % 1000000 * 1000};
    while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &t, NULL) == EINTR) {}
}

static int more(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }

static int middle(int *all, int count) {
    qsort(all, count, sizeof *all, more);
    return count == 0 ? -1 : all[count / 2];
}

static int refused(void) { return printf("{\"refused\": \"%s\"}\n", strerror(errno)), 1; }

/* The time in a picture: 32 blocks across its middle, light for a one. The last eight say whether the rest is one at all. */
static uint32_t stamp(uint32_t ms) { return (ms & 0xffffff) << 8 | ((ms ^ ms >> 8 ^ ms >> 16 ^ 0xa5) & 0xff); }

static int camera(void) {
    struct { int32_t number, unused; char label[32]; uint32_t sizes[4]; int32_t buffers, openers, debug, announce_all; } made = {
        .number = -1, .unused = -1, .label = "Test Camera", .sizes = {0, WIDTH, 0, HEIGHT}, .buffers = 4, .openers = 16, .announce_all = 1};
    int control = open("/dev/v4l2loopback", O_RDWR);
    int number = control < 0 ? -1 : ioctl(control, _IOC(_IOC_WRITE, '~', 1, sizeof made), &made);
    if (number < 0) return perror("/dev/v4l2loopback"), 1;
    char name[32];
    snprintf(name, sizeof name, "/dev/video%d", number);
    int fd = open(name, O_RDWR);
    struct v4l2_format f = {.type = V4L2_BUF_TYPE_VIDEO_OUTPUT, .fmt.pix = {.width = WIDTH, .height = HEIGHT, .pixelformat = V4L2_PIX_FMT_YUYV, .field = V4L2_FIELD_NONE, .bytesperline = WIDTH * 2, .sizeimage = PICTURE}};
    struct v4l2_streamparm p = {.type = V4L2_BUF_TYPE_VIDEO_OUTPUT, .parm.output.timeperframe = {1, 30}};
    if (fd < 0 || ioctl(fd, VIDIOC_S_FMT, &f) < 0 || ioctl(fd, VIDIOC_S_PARM, &p) < 0) return perror(name), 1;
    puts(name);
    fflush(stdout);
    static uint8_t picture[PICTURE];
    memset(picture, 128, sizeof picture);
    struct pollfd told = {.fd = 0, .events = POLLIN};
    for (int64_t next = now_us(); poll(&told, 1, 0) == 0; next += 1000000 / 30) {
        sleep_until(next);
        uint32_t is = stamp(now_us() / 1000);
        for (int y = HEIGHT / 2 - 40; y < HEIGHT / 2 + 40; y++)
            for (int x = 0; x < WIDTH; x++) picture[(y * WIDTH + x) * 2] = is >> (31 - x * BITS / WIDTH) & 1 ? 220 : 30;
        if (write(fd, picture, sizeof picture) < 0 && errno != EAGAIN) return perror("write"), 1;
    }
    // What told it to stop is not there for the next one to read.
    char told_so[64];
    if (read(0, told_so, sizeof told_so) < 0) perror("stdin");
    close(fd);
    return ioctl(control, _IOC(_IOC_WRITE, '~', 2, 4), number) < 0;
}

static int looks(const char *device) {
    static int took[MOST];
    int fd = open(device, O_RDWR);
    struct v4l2_format f = {.type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .fmt.pix = {.width = WIDTH, .height = HEIGHT, .pixelformat = V4L2_PIX_FMT_YUYV, .field = V4L2_FIELD_ANY}};
    struct v4l2_requestbuffers want = {.count = BUFFERS, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP};
    int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    uint8_t *at[BUFFERS] = {NULL};
    if (fd < 0 || ioctl(fd, VIDIOC_S_FMT, &f) < 0 || ioctl(fd, VIDIOC_REQBUFS, &want) < 0) return refused();
    for (unsigned i = 0; i < want.count && i < BUFFERS; i++) {
        struct v4l2_buffer b = {.index = i, .type = type, .memory = V4L2_MEMORY_MMAP};
        if (ioctl(fd, VIDIOC_QUERYBUF, &b) < 0) return refused();
        at[i] = mmap(NULL, b.length, PROT_READ, MAP_SHARED, fd, b.m.offset);
        if (at[i] == MAP_FAILED || ioctl(fd, VIDIOC_QBUF, &b) < 0) return refused();
    }
    if (ioctl(fd, VIDIOC_STREAMON, &type) < 0) return refused();
    for (int64_t began = now_us();; began = now_us()) {
        int all = 0, timed = 0, oldest = 0, bars[8][3] = {{0}};
        for (int64_t now = began, until = began + 1000000; now < until; now = now_us()) {
            struct pollfd comes = {.fd = fd, .events = POLLIN};
            if (poll(&comes, 1, (int)((until - now) / 1000) + 1) <= 0) continue;
            struct v4l2_buffer b = {.type = type, .memory = V4L2_MEMORY_MMAP};
            if (ioctl(fd, VIDIOC_DQBUF, &b) < 0) {
                if (errno == EAGAIN) continue;
                return refused();
            }
            // By the time it was given on its way, which is what a recorder goes by.
            int old = (int)((now_us() - b.timestamp.tv_sec * 1000000LL - b.timestamp.tv_usec) / 1000);
            if (old > oldest) oldest = old;
            uint32_t is = 0;
            for (int i = 0; i < BITS; i++) is = is << 1 | (at[b.index][(HEIGHT / 2 * WIDTH + i * WIDTH / BITS + WIDTH / BITS / 2) * 2] > 125);
            for (int i = 0; i < 8; i++) {
                const uint8_t *two = at[b.index] + (HEIGHT / 2 * WIDTH + i * WIDTH / 8 + WIDTH / 16) / 2 * 4;
                bars[i][0] = two[0], bars[i][1] = two[1], bars[i][2] = two[3];
            }
            all++;
            if (stamp(is >> 8) == is && timed < MOST) took[timed++] = (int)((now_us() / 1000 - (is >> 8)) & 0xffffff);
            if (ioctl(fd, VIDIOC_QBUF, &b) < 0) return refused();
        }
        printf("{\"pictures\": %d, \"ofTheCamera\": %d, \"delayMs\": %d, \"oldestMs\": %d, \"bars\": [", all, timed, middle(took, timed), oldest);
        for (int i = 0; i < 8; i++) printf("%s[%d, %d, %d]", i == 0 ? "" : ", ", bars[i][0], bars[i][1], bars[i][2]);
        puts("]}");
        if (fflush(stdout) != 0) return 0;
    }
}

static int beeps(int loudness) {
    int16_t out[RATE / 100];
    for (int64_t next = now_us() / 10000 * 10000;; next += 10000) {
        sleep_until(next);
        // What was heard in the ten milliseconds up to now.
        for (int i = 0; i < RATE / 100; i++) {
            int64_t into = (next - 10000 + i * 1000000LL / RATE) % 1000000;
            out[i] = into < 30000 ? (int16_t)(loudness * sin(into * 2 * M_PI / 1000)) : 0;
        }
        // A microphone keeps nothing for whoever was not listening.
        int waits = 0;
        if (ioctl(1, FIONREAD, &waits) == 0 && waits > (int)sizeof out) continue;
        if (write(1, out, sizeof out) != sizeof out) return 0;
    }
}

static int listens(int channels) {
    static int16_t in[65536];
    int64_t quiet = 0;
    for (int64_t began = now_us();; began = now_us()) {
        int samples = 0, loudest = 0, delay = -1;
        for (int64_t now = began, until = began + 1000000; now < until; now = now_us()) {
            struct pollfd comes = {.fd = 0, .events = POLLIN};
            if (poll(&comes, 1, (int)((until - now) / 1000) + 1) <= 0) continue;
            ssize_t got = read(0, in, sizeof in / 2 / channels / 2 * channels * 2);
            if (got <= 0) return refused();
            now = now_us();
            for (ssize_t i = 0; i + channels <= got / 2; i += channels, samples++) {
                int loud = abs(in[i]);
                if (loud > loudest) loudest = loud;
                if (loud < 3000) { quiet++; continue; }
                // The first of a beep, which was made at the full second before now.
                if (quiet > RATE / 5) delay = (int)(now % 1000000 / 1000);
                quiet = 0;
            }
        }
        printf("{\"seconds\": %.2f, \"loudest\": %d, \"delayMs\": %d}\n", (double)samples / RATE, loudest, delay);
        if (fflush(stdout) != 0) return 0;
    }
}

int main(int count, char **args) {
    const char *what = count > 1 ? args[1] : "";
    if (strcmp(what, "camera") == 0) return camera();
    if (strcmp(what, "beeps") == 0 && count == 3) return beeps(atoi(args[2]));
    if (strcmp(what, "looks") == 0 && count == 3) return looks(args[2]);
    if (strcmp(what, "listens") == 0 && count == 3) return listens(atoi(args[2]));
    fprintf(stderr, "call camera | beeps <loudness> | looks <device> | listens <channels>\n");
    return 2;
}
