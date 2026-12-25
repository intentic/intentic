import { EventEmitter } from "node:events";
import { stubGlobal, unstubAllGlobals, stubEnv, unstubAllEnvs, advanceTimersByTimeAsync } from "@intentic/testing/bun";

// The platform post, mocked like announce.test.ts: every post succeeds and is recorded, since what matters is what gets
// reported.
const posted: Array<{ path: string; body: unknown }> = [];
const requestMock = jest.fn((url: URL, _opts: unknown, cb: (res: { statusCode: number; resume: () => void }) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: (payload: string) => void; setTimeout: () => unknown };
    // Every platform exchange arms an idle cut (platform-client.ts); this one answers at once, so it never fires.
    req.setTimeout = () => req;
    req.end = (payload: string) => {
        posted.push({ path: url.pathname, body: JSON.parse(payload) as unknown });
        cb({ statusCode: 200, resume: () => {} });
    };
    return req;
});
jest.doMock("node:https", () => ({ request: (...args: unknown[]) => requestMock(...(args as Parameters<typeof requestMock>)) }));

const { createReachReporter, probeSelf } = await import("./reach-report.js");
const { sandboxIdFromToken } = await import("@intentic/sandbox-contract/tunnel-ids");
const { readCgroup } = await import("../resources/cgroup.js");
const { resetSealedEnvForTests } = await import("../../seams/sealed-env.js");

// A cgroup with no files: the reading settles in microtasks, never on disk I/O the fake clock cannot drain.
const noCgroup = () => readCgroup(async () => undefined);

const PUBLIC_URL = "https://sandbox-abc.sbx.test";
const config = {
    platform: { url: "https://platform.test" },
    sandbox: { publicUrl: PUBLIC_URL },
    // The id /health has to match is derived from this token, so the probe proves it reached itself.
    connectToken: "tok",
} as unknown as Parameters<typeof createReachReporter>[0];
const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn() } as unknown as Parameters<typeof createReachReporter>[1];
// What the reporter expects its own /health to answer with, derived from the token exactly as the daemon does.
const OWN_ID = sandboxIdFromToken("tok");

const makeReporter = () => createReachReporter(config, logger, undefined, noCgroup);

// Drains the several-awaits-deep post→probe→body chain without moving the clock.
const settle = async (): Promise<void> => {
    await advanceTimersByTimeAsync(0);
};

beforeEach(() => {
    jest.useFakeTimers();
    posted.length = 0;
    requestMock.mockClear();
});
afterEach(() => {
    jest.useRealTimers();
    unstubAllGlobals();
    unstubAllEnvs();
    resetSealedEnvForTests();
});

// The only check that the sandbox's public address actually answers; every failure it can name surfaces on the setup
// page.
describe("probeSelf", () => {
    it("refuses a healthy answer that belongs to a different sandbox", async () => {
        stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true, sandboxId: "someone-else" }), { status: 200 }));
        expect((await probeSelf(PUBLIC_URL, "abc")).ok).toBe(false);
    });
});

describe("createReachReporter", () => {
    it("says it is checking before it knows, then reports the verdict and goes quiet", async () => {
        stubGlobal("fetch", async () => new Response(JSON.stringify({ sandboxId: OWN_ID }), { status: 200 }));
        const reporter = makeReporter();
        reporter.start({ by: "tunnel" });
        await settle();

        expect(posted.map((post) => (post.body as { reach: string }).reach)).toEqual(["checking", "reachable"]);
        expect(posted.every((post) => post.path === "/sandbox/boot-report")).toBe(true);
        expect(reporter.status().state).toBe("reachable");

        await advanceTimersByTimeAsync(120_000);
        expect(posted).toHaveLength(2);
    });

    it("stops retrying after the give-up window, keeping the last reason", async () => {
        stubGlobal("fetch", async () => new Response("nope", { status: 404 }));
        const reporter = makeReporter();
        reporter.start({ by: "tunnel" });
        await advanceTimersByTimeAsync(10 * 60_000);
        const settled = posted.length;

        expect(reporter.status().state).toBe("unreachable");
        expect(reporter.status().retrying).toBe(false);
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(posted).toHaveLength(settled);
    });

    /* 2026-12-15: the dev ingress crash-looped for longer than the give-up window. Once it was back the address answered,
     * but the verdict stayed "unreachable, not retrying" and the editor kept its warning until the sandbox restarted. */
    it("probes again when the tunnel comes up after it gave up, and reports the address reachable", async () => {
        let answering = false;
        stubGlobal("fetch", async () =>
            answering ? new Response(JSON.stringify({ sandboxId: OWN_ID }), { status: 200 }) : new Response("error code: 502", { status: 502 }),
        );
        const reporter = makeReporter();
        reporter.start({ by: "tunnel" });
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(reporter.status()).toMatchObject({ state: "unreachable", retrying: false });

        answering = true;
        reporter.tunnelUp();
        await settle();

        expect(reporter.status().state).toBe("reachable");
        expect(posted.slice(-2).map((post) => (post.body as { reach: string }).reach)).toEqual(["checking", "reachable"]);
    });

    it("probes at once when the tunnel comes up between misses, rather than at the end of the wait", async () => {
        let answering = false;
        const probe = jest.fn(async () =>
            answering ? new Response(JSON.stringify({ sandboxId: OWN_ID }), { status: 200 }) : new Response("nope", { status: 502 }),
        );
        stubGlobal("fetch", probe);
        const reporter = makeReporter();
        reporter.start({ by: "tunnel" });
        await settle();
        expect(reporter.status().state).toBe("unreachable");

        answering = true;
        reporter.tunnelUp();
        await settle();

        expect(probe).toHaveBeenCalledTimes(2);
        expect(reporter.status().state).toBe("reachable");
        // The superseded loop's wait ends with its signal and schedules nothing more.
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(probe).toHaveBeenCalledTimes(2);
    });

    it("leaves a proved, a pending, a refused or a stopped verdict alone when the tunnel comes up", async () => {
        const probe = jest.fn(async () => new Response(JSON.stringify({ sandboxId: OWN_ID }), { status: 200 }));
        stubGlobal("fetch", probe);
        const proved = makeReporter();
        proved.start({ by: "tunnel" });
        await settle();
        proved.tunnelUp();
        await settle();
        expect(probe).toHaveBeenCalledTimes(1);

        const unstarted = makeReporter();
        unstarted.tunnelUp();
        const refused = makeReporter();
        refused.start({ by: "loopback", reason: "no INGRESS_URL, so there is no edge to dial" });
        refused.tunnelUp();
        await settle();
        expect(unstarted.status()).toEqual({ state: "off" });
        expect(refused.status()).toMatchObject({ state: "unreachable", retrying: false });

        stubGlobal("fetch", async () => new Response("nope", { status: 502 }));
        const stopped = makeReporter();
        stopped.start({ by: "tunnel" });
        await settle();
        stopped.stop();
        stopped.tunnelUp();
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(stopped.status().state).toBe("unreachable");
        expect(probe).toHaveBeenCalledTimes(1);
    });

    it("cuts the probe in flight at a stop, and reports and schedules nothing after it", async () => {
        const signals: AbortSignal[] = [];
        // A tunnel that accepts the connection and never answers: only an abort ends this probe.
        stubGlobal("fetch", (_url: string, init: { signal: AbortSignal }) => {
            signals.push(init.signal);
            return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
        });
        const reporter = makeReporter();
        reporter.start({ by: "tunnel" });
        await settle();
        expect(signals).toHaveLength(1);

        reporter.stop();
        expect(signals[0]?.aborted).toBe(true);
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(signals).toHaveLength(1);
        expect(posted.map((post) => post.body)).toEqual([expect.objectContaining({ reach: "checking" })]);
        expect(reporter.status().state).toBe("checking");
    });

    /* A container told a public name but given nothing to dial with. */
    it("settles at once when the daemon dials no edge, naming why and probing nothing", async () => {
        const probe = jest.fn(async () => new Response(JSON.stringify({ sandboxId: OWN_ID }), { status: 200 }));
        stubGlobal("fetch", probe);
        const reporter = makeReporter();

        reporter.start({ by: "loopback", reason: "no INGRESS_URL, so there is no edge to dial" });
        await settle();

        expect(probe).not.toHaveBeenCalled();
        // The reason travels: it is the one sentence that tells somebody what to do about it.
        expect(reporter.status()).toMatchObject({ state: "unreachable", retrying: false, detail: expect.stringContaining("no edge to dial") });
        // Told once. Waiting is not a strategy here, so neither is re-reporting.
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(posted.map((post) => post.body)).toEqual([expect.objectContaining({ reach: "unreachable", retrying: false })]);
    });

    // Drift rides the same report that still gets through when the tunnel itself is down.
    it("names the env a drifted container is missing, on the same post as the verdict", async () => {
        stubEnv("SANDBOX_PUBLIC_URL", PUBLIC_URL);
        stubEnv("SANDBOX_GRANT", "");
        stubEnv("INGRESS_URL", "");
        const reporter = makeReporter();

        reporter.start({ by: "loopback", reason: "no INGRESS_URL, so there is no edge to dial" });
        await settle();

        const [drift] = posted.map((post) => (post.body as { drift?: { key: string; missing: string[] }[] }).drift);
        expect(drift).toEqual([expect.objectContaining({ key: "reachability", missing: ["SANDBOX_GRANT", "INGRESS_URL"] })]);
    });
});
