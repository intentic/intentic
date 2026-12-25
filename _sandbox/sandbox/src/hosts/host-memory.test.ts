import { hostRoomReader } from "./host-memory.js";
import { HOST_MEMORY_STALE_MS, hostAnswering, hostRoomFrom } from "./host-room.js";

const GIB = 1024 ** 3;
const NOW = 1_800_000_000_000;
const memory = { availableBytes: 1.1 * GIB, totalBytes: 32 * GIB };

// The hub's last heartbeat per door, as the test states it.
const beats =
    (table: Record<string, { readonly at: number; readonly answer: unknown }>) =>
    (door: string): { readonly at: number; readonly answer: unknown } | undefined =>
        table[door];

test("the door running the sandbox says what its machine has, with the reserve both sides keep", () => {
    expect(hostRoomFrom("rog", beats({ rog: { at: NOW - 30_000, answer: { ok: true, memory } } }), NOW)).toEqual({
        name: "rog",
        ...memory,
        // A tenth of 32 GiB is more than the 1.5 GiB floor.
        reserveBytes: 3.2 * GIB,
    });
});

// A distro's agent reads the VM, not Windows, so it never says; its PC's Windows side does.
test("a distro's door answers with its machine's Windows side", () => {
    const table = beats({ "rog::wsl:Ubuntu": { at: NOW, answer: { ok: true } }, rog: { at: NOW, answer: { ok: true, memory } } });
    expect(hostRoomFrom("rog::wsl:Ubuntu", table, NOW)).toMatchObject({ name: "rog", availableBytes: memory.availableBytes });
});

test("no machine, a stale answer, an older agent or an answer that does not parse is no host constraint", () => {
    expect(hostRoomFrom(undefined, beats({ rog: { at: NOW, answer: { ok: true, memory } } }), NOW)).toBeUndefined();
    expect(hostRoomFrom("rog", beats({ rog: { at: NOW - HOST_MEMORY_STALE_MS - 1, answer: { ok: true, memory } } }), NOW)).toBeUndefined();
    expect(hostRoomFrom("rog", beats({ rog: { at: NOW, answer: { ok: true } } }), NOW)).toBeUndefined();
    expect(hostRoomFrom("rog", beats({ rog: { at: NOW, answer: { ok: true, memory: { availableBytes: "lots" } } } }), NOW)).toBeUndefined();
    expect(hostRoomFrom("rog", beats({}), NOW)).toBeUndefined();
});

// Whether a runner's machine is awake, whatever its heartbeat said: what tells a runner down on an awake machine from one
// asleep with it (runners/held-turns/runner-relay.ts).
test("a machine whose agent answered lately is awake, on the runner's own door or its card's native one", () => {
    const ok = { ok: true };
    expect(hostAnswering("omen", beats({ omen: { at: NOW - 10_000, answer: ok } }), NOW)).toBe(true);
    expect(hostAnswering("omen::wsl:archlinux", beats({ omen: { at: NOW - 10_000, answer: ok } }), NOW)).toBe(true);
});

test("a heartbeat older than the stale line, none at all, or no machine named is not awake", () => {
    expect(hostAnswering("omen", beats({ omen: { at: NOW - HOST_MEMORY_STALE_MS - 1, answer: { ok: true } } }), NOW)).toBe(false);
    expect(hostAnswering("omen", beats({}), NOW)).toBe(false);
    expect(hostAnswering(undefined, beats({ omen: { at: NOW, answer: { ok: true } } }), NOW)).toBe(false);
});

// (2026-11-26) What the composer names as holding the memory: the WSL VM's footprint and its unused, stranded part, as
// the Windows side read them; and the part of its free memory already handed back, which the room gate charges. A VM that is not running reads 0, which says nothing about the one this sandbox is in.
test("the WSL VM's share and its unused part ride along where the agent read them", () => {
    const vm = { workingSetBytes: 16.6 * GIB, at: NOW - 60_000 };
    const guestFree = { reportableBytes: 0.4 * GIB, strandedBytes: 3.5 * GIB, reportingOrder: 5, at: NOW - 60_000 };
    expect(hostRoomFrom("rog", beats({ rog: { at: NOW, answer: { ok: true, memory: { ...memory, vm, guestFree } } } }), NOW)).toEqual({
        name: "rog",
        ...memory,
        reserveBytes: 3.2 * GIB,
        vmBytes: 16.6 * GIB,
        vmUnusedBytes: 3.5 * GIB,
        // All the room gate charges work inside the VM against Windows (@intentic/constants heavy/host-short.mjs).
        vmReportableBytes: 0.4 * GIB,
    });
    const stopped = hostRoomFrom("rog", beats({ rog: { at: NOW, answer: { ok: true, memory: { ...memory, vm: { workingSetBytes: 0, at: NOW } } } } }), NOW);
    expect(stopped).toEqual({ name: "rog", ...memory, reserveBytes: 3.2 * GIB });
});

// (2026-12-25) A tenth of rog's 63.4 GiB held heavy work 99 hours in four days, with a median 6.8 GiB available.
test("heavy work keeps a tenth of the host's memory free, and never more than 4 GiB", () => {
    const reserveOf = (totalGib: number) =>
        hostRoomFrom("rog", beats({ rog: { at: NOW, answer: { ok: true, memory: { ...memory, totalBytes: totalGib * GIB } } } }), NOW)?.reserveBytes;
    expect([8, 32, 63.4, 128].map(reserveOf)).toEqual([1.5 * GIB, 3.2 * GIB, 4 * GIB, 4 * GIB]);
});

// A hub holding one machine's last heartbeat, whose agent answers a ping with what Windows has at that moment.
const hubOf = (door: string, state: { beat: { at: number; answer: unknown } | undefined; availableGib: number; pings: number; answers: boolean }) => ({
    state: (id: string) => (id === door && state.beat !== undefined ? { online: true, pinged: state.beat } : { online: id === door }),
    client: (id: string) =>
        id === door
            ? {
                  ping: async () => {
                      state.pings += 1;
                      if (!state.answers) {
                          throw new Error("no answer");
                      }
                      return { ok: true as const, memory: { availableBytes: state.availableGib * GIB, totalBytes: 64 * GIB } };
                  },
              }
            : undefined,
});
const available = (room: { readonly availableBytes: number } | undefined): number | undefined => (room === undefined ? undefined : room.availableBytes / GIB);

// (2026-12-21) rog: heavy commands held on the last heartbeat's figure were let go on the next one, up to 30 s later.
test("a reader that says how old an answer it takes has the machine asked past that, and the answer stands until a heartbeat is newer", async () => {
    let at = NOW;
    const state = { beat: { at: NOW - 20_000, answer: { ok: true, memory: { availableBytes: 5 * GIB, totalBytes: 64 * GIB } } }, availableGib: 18, pings: 0, answers: true };
    const read = hostRoomReader(hubOf("rog", state) as unknown as Parameters<typeof hostRoomReader>[0], () => at);
    // Whatever its age, the last heartbeat is what a plain read answers, and one young enough is not asked again.
    expect(available(await read("rog"))).toBe(5);
    expect(available(await read("rog", { maxAgeMs: 25_000 }))).toBe(5);
    expect(state.pings).toBe(0);
    // Too old for this reader: the machine is asked now, and readers asking together share the one ask.
    const together = await Promise.all([read("rog", { maxAgeMs: 5_000 }), read("rog", { maxAgeMs: 5_000 })]);
    expect(together.map(available)).toEqual([18, 18]);
    expect(state.pings).toBe(1);
    // Its answer is the newest the machine said, for a plain read too, and is young enough for the next five seconds.
    at += 4_000;
    state.availableGib = 3;
    expect(available(await read("rog"))).toBe(18);
    expect(available(await read("rog", { maxAgeMs: 5_000 }))).toBe(18);
    expect(state.pings).toBe(1);
    at += 2_000;
    expect(available(await read("rog", { maxAgeMs: 5_000 }))).toBe(3);
    expect(state.pings).toBe(2);
    // A heartbeat that came since is newer than what was asked for.
    at += 1_000;
    state.beat = { at, answer: { ok: true, memory: { availableBytes: 9 * GIB, totalBytes: 64 * GIB } } };
    expect(available(await read("rog"))).toBe(9);
});

test("a machine that does not answer the ask is read off its last heartbeat, and one that never said its memory is not asked", async () => {
    const state = { beat: { at: NOW - 20_000, answer: { ok: true, memory: { availableBytes: 5 * GIB, totalBytes: 64 * GIB } } }, availableGib: 18, pings: 0, answers: false };
    const read = hostRoomReader(hubOf("rog", state) as unknown as Parameters<typeof hostRoomReader>[0], () => NOW);
    expect(available(await read("rog", { maxAgeMs: 5_000 }))).toBe(5);
    expect(state.pings).toBe(1);
    // A Linux machine's heartbeat carries no memory: there is no host part, at any age, and nothing to ask for.
    const linux = { beat: { at: NOW - 20_000, answer: { ok: true } }, availableGib: 18, pings: 0, answers: true };
    const plain = hostRoomReader(hubOf("z440", linux) as unknown as Parameters<typeof hostRoomReader>[0], () => NOW);
    expect(await plain("z440", { maxAgeMs: 5_000 })).toBeUndefined();
    expect(linux.pings).toBe(0);
    expect(await plain(undefined, { fresh: true })).toBeUndefined();
});
