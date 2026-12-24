/* What ic puts into a WSL distro, held in the program: the files of engine/rootfs, byte for byte. */
#include <stdint.h>
#include <string.h>

static const unsigned char keeper[] = {
#embed "../engine/rootfs/intentic-engine"
};

static const unsigned char teardown[] = {
#embed "../engine/rootfs/teardown"
};

static const unsigned char integrate[] = {
#embed "../engine/rootfs/integrate"
};

static const unsigned char side[] = {
#embed "../engine/rootfs/side"
};

static const struct {
    const unsigned char *bytes;
    uint64_t size;
} files[] = {
    {keeper, sizeof keeper},
    {teardown, sizeof teardown},
    {integrate, sizeof integrate},
    {side, sizeof side},
};

#define COUNT (sizeof files / sizeof files[0])

/* How long file `which` is; zero for one there is not. */
uint64_t ic_rootfs_size(uint32_t which) { return which < COUNT ? files[which].size : 0; }

/* Copies file `which` to `into`, as much of it as `room` takes. */
void ic_rootfs_copy(uint32_t which, unsigned char *into, uint64_t room) {
    if (which < COUNT) memcpy(into, files[which].bytes, room < files[which].size ? room : files[which].size);
}
