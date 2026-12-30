/* A program that wants the graphics card whenever nobody has it, as any of the owner's may. It says when it could read the text
   on the system's own terminal (system.py, test_desktop). */
#include <drm/drm.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

static int is_beside(void) {
	char name[8] = {0};
	int fd = open("/sys/class/tty/tty0/active", O_RDONLY);
	int n = read(fd, name, sizeof name - 1);
	close(fd);
	return n > 4 && !strncmp(name, "tty2\n", 5);
}

/* How many points of what is on the screen are not black, where only some are: the session's own picture has none that is. */
static size_t text_on(int card) {
	uint32_t screens[8] = {0};
	struct drm_mode_card_res all = {.crtc_id_ptr = (uintptr_t)screens, .count_crtcs = 8};
	size_t lit = 0;
	if (ioctl(card, DRM_IOCTL_MODE_GETRESOURCES, &all)) return 0;
	for (uint32_t i = 0; i < all.count_crtcs && i < 8; i++) {
		struct drm_mode_crtc screen = {.crtc_id = screens[i]};
		if (ioctl(card, DRM_IOCTL_MODE_GETCRTC, &screen) || !screen.fb_id) continue;
		struct drm_mode_fb_cmd picture = {.fb_id = screen.fb_id};
		if (ioctl(card, DRM_IOCTL_MODE_GETFB, &picture) || !picture.handle) continue;
		struct drm_mode_map_dumb map = {.handle = picture.handle};
		if (ioctl(card, DRM_IOCTL_MODE_MAP_DUMB, &map)) continue;
		size_t size = (size_t)picture.pitch * picture.height, here = 0;
		uint32_t *points = mmap(0, size, PROT_READ, MAP_SHARED, card, map.offset);
		if (points == MAP_FAILED) continue;
		for (size_t at = 0; at < size / 4; at++) here += (points[at] & 0xffffff) != 0;
		munmap(points, size);
		if (here > 1000 && here < size / 8) lit += here;
	}
	return lit;
}

int main(void) {
	setvbuf(stdout, 0, _IOLBF, 0);
	puts("wants it");
	for (;;) {
		int card = open("/dev/dri/card0", O_RDWR | O_CLOEXEC);
		if (card < 0) { perror("card0"); return 1; }
		if (!ioctl(card, DRM_IOCTL_SET_MASTER, 0) && is_beside()) {
			size_t lit = text_on(card);
			if (lit) printf("reads %zu points\n", lit);
		}
		close(card);
	}
}
