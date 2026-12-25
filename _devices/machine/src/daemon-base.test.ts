import { credentialDigest, loopbackProof, PROOF_CHALLENGE_PARAM, PROOF_KEY_PARAM, proofKeyOf } from "@intentic/sandbox-contract/protocol/doors/loopback-proof";
import { localDaemonPort } from "@intentic/sandbox-run";
import { createDaemonBases, daemonIdOf, type DaemonTarget, type FetchImpl, PROMOTION_INTERVAL_MS, resolveDaemonBase } from "./daemon-base.js";

// Whether an answer on the derived loopback port is trusted with the sync token. The daemon is a fetch that answers as
// one on that port would, so no real port is bound.

// The URL's leading label is the daemon's 12-hex id, deriving the port to dial and the id /health answers.
const ID = "0738cd6b5027";
// The credential the caller is about to send, whose digest the real daemon keeps and a stranger on the port does not.
const TOKEN = "ist_sync-token";
const PUBLIC = `https://sandbox-${ID}.example.dev`;
const pairing: DaemonTarget = { sandboxId: `sandbox-${ID}-example-dev`, sandboxUrl: PUBLIC, syncToken: TOKEN };
const LOCAL = `http://127.0.0.1:${localDaemonPort(ID)}`;

// `answersAs` is the sandbox id the listener claims; `holds` the credential whose digest it keeps, so it can answer a
// challenge for that one alone (none: a daemon from before the proof, or a stranger echoing the id).
interface Listener {
    readonly answersAs?: string;
    readonly holds?: string;
}

const REAL: Listener = { answersAs: ID, holds: TOKEN };

// The loopback port as `listener` finds it at each ask: nobody there refuses the connection, "hang" accepts and never answers.
const loopback = (first: Listener | "hang" | undefined) => {
    const port = { listener: first, asked: [] as URL[] };
    const fetchImpl: FetchImpl = async (input, init) => {
        const url = new URL(String(input));
        port.asked.push(url);
        const { listener } = port;
        if (listener === "hang") {
            return await new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
            });
        }
        if (listener === undefined || url.origin !== LOCAL || url.pathname !== "/health") {
            throw new Error("ECONNREFUSED");
        }
        const digest = listener.holds === undefined ? undefined : credentialDigest(listener.holds);
        const proven = digest !== undefined && listener.answersAs !== undefined && url.searchParams.get(PROOF_KEY_PARAM) === proofKeyOf(digest);
        const proof = proven ? loopbackProof(digest, listener.answersAs, url.searchParams.get(PROOF_CHALLENGE_PARAM) ?? "") : undefined;
        return Response.json({ ok: true, sandboxId: listener.answersAs, proof });
    };
    return { port, fetchImpl };
};

// An unprovable candidate (a subdomain the owner chose, not a derived port) is worse than none.
test("reads the daemon's id off its public address, and refuses a label that is not one", () => {
    expect(daemonIdOf(PUBLIC)).toBe(ID);
    for (const label of ["myshop", "sandbox-myshop", "sandbox-0738cd6b502", "sandbox-0738cd6b50270"]) {
        expect(daemonIdOf(`https://${label}.example.com`), label).toBeUndefined();
    }
});

describe("resolveDaemonBase", () => {
    it("adopts the loopback daemon that proves it holds the credential about to be sent, asking it alone", async () => {
        const { port, fetchImpl } = loopback(REAL);
        expect(await resolveDaemonBase(`${PUBLIC}/`, TOKEN, fetchImpl)).toEqual({ base: LOCAL, local: true });
        expect(port.asked.map((url) => url.origin + url.pathname)).toEqual([`${LOCAL}/health`]);
    });

    // Anything on the port can echo the id, which /health hands every caller: another account's listener took the link
    // token this way, so the id alone wins nothing.
    it.each([
        ["names the sandbox but cannot prove it", { answersAs: ID }],
        ["holds a different credential", { answersAs: ID, holds: "ist_someone-else" }],
        ["answers as a different sandbox", { answersAs: "bce57bb9fe3b", holds: TOKEN }],
        ["names no sandbox", { holds: TOKEN }],
        ["is not there", undefined],
        ["accepts and never answers", "hang" as const],
    ])("takes the public address over a listener that %s", async (_why, listener) => {
        const { port, fetchImpl } = loopback(listener);
        expect(await resolveDaemonBase(`${PUBLIC}/`, TOKEN, fetchImpl)).toEqual({ base: PUBLIC, local: false });
        expect(port.asked).toHaveLength(1);
    });

    it("asks nothing with no credential to prove, no id to derive a port from, or a public address that is the shortcut", async () => {
        const { port, fetchImpl } = loopback(REAL);
        expect(await resolveDaemonBase(PUBLIC, undefined, fetchImpl)).toEqual({ base: PUBLIC, local: false });
        expect(await resolveDaemonBase("https://myshop.example.com", TOKEN, fetchImpl)).toEqual({ base: "https://myshop.example.com", local: false });
        expect(await resolveDaemonBase(LOCAL, TOKEN, fetchImpl)).toEqual({ base: LOCAL, local: false });
        expect(port.asked).toEqual([]);
    });

    // Each probe its own challenge, so an answer a stranger saw once cannot be played back to a later one.
    it("sends a fresh challenge every time, and names the credential only by its key", async () => {
        const { port, fetchImpl } = loopback(REAL);
        await resolveDaemonBase(PUBLIC, TOKEN, fetchImpl);
        await resolveDaemonBase(PUBLIC, TOKEN, fetchImpl);
        const [first, second] = port.asked.map((url) => url.searchParams);
        expect(first?.get(PROOF_CHALLENGE_PARAM)).toMatch(/^[0-9a-f]{64}$/);
        expect(first?.get(PROOF_CHALLENGE_PARAM)).not.toBe(second?.get(PROOF_CHALLENGE_PARAM));
        expect(first?.get(PROOF_KEY_PARAM)).toBe(proofKeyOf(credentialDigest(TOKEN)));
        expect(port.asked.join("\n")).not.toContain(TOKEN);
        expect(port.asked.join("\n")).not.toContain(credentialDigest(TOKEN));
    });
});

// The cache lets the watcher re-resolve on its tick cadence without probing every time.
describe("createDaemonBases", () => {
    const bases = (first: Listener | undefined) => {
        const { port, fetchImpl } = loopback(first);
        const clock = { now: 0 };
        return { port, clock, held: createDaemonBases(() => undefined, fetchImpl, () => clock.now) };
    };

    it("holds a loopback verdict past any interval, until the dialler reports it dead, then demotes at the next ask", async () => {
        const { port, clock, held } = bases(REAL);
        expect(await held.resolve(pairing)).toBe(LOCAL);
        clock.now = PROMOTION_INTERVAL_MS * 10;
        expect(await held.resolve(pairing)).toBe(LOCAL);
        expect(port.asked).toHaveLength(1);

        port.listener = undefined;
        held.failed(pairing.sandboxId);
        expect(await held.resolve(pairing)).toBe(PUBLIC);
    });

    // A container starting after the watcher: nothing else re-asks, so without the interval the pairing stays public.
    it("holds a fallback for the interval, a reported failure included, then promotes once the container is there", async () => {
        const { port, clock, held } = bases(undefined);
        expect(await held.resolve(pairing)).toBe(PUBLIC);
        port.listener = REAL;
        held.failed(pairing.sandboxId);
        clock.now = PROMOTION_INTERVAL_MS - 1;
        expect(await held.resolve(pairing)).toBe(PUBLIC);
        expect(port.asked).toHaveLength(1);
        clock.now = PROMOTION_INTERVAL_MS;
        expect(await held.resolve(pairing)).toBe(LOCAL);
    });

    it("keeps a verdict per sandbox", async () => {
        const { held } = bases(REAL);
        const other: DaemonTarget = { sandboxId: "sandbox-bce57bb9fe3b-example-dev", sandboxUrl: "https://sandbox-bce57bb9fe3b.example.dev", syncToken: TOKEN };
        expect(await held.resolve(pairing)).toBe(LOCAL);
        expect(await held.resolve(other)).toBe(other.sandboxUrl);
    });
});
