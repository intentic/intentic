import type { CommandSpan } from "../command-classes.js";
import { DYNAMIC, globally, segmentEnd, spansOf } from "./spans.js";

// Which commands wipe a disk: a broad reading for the judge and for a device, a strict one for the sandbox's hard rule.

// Membership: does anything here bring the state back? A worktree, checkpoint or image restore doesn't count. A block
// device wiped or overwritten, independent of locus: dd writing one, not reading it; never /dev/shm/…, /dev/null & co.
const NOT_A_DISK = String.raw`(?:shm|fd|pts|null|zero|full|random|urandom|stdin|stdout|stderr|tty)(?![\w.-])`;
const BLOCK_DEVICE = globally([
    /\bmkfs(?:\.\w+)?\b/,
    /\bwipefs\b/,
    /\bblkdiscard\b/,
    /\bsgdisk\b[^|;&]*\s(?:--zap-all|-Z)\b/,
    new RegExp(String.raw`\b(?:dd\b[^|;&]*\bof=|shred\b[^|;&]*\s)['"\x60]?\/dev\/(?!${NOT_A_DISK})`),
    // A redirect straight onto a disk device: the same wipe without the ceremony.
    />\s*\/dev\/(?:[shv]d[a-z]|nvme\d|disk\d|mmcblk\d)/,
]);

// A disk wiped by Windows' own tools: a volume formatted, a disk cleared, from PowerShell or cmd.
const WINDOWS_DISK_WIPES = globally([/(?<![\w-])(?:Format-Volume|Clear-Disk)\b/i, /(?<![\w-])format(?:\.com)?\s+[A-Za-z]:/i]);

/** Everything that looks like a disk being wiped, a formatter merely named included. */
export const diskWipes = (command: string): CommandSpan[] => [...spansOf(BLOCK_DEVICE, command), ...spansOf(WINDOWS_DISK_WIPES, command)];

// The wipes above that reach a disk this sandbox does not own, which is all its hard rule asks about. (2026-12-22) The
// broad table held `which mkfs.xfs` and `mkfs.ext4 disk.img` for a person under Comfort, at any hour. An image file, a
// loop device and a RAM disk are the agent's own scratch, so a formatter counts only when its own arguments name a disk,
// or hold a variable the command sets to one.
const REAL_DISK = String.raw`\/dev\/(?!${NOT_A_DISK}|loop|z?ram\d|nbd\d)`;
const FORMATTERS = /\b(?:mkfs(?:\.\w+)?|wipefs|blkdiscard|sgdisk\b[^|;&]*\s(?:--zap-all|-Z))\b/g;
const NAMES_REAL_DISK = new RegExp(REAL_DISK);
const SETS_REAL_DISK = new RegExp(String.raw`(?:=|\bin\s)\s*['"]?${REAL_DISK}`);
const REAL_DISK_WRITES = globally([
    new RegExp(String.raw`\b(?:dd\b[^|;&]*\bof=|shred\b[^|;&]*\s)['"\x60]?${REAL_DISK}`),
    />\s*\/dev\/(?:[shv]d[a-z]|nvme\d|disk\d|mmcblk\d)/,
]);

export const realDiskWipes = (command: string): CommandSpan[] => [
    ...[...command.matchAll(FORMATTERS)].flatMap((match) => {
        const end = segmentEnd(command, match.index);
        const args = command.slice(match.index, end);
        const reaches = NAMES_REAL_DISK.test(args) || (DYNAMIC.test(args) && SETS_REAL_DISK.test(command));
        return reaches ? [{ start: match.index, end }] : [];
    }),
    ...spansOf(REAL_DISK_WRITES, command),
];
