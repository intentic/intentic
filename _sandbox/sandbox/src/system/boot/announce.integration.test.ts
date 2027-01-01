import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { hybridPublicKeyText, hybridSigningKeyOf, newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { version } from "../../version.js";

// Each platform call's outcome comes off a queue: `{ status, body }` answers with that code and body, `{ err: true }`
// simulates a transport failure, `{ hang: true }` accepts the connection and never answers (the socket's idle timeout,
// armed by the exchange, is a fake timer here). Every call's path and body are kept, in order.
const outcomes: Array<{ status?: number; body?: string; err?: boolean; hang?: boolean }> = [];
const calls: Array<{ path: string; body: unknown }> = [];
type FakeRequest = EventEmitter & {
    end: (payload?: string) => void;
    setTimeout: (ms: number, onIdle: () => void) => FakeRequest;
    destroy: (error: Error) => void;
    // What the exchange cut the request with, once it did: an abort reaches the request this way (nodeRequest).
    destroyedWith?: Error;
};
// The response is an emitter like the real one: the exchange reads its body to the end before it answers.
const requestMock = jest.fn((url: URL, _opts: unknown, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) => {
    const req = new EventEmitter() as FakeRequest;
    let idle: { ms: number; onIdle: () => void } | undefined;
    req.setTimeout = (ms, onIdle) => {
        idle = { ms, onIdle };
        return req;
    };
    req.destroy = (error) => {
        req.destroyedWith = error;
        req.emit("error", error);
    };
    req.end = (payload) => {
        calls.push({ path: url.pathname, body: payload === undefined ? undefined : JSON.parse(payload) });
        const outcome = outcomes.shift() ?? { status: 200 };
        if (outcome.err === true) {
            req.emit("error", new Error("boom"));
            return;
        }
        if (outcome.hang === true) {
            const armed = idle;
            if (armed !== undefined) {
                setTimeout(armed.onIdle, armed.ms);
            }
            return;
        }
        const res = Object.assign(new EventEmitter(), { statusCode: outcome.status ?? 200, headers: {} });
        cb(res);
        if (outcome.body !== undefined) {
            res.emit("data", Buffer.from(outcome.body));
        }
        res.emit("end");
    };
    return req;
});
jest.doMock("node:https", () => ({ request: (...args: unknown[]) => requestMock(...(args as Parameters<typeof requestMock>)) }));

const { createAnnouncer, HEARTBEAT_MS } = await import("./announce.js");

// No history volume, as a headless run has none: no takeover and no first turn to send, unless a case gives it one.
const config = {
    platform: { url: "https://host.docker.internal:6480", publicKeyPq: "" },
    sandbox: { publicUrl: "https://sandbox-x.intentic.dev", grant: "ig1.grant" },
    connectToken: "tok",
    historyRoot: "",
} as unknown as Parameters<typeof createAnnouncer>[0];
const logger = { info: jest.fn(), warn: jest.fn() } as unknown as Parameters<typeof createAnnouncer>[1];

beforeEach(() => {
    jest.useFakeTimers();
    // What netd and the host set on a real daemon, which the machine running this suite may carry too (a sandbox's own
    // HOST_ENV): every case starts without them, and the ones about them set their own.
    delete process.env["INTENTIC_INSTANCE"];
    delete process.env["HOST_ENV"];
    delete process.env["HOST_ENGINE"];
    outcomes.length = 0;
    calls.length = 0;
    requestMock.mockClear();
});
afterEach(() => jest.useRealTimers());

// Request fires synchronously; the verdict lands a few microtasks later (the exchange is awaited), so this drains before
// reading status().
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn++) {
        // draining microtasks one turn at a time is the point
        await Promise.resolve();
    }
};

// An announce with a history volume reads it first: real file I/O, which no fake timer moves, so real round trips to the
// disk let it land, as many as a busy machine needs.
const announcedFrom = async (historyRoot: string, count: number): Promise<void> => {
    for (let tries = 0; tries < 20_000 && calls.length < count; tries += 1) {
        await stat(historyRoot);
    }
    await settle();
};

const failForever = (outcome: { err?: boolean; status?: number }): void => {
    for (let i = 0; i < 500; i++) {
        outcomes.push(outcome);
    }
};

// Started and past its first answer.
const started = async (listeners: Parameters<typeof createAnnouncer>[2] = {}) => {
    const announcer = createAnnouncer(config, logger, listeners);
    announcer.start();
    await settle();
    return announcer;
};
const bodyOf = (call: number): Record<string, unknown> => calls[call]?.body as Record<string, unknown>;
const historyWith = (file: string, value: object): string => {
    const historyRoot = mkdtempSync(join(tmpdir(), "announce-"));
    mkdirSync(join(historyRoot, ".ic"));
    writeFileSync(join(historyRoot, file), JSON.stringify(value));
    return historyRoot;
};

test("announces its address, build and copy, the same copy on every heartbeat, and the owner ticket only beside its key", async () => {
    await started();
    expect(calls).toEqual([
        {
            path: "/sandbox/announce",
            body: { daemonUrl: "https://sandbox-x.intentic.dev", version, instance: expect.any(String), manager: "other", tokens: ["pa2", "sp2"], ownDomains: true },
        },
    ]);
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 0.85);
    expect(calls).toHaveLength(1);
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 0.3);
    expect(calls).toHaveLength(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));

    process.env["INTENTIC_INSTANCE"] = "netd-7f3a";
    process.env["HOST_ENV"] = "Ubuntu";
    process.env["HOST_ENGINE"] = "intentic";
    const publicKeyPq = hybridPublicKeyText(hybridSigningKeyOf(newHybridSigningKey()).public);
    createAnnouncer({ ...config, hostLabel: "rog", hostPlatform: "linux", platform: { ...config.platform, publicKeyPq } } as typeof config, logger).start();
    expect(bodyOf(2)).toMatchObject({ instance: "netd-7f3a", host: "rog", os: "Ubuntu", engine: "intentic", manager: "ic", tokens: ["pa2", "sp2", "ot2"] });
});

/* ONE ACTIVE HOST (2026-11-11): a takeover ic left rides the announce until one is accepted, then goes; the answer's word
 * on which copy runs the sandbox reaches whoever the boot set. */
test("the takeover marker rides until an announce is accepted, then goes, and the standing is handed on", async () => {
    const takeover = { v: 1, at: 1_762_800_000_000, by: "claim", machineId: "m-1", host: "z440" };
    const historyRoot = historyWith(".ic/takeover.json", takeover);
    const marker = join(historyRoot, ".ic/takeover.json");
    const activeHost = { host: "z440", manager: "compose", since: "2025-11-10T18:40:00.000Z" };
    outcomes.push({ err: true }, { status: 200, body: JSON.stringify({ ok: true, active: true, activeHost, activeEpoch: 3 }) });
    const heard: unknown[] = [];
    const announcer = createAnnouncer({ ...config, historyRoot }, logger);
    announcer.onStanding((standing) => heard.push(standing));
    announcer.start();
    await announcedFrom(historyRoot, 1);
    expect(existsSync(marker)).toBe(true);
    expect(heard).toEqual([]);
    await advanceTimersByTimeAsync(2_000);
    await announcedFrom(historyRoot, 2);
    expect(calls.map((_call, index) => bodyOf(index)["takeover"])).toEqual([takeover, takeover]);
    expect(heard).toEqual([{ active: true, activeHost, activeEpoch: 3 }]);
    // The removal is real file I/O, which no fake timer moves: real round trips to the disk let it land, as many as a
    // busy machine needs (50 were too few on a loaded CI runner).
    for (let tries = 0; tries < 20_000 && existsSync(marker); tries += 1) {
        await stat(historyRoot);
    }
    expect(existsSync(marker)).toBe(false);
    announcer.stop();
});

// Left behind, its next boot and ic's `fix` would take the copy that runs for one on standby (2026-12-31).
test.each([
    [true, false],
    [false, true],
])("a copy whose takeover is answered with active %p keeps its standby record: %p", async (active, kept) => {
    const historyRoot = historyWith(".ic/takeover.json", { v: 1, at: 1_762_800_000_000, by: "claim", machineId: "m-1", host: "z440" });
    const marker = join(historyRoot, ".ic/takeover.json");
    const standby = join(historyRoot, ".ic/standby.json");
    writeFileSync(standby, JSON.stringify({ v: 1, since: 1 }));
    outcomes.push({ status: 200, body: JSON.stringify({ ok: true, active, activeEpoch: 3 }) });
    const announcer = createAnnouncer({ ...config, historyRoot }, logger);
    announcer.start();
    await settle();
    for (let tries = 0; tries < 20_000 && existsSync(marker); tries += 1) {
        await stat(historyRoot);
    }
    expect([existsSync(marker), existsSync(standby)]).toEqual([false, kept]);
    announcer.stop();
});

// A restart without a network runs this copy again only on a word younger than the lease (standby/second.ts).
test("with a second computer named it asks again within minutes, and its record holds when it was last confirmed", async () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "announce-"));
    const record = join(historyRoot, ".ic/second.json");
    outcomes.push({ status: 200, body: JSON.stringify({ ok: true, active: true, second: { host: "z440" } }) });
    const announcer = createAnnouncer({ ...config, historyRoot }, logger);
    announcer.start();
    await announcedFrom(historyRoot, 1);
    for (let tries = 0; tries < 20_000 && !existsSync(record); tries += 1) {
        await stat(historyRoot);
    }
    expect(JSON.parse(readFileSync(record, "utf8"))).toMatchObject({ host: "z440", confirmedAt: expect.any(Number) });
    for (let tries = 0; tries < 200 && calls.length < 2; tries += 1) {
        await stat(historyRoot);
        await advanceTimersByTimeAsync(tries === 100 ? 6 * 60_000 : 0);
    }
    expect(calls).toHaveLength(2);
    announcer.stop();
});

/* THE FIRST FINISHED TURN (2026-11-26): once recorded (first-turn.ts), every announce carries it, and recording it asks for
 * one at once rather than at the heartbeat. */
test("a nudge announces the first finished turn at once in the heartbeat's place, and only while registered", async () => {
    const at = 1_764_150_000_000;
    const historyRoot = mkdtempSync(join(tmpdir(), "announce-"));
    const announcer = createAnnouncer({ ...config, historyRoot }, logger);
    announcer.nudge();
    expect(calls).toEqual([]);
    announcer.start();
    await announcedFrom(historyRoot, 1);
    expect(bodyOf(0)).not.toHaveProperty("firstTurnAt");
    // It records them, so a step it does not name is one nobody has taken.
    expect(bodyOf(0)).toMatchObject({ saysSteps: true });
    writeFileSync(join(historyRoot, "first-turn.json"), JSON.stringify({ at, modelAt: at - 2_000, messageAt: at - 1_000 }));
    announcer.nudge();
    await announcedFrom(historyRoot, 2);
    expect(bodyOf(1)).toMatchObject({ firstTurnAt: at, firstModelAt: at - 2_000, firstMessageAt: at - 1_000 });
    // One more announce an hour later, not two.
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.15);
    await announcedFrom(historyRoot, 3);
    expect(calls).toHaveLength(3);
    announcer.stop();
    announcer.nudge();
    expect(calls).toHaveLength(3);
});

test("a deletion record ends it for good, whether the first answer or a heartbeat's", async () => {
    outcomes.push({ status: 200 }, { status: 410 });
    const announcer = await started();
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.2);
    expect(announcer.status()).toMatchObject({ state: "rejected", reason: "deleted", retrying: false });
    announcer.nudge();
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(calls).toHaveLength(2);
});

// A platform that is down, or that forgot this sandbox, comes back on its own time: the daemon never stops asking, only
// slows to one attempt every five minutes once the first ten have passed.
test.each([
    [{ err: true }, { state: "unreachable", detail: "the platform could not be reached from inside the sandbox: boom" }],
    [{ status: 404 }, { state: "rejected", reason: "unknown" }],
    [{ status: 409 }, { state: "rejected" }],
])("keeps asking a platform that answers %j, every few seconds and then every five minutes, until it is registered", async (outcome, verdict) => {
    failForever(outcome);
    const announcer = await started();
    expect(announcer.status()).toMatchObject({ ...verdict, retrying: true });
    // Every 2, 4, 8 and 16 seconds, then every 30 to the ten-minute mark (24 attempts), then 30s, 60s, 120s and 240s apart
    // on the way to the five-minute cap: 28 by the twentieth minute.
    await advanceTimersByTimeAsync(20 * 60_000);
    expect(calls).toHaveLength(28);
    await advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toHaveLength(29);
    expect(announcer.status()).toMatchObject({ ...verdict, retrying: true });
    outcomes.length = 0;
    outcomes.push({ status: 200, body: `{"ok":true,"identity":"a0028692"}` });
    // The owner's Reconnect does not wait out the backoff.
    expect(await announcer.relink()).toEqual({ announce: { state: "registered", identity: "a0028692", at: Date.now() } });
});

test("a heartbeat the platform refuses goes back to asking from the shortest wait, and only accepted announces are told of", async () => {
    // No jitter, so the heartbeat lands on the hour exactly.
    const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
    outcomes.push({ status: 200 }, { status: 404 }, { status: 200 });
    const announcer = createAnnouncer(config, logger);
    const heard: string[] = [];
    announcer.onAccepted(() => heard.push("usage"));
    const unheard = announcer.onAccepted(() => heard.push("gone"));
    announcer.start();
    await settle();
    unheard();
    await advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(announcer.status()).toMatchObject({ state: "rejected", reason: "unknown", retrying: true });
    await advanceTimersByTimeAsync(2_000);
    expect(announcer.status().state).toBe("registered");
    expect(heard).toEqual(["usage", "gone", "usage"]);
    random.mockRestore();
});

test("cuts a platform that accepts the connection and never answers; a Reconnect that shared the attempt acts on it once", async () => {
    outcomes.push({ hang: true }, { status: 200 });
    const announcer = createAnnouncer(config, logger);
    announcer.start();
    const relinked = announcer.relink();
    await advanceTimersByTimeAsync(60_000);
    expect((await relinked).announce).toMatchObject({ state: "unreachable", retrying: true });
    expect(calls).toHaveLength(1);
    // The shortest wait the Reconnect asked for, not the rung after it.
    await advanceTimersByTimeAsync(2_000);
    expect(calls).toHaveLength(2);
    expect(announcer.status().state).toBe("registered");
});

/* WHAT A STOP LEAVES BEHIND, which used to be the next attempt: stop() only cleared the pending timer, so an announce
 * already in flight scheduled the one after it when it answered, and a Reconnect after the stop started the loop again. */
test("a stop cuts the announce in flight or the heartbeat's wait, and a Reconnect after it starts nothing", async () => {
    outcomes.push({ hang: true });
    const inFlight = createAnnouncer(config, logger);
    inFlight.start();
    inFlight.stop();
    // SAFETY: requestMock returns the FakeRequest it built, and this test has made exactly one call.
    expect((requestMock.mock.results[0]?.value as FakeRequest | undefined)?.destroyedWith).toBeInstanceOf(Error);
    // The fake exchange ignores the signal and hangs into its idle cut, as a platform mid-answer might.
    await advanceTimersByTimeAsync(60_000 + 30 * 60_000);
    expect(calls).toHaveLength(1);

    const waiting = await started();
    waiting.stop();
    expect(jest.getTimerCount()).toBe(0);
    expect(await waiting.relink()).toEqual({ announce: { state: "registered", at: expect.any(Number) } });
    await advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(calls).toHaveLength(2);
});

test("hands on what an accepted announce says, nothing from an older platform's or a refused one's", async () => {
    const said = {
        identityKey: "-----BEGIN PUBLIC KEY-----\nMCow\n-----END PUBLIC KEY-----\n",
        identityKeyPq: "AAAA",
        platformId: "cm1row",
        ownDomain: null,
        presentationDigest: "02b432befa9d920e3ee21b6ef5d0a5e6",
    };
    const heard: Record<string, unknown> = {};
    const listeners = Object.fromEntries(Object.keys(said).map((name) => [name, (value: unknown) => (heard[name] = value)]));
    outcomes.push({ status: 409, body: JSON.stringify({ ok: true, ...said }) }, { status: 200, body: `{"ok":true}` }, { status: 200, body: JSON.stringify({ ok: true, ...said }) });
    const announcer = await started(listeners);
    await announcer.relink();
    expect(heard).toEqual({});
    await announcer.relink();
    expect(heard).toEqual(said);
});

// The owner's Reconnect (POST /platform/relink).
describe("adoption", () => {
    const adoption = { ticket: "at1.ticket", owner: "owner@example.com", name: "intentic", image: undefined };
    const forgotten = async () => {
        const adopted: object[] = [];
        failForever({ status: 404 });
        const announcer = await started({ adopted: (sent) => adopted.push(sent) });
        outcomes.length = 0;
        calls.length = 0;
        return { announcer, adopted };
    };

    it("has a platform with no record of the sandbox adopt it, then registers", async () => {
        const { announcer, adopted } = await forgotten();
        outcomes.push({ status: 404 }, { status: 200, body: `{"ok":true,"sandboxId":"adopted"}` }, { status: 200, body: `{"ok":true,"identity":"id-2"}` });
        expect(await announcer.relink(adoption)).toEqual({
            announce: { state: "registered", identity: "id-2", at: Date.now() },
            adoption: { status: 200, detail: "adopted" },
        });
        // What the adoption sent the platform is the sandbox's copy of its name and logo once the platform took it.
        expect(adopted).toEqual([{ name: "intentic" }]);
        expect(calls.map((call) => call.path)).toEqual(["/sandbox/announce", "/sandbox/adopt", "/sandbox/announce"]);
        expect(bodyOf(1)).toEqual({
            ticket: "at1.ticket",
            grant: "ig1.grant",
            daemonUrl: "https://sandbox-x.intentic.dev",
            owner: "owner@example.com",
            version,
            name: "intentic",
        });
    });

    it("passes on the platform's refusal of the adoption, and keeps the registration's verdict", async () => {
        const { announcer, adopted } = await forgotten();
        outcomes.push({ status: 404 }, { status: 410, body: "error: this sandbox was deleted from intentic" });
        failForever({ status: 404 });
        const answer = await announcer.relink(adoption);
        expect(answer.adoption).toEqual({ status: 410, detail: "this sandbox was deleted from intentic" });
        expect(answer.announce).toMatchObject({ state: "rejected", reason: "unknown", retrying: true });
        expect(adopted).toEqual([]);
    });

    it("asks for no adoption when the platform knows the sandbox after all", async () => {
        const { announcer } = await forgotten();
        outcomes.push({ status: 200 });
        expect(await announcer.relink(adoption)).toEqual({ announce: { state: "registered", at: Date.now() } });
        expect(calls.map((call) => call.path)).toEqual(["/sandbox/announce"]);
    });
});
