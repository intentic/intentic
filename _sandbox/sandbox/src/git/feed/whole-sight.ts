import { readFile, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { type MountEntry, readMountinfo } from "../../netdisk/mountinfo.js";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";

// WHETHER A CHECKOUT'S CHANGE COUNT MISSES NOTHING A STATUS READS, so a reading may be kept past the feed's usual minute.
// What the count cannot see is a write inotify is never told of (one made on the other end of a network or host mount) and
// a commit made inside a checkout this one records as a commit (a submodule, an embedded repository), whose git dir is not
// watched. Asked at most once a minute of a reading whose count has not moved, and answered off the files as they are: a
// disk may be mounted inside a checkout at any time.

// Filesystems every writer of which goes through this kernel. Anything else, one not known here too, is not trusted.
const LOCAL_FILESYSTEMS: ReadonlySet<string> = new Set(["bcachefs", "btrfs", "ext2", "ext3", "ext4", "f2fs", "overlay", "tmpfs", "xfs", "zfs"]);

const under = (path: string, parent: string): boolean => {
    const rest = relative(parent, path);
    return rest === "" || (rest !== ".." && !rest.startsWith("../"));
};

/** Whether `dir`, and with `inside` every disk mounted somewhere under it, stands on a filesystem of this kernel's own. */
export const onLocalDisks = (mounts: readonly MountEntry[], dir: string, inside: boolean): boolean => {
    // The deepest mount that holds the directory; of two at one point, the later one covers the other.
    const own = mounts.filter((mount) => under(dir, mount.mountPoint)).toSorted((a, b) => a.mountPoint.length - b.mountPoint.length).at(-1);
    return (
        own !== undefined &&
        LOCAL_FILESYSTEMS.has(own.fsType) &&
        (!inside || mounts.every((mount) => !under(mount.mountPoint, dir) || LOCAL_FILESYSTEMS.has(mount.fsType)))
    );
};

// An index entry's mode for a commit recorded in place of a file (160000), as the four bytes every index version writes. A
// match may be other bytes that happen to read so, which only costs the longer age. A split index keeps entries elsewhere.
const GITLINK_MODE = Buffer.from([0x00, 0x00, 0xe0, 0x00]);
const SPLIT_INDEX = Buffer.from("link\0", "latin1");
const mayHoldGitlinks = (index: Buffer): boolean => index.includes(GITLINK_MODE) || index.includes(SPLIT_INDEX);

// One look at the mounts for the checkouts asked about together, a dozen in a scan: a sandbox's table runs to hundreds of
// lines, its Docker's layers among them, and the kernel writes it out anew for each read.
const MOUNTS_MAX_MS = 1_000;
let mountsRead: { readonly at: number; readonly entries: Promise<readonly MountEntry[]> } | undefined;
const mountsNow = (): Promise<readonly MountEntry[]> => {
    const now = performance.now();
    if (mountsRead === undefined || now - mountsRead.at >= MOUNTS_MAX_MS) {
        mountsRead = { at: now, entries: readMountinfo() };
    }
    return mountsRead.entries;
};

const look = async (checkout: string): Promise<boolean> => {
    const gitDir = await gitDirOf(checkout);
    if (gitDir === undefined) {
        return false;
    }
    const [dir, own, common, mounts, index] = await Promise.all([
        realpath(checkout),
        realpath(gitDir),
        commonDirOf(gitDir).then((path) => realpath(path)),
        mountsNow(),
        readFile(join(gitDir, "index")).catch(undefinedIfMissing),
    ]);
    return onLocalDisks(mounts, dir, true) && onLocalDisks(mounts, own, false) && onLocalDisks(mounts, common, false) && !(index !== undefined && mayHoldGitlinks(index));
};

export const seesEveryWrite = (checkout: string): Promise<boolean> =>
    // allow(silent-catch): a checkout that cannot be looked at is one nothing is claimed about, so its readings keep the usual age.
    look(checkout).catch(() => false);
