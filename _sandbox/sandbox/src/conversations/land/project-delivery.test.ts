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

const pairing = (overrides: Partial<DevicePairing> = {}): DevicePairing => ({
    sandboxId: OURS,
    mode: "sync",
    localDir: "/home/ada/my-app",
    remoteDir: `${WORKSPACE_ROOT}/my-app`,
    deliver: "auto",
    ...overrides,
});

describe("ownNames", () => {
    it("names this sandbox as a machine pairs it: its sanitized host, and its short ids", () => {
        expect(ownNames(URL, "f00dfeed0001", [])).toEqual(expect.arrayContaining([OURS, "abc123def456", "f00dfeed0001"]));
    });

    it("takes the ids a volunteered report already filed under this sandbox", () => {
        expect(ownNames("", undefined, ["laptop-box"])).toEqual(["laptop-box"]);
    });

    it("knows no name at all without an address, an id or a report", () => {
        expect(ownNames("", undefined, [])).toEqual([]);
    });
});

describe("pairingIsOurs", () => {
    const names = ownNames(URL, undefined, []);

    it("is ours by its sandbox id, which its folder's pairing reports", () => {
        expect(pairingIsOurs(pairing(), names)).toBe(true);
    });

    it("is another sandbox's when its id names that one, even for a folder of the same name", () => {
        const theirs = pairing({ sandboxId: "sandbox-999999999999-intentic-dev" });
        expect(pairingIsOurs(theirs, names)).toBe(false);
        // Nor does a name that merely begins with ours make it ours.
        const longer = pairing({ sandboxId: `${OURS}-2` });
        expect(pairingIsOurs(longer, names)).toBe(false);
    });

    it("is not ours by delivering by itself: a folder another sandbox's id names stays that sandbox's", () => {
        const elsewhere = pairing({ sandboxId: "my-app-folder", deliver: "auto" });
        expect(pairingIsOurs(elsewhere, names)).toBe(false);
    });

    it("takes the machine's word when this sandbox knows no name of its own", () => {
        const any = pairing({ sandboxId: "whatever" });
        expect(pairingIsOurs(any, ownNames("", undefined, []))).toBe(true);
    });
});

describe("writablePath", () => {
    it("writes a plain relative path inside the folder", () => {
        expect(writablePath("src/app.ts")).toBe(true);
        expect(writablePath("README.md")).toBe(true);
    });

    it.each(["", "/etc/passwd", "../outside", "src/../../outside", "a//b", "./a", "C:/x", "a\\b", ".git/config", "lib/.git/HEAD", "a\0b"])(
        "refuses %j",
        (path) => {
            expect(writablePath(path)).toBe(false);
        },
    );
});

// When the lands waiting for a machine are tried again (delivery-arrivals.ts): on an arrival, on a backoff while any
// wait, and never on a beat over an empty queue.

// A watch over a queue the test sets, a host list it sets, and a hub announcement it fires by hand.
const watchOver = (initial: { waiting: number; ready?: string[] }) => {
    const state = { waiting: initial.waiting, ready: initial.ready ?? [], retries: 0 };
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
    await advanceTimersByTimeAsync(1);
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
