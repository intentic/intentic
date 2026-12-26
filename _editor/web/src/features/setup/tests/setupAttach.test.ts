import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { normalizeDaemonUrl } from "../../../lib/daemonUrl";
import { type AttachOutcome, ownAddressProblem, probeDaemon } from "../setupAttach";

afterEach(() => {
    unstubAllGlobals();
});

test.each<[string, string | undefined]>([
    [`  sandbox.example.com  `, `https://sandbox.example.com`],
    [`https://sandbox.example.com/?tab=chat#top`, `https://sandbox.example.com`],
    // A path prefix survives: the sandbox may sit under a subpath on the user's own reverse proxy.
    [`https://example.com/sandbox/`, `https://example.com/sandbox`],
    // The app is HTTPS, so the browser would block calls to these.
    [`http://sandbox.example.com`, undefined],
    [`localhost:8787`, undefined],
    [`not a domain`, undefined],
    [``, undefined],
])(`reads the address %p as %p`, (typed, url) => {
    expect(normalizeDaemonUrl(typed)).toBe(url);
});

// Typing this row's own minted hostname here probes as `unreachable`, which sends the reader checking DNS. Any other
// under our zone goes to the probe: it may be a sandbox this account already runs, one the platform lost track of.
test.each([
    [`https://SANDBOX-AC1D5035E930.sbx.intentic.dev/`, true],
    [`https://sandbox-226b69d04ad0.sbx.intentic.dev/`, false],
    [`sandbox-ac1d5035e930.sbx.intentic.dev.example.com`, false],
    [``, false],
])(`names %p as the address minted for this row: %p`, (typed, own) => {
    expect(ownAddressProblem(typed, `sandbox-ac1d5035e930.sbx.intentic.dev`) !== undefined).toBe(own);
    expect(ownAddressProblem(typed, undefined)).toBeUndefined();
});

type Answer = { status: number; body?: unknown };

// The daemon's two doors as they answer; one left out does not answer at all. Every request asked is recorded.
const stubDaemon = (health?: Answer, environment?: Answer) => {
    const calls: { connect: string | null; bounded: boolean }[] = [];
    const answers: Record<string, Answer | undefined> = { "/health": health, "/environment": environment };
    stubGlobal(`fetch`, async (url: string, init?: RequestInit) => {
        calls.push({ connect: new Headers(init?.headers).get(`x-intentic-connect`), bounded: init?.signal instanceof AbortSignal });
        const answer = answers[new URL(url).pathname];
        if (answer === undefined) {
            throw new TypeError(`Failed to fetch`);
        }
        return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
    });
    return calls;
};
const probe = () => probeDaemon({ daemonUrl: `https://sandbox.example.com`, idToken: `id-tok`, connectToken: `connect-tok` });

test(`a healthy daemon that lets the caller in is ok; the connect token rides the bind alone, and neither request can hang`, async () => {
    const calls = stubDaemon({ status: 200 }, { status: 200 });
    expect(await probe()).toEqual({ kind: `ok` });
    expect(calls).toEqual([
        { connect: null, bounded: true },
        { connect: `connect-tok`, bounded: true },
    ]);
});

test.each<[string, Answer | undefined, Answer | undefined, AttachOutcome]>([
    [`nothing answering (DNS, TLS, CORS)`, undefined, undefined, { kind: `unreachable` }],
    // Cloudflare's answer for a sandbox whose container is gone: the edge is up, the origin is not.
    [`a tunnel with no sandbox behind it`, { status: 530 }, undefined, { kind: `no-origin`, status: 530 }],
    [`a daemon nobody has claimed`, { status: 200 }, { status: 401, body: { error: `unauthorized` } }, { kind: `needs-token` }],
    [`a daemon of another account, in its own words`, { status: 200 }, { status: 403, body: { error: `registered to someone@else.com` } }, { kind: `denied`, message: `registered to someone@else.com` }],
    [`a website on that domain`, { status: 404 }, undefined, { kind: `rejected`, message: expect.stringContaining(`404`) }],
])(`tells apart %s`, async (_case, health, environment, outcome) => {
    stubDaemon(health, environment);
    expect(await probe()).toEqual(outcome);
});

// One means "wrong address", the other "something is there but silent": different next steps.
test(`a hang is a timeout, not the nothing-answered case`, async () => {
    stubGlobal(`fetch`, () => Promise.reject(new DOMException(`signal timed out`, `TimeoutError`)));
    expect(await probe()).toEqual({ kind: `timeout` });
});
