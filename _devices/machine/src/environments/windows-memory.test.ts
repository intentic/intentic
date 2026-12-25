import { cacheDropDistro, decodeWslListing, DROP_COOLDOWN_MS, EARLY_DROP_COOLDOWN_MS, lowSpellSince, MAX_DROP_COOLDOWN_MS, nextDropCooldown, RECLAIM_GRACE_MS, runningDistrosFrom, shouldDropCache, WORTHWHILE_DROP_BYTES } from "./windows-memory.js";

const GIB = 1024 ** 3;
const NOW = 1_800_000_000_000;
const BACKED_OFF_MS = 40 * 60_000;

// The low line is 1.5 GiB or a tenth of the machine, whichever is more; under a fifth the cache goes back early, at a slower
// pace. A drop that gave little backs the wait off, and above the 1.5 GiB floor sandboxes reclaim from their own cgroups first.
it.each<[string, readonly [availableGib: number, totalGib: number], sinceDropMs: number, cooldownMs: number | undefined, lowForMs: number | undefined, drops: boolean]>([
    ["a small PC under 1.5 GiB", [1.4, 8], Infinity, undefined, undefined, true],
    ["a small PC over it", [1.6, 8], Infinity, undefined, undefined, false],
    ["a big PC under a tenth", [3, 32], Infinity, undefined, undefined, true],
    ["a big PC over a fifth", [6.5, 32], Infinity, undefined, undefined, false],
    ["low, inside the cooldown", [0.5, 16], DROP_COOLDOWN_MS - 1, undefined, undefined, false],
    ["low, the cooldown over", [0.5, 16], DROP_COOLDOWN_MS, undefined, undefined, true],
    ["tight, never dropped", [4.5, 31.4], Infinity, undefined, undefined, true],
    ["tight, inside the early cooldown", [4.5, 31.4], EARLY_DROP_COOLDOWN_MS - 1, undefined, undefined, false],
    ["tight, the early cooldown over", [4.5, 31.4], EARLY_DROP_COOLDOWN_MS, undefined, undefined, true],
    ["low, backed off", [2.5, 31.4], DROP_COOLDOWN_MS, BACKED_OFF_MS, undefined, false],
    ["low, the backed-off wait over", [2.5, 31.4], BACKED_OFF_MS, BACKED_OFF_MS, undefined, true],
    ["tight, backed off", [4.5, 31.4], EARLY_DROP_COOLDOWN_MS, BACKED_OFF_MS, undefined, false],
    // rog froze at 1.1 GB: there five minutes is the wait however little the last drop gave.
    ["under the floor, backed off", [1.4, 31.4], DROP_COOLDOWN_MS, MAX_DROP_COOLDOWN_MS, undefined, true],
    ["low, inside the sandboxes' grace", [2.5, 31.4], Infinity, DROP_COOLDOWN_MS, RECLAIM_GRACE_MS - 1, false],
    ["low, the grace over", [2.5, 31.4], Infinity, DROP_COOLDOWN_MS, RECLAIM_GRACE_MS, true],
    ["under the floor, inside the grace", [1, 31.4], Infinity, DROP_COOLDOWN_MS, 1_000, true],
])("%s", (_what, [available, total], sinceDropMs, cooldownMs, lowForMs, drops) => {
    const memory = { availableBytes: available * GIB, totalBytes: total * GIB };
    expect(shouldDropCache(memory, NOW - sinceDropMs, NOW, cooldownMs, lowForMs === undefined ? undefined : NOW - lowForMs)).toBe(drops);
});

// What wsl.exe prints depends on its build: UTF-16LE from an old one, UTF-8 where WSL_UTF8 is honoured.
test("the running list reads the same in UTF-16LE, with or without a BOM, and in UTF-8", () => {
    const listing = "Ubuntu-22.04\r\ndocker-desktop\r\n";
    const utf16 = Buffer.from(listing, "utf16le");
    expect(runningDistrosFrom(decodeWslListing(utf16))).toEqual(["Ubuntu-22.04", "docker-desktop"]);
    expect(runningDistrosFrom(decodeWslListing(Buffer.concat([Buffer.from([0xff, 0xfe]), utf16])))).toEqual(["Ubuntu-22.04", "docker-desktop"]);
    expect(runningDistrosFrom(decodeWslListing(Buffer.from(listing, "utf8")))).toEqual(["Ubuntu-22.04", "docker-desktop"]);
    expect(runningDistrosFrom(decodeWslListing(Buffer.from("There are no running distributions.\r\n", "utf16le")))).toEqual([]);
    // A UTF-16 listing mis-decoded upstream still has its NULs, which never belong to a name.
    expect(runningDistrosFrom(Buffer.from("Arch\n", "utf16le").toString("utf8"))).toEqual(["Arch"]);
});

test("the user's own distro is preferred, docker-desktop is the fallback, and nothing running means no drop", () => {
    expect(cacheDropDistro(["docker-desktop", "Ubuntu"])).toBe("Ubuntu");
    expect(cacheDropDistro(["docker-desktop"])).toBe("docker-desktop");
    // Intentic's own engine distro is an engine's too: the user's distro first, and it when it is the only one up.
    expect(cacheDropDistro(["intentic-engine", "archlinux"])).toBe("archlinux");
    expect(cacheDropDistro(["intentic-engine"])).toBe("intentic-engine");
    expect(cacheDropDistro(["docker-desktop-data"])).toBeUndefined();
    expect(cacheDropDistro([])).toBeUndefined();
});

// rog on 2026-11-24: 287 drops in 39 hours, five minutes apart, a median 0.2 GiB back each.
test("a drop that gave back little doubles the wait up to an hour, one that gave back half a gigabyte resets it", () => {
    expect(nextDropCooldown(DROP_COOLDOWN_MS, 0.2 * GIB)).toBe(10 * 60_000);
    expect(nextDropCooldown(40 * 60_000, 0.2 * GIB)).toBe(MAX_DROP_COOLDOWN_MS);
    expect(nextDropCooldown(MAX_DROP_COOLDOWN_MS, -0.3 * GIB)).toBe(MAX_DROP_COOLDOWN_MS);
    expect(nextDropCooldown(MAX_DROP_COOLDOWN_MS, WORTHWHILE_DROP_BYTES)).toBe(DROP_COOLDOWN_MS);
    // A failed drop, or one Windows could not be read after, leaves the wait as it was.
    expect(nextDropCooldown(20 * 60_000, undefined)).toBe(20 * 60_000);
});

test("a low spell begins the first time Windows is under its line, holds while it stays tight, and ends over a fifth", () => {
    const at = (availableGib: number) => ({ availableBytes: availableGib * GIB, totalBytes: 31.4 * GIB });
    // Over the low line (3.14 GiB here) but under a fifth: no spell starts, one already running holds.
    expect(lowSpellSince(at(5), undefined, 1_000)).toBeUndefined();
    expect(lowSpellSince(at(5), 500, 1_000)).toBe(500);
    // Under the line: a spell starts now, or keeps its start.
    expect(lowSpellSince(at(2), undefined, 1_000)).toBe(1_000);
    expect(lowSpellSince(at(2), 500, 1_000)).toBe(500);
    // Over a fifth of the machine: the spell is over.
    expect(lowSpellSince(at(7), 500, 1_000)).toBeUndefined();
});
