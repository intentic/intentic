import type { SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import { netdProbeOf, probeNetd, type Settled } from "./probes";

// What the two probes of a sandbox's address establish. The readable one decides whenever it can; the opaque one only
// says whether an unreadable failure was this browser's network.

const response = (status: number, over: Partial<Extract<Settled, { kind: "response" }>> = {}): Settled => ({
    kind: `response`,
    status,
    verdict: null,
    vitals: undefined,
    ...over,
});

const VITALS: SandboxVitals = { node: `up`, lagMs: 4200, restarts: 0, uptimeS: 90, pressure: { cpu: 91.5, memory: 3, io: 0 } };

it.each([
    { said: `vitals`, readable: response(200, { vitals: VITALS }), opaque: `answered`, found: { kind: `vitals`, vitals: VITALS } },
    // An older sandbox answering 200 with something that is not vitals.
    { said: `200 without them`, readable: response(200), opaque: `answered`, found: { kind: `answered` } },
    { said: `the edge's verdict`, readable: response(502, { verdict: `no-tunnel` }), opaque: `answered`, found: { kind: `edge`, verdict: `no-tunnel` } },
    { said: `a 502 that isn't the edge's`, readable: response(502, { verdict: `teapot` }), opaque: `answered`, found: { kind: `answered` } },
    { said: `netd's own 503`, readable: response(503), opaque: `answered`, found: { kind: `restarting` } },
    { said: `nothing in time`, readable: { kind: `timeout` }, opaque: `timeout`, found: { kind: `silent` } },
    // An unreadable failure: whether it was this browser's network is the opaque probe's to say.
    { said: `an error, the opaque probe answered`, readable: { kind: `error` }, opaque: `answered`, found: { kind: `answered` } },
    { said: `an error, the opaque probe ran out of time`, readable: { kind: `error` }, opaque: `timeout`, found: { kind: `silent` } },
    { said: `an error on both`, readable: { kind: `error` }, opaque: `error`, found: { kind: `unreachable` } },
] as const)(`reads $said as $found.kind`, ({ readable, opaque, found }) => {
    expect(netdProbeOf(readable, opaque)).toEqual(found);
});

describe(`probeNetd`, () => {
    it(`asks the vitals route and the health route of the address it is given, with no credential`, async () => {
        const asked: { url: string; init: RequestInit | undefined }[] = [];
        const fetchImpl = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            asked.push({ url: String(url), init });
            return new Response(JSON.stringify(VITALS), { status: 200, headers: { "content-type": `application/json` } });
        };
        expect(await probeNetd(`https://sandbox-3c469e9d6c58.sbx.intentic.dev/`, fetchImpl)).toEqual({ kind: `vitals`, vitals: VITALS });
        expect(asked.map((each) => each.url).toSorted()).toEqual([
            `https://sandbox-3c469e9d6c58.sbx.intentic.dev/health`,
            `https://sandbox-3c469e9d6c58.sbx.intentic.dev/system/vitals`,
        ]);
        expect(asked.find((each) => each.url.endsWith(`/health`))?.init?.mode).toBe(`no-cors`);
        expect(asked.every((each) => each.init?.credentials === undefined && each.init?.headers === undefined)).toBe(true);
    });

    it(`reads a fetch that throws as this browser's network when the opaque probe fails too`, async () => {
        const fetchImpl = async (): Promise<Response> => {
            throw new TypeError(`Failed to fetch`);
        };
        expect(await probeNetd(`https://sandbox-3c469e9d6c58.sbx.intentic.dev`, fetchImpl)).toEqual({ kind: `unreachable` });
    });
});
