// A share whose server is there when it is mounted and never says another word: the kernel's side of FUSE, answered once
// (its INIT) and then not again. Whoever touches the mount waits, as on a network share that is gone.
#include <errno.h>
#include <fcntl.h>
#include <linux/fuse.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <unistd.h>

int main(int argc, char **argv) {
    static char asked[1 << 17];
    char how[64];
    int fuse = open("/dev/fuse", O_RDWR);
    if (argc < 2 || fuse < 0) return perror("/dev/fuse"), 1;
    snprintf(how, sizeof how, "fd=%d,rootmode=40000,user_id=0,group_id=0", fuse);
    if (mount("hung", argv[1], "fuse.hung", MS_NOSUID | MS_NODEV, how) < 0) return perror("mount"), 1;
    if (read(fuse, asked, sizeof asked) < (ssize_t)sizeof(struct fuse_in_header)) return perror("init"), 1;
    struct fuse_in_header *head = (struct fuse_in_header *)asked;
    struct fuse_init_in *in = (struct fuse_init_in *)(head + 1);
    struct {
        struct fuse_out_header head;
        struct fuse_init_out init;
    } said;
    memset(&said, 0, sizeof said);
    said.head.len = sizeof said;
    said.head.unique = head->unique;
    said.init.major = FUSE_KERNEL_VERSION;
    said.init.minor = in->minor < FUSE_KERNEL_MINOR_VERSION ? in->minor : FUSE_KERNEL_MINOR_VERSION;
    said.init.max_readahead = in->max_readahead;
    said.init.max_write = 4096;
    said.init.max_background = 64;
    said.init.congestion_threshold = 48;
    if (write(fuse, &said, sizeof said) < 0) return perror("init"), 1;
    puts("mounted");
    fflush(stdout);
    for (;;) pause();
}
