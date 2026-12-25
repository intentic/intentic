import { readFile, realpath, stat } from "node:fs/promises";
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

// Parses a Git v2/v3 index header, every entry's exact mode field (160000 = gitlink), and every trailing extension's
// 4-byte signature (`link` = split index). Substring scans (`index.includes("link\0")` / raw mode bytes) false-positived
// on ordinary directory names like `link/` and `uplink/` inside the cache-tree (`TREE`) extension of `intentic`'s own
// index, disabling STATUS_AGE_MS caching for every worktree of that repository. Unknown versions (v4 prefix-compressed
// entries) or truncated buffers answer conservative `true` so nothing is ever missed.
const DIRC_MAGIC = 0x44495243; // "DIRC"
const GITLINK_MODE = 0o160000;
const SPLIT_INDEX_SIG = 0x6c696e6b; // "link"
const ENTRY_FIXED_BYTES = 62;
const EXTENDED_FLAG = 0x4000;
const NAME_LEN_MASK = 0x0fff;
const CHECKSUM_MIN_BYTES = 20;

export const mayHoldGitlinks = (index: Buffer): boolean => {
    if (index.length < 12 + CHECKSUM_MIN_BYTES || index.readUInt32BE(0) !== DIRC_MAGIC) {
        return true;
    }
    const version = index.readUInt32BE(4);
    if (version !== 2 && version !== 3) {
        return true;
    }
    const entries = index.readUInt32BE(8);
    let offset = 12;
    const limit = index.length - CHECKSUM_MIN_BYTES;
    for (let i = 0; i < entries; i++) {
        if (offset + ENTRY_FIXED_BYTES > limit) {
            return true;
        }
        if (index.readUInt32BE(offset + 24) === GITLINK_MODE) {
            return true;
        }
        const flags = index.readUInt16BE(offset + 60);
        const headerBytes = version === 3 && (flags & EXTENDED_FLAG) !== 0 ? ENTRY_FIXED_BYTES + 2 : ENTRY_FIXED_BYTES;
        if (offset + headerBytes >= limit) {
            return true;
        }
        const nameLen = flags & NAME_LEN_MASK;
        let nameEnd: number;
        if (nameLen < NAME_LEN_MASK) {
            nameEnd = offset + headerBytes + nameLen;
            if (nameEnd >= limit || index[nameEnd] !== 0) {
                return true;
            }
        } else {
            nameEnd = index.indexOf(0, offset + headerBytes);
            if (nameEnd === -1 || nameEnd >= limit) {
                return true;
            }
        }
        // Git pads each v2/v3 entry with 1–8 NUL bytes to an 8-byte boundary from entry start.
        const entryLen = nameEnd - offset + 1;
        offset += (entryLen + 7) & ~7;
    }
    // Extensions follow the entries until the trailing hash checksum (20B SHA-1 or 32B SHA-256).
    while (offset + 8 <= limit) {
        const sig = index.readUInt32BE(offset);
        const size = index.readUInt32BE(offset + 4);
        const next = offset + 8 + size;
        if (next > index.length - CHECKSUM_MIN_BYTES) {
            break;
        }
        if (sig === SPLIT_INDEX_SIG) {
            return true;
        }
        offset = next;
    }
    return false;
};

// Memoizes the parsed index verdict by file stat stamp (ino:size:mtimeNs) so unchanged multi-megabyte indexes are not
// re-read and re-parsed once a minute per checkout. Bounded to prevent unbounded growth across retired worktrees.
const INDEX_CACHE_MAX = 512;
const indexGitlinks = new Map<string, { readonly stamp: string; readonly holds: boolean }>();

const indexHoldsGitlinks = async (indexPath: string): Promise<boolean> => {
    const info = await stat(indexPath, { bigint: true }).catch(undefinedIfMissing);
    if (info === undefined) {
        indexGitlinks.delete(indexPath);
        return false;
    }
    const stamp = `${String(info.ino)}:${String(info.size)}:${String(info.mtimeNs)}`;
    const cached = indexGitlinks.get(indexPath);
    if (cached?.stamp === stamp) {
        return cached.holds;
    }
    const content = await readFile(indexPath).catch(undefinedIfMissing);
    if (content === undefined) {
        indexGitlinks.delete(indexPath);
        return false;
    }
    const holds = mayHoldGitlinks(content);
    if (indexGitlinks.size >= INDEX_CACHE_MAX) {
        const oldest = indexGitlinks.keys().next().value;
        if (oldest !== undefined) {
            indexGitlinks.delete(oldest);
        }
    }
    indexGitlinks.set(indexPath, { stamp, holds });
    return holds;
};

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
    const [dir, own, common, mounts, holdsGitlinks] = await Promise.all([
        realpath(checkout),
        realpath(gitDir),
        commonDirOf(gitDir).then((path) => realpath(path)),
        mountsNow(),
        indexHoldsGitlinks(join(gitDir, "index")),
    ]);
    return onLocalDisks(mounts, dir, true) && onLocalDisks(mounts, own, false) && onLocalDisks(mounts, common, false) && !holdsGitlinks;
};

export const seesEveryWrite = (checkout: string): Promise<boolean> =>
    // allow(silent-catch): a checkout that cannot be looked at is one nothing is claimed about, so its readings keep the usual age.
    look(checkout).catch(() => false);
