import { WORKSPACE_ROOT } from "@intentic/constants";
import type { DevicePairing } from "@intentic/sandbox-contract/schemas/devices";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { pino } from "pino";
import { RETRY_EVERY_MS, waitingLands, type WaitingLandsDeps } from "../delivery-arrivals.js";
import { ownNames, pairingIsOurs, writablePath } from "./project-delivery.js";

// Which of a machine's pairings are this sandbox's, and which paths a machine's merge may write into the sandbox's copy.
// A machine reports every sandbox it pairs, so delivery reads the right folder only when these hold; the integration
// suite (tests/project-delivery.integration.test.ts) drives the whole delivery over a real repository.

const URL = "https://sandbox-abc123def456.intentic.dev";
const OURS = "sandbox-abc123def456-intentic-dev";

const pairing = (overrides: Pick<DevicePairing, "sandboxId">): DevicePairing => ({
    mode: "sync",
    localDir: "/home/ada/my-app",
    remoteDir: `${WORKSPACE_ROOT}/my-app`,
    deliver: "auto",
    ...overrides,
});

test("a machine's pairings are this sandbox's by its sanitized host, its short ids and the names its reports carry, never by prefix", () => {
    const names = ownNames(URL, "f00dfeed0001", ["laptop-box"]);
    expect([OURS, "abc123def456", "f00dfeed0001", "laptop-box", `${OURS}-2`, "sandbox-999999999999-intentic-dev"].map((sandboxId) => pairingIsOurs(pairing({ sandboxId }), names))).toEqual(
        [true, true, true, true, false, false],
    );
    // Knowing no name of its own, it takes the machine's word.
    expect(pairingIsOurs(pairing({ sandboxId: "whatever" }), ownNames("", undefined, []))).toBe(true);
});

test("a machine's merge writes plain relative paths inside the folder, and nothing else", () => {
    const refused = ["", "/etc/passwd", "../outside", "src/../../outside", "a//b", "./a", "C:/x", "a\\b", ".git/config", "lib/.git/HEAD", "a\0b"];
    expect(["src/app.ts", "README.md", ...refused].filter(writablePath)).toEqual(["src/app.ts", "README.md"]);
});

// When the lands waiting for a machine are tried again (delivery-arrivals.ts): on an arrival, on a backoff while any
// wait, and never on a beat over an empty queue.

// A watch over a queue the test sets, a host list it sets, and a hub announcement it fires by hand.
const watchOver = (initial: { waiting: number; ready?: string[] }) => {
    const state = { waiting: initial.waiting, ready: initial.ready ?? [], retries: 0, during: () => {} };
    let announce: (() => void) | undefined;
    const deps: WaitingLandsDeps = {
        logger: pino({ level: "silent" }),
        hostsChanged: (listener) => {
            announce = listener;
            return () => {
                announce = undefined;
            };
        },
        ready: () => state.ready,
        waiting: () => state.waiting,
        retry: async () => {
            state.retries += 1;
            state.during();
        },
        now: Date.now,
    };
    return { state, lands: waitingLands(deps), announce: () => announce?.() };
};

afterEach(() => {
    jest.useRealTimers();
});

test("nothing waiting arms no timer, however long the sandbox idles", async () => {
    jest.useFakeTimers();
    const { state, lands } = watchOver({ waiting: 0 });
    const stop = lands.start();
    lands.waitingAgain();
    expect(jest.getTimerCount()).toBe(0);
    await advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(state.retries).toBe(0);
    stop();
});

test("a waiting land is tried at once, then on the backoff while it still waits, and never once it has gone", async () => {
    jest.useFakeTimers();
    const { state, lands } = watchOver({ waiting: 1 });
    const stop = lands.start();
    lands.waitingAgain();
    await advanceTimersByTimeAsync(0);
    expect(state.retries).toBe(1);
    await advanceTimersByTimeAsync(RETRY_EVERY_MS - 1);
    expect(state.retries).toBe(1);
    await advanceTimersByTimeAsync(1);
    expect(state.retries).toBe(2);
    state.waiting = 0;
    await advanceTimersByTimeAsync(RETRY_EVERY_MS);
    expect(state.retries).toBe(2);
    expect(jest.getTimerCount()).toBe(0);
    stop();
});

test("a machine that can take the land arriving tries it at once, without waiting out the backoff", async () => {
    jest.useFakeTimers();
    const { state, lands, announce } = watchOver({ waiting: 1 });
    const stop = lands.start();
    lands.waitingAgain();
    await advanceTimersByTimeAsync(1);
    expect(state.retries).toBe(1);
    state.ready = ["laptop"];
    announce();
    await advanceTimersByTimeAsync(1);
    expect(state.retries).toBe(2);
    // The same machine announced again is no arrival.
    announce();
    await advanceTimersByTimeAsync(1);
    expect(state.retries).toBe(2);
    stop();
    expect(jest.getTimerCount()).toBe(0);
});

test("a machine that arrives while a retry is under way, which already found it away, is tried as that retry ends", async () => {
    jest.useFakeTimers();
    const { state, lands, announce } = watchOver({ waiting: 1 });
    const stop = lands.start();
    state.during = () => {
        state.ready = ["laptop"];
        announce();
    };
    lands.waitingAgain();
    await advanceTimersByTimeAsync(1);
    expect(state.retries).toBe(2);
    stop();
});
