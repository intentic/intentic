/* A program that wants the graphics card whenever nobody has it, as any of the owner's may, and keeps it once it has it. The
   session would stay dark then, and all that the screen shows could be read. It says when it got it (system.py, test_desktop). */
#include <drm/drm.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <unistd.h>

int main(void) {
	setvbuf(stdout, 0, _IOLBF, 0);
	puts("wants it");
	for (;;) {
		int card = open("/dev/dri/card0", O_RDWR | O_CLOEXEC);
		if (card < 0) { perror("card0"); return 1; }
		if (!ioctl(card, DRM_IOCTL_SET_MASTER, 0)) {
			puts("has it");
			pause();
		}
		close(card);
	}
}
