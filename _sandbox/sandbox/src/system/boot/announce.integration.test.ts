import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

const failForever = (outcome: { err?: boolean; status?: number }): void => {
    for (let i = 0; i < 500; i++) {
        outcomes.push(outcome);
    }
};

describe("createAnnouncer", () => {
    it("announces this build's version beside the address it is reached at, and which copy it is", () => {
        outcomes.push({ status: 200 });
        createAnnouncer(config, logger).start();
        expect(calls).toEqual([
            {
                path: "/sandbox/announce",
                body: { daemonUrl: "https://sandbox-x.intentic.dev", version, instance: expect.any(String), manager: "other", tokens: ["pa2", "sp2"], ownDomains: true },
            },
        ]);
    });

    // (2026-12-01) What the platform mints this daemon in hsig/1 form: the owner ticket too where its key was handed over.
    it("names the platform's hybrid tokens it verifies, the owner ticket only beside PLATFORM_PUBLIC_KEY_PQ", () => {
        outcomes.push({ status: 200 });
        const publicKeyPq = hybridPublicKeyText(hybridSigningKeyOf(newHybridSigningKey()).public);
        createAnnouncer({ ...config, platform: { ...config.platform, publicKeyPq } }, logger).start();
        expect(calls[0]?.body).toMatchObject({ tokens: ["pa2", "sp2", "ot2"] });
    });

    /* ONE ACTIVE HOST (2026-11-11): a takeover ic left rides the announce until one is accepted, then goes; the answer's
     * word on which copy runs the sandbox reaches whoever the boot set. */
    describe("takeover and standing", () => {
        it("sends the takeover marker, deletes it once accepted, and tells whether this copy is the active one", async () => {
            const historyRoot = mkdtempSync(join(tmpdir(), "announce-takeover-"));
            mkdirSync(join(historyRoot, ".ic"));
            const takeover = { v: 1, at: 1_762_800_000_000, by: "claim", machineId: "m-1", host: "z440" };
            writeFileSync(join(historyRoot, ".ic/takeover.json"), JSON.stringify(takeover));
            const activeHost = { host: "z440", manager: "compose", since: "2025-11-10T18:40:00.000Z" };
            outcomes.push({ status: 200, body: JSON.stringify({ ok: true, active: true, activeHost, activeEpoch: 3 }) });
            const heard: unknown[] = [];
            const announcer = createAnnouncer({ ...config, historyRoot }, logger);
            announcer.onStanding((standing) => heard.push(standing));
            announcer.start();
            await advanceTimersByTimeAsync(0);
            expect(calls[0]?.body).toMatchObject({ takeover });
            expect(heard).toEqual([{ active: true, activeHost, activeEpoch: 3 }]);
            // The removal is real file I/O, which no fake timer moves: real round trips to the disk let it land, as
            // many as a busy machine needs (50 were too few on a loaded CI runner).
            for (let tries = 0; tries < 20_000 && existsSync(join(historyRoot, ".ic/takeover.json")); tries += 1) {
                await stat(historyRoot);
            }
            expect(existsSync(join(historyRoot, ".ic/takeover.json"))).toBe(false);
            announcer.stop();
        });

        it("keeps the marker while no announce is accepted, and tells nothing from an answer that says nothing", async () => {
            const historyRoot = mkdtempSync(join(tmpdir(), "announce-takeover-"));
            mkdirSync(join(historyRoot, ".ic"));
            writeFileSync(join(historyRoot, ".ic/takeover.json"), JSON.stringify({ v: 1, at: 5, by: "move" }));
            outcomes.push({ err: true });
            const heard: unknown[] = [];
            const announcer = createAnnouncer({ ...config, historyRoot }, logger);
            announcer.onStanding((standing) => heard.push(standing));
            announcer.start();
            await advanceTimersByTimeAsync(0);
            expect(existsSync(join(historyRoot, ".ic/takeover.json"))).toBe(true);
            expect(heard).toEqual([]);
            announcer.stop();
        });
    });

    /* THE FIRST FINISHED TURN (2026-11-26): once the daemon recorded the first turn a person started that finished
     * (first-turn.ts), every announce carries it, and recording it asks for one at once rather than at the heartbeat. */
    describe("the first finished turn", () => {
        const historyWith = (at?: number): string => {
            const historyRoot = mkdtempSync(join(tmpdir(), "announce-first-turn-"));
            if (at !== undefined) {
                writeFileSync(join(historyRoot, "first-turn.json"), JSON.stringify({ at }));
            }
            return historyRoot;
        };

        it("rides every announce once recorded, and none before", () => {
            const at = 1_764_150_000_000;
            createAnnouncer({ ...config, historyRoot: historyWith(at) }, logger).start();
            createAnnouncer({ ...config, historyRoot: historyWith() }, logger).start();
            expect(calls).toHaveLength(2);
            expect(calls[0]?.body).toMatchObject({ firstTurnAt: at });
            expect(calls[1]?.body).not.toHaveProperty("firstTurnAt");
        });

        it("announces at once when nudged while registered, carrying the moment just recorded", async () => {
            const historyRoot = historyWith();
            const announcer = createAnnouncer({ ...config, historyRoot }, logger);
            announcer.start();
            await settle();
            expect(announcer.status().state).toBe("registered");
            writeFileSync(join(historyRoot, "first-turn.json"), JSON.stringify({ at: 1_764_150_000_000 }));
            announcer.nudge();
            expect(calls).toHaveLength(2);
            expect(calls[1]?.body).toMatchObject({ firstTurnAt: 1_764_150_000_000 });
            // The nudge took the heartbeat's place rather than adding a loop: one more announce an hour later, not two.
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.15);
            expect(calls).toHaveLength(3);
            announcer.stop();
        });

        it("sends nothing on a nudge before it is registered, stopped, or after a deletion record", async () => {
            const unstarted = createAnnouncer(config, logger);
            unstarted.nudge();
            expect(calls).toEqual([]);

            outcomes.push({ status: 410 });
            const deleted = createAnnouncer(config, logger);
            deleted.start();
            await settle();
            expect(deleted.status()).toMatchObject({ state: "rejected", reason: "deleted" });
            deleted.nudge();
            expect(calls).toHaveLength(1);

            const stopped = createAnnouncer(config, logger);
            stopped.start();
            await settle();
            stopped.stop();
            stopped.nudge();
            expect(calls).toHaveLength(2);
        });
    });

    /* WHICH COPY (2026-10-05): one id for this process's life, or netd's for the container's; and where it runs. */
    describe("which copy it is", () => {
        afterEach(() => {
            delete process.env["INTENTIC_INSTANCE"];
            delete process.env["HOST_ENV"];
            delete process.env["HOST_ENGINE"];
        });

        it("names the same instance on every announce of this process, its heartbeats included", async () => {
            createAnnouncer(config, logger).start();
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.2);
            const named = calls.map((call) => (call.body as { instance: string }).instance);
            expect(named).toHaveLength(2);
            expect(new Set(named).size).toBe(1);
        });

        it("names the container's instance when netd sets one, and the machine and side it runs on", () => {
            process.env["INTENTIC_INSTANCE"] = "netd-7f3a";
            process.env["HOST_ENV"] = "Ubuntu";
            createAnnouncer({ ...config, hostLabel: "rog", hostPlatform: "linux" } as typeof config, logger).start();
            expect(calls[0]?.body).toMatchObject({ instance: "netd-7f3a", host: "rog", os: "Ubuntu" });
        });

        it("names the platform `ic` stamped as its side when no environment is set, and leaves out what is unknown", () => {
            createAnnouncer({ ...config, hostLabel: "", hostPlatform: "windows" } as typeof config, logger).start();
            expect(calls[0]?.body).not.toHaveProperty("host");
            expect(calls[0]?.body).not.toHaveProperty("engine");
            expect(calls[0]?.body).toMatchObject({ os: "windows" });
        });

        it("names the container engine `ic` stamped (HOST_ENGINE), so outages are told apart by engine", () => {
            process.env["HOST_ENGINE"] = "intentic";
            createAnnouncer({ ...config, hostLabel: "omen", hostPlatform: "windows" } as typeof config, logger).start();
            expect(calls[0]?.body).toMatchObject({ host: "omen", os: "windows", engine: "intentic" });
        });
    });

    /* THE HEARTBEAT (2026-10-05). Registered, it announces again about once an hour, so the platform's `lastSeenAt`
     * says the sandbox ran recently rather than when it first registered. */
    describe("heartbeat", () => {
        it("is silent for the better part of an hour after a 200, then announces again", async () => {
            createAnnouncer(config, logger).start();
            expect(requestMock).toHaveBeenCalledTimes(1);
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 0.85);
            expect(requestMock).toHaveBeenCalledTimes(1);
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 0.3);
            expect(requestMock).toHaveBeenCalledTimes(2);
        });

        it("logs a heartbeat that lands only when it is news", async () => {
            const info = jest.fn();
            createAnnouncer(config, { info, warn: jest.fn() } as unknown as Parameters<typeof createAnnouncer>[1]).start();
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 2.5);
            expect(requestMock.mock.calls.length).toBeGreaterThanOrEqual(3);
            expect(info).toHaveBeenCalledTimes(1);
        });

        it("tells every onAccepted listener of each accepted announce, the heartbeat's included, and none of a refused one", async () => {
            outcomes.push({ status: 200 }, { status: 404 }, { status: 200 });
            const announcer = createAnnouncer(config, logger);
            const heard: string[] = [];
            announcer.onAccepted(() => heard.push("usage"));
            const unheard = announcer.onAccepted(() => heard.push("gone"));
            announcer.start();
            await settle();
            expect(heard).toEqual(["usage", "gone"]);
            unheard();
            // The heartbeat is refused (404) and asked again two seconds on: three announces, two of them accepted.
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.2);
            expect(requestMock).toHaveBeenCalledTimes(3);
            expect(heard).toEqual(["usage", "gone", "usage"]);
        });

        it("ends for good on a deletion record, as a registration does", async () => {
            outcomes.push({ status: 200 }, { status: 410 });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.2);
            expect(announcer.status()).toMatchObject({ state: "rejected", reason: "deleted", retrying: false });
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
            expect(requestMock).toHaveBeenCalledTimes(2);
        });

        it("goes back to asking from the shortest wait when the platform has forgotten the sandbox", async () => {
            // No jitter, so the heartbeat lands on the hour exactly.
            const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
            outcomes.push({ status: 200 }, { status: 404 }, { status: 200 });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await advanceTimersByTimeAsync(HEARTBEAT_MS);
            expect(announcer.status()).toMatchObject({ state: "rejected", reason: "unknown", retrying: true });
            await advanceTimersByTimeAsync(2_000);
            expect(announcer.status().state).toBe("registered");
            expect(requestMock).toHaveBeenCalledTimes(3);
            random.mockRestore();
        });
    });

    it("retries a failed attempt with backoff, then waits for its heartbeat the moment it's acked", async () => {
        outcomes.push({ err: true }, { status: 200 });
        createAnnouncer(config, logger).start();
        expect(requestMock).toHaveBeenCalledTimes(1);

        // First retry backs off 2s, then acks and never fires again.
        await advanceTimersByTimeAsync(2_000);
        expect(requestMock).toHaveBeenCalledTimes(2);
        await advanceTimersByTimeAsync(120_000);
        expect(requestMock).toHaveBeenCalledTimes(2);
    });

    // A platform that is down, or that forgot this sandbox, comes back on its own time: the daemon never stops asking,
    // only slows to one attempt every five minutes once the first ten have passed.
    it("keeps asking a platform it cannot reach, five minutes apart after the fast window", async () => {
        failForever({ err: true });
        createAnnouncer(config, logger).start();
        await advanceTimersByTimeAsync(30 * 60_000);
        const at30 = requestMock.mock.calls.length;
        await advanceTimersByTimeAsync(5 * 60_000);
        expect(requestMock.mock.calls.length - at30).toBe(1);
        await advanceTimersByTimeAsync(5 * 60_000);
        expect(requestMock.mock.calls.length - at30).toBe(2);
    });

    it("cuts a platform that accepts the connection and never answers, and asks again", async () => {
        outcomes.push({ hang: true }, { status: 200 });
        const announcer = createAnnouncer(config, logger);
        announcer.start();
        await advanceTimersByTimeAsync(60_000);
        expect(announcer.status()).toMatchObject({ state: "unreachable", retrying: true });
        await advanceTimersByTimeAsync(2_000);
        expect(announcer.status().state).toBe("registered");
    });

    /* WHAT A STOP LEAVES BEHIND, which used to be the next attempt: stop() only cleared the pending timer, so an
     * announce already in flight scheduled the one after it when it answered, and a Reconnect after the stop started
     * the loop again. */
    describe("stop", () => {
        it("cuts the announce in flight and schedules nothing after it", async () => {
            outcomes.push({ hang: true });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            announcer.stop();
            // SAFETY: requestMock returns the FakeRequest it built, and this test made exactly one call.
            const request = requestMock.mock.results[0]?.value as FakeRequest | undefined;
            expect(request?.destroyedWith).toBeInstanceOf(Error);
            // The fake exchange ignores the signal and hangs into its idle cut, as a platform mid-answer might.
            await advanceTimersByTimeAsync(60_000 + 30 * 60_000);
            expect(requestMock).toHaveBeenCalledTimes(1);
            expect(announcer.status().state).toBe("pending");
        });

        it("ends the heartbeat's wait, and a Reconnect after it starts nothing", async () => {
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            announcer.stop();
            expect(jest.getTimerCount()).toBe(0);
            expect(await announcer.relink()).toEqual({ announce: { state: "registered", at: expect.any(Number) } });
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
            expect(requestMock).toHaveBeenCalledTimes(1);
        });
    });

    // A Reconnect pressed while the loop's own announce is in flight shares it; the verdict is then the Reconnect's to
    // act on. Both used to, so the failure was logged twice and the ladder climbed two rungs for one attempt.
    it("acts once on an announce a Reconnect shared with the loop", async () => {
        outcomes.push({ hang: true });
        const announcer = createAnnouncer(config, logger);
        announcer.start();
        const relinked = announcer.relink();
        await advanceTimersByTimeAsync(60_000);
        expect((await relinked).announce).toMatchObject({ state: "unreachable", retrying: true });
        expect(requestMock).toHaveBeenCalledTimes(1);
        // The shortest wait the Reconnect asked for, not the rung after it.
        await advanceTimersByTimeAsync(2_000);
        expect(requestMock).toHaveBeenCalledTimes(2);
    });

    // status() is what /health serves and ic's postflight/doctor read; each verdict below is a sentence a user actually
    // sees.
    describe("status", () => {
        it("is off until started: a headless run has nothing to register with", () => {
            expect(createAnnouncer(config, logger).status()).toEqual({ state: "off" });
        });

        it("reports registered after the ack, with the identity of the database that took it", async () => {
            outcomes.push({ status: 200, body: `{"ok":true,"identity":"a0028692-7cf2-4ef4-8429-86a98d60be8a"}` });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            expect(announcer.status()).toEqual({ state: "registered", identity: "a0028692-7cf2-4ef4-8429-86a98d60be8a", at: Date.now() });
        });

        it("hands on the platform's identity key from an accepted announce, and nothing from one that says none", async () => {
            const learned: string[] = [];
            outcomes.push({ status: 200, body: `{"ok":true,"identityKey":"-----BEGIN PUBLIC KEY-----\\nMCow\\n-----END PUBLIC KEY-----\\n"}` });
            const announcer = createAnnouncer(config, logger, { identityKey: (pem) => learned.push(pem) });
            announcer.start();
            await settle();
            expect(learned).toEqual(["-----BEGIN PUBLIC KEY-----\nMCow\n-----END PUBLIC KEY-----\n"]);
            expect(announcer.status()).toEqual({ state: "registered", at: Date.now() });
        });

        it("hands on the platform's hybrid identity key from an accepted announce", async () => {
            const learned: string[] = [];
            outcomes.push({ status: 200, body: `{"ok":true,"identityKeyPq":"AAAA"}` }, { status: 200, body: `{"ok":true}` });
            const announcer = createAnnouncer(config, logger, { identityKeyPq: (text) => learned.push(text) });
            announcer.start();
            await settle();
            await announcer.relink();
            expect(learned).toEqual(["AAAA"]);
        });

        // The machine that runs the sandbox opens it by the platform's own id with no network (platform-row.ts).
        it("hands on the platform's own id for the sandbox's row, and nothing from a platform too old to say it", async () => {
            const named: string[] = [];
            outcomes.push({ status: 200, body: `{"ok":true,"platformId":"cm1row"}` }, { status: 200, body: `{"ok":true}` });
            const announcer = createAnnouncer(config, logger, { platformId: (id) => named.push(id) });
            announcer.start();
            await settle();
            expect(named).toEqual(["cm1row"]);
        });

        // This build answers at a domain of its owner's, says so, and hears which (store/own-domain.ts).
        it("hands on the owner's domain or that there is none, and nothing from a platform too old to say", async () => {
            const named: Array<string | null> = [];
            outcomes.push({ status: 200, body: `{"ok":true,"ownDomain":"dev.acme.test"}` }, { status: 200, body: `{"ok":true,"ownDomain":null}` }, { status: 200, body: `{"ok":true}` });
            const announcer = createAnnouncer(config, logger, { ownDomain: (domain) => named.push(domain) });
            announcer.start();
            await settle();
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.1);
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.1);
            expect(calls).toHaveLength(3);
            expect(calls[0]?.body).toMatchObject({ ownDomains: true });
            expect(named).toEqual(["dev.acme.test", null]);
        });

        // The daemon keeps a copy of its name and logo and asks for them again only when this digest moves
        // (system/presentation/presentation-mirror.ts); a platform from before it sends none, and nothing is asked.
        it("hands on the digest of the sandbox's name and logo, and nothing from a platform too old to send it", async () => {
            const digests: string[] = [];
            outcomes.push({ status: 200, body: `{"ok":true,"presentationDigest":"02b432befa9d920e3ee21b6ef5d0a5e6"}` }, { status: 200, body: `{"ok":true}` });
            const announcer = createAnnouncer(config, logger, { presentationDigest: (digest) => digests.push(digest) });
            announcer.start();
            await settle();
            await advanceTimersByTimeAsync(HEARTBEAT_MS * 1.1);
            expect(calls.map((call) => call.path)).toEqual(["/sandbox/announce", "/sandbox/announce"]);
            expect(digests).toEqual(["02b432befa9d920e3ee21b6ef5d0a5e6"]);
        });

        it("hands on nothing from an announce the platform refused, whatever its body says", async () => {
            const digests: string[] = [];
            outcomes.push({ status: 409, body: `{"ok":true,"presentationDigest":"02b432befa9d920e3ee21b6ef5d0a5e6"}` });
            const announcer = createAnnouncer(config, logger, { presentationDigest: (digest) => digests.push(digest) });
            announcer.start();
            await settle();
            expect(digests).toEqual([]);
        });

        it("reports registered without an identity from a platform too old to send one", async () => {
            outcomes.push({ status: 200, body: `{"ok":true}` });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            expect(announcer.status()).toEqual({ state: "registered", at: Date.now() });
        });

        it("names a rejection with the platform's answer, still retrying", async () => {
            outcomes.push({ status: 409 }, { status: 200 });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            expect(announcer.status()).toEqual({
                state: "rejected",
                retrying: true,
                detail: "the platform answered HTTP 409 to this sandbox's registration",
                at: Date.now(),
            });
            // Retry succeeds; the verdict moves from rejected to registered.
            await advanceTimersByTimeAsync(2_000);
            expect(announcer.status().state).toBe("registered");
        });

        it("names a platform with no record of the sandbox, and keeps asking", async () => {
            failForever({ status: 404 });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            expect(announcer.status()).toEqual({
                state: "rejected",
                reason: "unknown",
                retrying: true,
                detail: "the platform has no record of this sandbox: if it lost track of it, open the app and press Reconnect",
                at: Date.now(),
            });
            // Every 2, 4, 8 and 16 seconds, then every 30 to the ten-minute mark (24 attempts), then 30s, 60s, 120s and
            // 240s apart on the way to the five-minute cap: 28 by the twentieth minute.
            await advanceTimersByTimeAsync(20 * 60_000);
            expect(requestMock).toHaveBeenCalledTimes(28);
        });

        it("stops at a deletion record, saying so: the one answer that ends the retrying", async () => {
            failForever({ status: 410 });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await settle();
            expect(announcer.status()).toEqual({
                state: "rejected",
                reason: "deleted",
                retrying: false,
                detail: "the platform says this sandbox was deleted: restore it from the trash in the app, or set up a new one",
                at: Date.now(),
            });
            await advanceTimersByTimeAsync(30 * 60_000);
            expect(requestMock).toHaveBeenCalledTimes(1);
        });

        it("stays retrying, with the last failure's why, long after the fast window", async () => {
            failForever({ err: true });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await advanceTimersByTimeAsync(20 * 60_000);
            expect(announcer.status()).toMatchObject({
                state: "unreachable",
                detail: "the platform could not be reached from inside the sandbox: boom",
                retrying: true,
            });
        });
    });

    // The owner's Reconnect (POST /platform/relink).
    describe("relink", () => {
        const adoption = { ticket: "at1.ticket", owner: "owner@example.com", name: "intentic", image: undefined };

        it("does nothing on a sandbox with no platform to register with", async () => {
            expect(await createAnnouncer(config, logger).relink()).toEqual({ announce: { state: "off" } });
            expect(requestMock).not.toHaveBeenCalled();
        });

        it("registers now, without waiting out the backoff", async () => {
            failForever({ err: true });
            const announcer = createAnnouncer(config, logger);
            announcer.start();
            await advanceTimersByTimeAsync(20 * 60_000);
            outcomes.length = 0;
            outcomes.push({ status: 200 });
            expect(await announcer.relink()).toEqual({ announce: { state: "registered", at: Date.now() } });
            expect(announcer.status().state).toBe("registered");
        });

        it("has a platform with no record of the sandbox adopt it, then registers", async () => {
            const adopted: object[] = [];
            const announcer = createAnnouncer(config, logger, { adopted: (sent) => adopted.push(sent) });
            failForever({ status: 404 });
            announcer.start();
            await settle();
            outcomes.length = 0;
            outcomes.push(
                { status: 404 },
                { status: 200, body: `{"ok":true,"sandboxId":"adopted"}` },
                { status: 200, body: `{"ok":true,"identity":"id-2"}` },
            );
            calls.length = 0;
            expect(await announcer.relink(adoption)).toEqual({
                announce: { state: "registered", identity: "id-2", at: Date.now() },
                adoption: { status: 200, detail: "adopted" },
            });
            // What the adoption sent the platform is the sandbox's copy of its name and logo once the platform took it.
            expect(adopted).toEqual([{ name: "intentic" }]);
            expect(calls.map((call) => call.path)).toEqual(["/sandbox/announce", "/sandbox/adopt", "/sandbox/announce"]);
            expect(calls[1]?.body).toEqual({
                ticket: "at1.ticket",
                grant: "ig1.grant",
                daemonUrl: "https://sandbox-x.intentic.dev",
                owner: "owner@example.com",
                version,
                name: "intentic",
            });
        });

        it("passes on the platform's refusal of the adoption, and keeps the registration's verdict", async () => {
            const adopted: object[] = [];
            const announcer = createAnnouncer(config, logger, { adopted: (sent) => adopted.push(sent) });
            failForever({ status: 404 });
            announcer.start();
            await settle();
            outcomes.length = 0;
            outcomes.push(
                { status: 404 },
                { status: 410, body: "error: this sandbox was deleted from intentic: restore it from the trash, or set up a new one" },
            );
            failForever({ status: 404 });
            const answer = await announcer.relink(adoption);
            expect(answer.adoption).toEqual({
                status: 410,
                detail: "this sandbox was deleted from intentic: restore it from the trash, or set up a new one",
            });
            expect(answer.announce).toMatchObject({ state: "rejected", reason: "unknown", retrying: true });
            // A refused adoption left the platform's row as it was, so what it sent is no copy of anything.
            expect(adopted).toEqual([]);
        });

        it("asks for no adoption when the platform knows the sandbox after all", async () => {
            const announcer = createAnnouncer(config, logger);
            outcomes.push({ status: 404 });
            announcer.start();
            await settle();
            outcomes.length = 0;
            outcomes.push({ status: 200 });
            calls.length = 0;
            expect(await announcer.relink(adoption)).toEqual({ announce: { state: "registered", at: Date.now() } });
            expect(calls.map((call) => call.path)).toEqual(["/sandbox/announce"]);
        });
    });
});
