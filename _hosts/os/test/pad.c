/* Something plugged into the machine, for system.py: a gamepad, where a line presses A, or with the word `lid` a laptop's lid,
   which a line closes or opens. 'q' or EOF unplugs it. */
#include <fcntl.h>
#include <linux/uinput.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static void send(int fd, int kind, int code, int value) {
  struct input_event e = {.type = kind, .code = code, .value = value};
  if (write(fd, &e, sizeof e) != sizeof e) perror("write");
}

int main(int argc, char **argv) {
  int lid = argc > 1 && !strcmp(argv[1], "lid");
  int fd = open("/dev/uinput", O_WRONLY);
  if (fd < 0) return perror("/dev/uinput"), 1;
  if (lid) {
    struct uinput_setup s = {.id = {.bustype = BUS_HOST}, .name = "Lid Switch"};
    ioctl(fd, UI_SET_EVBIT, EV_SW);
    ioctl(fd, UI_SET_SWBIT, SW_LID);
    if (ioctl(fd, UI_DEV_SETUP, &s) || ioctl(fd, UI_DEV_CREATE)) return perror("uinput"), 1;
    char line[64];
    while (fgets(line, sizeof line, stdin) && line[0] != 'q') {
      send(fd, EV_SW, SW_LID, !strcmp(line, "closed\n"));
      send(fd, EV_SYN, SYN_REPORT, 0);
    }
    return 0;
  }
  ioctl(fd, UI_SET_EVBIT, EV_KEY);
  for (int k = BTN_SOUTH; k <= BTN_THUMBR; k++) ioctl(fd, UI_SET_KEYBIT, k);
  ioctl(fd, UI_SET_EVBIT, EV_ABS);
  const int sticks[] = {ABS_X, ABS_Y, ABS_RX, ABS_RY};
  for (unsigned i = 0; i < sizeof sticks / sizeof *sticks; i++) {
    struct uinput_abs_setup a = {.code = sticks[i], .absinfo = {.minimum = -32768, .maximum = 32767}};
    ioctl(fd, UI_SET_ABSBIT, sticks[i]);
    ioctl(fd, UI_ABS_SETUP, &a);
  }
  struct uinput_setup s = {.id = {.bustype = BUS_USB, .vendor = 0x045e, .product = 0x028e, .version = 1}, .name = "Test Pad"};
  if (ioctl(fd, UI_DEV_SETUP, &s) || ioctl(fd, UI_DEV_CREATE)) return perror("uinput"), 1;
  char line[64];
  while (fgets(line, sizeof line, stdin)) {
    if (line[0] == 'q') break;
    for (int down = 1; down >= 0; down--) {
      send(fd, EV_KEY, BTN_SOUTH, down);
      send(fd, EV_SYN, SYN_REPORT, 0);
      usleep(20000);
    }
  }
  return 0;
}
