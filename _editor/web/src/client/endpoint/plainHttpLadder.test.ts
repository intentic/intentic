import { localDaemonUrlInsecure } from "@intentic/sandbox-run";
import { advanceTimersByTimeAsync, realYield, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { ref } from "vue";

// Plain HTTP on loopback is where a window lands only when the tunnel failed its probe; it is asked about again on a
// ladder that starts at 5 s, and at once when a stream starves on its pool, so the window leaves it as soon as the tunnel
// answers (2026-12-15: a window stuck on HTTP/1.1 after the tunnel flapped and the sandbox stalled).

const TOKEN = `connect-token`;
const TUNNEL = `https://s1.tunnel.test`;
const ID = `abcdef012345`;
const PLAIN = localDaemonUrlInsecure(ID);

// The loopback id without WebCrypto, so a probe runs on microtasks alone and finishes at the instant its timer fired.
jest.doMock("@intentic/sandbox-run/slug", () => ({ sandboxIdOfToken: async () => ID }));
// No certified loopback name, so the candidates are the tunnel, then plain HTTP.
const activeSandboxId = ref(`s1`);
// allow(editor-module-mock): useEndpoint reads the loopback permission at module load, as the page's one route; there is no seam to hand it short of reshaping that singleton, and this suite is about the plain-HTTP ladder, not the permission.
jest.doMock("./localShortcut", () => ({
    shortcutAnswer: async () => `allowed` as const,
    useLocalShortcut: () => ({ ask: () => undefined }),
}));
// allow(editor-module-mock): useEndpoint takes the active sandbox at module load, as above; each case moves to a sandbox of its own, since the route and its ladder are kept per sandbox.
jest.doMock("../sandbox/useSandbox", () => ({
    useSandbox: () => ({
        active: ref({ token: TOKEN, hosted: null, localHostname: null }),
        activeSandboxId,
        daemonUrl: ref(TUNNEL),
    }),
}));

const { useEndpoint } = await import("./useEndpoint");
const { acquireStreamSlot } = await import("../../lib/streamBudget");
const { daemonBase, resolve, transportStarved, demote, reset } = useEndpoint();

// The tunnel answers only while `tunnelUp`; plain HTTP always does. A held tunnel probe hangs until let go. Every probe
// asks the tunnel first, so the times it is asked are the times the route was probed.
let tunnelUp = false;
let holdTunnel: Promise<void> | undefined;
const probedAt: number[] = [];
const answer = { ok: true, json: async () => ({ sandboxId: ID }) };
const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(TUNNEL)) {
        probedAt.push(Date.now());
        await holdTunnel;
        if (!tunnelUp) {
            throw new TypeError(`Failed to fetch`);
        }
    } else if (!url.startsWith(PLAIN)) {
        throw new TypeError(`Failed to fetch`);
    }
    return answer;
});

// Moves the clock to `at` (ms since the case's first probe), every timer due on the way firing.
let start = 0;
const advanceTo = (at: number): Promise<void> => advanceTimersByTimeAsync(start + at - Date.now());
// Lets a probe already started run as far as it can on its own (it hangs only on a held tunnel).
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) {
        await realYield();
    }
};
// Each probe's time, as ms since the case's first one.
const probes = (): number[] => probedAt.map((at) => at - start);

// Each case on a sandbox of its own, since the route and its ladder are kept per sandbox for the page's life.
let sandboxes = 0;
beforeEach(async () => {
    jest.useFakeTimers();
    stubGlobal(`fetch`, fetchMock);
    tunnelUp = false;
    holdTunnel = undefined;
    probedAt.length = 0;
    sandboxes += 1;
    activeSandboxId.value = `s${sandboxes}`;
    start = Date.now();
    await resolve();
});
afterEach(() => {
    unstubAllGlobals();
    jest.useRealTimers();
});

it(`asks about plain HTTP again 5, 10, 20 and 40 s apart, then every minute, and leaves it once the tunnel answers`, async () => {
    expect(daemonBase.value).toBe(PLAIN);
    await advanceTo(5_000 + 10_000 + 20_000 + 40_000 + 60_000 + 60_000 + 1);
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000, 75_000, 135_000, 195_000]);
    expect(daemonBase.value).toBe(PLAIN);

    tunnelUp = true;
    await advanceTo(255_000 + 1);
    expect(probes().at(-1)).toBe(255_000);
    expect(daemonBase.value).toBe(TUNNEL);
    // On the tunnel nothing is asked again.
    await advanceTo(255_000 + 10 * 60_000);
    expect(probes()).toHaveLength(8);
});

it(`starts the ladder over when the route changes`, async () => {
    await advanceTo(35_000 + 1);
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000]);
    tunnelUp = true;
    await advanceTo(75_000 + 1);
    expect(daemonBase.value).toBe(TUNNEL);
    // The tunnel dies and something demotes it: the plain answer after that is a new route, asked about 5 s on, not 60.
    tunnelUp = false;
    demote(activeSandboxId.value);
    reset(activeSandboxId.value);
    await advanceTo(80_000);
    await resolve();
    expect(daemonBase.value).toBe(PLAIN);
    await advanceTo(85_000 + 1);
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000, 75_000, 80_000, 85_000]);
});

it(`asks at once when a stream starves on plain HTTP's pool, and leaves it if the tunnel answers`, async () => {
    // Up the ladder to a minute between asks: the next one would be at 135 s.
    await advanceTo(75_000 + 1);
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000, 75_000]);
    // Plain HTTP's two attach permits, both held by streams that say nothing of themselves (a terminal, a command).
    await advanceTo(90_000);
    const held = [await acquireStreamSlot(`attach`), await acquireStreamSlot(`attach`)];
    tunnelUp = true;
    let third: (() => void) | undefined;
    const waiting = acquireStreamSlot(`attach`).then((release) => (third = release));
    // A stream waits its round (5 s) on the full pool, then tells the route it starved: the route is asked then, not at
    // 135 s. (The starve used to delete the answer's timestamp, which left the route settled for the page's life.)
    await advanceTo(95_000 + 1);
    await settle();
    expect(probes().at(-1)).toBe(95_000);
    expect(daemonBase.value).toBe(TUNNEL);
    expect(transportStarved.value).toBe(false);
    // The tunnel multiplexes, so the stream that waited opens there at the end of its next round.
    await advanceTo(100_000 + 1);
    await waiting;
    expect(third).toEqual(expect.any(Function));
    for (const release of [...held, third]) {
        release?.();
    }
});

it(`still asks about the route on the next frame after a stream starved, however long after`, async () => {
    // The incident's shape: a starve deleted the answer's timestamp, which reads as "just now", so every frame's resolve
    // after it found plain HTTP settled and the window kept HTTP/1.1 until a reload.
    await advanceTo(10_000);
    const held = [await acquireStreamSlot(`attach`), await acquireStreamSlot(`attach`)];
    const stop = new AbortController();
    const waiting = acquireStreamSlot(`attach`, stop.signal);
    await advanceTo(15_000 + 1);
    stop.abort();
    expect(await waiting).toBeUndefined();
    for (const release of held) {
        release?.();
    }
    const asked = probes().length;
    tunnelUp = true;
    await advanceTo(10 * 60_000);
    // The /events stream's next frame.
    await resolve();
    expect(probes().length).toBeGreaterThan(asked);
    expect(daemonBase.value).toBe(TUNNEL);
});

it(`asks a starved route no sooner than 5 s after the last probe`, async () => {
    // The probe at 75 s put the next ask at 135 s; a stream that starts waiting at 72 s starves at 77 s, 2 s after it.
    await advanceTo(72_000);
    const held = [await acquireStreamSlot(`attach`), await acquireStreamSlot(`attach`)];
    const stop = new AbortController();
    const waiting = acquireStreamSlot(`attach`, stop.signal);
    await advanceTo(79_999);
    await settle();
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000, 75_000]);
    expect(transportStarved.value).toBe(true);
    await advanceTo(80_000 + 1);
    await settle();
    expect(probes()).toEqual([0, 5_000, 15_000, 35_000, 75_000, 80_000]);
    stop.abort();
    expect(await waiting).toBeUndefined();
    for (const release of held) {
        release?.();
    }
});

it(`never runs two probes at once, however many ask`, async () => {
    let letGo: () => void = () => undefined;
    holdTunnel = new Promise((resolved) => {
        letGo = resolved;
    });
    await advanceTo(5_000 + 1);
    expect(probes()).toEqual([0, 5_000]);
    // The frame beat and a starving stream (every five seconds) all ask while that probe hangs on the tunnel.
    void resolve();
    void resolve();
    const held = [await acquireStreamSlot(`attach`), await acquireStreamSlot(`attach`)];
    const stop = new AbortController();
    const waiting = acquireStreamSlot(`attach`, stop.signal);
    await advanceTo(40_000);
    await settle();
    expect(probes()).toEqual([0, 5_000]);
    expect(transportStarved.value).toBe(true);
    letGo();
    holdTunnel = undefined;
    await settle();
    expect(daemonBase.value).toBe(PLAIN);
    stop.abort();
    expect(await waiting).toBeUndefined();
    for (const release of held) {
        release?.();
    }
});
