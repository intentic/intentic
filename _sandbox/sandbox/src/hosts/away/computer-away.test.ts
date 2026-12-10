import type { PeerPresence } from "../../peers/peer-hub.js";
import { type AwayNotice, type AwayRecord, createComputerAway, type ComputerAwayDeps } from "./computer-away.js";

/* The away watch's rules: a computer that leaves on purpose is told at once, one that drops and stays away past the
   grace is told once, either clears on return, and a restart neither forgets nor repeats what was told. */

const HOUR = 3_600_000;
const GRACE = 18 * HOUR;
const SETTLE = 10 * 60_000;

// A clock the suite turns by hand: timers fire as `advance` passes them, in order.
const manualClock = () => {
    let now = 1_000_000;
    const timers: { at: number; run: () => void; live: boolean }[] = [];
    return {
        now: () => now,
        clock: (run: () => void, ms: number) => {
            const timer = { at: now + ms, run, live: true };
            timers.push(timer);
            return { cancel: () => void (timer.live = false) };
        },
        advance: async (ms: number) => {
            const until = now + ms;
            for (;;) {
                const next = timers.filter((timer) => timer.live && timer.at <= until).toSorted((a, b) => a.at - b.at)[0];
                if (next === undefined) {
                    break;
                }
                now = next.at;
                next.live = false;
                next.run();
                await new Promise((resolve) => setImmediate(resolve));
            }
            now = until;
            await new Promise((resolve) => setImmediate(resolve));
        },
    };
};

const setup = (overrides: Partial<ComputerAwayDeps> = {}, kept: Record<string, AwayRecord> = {}) => {
    const time = manualClock();
    const told: AwayNotice[] = [];
    const online = new Set<string>();
    const enrolled = new Set(["jurek", "omen"]);
    const written: Record<string, AwayRecord>[] = [];
    const watch = createComputerAway({
        store: { read: async () => kept, write: async (records) => void written.push({ ...records }) },
        tell: async (notice) => void told.push(notice),
        tracks: (id) => !id.includes("::"),
        online: (id) => online.has(id),
        enrolled: async (id) => enrolled.has(id),
        changed: () => undefined,
        logger: { info: () => undefined, warn: () => undefined },
        now: time.now,
        graceMs: GRACE,
        settleMs: SETTLE,
        clock: time.clock,
        ...overrides,
    });
    let listener: ((event: PeerPresence) => void) | undefined;
    const follow = (heard: (event: PeerPresence) => void) => {
        listener = heard;
        return () => (listener = undefined);
    };
    const hub = {
        connect: (id: string) => {
            online.add(id);
            listener?.({ kind: "connected", id, replaced: false });
        },
        drop: (id: string) => {
            online.delete(id);
            listener?.({ kind: "disconnected", id, reason: "connection closed" });
        },
        cut: (id: string) => {
            online.delete(id);
            enrolled.delete(id);
            listener?.({ kind: "cut", id });
        },
    };
    return { watch, time, told, online, enrolled, written, follow, hub };
};

test("a computer away less than the grace period is never told: a night's sleep, a reboot, a blip", async () => {
    const { watch, time, told, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    hub.drop("jurek");
    await time.advance(GRACE - HOUR);
    hub.connect("jurek");
    await time.advance(2 * GRACE);
    expect(told).toEqual([]);
    expect(watch.away("jurek")).toBeUndefined();
});

test("a computer that stays away past the grace period is told once, and the roster says since when", async () => {
    const { watch, time, told, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    const droppedAt = time.now();
    hub.drop("jurek");
    await time.advance(GRACE - 1);
    expect(told).toEqual([]);
    await time.advance(1);
    expect(told).toEqual([{ kind: "away", id: "jurek", since: droppedAt }]);
    expect(watch.away("jurek")).toEqual({ since: droppedAt });
    await time.advance(3 * GRACE);
    expect(told).toHaveLength(1);
});

test("the notice clears when the computer connects again, and the owner hears it is back", async () => {
    const { watch, time, told, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    const droppedAt = time.now();
    hub.drop("jurek");
    await time.advance(GRACE + HOUR);
    hub.connect("jurek");
    expect(watch.away("jurek")).toBeUndefined();
    expect(told.at(-1)).toEqual({ kind: "back", id: "jurek", since: droppedAt });
    // A later absence is a new one, told once again.
    hub.drop("jurek");
    await time.advance(GRACE);
    expect(told.filter((notice) => notice.kind === "away")).toHaveLength(2);
});

test("a computer that says it is leaving is told at once with its reason, and its socket closing after asks nothing more", async () => {
    const { watch, time, told, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    const left = { removing: "agent", reason: "ic uninstall, Remove everything, run by the desktop app's Uninstall" } as const;
    watch.leaving("jurek", left);
    expect(told).toEqual([{ kind: "left", id: "jurek", left }]);
    const saidAt = time.now();
    await time.advance(5_000);
    hub.drop("jurek");
    expect(watch.away("jurek")).toEqual({ since: saidAt, left });
    await time.advance(2 * GRACE);
    expect(told).toHaveLength(1);
    hub.connect("jurek");
    expect(watch.away("jurek")).toBeUndefined();
    expect(told.at(-1)).toEqual({ kind: "back", id: "jurek", since: saidAt });
});

test("a WSL distro's comings and goings and its leaving are not a computer's", async () => {
    const { watch, time, told, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek::wsl:Ubuntu");
    hub.drop("jurek::wsl:Ubuntu");
    watch.leaving("jurek::wsl:Ubuntu", { removing: "agent", reason: "intentic-machine uninstall was run on this computer" });
    await time.advance(2 * GRACE);
    expect(told).toEqual([]);
});

test("a computer revoked while away, or no longer enrolled when its grace ends, is forgotten without a word", async () => {
    const { watch, time, told, enrolled, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    hub.drop("jurek");
    hub.cut("jurek");
    hub.connect("omen");
    hub.drop("omen");
    enrolled.delete("omen");
    await time.advance(2 * GRACE);
    expect(told).toEqual([]);
    expect(watch.away("jurek")).toBeUndefined();
    expect(watch.away("omen")).toBeUndefined();
});

test("what was told survives a restart: shown, never told again, and cleared when the computer is back", async () => {
    const kept = { jurek: { since: 5, left: { removing: "agent", reason: "uninstalled" }, told: 6 } } satisfies Record<string, AwayRecord>;
    const { watch, time, told, follow, hub } = setup({}, kept);
    await watch.start(follow, []);
    expect(watch.away("jurek")).toEqual({ since: 5, left: { removing: "agent", reason: "uninstalled" } });
    await time.advance(2 * GRACE);
    expect(told).toEqual([]);
    hub.connect("jurek");
    expect(told).toEqual([{ kind: "back", id: "jurek", since: 5 }]);
});

test("a computer connected when the sandbox stopped that never comes back is away from the restart", async () => {
    const { watch, time, told, follow } = setup({}, { jurek: { since: 5, connected: true } });
    const startedAt = time.now();
    await watch.start(follow, []);
    await time.advance(GRACE - 1);
    expect(told).toEqual([]);
    await time.advance(1);
    expect(told).toEqual([{ kind: "away", id: "jurek", since: startedAt }]);
});

test("after a restart nothing kept is told before the settle, so a computer redialling a sandbox that was down is not", async () => {
    const droppedLongAgo = 1_000_000 - 3 * GRACE;
    const { watch, time, told, follow, hub } = setup({}, { jurek: { since: droppedLongAgo }, omen: { since: droppedLongAgo } });
    await watch.start(follow, []);
    hub.connect("omen");
    await time.advance(SETTLE - 1);
    expect(told).toEqual([]);
    await time.advance(1);
    expect(told).toEqual([{ kind: "away", id: "jurek", since: droppedLongAgo }]);
});

test("a computer already connected when the watch starts counts as here, whatever was kept", async () => {
    const { watch, time, told, online, follow } = setup({}, { jurek: { since: 5, connected: true } });
    online.add("jurek");
    await watch.start(follow, ["jurek"]);
    await time.advance(2 * GRACE);
    expect(told).toEqual([]);
    expect(watch.away("jurek")).toBeUndefined();
});

test("what it knows is written for the next run", async () => {
    const { watch, time, written, follow, hub } = setup();
    await watch.start(follow, []);
    hub.connect("jurek");
    const droppedAt = time.now();
    hub.drop("jurek");
    await time.advance(GRACE);
    expect(written.at(-1)).toEqual({ jurek: { since: droppedAt, told: droppedAt + GRACE } });
});
