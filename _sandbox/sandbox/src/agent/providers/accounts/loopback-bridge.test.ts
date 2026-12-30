import pino from "pino";
import { armLoopbackCatch, type LoopbackBridgeDeps, type LoopbackTarget } from "./loopback-bridge.js";
import { CATCHING_BROWSER as BROWSER, CATCHING_DEVICE as CAN_CATCH, catchingHub, type FakePeers, fakeCatcher } from "./loopback-bridge.testing.js";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import type { WebExtFacts } from "@intentic/sandbox-contract/schemas/webext";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";

// The bridge against fake peers (loopback-bridge.testing.ts): each records what it was asked to watch and streams what
// the test pushes, ending when the bridge aborts it, exactly as a device agent's stream does over the socket.

const depsOf = (devices: FakePeers<DeviceFacts>, browsers: FakePeers<WebExtFacts> = {}): LoopbackBridgeDeps => ({
    hostHub: catchingHub(devices),
    webextHub: catchingHub(browsers),
    logger: pino({ level: "silent" }),
});

const TARGET: LoopbackTarget = {
    id: "attempt",
    host: "localhost",
    port: 54_321,
    path: "/callback",
    state: "the-state",
    expiresAt: Date.now() + 60_000,
    title: "Claude",
};

// The fakes stream over promises alone, so a few turns of the loop is all a push needs to reach the bridge.
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
};

test("nobody of the owner's can watch: nothing is asked and the attempt stays a paste", () => {
    const old = fakeCatcher();
    const armed = armLoopbackCatch(depsOf({ rog: { facts: { ...CAN_CATCH, features: [] }, catcher: old } }), TARGET, async () => {});
    expect(armed.catchers).toEqual([]);
    expect(old.asked).toEqual([]);
});

test("one computer is asked once, on its native side, and a paused browser not at all", async () => {
    const native = fakeCatcher();
    const distro = fakeCatcher();
    const otherPc = fakeCatcher();
    const browser = fakeCatcher();
    const paused = fakeCatcher();
    const armed = armLoopbackCatch(
        depsOf(
            {
                "rog::wsl:archlinux": { facts: { ...CAN_CATCH, machineId: "m-rog" }, catcher: distro },
                rog: { facts: { ...CAN_CATCH, machineId: "m-rog" }, catcher: native },
                "omen::wsl:archlinux": { facts: { ...CAN_CATCH, machineId: "m-omen" }, catcher: otherPc },
            },
            { brave: { facts: BROWSER, catcher: browser }, chrome: { facts: { ...BROWSER, paused: true }, catcher: paused } },
        ),
        TARGET,
        async () => {},
    );
    expect(armed.catchers).toEqual([
        { kind: "device", label: "omen" },
        { kind: "device", label: "rog" },
        { kind: "browser", label: "Brave 154 on Windows" },
    ]);
    await settle();
    expect(native.asked).toEqual([
        { id: "attempt", host: "localhost", port: 54_321, path: "/callback", expiresAt: TARGET.expiresAt, title: "Claude" },
    ]);
    expect(JSON.stringify(native.asked)).not.toContain("the-state");
    expect(distro.asked).toEqual([]);
    expect(otherPc.asked).toHaveLength(1);
    expect(browser.asked).toHaveLength(1);
    expect(paused.asked).toEqual([]);
    armed.disarm();
});

test("a landing without this attempt's state is ignored; the first genuine one is delivered once and every watch stops", async () => {
    const rog = fakeCatcher();
    const brave = fakeCatcher();
    const delivered: string[] = [];
    armLoopbackCatch(depsOf({ rog: { facts: CAN_CATCH, catcher: rog } }, { brave: { facts: BROWSER, catcher: brave } }), TARGET, async (url) => {
        delivered.push(url);
    });
    await settle();
    rog.push({ type: "listening" });
    rog.push({ type: "landed", url: "http://localhost:54321/callback?code=forged&state=guess" });
    rog.push({ type: "landed", url: "http://localhost:54321/elsewhere?code=x&state=the-state" });
    await settle();
    expect(delivered).toEqual([]);
    expect(rog.aborted()).toBe(false);
    brave.push({ type: "landed", url: "http://localhost:54321/callback?code=real&state=the-state" });
    rog.push({ type: "landed", url: "http://localhost:54321/callback?code=late&state=the-state" });
    await settle();
    expect(delivered).toEqual(["http://localhost:54321/callback?code=real&state=the-state"]);
    expect(rog.aborted()).toBe(true);
    expect(brave.aborted()).toBe(true);
});

test("disarming stops every watch, and a busy catcher leaves the others watching", async () => {
    const rog = fakeCatcher();
    const omen = fakeCatcher();
    const armed = armLoopbackCatch(
        depsOf({ rog: { facts: { ...CAN_CATCH, machineId: "a" }, catcher: rog }, omen: { facts: { ...CAN_CATCH, machineId: "b" }, catcher: omen } }),
        TARGET,
        async () => {},
    );
    await settle();
    omen.push({ type: "busy", reason: "port 54321 is already taken on this machine" });
    await settle();
    expect(rog.aborted()).toBe(false);
    armed.disarm();
    await settle();
    expect(rog.aborted()).toBe(true);
});

test("who still watches follows each peer: one that drops leaves the list, and a disarmed watch has nobody", async () => {
    const rog = fakeCatcher();
    const brave = fakeCatcher();
    const armed = armLoopbackCatch(
        depsOf({ rog: { facts: CAN_CATCH, catcher: rog } }, { brave: { facts: BROWSER, catcher: brave } }),
        TARGET,
        async () => {},
    );
    await armed.ready;
    expect(armed.standing().catchers).toEqual([
        { kind: "device", label: "rog" },
        { kind: "browser", label: "Brave 154 on Windows" },
    ]);
    rog.drop();
    await settle();
    expect(armed.standing(), "a device whose link dropped still counted as watching").toEqual({
        catchers: [{ kind: "browser", label: "Brave 154 on Windows" }],
    });
    brave.drop();
    await settle();
    expect(armed.standing()).toEqual({ catchers: [] });
    armed.disarm();
    expect(armed.standing()).toEqual({ catchers: [] });
});

// The watches stop the moment one catches the landing, and the exchange behind it takes seconds more. Said as nobody
// watching any more, every caught sign-in had the card ask for the address it had just been given (2026-12-30).
test("a caught landing stands as landed while it is finished, and is taken back only when it is refused", async () => {
    const rog = fakeCatcher();
    const door = Promise.withResolvers<void>();
    const armed = armLoopbackCatch(depsOf({ rog: { facts: CAN_CATCH, catcher: rog } }), TARGET, () => door.promise);
    await armed.ready;
    rog.push({ type: "landed", url: "http://localhost:54321/callback?code=real&state=the-state" });
    await settle();
    expect(rog.aborted()).toBe(true);
    expect(armed.standing()).toEqual({ landed: true });
    door.reject(new Error("refused"));
    await settle();
    expect(armed.standing()).toEqual({ catchers: [] });
});

test("an attempt nobody was asked to watch says nothing of its landing", () => {
    expect(armLoopbackCatch(depsOf({}), TARGET, async () => {}).standing()).toEqual({});
});

test("readiness confirms only listening peers, excluding a busy callback port", async () => {
    const rog = fakeCatcher([{ type: "busy", reason: "port 54321 is already taken on this machine" }]);
    const brave = fakeCatcher();
    const armed = armLoopbackCatch(
        depsOf({ rog: { facts: CAN_CATCH, catcher: rog } }, { brave: { facts: BROWSER, catcher: brave } }),
        TARGET,
        async () => {},
    );
    try {
        expect(await armed.ready).toEqual([{ kind: "browser", label: "Brave 154 on Windows" }]);
    } finally {
        armed.disarm();
    }
});

test("a peer that never acknowledges cannot hold the sign-in start indefinitely", async () => {
    jest.useFakeTimers();
    const rog = fakeCatcher([]);
    const armed = armLoopbackCatch(depsOf({ rog: { facts: CAN_CATCH, catcher: rog } }), TARGET, async () => {});
    let ready = false;
    void armed.ready.then(() => {
        ready = true;
    });
    try {
        await advanceTimersByTimeAsync(4_999);
        expect(ready).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await armed.ready).toEqual([]);
        expect(rog.aborted()).toBe(true);
    } finally {
        armed.disarm();
        jest.useRealTimers();
    }
});
