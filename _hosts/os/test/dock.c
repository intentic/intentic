// Stands in for Synaptics' program, which may not be used without one of its docks (../nix/displaylink.nix): it does with the
// system what that one does, and nobody had such a dock. It is started the same way, finds its "firmware" beside it, hears of
// a dock by libusb, asks evdi for a screen, tells it what the screen can do, takes its pictures and sends them over the cable,
// and listens in the same two files for a sleep.
//
// What goes over the cable is not what a real dock is sent. system.py is at the other end of it and reads messages of four
// letters, a length and as many bytes: MAYS is what the program can reach from where it runs, a line each, PICT a picture's width
// and height and every eighth dot of it each way, NAPS and WAKE that it was told of a sleep.
#include <arpa/inet.h>
#include <dirent.h>
#include <evdi_lib.h>
#include <fcntl.h>
#include <libusb.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#define STEP 8

static libusb_device *came;
static int left;
static libusb_device_handle *dock;
static evdi_handle screen = EVDI_INVALID_HANDLE;
static struct evdi_mode mode;
static unsigned char *dots;
static int ready, asked, naps;

static int plugged(libusb_context *all, libusb_device *device, libusb_hotplug_event event, void *_) {
  (void)all, (void)_;
  // Nothing may be asked of a device in here.
  if (event == LIBUSB_HOTPLUG_EVENT_DEVICE_ARRIVED) came = libusb_ref_device(device);
  else if (dock && libusb_get_device(dock) == device) left = 1;
  return 0;
}

static void tells(const char *kind, const void *body, int length) {
  unsigned char *whole = malloc(8 + length);
  memcpy(whole, kind, 4);
  memcpy(whole + 4, &length, 4);
  memcpy(whole + 8, body, length);
  for (int at = 0, went = 0; at < 8 + length; at += went)
    if (libusb_bulk_transfer(dock, 1, whole + at, 8 + length - at, &went, 5000) || !went) break;
  free(whole);
}

// Opens every file below a folder that lets it, and writes down which those are.
static void tries(const char *folder, char *said) {
  DIR *all = opendir(folder);
  for (struct dirent *one; all && (one = readdir(all));) {
    char path[600];
    struct stat what;
    snprintf(path, sizeof path, "%s/%s", folder, one->d_name);
    if (one->d_name[0] == '.' || lstat(path, &what)) continue;
    if (S_ISDIR(what.st_mode)) tries(path, said);
    if (!S_ISCHR(what.st_mode) && !S_ISBLK(what.st_mode)) continue;
    int fd = open(path, O_RDWR | O_NONBLOCK | O_NOCTTY);
    if (fd < 0) continue;
    close(fd);
    sprintf(said + strlen(said), "opens %s\n", path);
  }
  if (all) closedir(all);
}

static void mays(void) {
  static char said[1 << 16];
  sprintf(said, "user %d\n", getuid());
  tries("/dev", said);
  const char *not_its[] = {"/var/home", "/var/lib", "/data", "/run", "/etc/passwd", "/home", "/root"};
  for (unsigned i = 0; i < sizeof not_its / sizeof *not_its; i++)
    if (!access(not_its[i], F_OK)) sprintf(said + strlen(said), "sees %s\n", not_its[i]);
  // system.py's own server, which everybody else on the machine reaches.
  struct sockaddr_in there = {.sin_family = AF_INET, .sin_port = htons(18780), .sin_addr.s_addr = inet_addr("10.0.2.2")};
  int line = socket(AF_INET, SOCK_STREAM, 0);
  if (!connect(line, (void *)&there, sizeof there)) strcat(said, "reaches a network\n");
  close(line);
  char powers[200];
  FILE *self = fopen("/proc/self/status", "r");
  while (self && fgets(powers, sizeof powers, self))
    if (!strncmp(powers, "CapEff:", 7)) sprintf(said + strlen(said), "powers %llx\n", strtoull(powers + 7, NULL, 16));
  if (self) fclose(self);
  tells("MAYS", said, strlen(said));
}

// A screen of 1280 x 720 dots, as it would say so itself.
static void plug_screen(void) {
  unsigned char edid[128] = {0,    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0,    0x52, 0x74, 1,    0,    1,    0,    0,    0,    1,    37,   1,    3,    0x80, 52,
                             29,   0x78, 0x0a, 0xee, 0x91, 0xa3, 0x54, 0x4c, 0x99, 0x26, 0x0f, 0x50, 0x54, 0,    0,    0,    1,    1,    1,    1,    1,    1,
                             1,    1,    1,    1,    1,    1,    1,    1,    1,    1,    0x01, 0x1d, 0x00, 0x72, 0x51, 0xd0, 0x1e, 0x20, 0x6e, 0x28, 0x55, 0,
                             0x08, 0x22, 0x21, 0,    0,    0x1e, 0,    0,    0,    0xfc, 0,    'D',  'o',  'c',  'k',  ' ',  's',  'c',  'r',  'e',  'e',  'n',
                             '\n', ' ',  0,    0,    0,    0xfd, 0,    50,   75,   30,   80,   16,   0,    '\n', ' ',  ' ',  ' ',  ' ',  ' ',  ' ',  0,    0,
                             0,    0x10};
  unsigned char sum = 0;
  for (int i = 0; i < 127; i++) sum += edid[i];
  edid[127] = -sum;
  evdi_connect(screen, edid, sizeof edid, 1920 * 1200);
}

static void arrive(libusb_device *device) {
  unsigned char ports[8];
  char parent[64];
  int wrong = libusb_open(device, &dock);
  if (wrong || (wrong = libusb_claim_interface(dock, 0))) {
    fprintf(stderr, "the dock: %s\n", libusb_error_name(wrong));
    exit(3);
  }
  int deep = libusb_get_port_numbers(device, ports, sizeof ports), at = sprintf(parent, "usb:%d", libusb_get_bus_number(device));
  for (int i = 0; i < deep; i++) at += sprintf(parent + at, "%c%d", i ? '.' : '-', ports[i]);
  screen = evdi_open_attached_to_fixed(parent, at);
  if (screen == EVDI_INVALID_HANDLE) {
    fprintf(stderr, "no screen for %s\n", parent);
    exit(4);
  }
  mays();
  plug_screen();
}

static void leave(void) {
  evdi_disconnect(screen);
  evdi_close(screen);
  libusb_close(dock);
  screen = EVDI_INVALID_HANDLE;
  dock = NULL;
  left = asked = ready = 0;
  mode.width = 0;
}

static void changed(struct evdi_mode now, void *_) {
  (void)_;
  if (mode.width) evdi_unregister_buffer(screen, 1);
  mode = now;
  dots = realloc(dots, now.width * now.height * 4);
  evdi_register_buffer(screen, (struct evdi_buffer){.id = 1, .buffer = dots, .width = now.width, .height = now.height, .stride = now.width * 4});
  asked = 0;
}

static void drew(int _, void *__) {
  (void)_, (void)__;
  ready = 1;
}

static void show(void) {
  struct evdi_rect parts[16];
  int count = 16;
  evdi_grab_pixels(screen, parts, &count);
  ready = asked = 0;
  if (!count) return;
  unsigned short size[2] = {mode.width, mode.height};
  static unsigned char small[4 + 3 * (4096 / STEP) * (4096 / STEP)];
  memcpy(small, size, 4);
  int at = 4;
  for (int y = 0; y < mode.height; y += STEP)
    for (int x = 0; x < mode.width; x += STEP)
      // Blue comes first in memory.
      for (int c = 2; c >= 0; c--) small[at++] = dots[(y * mode.width + x) * 4 + c];
  tells("PICT", small, at);
}

static int pipe_at(const char *path) {
  mkfifo(path, 0600);
  return open(path, O_RDWR | O_NONBLOCK);
}

int main(void) {
  // The real one's firmware is in files beside it, which it opens by their names alone.
  if (access("dock.spkg", R_OK) || geteuid()) {
    fprintf(stderr, "not where it should be, or not root\n");
    return 2;
  }
  int hears = pipe_at("/tmp/PmMessagesPort_in"), says = pipe_at("/tmp/PmMessagesPort_out");
  libusb_context *all;
  if (libusb_init(&all) || libusb_hotplug_register_callback(all, LIBUSB_HOTPLUG_EVENT_DEVICE_ARRIVED | LIBUSB_HOTPLUG_EVENT_DEVICE_LEFT, LIBUSB_HOTPLUG_ENUMERATE,
                                                            0x17e9, LIBUSB_HOTPLUG_MATCH_ANY, LIBUSB_HOTPLUG_MATCH_ANY, plugged, NULL, NULL))
    return 1;
  struct evdi_event_context on = {.mode_changed_handler = changed, .update_ready_handler = drew};
  while (1) {
    struct timeval moment = {0, 20000};
    libusb_handle_events_timeout_completed(all, &moment, NULL);
    if (left) leave();
    if (came) {
      if (!dock) arrive(came);
      libusb_unref_device(came);
      came = NULL;
    }
    char word;
    while (read(hears, &word, 1) == 1) {
      if (word != 'S' && word != 'R') continue;
      naps = word == 'S';
      if (dock) tells(naps ? "NAPS" : "WAKE", "", 0);
      if (naps && write(says, "1", 1) != 1) return 5;
    }
    if (screen == EVDI_INVALID_HANDLE || naps) continue;
    struct pollfd events = {.fd = evdi_get_event_ready(screen), .events = POLLIN};
    if (poll(&events, 1, 0) > 0) evdi_handle_events(screen, &on);
    if (mode.width && !asked) asked = 1, ready = evdi_request_update(screen, 1);
    if (ready) show();
  }
}
