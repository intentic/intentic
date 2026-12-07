import { KEYRING_RESPONSES, type KeyringOp, type KeyringRequest, KeyringRequestSchema, type KeyringResponse } from "../protocol.js";
import { followRememberApps } from "../service/helper.js";
import { realRunner } from "../run.js";
import { type AppsWatch, appsWatchFor } from "./apps.js";
import type { LineChild, SpawnLines } from "./lines-child.js";

/* The chip's watcher, started and stopped as the vault's "remember from programs" switch says, which the session helper
   takes from what passes through its pipe rather than asking every minute; and a watcher that stopped by itself started
   again after a while. Programs and clocks are fakes here. */

// Watchers as a test runs them: each spawned one is kept, and `exit` ends the newest.
const programs = () => {
    const spawned: { readonly stopped: () => boolean; readonly exit: (code: number | null) => void }[] = [];
    const spawn: SpawnLines = (): LineChild => {
        let stopped = false;
        const exits: ((code: number | null) => void)[] = [];
        spawned.push({ stopped: () => stopped, exit: (code) => exits.forEach((listener) => listener(code)) });
        return {
            onLine: () => undefined,
            onExit: (listener) => exits.push(listener),
            write: () => undefined,
            stop: () => {
                stopped = true;
            },
        };
    };
    return { spawn, spawned };
};

// Timers as a test fires them.
const clock = () => {
    const due: { readonly ms: number; readonly run: () => void; cancelled: boolean }[] = [];
    const after = (ms: number, run: () => void): (() => void) => {
        const timer = { ms, run, cancelled: false };
        due.push(timer);
        return () => {
            timer.cancelled = true;
        };
    };
    return { after, due, fire: () => due.splice(0).forEach((timer) => !timer.cancelled && timer.run()) };
};

const noAnswer = (): Promise<undefined> => Promise.resolve(undefined);

describe("the focus watcher", () => {
    test("that stops by itself while wanted is started again after a minute or so, not at once", () => {
        const { spawn, spawned } = programs();
        const time = clock();
        const lines: string[] = [];
        const watch = appsWatchFor(realRunner, noAnswer, (line) => lines.push(line), "linux", spawn, time.after);
        watch?.start();
        expect(spawned).toHaveLength(1);
        spawned[0]?.exit(1);
        expect(spawned).toHaveLength(1);
        expect(time.due).toHaveLength(1);
        expect(time.due[0]?.ms).toBeGreaterThanOrEqual(60_000);
        expect(lines.at(-1)).toMatch(/^the focus watcher stopped \(exit 1\); it starts again in \d+ s$/u);
        // The switch read on again meanwhile does not start one sooner.
        watch?.start();
        expect(spawned).toHaveLength(1);
        time.fire();
        expect(spawned).toHaveLength(2);
    });

    test("turned off while a restart waits is not started again", () => {
        const { spawn, spawned } = programs();
        const time = clock();
        const watch = appsWatchFor(realRunner, noAnswer, () => undefined, "linux", spawn, time.after);
        watch?.start();
        spawned[0]?.exit(1);
        watch?.stop();
        time.fire();
        expect(spawned).toHaveLength(1);
    });

    test("stopped from here is not started again, and one that cannot run here stays off", () => {
        const { spawn, spawned } = programs();
        const time = clock();
        const watch = appsWatchFor(realRunner, noAnswer, () => undefined, "linux", spawn, time.after);
        watch?.start();
        watch?.stop();
        expect(spawned[0]?.stopped()).toBe(true);
        spawned[0]?.exit(null);
        expect(time.due).toHaveLength(0);
        watch?.start();
        spawned[1]?.exit(3);
        watch?.start();
        expect(time.due).toHaveLength(0);
        expect(spawned).toHaveLength(2);
    });
});

// A watch that notes whether it is on.
const switchWatch = () => {
    const seen: string[] = [];
    const watch: AppsWatch = { start: () => seen.push("start"), stop: () => seen.push("stop") };
    return { watch, seen };
};

const REMEMBER_NOTHING = { browser: false, terminal: false, apps: false, phone: false, sandbox: false };

// A state answer from a vault whose apps switch is `apps`, or from one not set up yet (undefined).
const stateWith = (apps: boolean | undefined): KeyringResponse<KeyringOp> => {
    const state = { version: "1", locked: true, unlock: ["passphrase"], pendingInbox: 0 };
    return KEYRING_RESPONSES.state.parse({ ok: true, setUp: apps !== undefined, state: apps === undefined ? state : { ...state, remember: { ...REMEMBER_NOTHING, apps } } });
};

describe("the remember-from-programs switch", () => {
    test("is asked once at start, and the watcher follows it", async () => {
        const { watch, seen } = switchWatch();
        const asked: KeyringRequest[] = [];
        const follow = followRememberApps((request) => {
            asked.push(request);
            return Promise.resolve(stateWith(true));
        }, watch);
        await follow.recheck();
        expect(asked).toEqual([{ op: "state" }]);
        expect(seen).toEqual(["start"]);
    });

    test("is taken from a state read or a settings change passing through, without asking", () => {
        const { watch, seen } = switchWatch();
        const asked: KeyringRequest[] = [];
        const follow = followRememberApps((request) => {
            asked.push(request);
            return Promise.resolve(undefined);
        }, watch);
        follow.seen({ op: "state" }, stateWith(true));
        const settings = { remember: REMEMBER_NOTHING, neverSave: [], autoLockMinutes: 15, lockOnSleep: true };
        follow.seen(KeyringRequestSchema.parse({ op: "set-settings", patch: { remember: { apps: false } } }), KEYRING_RESPONSES["set-settings"].parse({ ok: true, settings }));
        expect(seen).toEqual(["start", "stop"]);
        expect(asked).toHaveLength(0);
    });

    test("is asked again after a setup, and left as it is when the service does not answer or refuses", async () => {
        const { watch, seen } = switchWatch();
        // The service's answers to the reads, in turn: none at first, then a vault whose switch is off.
        const answers: (KeyringResponse<KeyringOp> | undefined)[] = [undefined, stateWith(false)];
        const follow = followRememberApps(() => Promise.resolve(answers.shift()), watch);
        await follow.recheck();
        follow.seen({ op: "state" }, { ok: false, code: "unavailable", refusal: "no" });
        expect(seen).toEqual([]);
        follow.seen(KeyringRequestSchema.parse({ op: "setup", passphrase: "0123456789", hello: false }), KEYRING_RESPONSES.setup.parse({ ok: true }));
        await follow.recheck();
        expect(seen).toEqual(["stop"]);
        // A vault not set up has no switch on.
        follow.seen({ op: "state" }, stateWith(undefined));
        expect(seen).toEqual(["stop", "stop"]);
    });
});
