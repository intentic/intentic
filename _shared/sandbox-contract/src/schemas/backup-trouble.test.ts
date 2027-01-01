import { backupTroubleIn, backupTroubleOwed, OUTSIDE_COPY_STALE_MS } from "./backup-trouble.js";
import type { DeviceBackups } from "./device-backups.js";

/* What is said to be wrong with a sandbox's backups, by what its computer says of them. */

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-31T12:00:00Z");
const good = { id: "aaaa1111", at: NOW - DAY / 2, bytes: 5, files: 3 };
const outside = { place: "/mnt/nas", at: NOW - DAY, repo: "/mnt/nas/intentic-backups/a/repo" };
const kept = (over: Partial<DeviceBackups> = {}): DeviceBackups => ({ generations: [good], outside, ...over });
const kindOf = (backups: DeviceBackups | undefined, seen?: number) => backupTroubleIn({ backups }, NOW, seen)?.kind;

test("a fresh copy outside, a good check and a good test are nothing to say", () => {
    const check = { at: NOW - DAY, result: "ok", part: 2, parts: 8 };
    expect(kindOf(kept({ check, test: { at: NOW - DAY, result: "ok", files: 50 } }))).toBeUndefined();
    // An older ic says nothing of them, which is no trouble of its own.
    expect(kindOf(undefined)).toBeUndefined();
});

test("the copy outside the computer is too old on its seventh day, with why the last one did not go", () => {
    expect(kindOf(kept({ outside: { ...outside, at: NOW - OUTSIDE_COPY_STALE_MS + 1 } }))).toBeUndefined();
    const at = NOW - OUTSIDE_COPY_STALE_MS;
    const trouble = backupTroubleIn({ backups: kept({ outside: { ...outside, at, said: "/mnt/nas is not there" } }) }, NOW);
    expect(trouble).toEqual({ kind: "outsideOld", since: at, said: "/mnt/nas is not there" });
    // Taken by hand onto a drive once, with no place set: it goes stale all the same.
    expect(kindOf(kept({ outside: { at, repo: "/media/usb/repo" } }))).toBe("outsideOld");
});

test("a place nothing arrived in counts from when it was first seen", () => {
    const empty = kept({ outside: { place: "/mnt/nas" } });
    expect(kindOf(empty)).toBeUndefined();
    expect(kindOf(empty, NOW - OUTSIDE_COPY_STALE_MS)).toBe("outsideOld");
});

test("no place outside is an offer, not a debt", () => {
    const trouble = backupTroubleIn({ backups: kept({ outside: undefined }) }, NOW);
    expect(trouble).toEqual({ kind: "outsideNone", since: NOW });
    expect(trouble && backupTroubleOwed(trouble)).toBe(false);
    // Asked at setup too, before the first backup, and not again of somebody who wants none.
    expect(kindOf({})).toBe("outsideNone");
    expect(kindOf(kept({ outside: { place: null } }))).toBeUndefined();
    expect(kindOf(kept({ outside: { place: null, at: 1, repo: "/media/usb/repo" } }))).toBeUndefined();
});

test("git that has the whole sandbox is the copy outside, and a place its owner set is still told of", () => {
    const onGit = (over: Partial<DeviceBackups>, notOnGit: string[] = []) => backupTroubleIn({ backups: kept(over), notOnGit }, NOW)?.kind;
    const old = NOW - OUTSIDE_COPY_STALE_MS;
    expect(onGit({ outside: undefined })).toBeUndefined();
    expect(onGit({ outside: { at: old, repo: "/media/usb/repo" } })).toBeUndefined();
    expect(onGit({ outside: { ...outside, at: old } })).toBe("outsideOld");
    // One repository short of it, and it is not.
    expect(onGit({ outside: undefined }, ["my-app"])).toBe("outsideNone");
    // What is wrong with the backups themselves is said whatever git has.
    expect(onGit({ check: { at: 5, result: "damaged" } })).toBe("damaged");
});

test("daily backups that stopped coming are said while the computer is asked for them", () => {
    const old = kept({ generations: [{ ...good, at: NOW - 8 * DAY }] });
    expect(backupTroubleIn({ backups: old, daily: true }, NOW)).toEqual({ kind: "old", since: NOW - 8 * DAY });
    expect(backupTroubleIn({ backups: old, daily: false }, NOW)).toBeUndefined();
    // One the listing knows of and the generations do not yet is a backup too.
    expect(backupTroubleIn({ backups: old, daily: true, lastBackup: { at: NOW - DAY, repo: "/r" } }, NOW)).toBeUndefined();
});

test("the worst is said alone: damaged, then a failed restore, then a doubted backup", () => {
    const check = { at: 5, result: "damaged", said: "pack aa contains 2 errors" };
    const failed = { at: 6, result: "failed", said: "its conversation database does not open" };
    const generations = [{ ...good, doubt: "smaller" }];
    const all = kept({ generations, check, test: failed, outside: undefined });
    expect(backupTroubleIn({ backups: all }, NOW)).toEqual({ kind: "damaged", since: 5, said: "pack aa contains 2 errors" });
    expect(backupTroubleIn({ backups: { ...all, check: undefined, outsideCheck: check } }, NOW)).toMatchObject({ kind: "damaged", outside: true });
    expect(backupTroubleIn({ backups: { ...all, check: undefined } }, NOW)).toEqual({ kind: "restoreFailed", since: 6, said: failed.said });
    const doubted = backupTroubleIn({ backups: { ...all, check: undefined, test: undefined } }, NOW);
    expect(doubted).toEqual({ kind: "doubted", since: good.at, doubt: "smaller" });
    // Less in it may be what its owner meant; a backup without the workspace never is.
    expect(doubted && backupTroubleOwed(doubted)).toBe(false);
    expect(backupTroubleOwed({ kind: "doubted", since: 1, doubt: "no-workspace" })).toBe(true);
    expect(backupTroubleOwed({ kind: "damaged", since: 1 })).toBe(true);
});
