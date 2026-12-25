import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import { NamespaceSetupError, namespaceHolderLifetime, namespaceHolderReady, withSetupRetry } from "./namespace-holder.js";
import { forgetNamespaceEntry, nsenterArgv, registerMountEntry } from "./namespace-entry.js";

let nextPid = 61_000;
const holder = () => Object.assign(new EventEmitter(), {
    pid: nextPid++, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    stdout: new PassThrough(), stderr: new PassThrough(),
});
const exit = (child: ReturnType<typeof holder>, code = 0): void => {
    child.exitCode = code;
    child.emit("exit", code, null);
};
const living = () => {
    const child = holder();
    const cleanup = jest.fn();
    return { child, cleanup, lifetime: namespaceHolderLifetime(child, cleanup) };
};
const enters = (reference: ReturnType<typeof registerMountEntry>) => nsenterArgv(reference, "/work", "true", []);

describe("a holder's entry", () => {
    test("is issued once, and retired once when the holder really exits", () => {
        const { child, cleanup, lifetime } = living();
        const reference = lifetime.register(() => registerMountEntry(child.pid));
        expect(enters(reference).command).toBe("nsenter");
        expect(() => lifetime.register(() => registerMountEntry(nextPid++))).toThrow("already has an entry");
        exit(child);
        lifetime.end();
        child.emit("error", new Error("late spawn error"));
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(() => enters(reference)).toThrow("reference is not registered");
    });

    test("is never issued to a holder that ended after its ready line, nor left by one that ends as it is issued", () => {
        const gone = living();
        exit(gone.child);
        const issue = jest.fn(() => registerMountEntry(gone.child.pid));
        expect(() => gone.lifetime.register(issue)).toThrow("ended during setup");
        expect(issue).toHaveBeenCalledTimes(0);

        const { child, cleanup, lifetime } = living();
        expect(() => lifetime.register(() => {
            const reference = registerMountEntry(child.pid);
            exit(child);
            return reference;
        })).toThrow("ended during setup");
        expect(cleanup).toHaveBeenCalledTimes(1);
        // Its PID is free again.
        forgetNamespaceEntry(registerMountEntry(child.pid));
    });

    test("never costs another holder on the same PID its own, whether it came before or after", () => {
        const { child, cleanup, lifetime } = living();
        const before = registerMountEntry(child.pid);
        expect(() => lifetime.register(() => registerMountEntry(child.pid))).toThrow("already registered");
        lifetime.end();
        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(enters(before).command).toBe("nsenter");
        forgetNamespaceEntry(before);

        const old = living();
        old.lifetime.register(() => registerMountEntry(old.child.pid));
        old.lifetime.end();
        const after = registerMountEntry(old.child.pid);
        exit(old.child);
        expect(enters(after).command).toBe("nsenter");
        forgetNamespaceEntry(after);
    });
});

describe("the ready handshake", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    // Whether a readiness has settled, without ending the test on one that has not.
    const watched = (readiness: Promise<number>) => {
        let settled = false;
        void readiness.then(() => { settled = true; }, () => { settled = true; });
        return async (): Promise<boolean> => { await realYield(); return settled; };
    };
    const failure = async (readiness: Promise<number>): Promise<NamespaceSetupError> => {
        const error = await readiness.then(() => undefined, (reason: unknown) => reason);
        if (!(error instanceof NamespaceSetupError)) { throw new Error(`expected a setup failure, got ${String(error)}`); }
        return error;
    };

    test("a fenced holder is ready on one whole marker line and one whole reported PID, however either is cut up", async () => {
        const child = holder();
        const info = new PassThrough();
        const readiness = namespaceHolderReady(child, "sandbox-ready", info);
        const settled = watched(readiness);
        child.stdout.write("not-sandbox-ready\nsandbox-ready");
        info.write('{ "child-pid": 61');
        expect(await settled()).toBe(false);
        child.stdout.write("\n");
        expect(await settled()).toBe(false);
        info.write(`234 }\n${"x".repeat(8192)}`);
        await expect(readiness).resolves.toBe(61_234);
        expect([child.listenerCount("exit"), child.stdout.listenerCount("data"), info.listenerCount("data")]).toEqual([0, 0, 0]);
    });

    test("an oversized line is dropped whole: no suffix of it reads as the marker, and a whole marker beside it still does", async () => {
        const [early, late] = [holder(), holder()];
        const ready = namespaceHolderReady(early, "ready");
        early.stdout.write(`ready\n${"x".repeat(8192)}`);
        await expect(ready).resolves.toBe(early.pid);

        const readiness = namespaceHolderReady(late, "ready");
        const settled = watched(readiness);
        // The last 8192 bytes of this chunk start at the marker inside a longer line; the next chunk ends an open one in it.
        late.stdout.write(`not-ready\n${"x".repeat(8192 - "ready\n".length)}`);
        late.stdout.write("ready\n");
        expect(await settled()).toBe(false);
        late.stdout.write("re");
        late.stdout.write("ady\n");
        await expect(readiness).resolves.toBe(late.pid);
    });

    test("a holder that is gone, has no streams, exits or reports no real PID is refused, saying what it said", async () => {
        const dead = Object.assign(holder(), { signalCode: "SIGKILL" as const });
        await expect(namespaceHolderReady(dead, "ready")).rejects.toThrow("not live with readiness streams");
        await expect(namespaceHolderReady(holder(), "ready", null)).rejects.toThrow("not live with readiness streams");

        for (const [said, message] of [["mount refused", "namespace setup exited 32: mount refused (no mount reported done)"], ["", "namespace setup exited 32 (no mount reported done)"]] as const) {
            const child = holder();
            const failed = failure(namespaceHolderReady(child, "ready"));
            child.stderr.write(said);
            exit(child, 32);
            expect(await failed).toMatchObject({ message, transient: false });
            expect(child.stderr.listenerCount("data")).toBe(0);
        }
        for (const pid of ["0", "9007199254740992"]) {
            const child = holder();
            const info = new PassThrough();
            const readiness = namespaceHolderReady(child, "ready", info);
            child.stdout.write("ready\n");
            info.write(`{ "child-pid": ${pid} }\n`);
            await expect(readiness).rejects.toThrow("reported an invalid PID");
        }
    });

    const mounted = (child: ReturnType<typeof holder>, name: string) => child.stdout.write(`${WORKSPACE_ROOT}/${name}: successfully mounted\n`);
    const quiet = { quietMs: 1_000, capMs: 5_000, tickMs: 100 };

    test("a holder that says nothing stalls, and the failure names how far it got and what it was doing", async () => {
        const child = holder();
        const failed = failure(namespaceHolderReady(child, "ready", undefined, { ...quiet, describe: () => "was running mount -a (state D, waiting in ovl_fill_super)" }));
        mounted(child, "node_modules");
        await advanceTimersByTimeAsync(1_000);
        const setup = await failed;
        expect(setup).toMatchObject({ failure: "stalled", transient: true, facts: { steps: 1 } });
        expect(setup.message).toBe(
            `namespace setup stalled: no progress for 1.0 s (1 mount done, the last ${WORKSPACE_ROOT}/node_modules: successfully mounted; the holder was running mount -a (state D, waiting in ovl_fill_super))`,
        );
    });

    test("progress keeps a slow setup alive past the quiet bound, but not past the cap", async () => {
        const child = holder();
        const readiness = namespaceHolderReady(child, "ready", undefined, { ...quiet, describe: () => undefined });
        const settled = watched(readiness);
        const failed = failure(readiness);
        for (let mount = 0; mount < 9; mount += 1) {
            mounted(child, `m${String(mount)}`);
            await advanceTimersByTimeAsync(500);
        }
        expect(await settled()).toBe(false);
        mounted(child, "last");
        await advanceTimersByTimeAsync(500);
        expect((await failed).message).toContain("namespace setup did not finish within 5.0 s");
    });

    test("a freeze of the daemon itself is not counted against the holder: a ready line waiting in the pipe still admits", async () => {
        let frozen = 0;
        const child = holder();
        const readiness = namespaceHolderReady(child, "ready", undefined, { ...quiet, now: () => Date.now() + frozen, describe: () => undefined });
        // 2026-10-13: the daemon froze 12 s while a holder started; its deadline passed inside the freeze.
        frozen = 12_000;
        await advanceTimersByTimeAsync(500);
        child.stdout.write("ready\n");
        await expect(readiness).resolves.toBe(child.pid);
    });
});

test.each([
    ["stalled, then answers", ["stalled"], 2, undefined],
    // A holder that answered with a failure would answer the same again.
    ["answered with a failure", ["exited"], 1, "exited"],
    ["stalled twice", ["stalled", "stalled"], 2, "stalled"],
] as const)("setup whose holder %s is tried once more only for the stall", async (_what, failures, starts, ends) => {
    let started = 0;
    const setup = withSetupRetry(async () => {
        const failed = failures[started];
        started += 1;
        if (failed !== undefined) { throw new NamespaceSetupError(failed, failed, { steps: 0, awakeMs: 10_000, frozenMs: 0 }); }
        return "anchor";
    }, { delayMs: 0 });
    expect(await setup.catch((error: Error) => error.message)).toBe(ends ?? "anchor");
    expect(started).toBe(starts);
});
