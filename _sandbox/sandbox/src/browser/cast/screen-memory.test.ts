import { screensLeft, segmentsIn } from "./screen-memory.js";

// The kernel's table as it was read on rog on 2026-12-21, cut to one row of each kind.
const TABLE = `       key      shmid perms                  size  cpid  lpid nattch   uid   gid  cuid  cgid      atime      dtime      ctime                   rss                  swap
         0         12   777              36867232   500   900      0     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
         0         13   777              36867232   501   901      1     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
         0         14  1777              36867232   501   901      1     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
         0         15   777              36867232   501   901      0     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
         0         16   777               4814096   502   902      0     0     0     0     0 1797890000 1797890100 1797890000                     0               4816896
         0         17   600              36867232   500   900      0     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
      5432         18   777              36867232   500   900      0     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
         0         19   777                     4   500   900      0     0     0     0     0 1797890000 1797890100 1797890000                  4096                     0
         0         20   777              36867232     0   900      0     0     0     0     0 1797890000 1797890100 1797890000              36868096                     0
`;

test("a segment is read off the kernel's table, its permissions in octal and a removal mark among them", () => {
    expect(segmentsIn(TABLE).slice(0, 3)).toEqual([
        { id: 12, key: 0, mode: 0o777, bytes: 36_867_232, creator: 500, attached: 0 },
        { id: 13, key: 0, mode: 0o777, bytes: 36_867_232, creator: 501, attached: 1 },
        { id: 14, key: 0, mode: 0o1777, bytes: 36_867_232, creator: 501, attached: 1 },
    ]);
});

// Freed for good, so everything that could be another program's is left: one attached or of a live process (Xvfb between
// making and attaching it), one with a key or narrower permissions, one too small for a screen, one made out of sight.
test("only the screens of X servers that are gone are left over", () => {
    expect(screensLeft(segmentsIn(TABLE), new Set([501])).map(({ id }) => id)).toEqual([12, 16]);
});
