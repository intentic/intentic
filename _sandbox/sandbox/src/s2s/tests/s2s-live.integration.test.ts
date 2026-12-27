import { sandboxContract } from "@intentic/sandbox-contract";
import { type LiveFrame, type LiveSignal, S2sContactSchema, type S2sGrantsInput, type S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import type { Caller } from "../../auth/auth.js";
import { errorCode } from "../../harness/route-client.testing.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// A CALL BETWEEN THREE SANDBOXES over HTTP, each asked by the client a browser has: the ring and the offer in it, the streams
// that stay open for as long as somebody sits there, signals between two who are not each other's contacts, and the line
// every conversation is left with. Who may ring, answer and listen is held to the contact's own scope. What the hub itself
// decides, by the clock, is live/live-calls.test.ts.

const MAX = "max@acme.test";
const VIC = "vic@acme.test";
const ownerOf = (name: string): string => `owner@${name}.test`;
const roster = (name: string) => ({
    [ownerOf(name)]: { email: ownerOf(name), tier: "owner", name: `Owner of ${name}` } satisfies Caller,
    [MAX]: { email: MAX, tier: "maintainer" } satisfies Caller,
    [VIC]: { email: VIC, tier: "viewer" } satisfies Caller,
});

let open: { close: () => Promise<void> | void }[] = [];
afterEach(async () => {
    await Promise.all(open.toReversed().map((made) => made.close()));
    open = [];
});

const daemon = async (name: string): Promise<S2sDaemon> => {
    const made = await s2sDaemon(name, { roster: roster(name) });
    open.push(made);
    return made;
};

// `from` and `to` as each other's contact, and what each calls the other.
const pair = async (from: S2sDaemon, to: S2sDaemon, grants: S2sGrantsInput = {}): Promise<{ readonly there: string; readonly back: string }> => {
    const there = S2sContactSchema.parse((await from.http(from.owner, "POST", "/s2s/contacts", { address: to.host, grants: {} })).body).id;
    const asking = async () => (await to.s2s.contacts.list()).find((row) => row.address === from.host);
    await until("the request is filed", async () => (await asking()) !== undefined);
    const back = (await asking())?.id ?? "";
    await to.http(to.owner, "POST", `/s2s/contacts/${back}/accept`, { grants });
    await until("the accept is heard", async () => (await from.s2s.contacts.get(there))?.state === "accepted");
    return { there, back };
};

// The editor's own client, as `as` (the bearer middleware's place is the harness's `x-test-as`).
const editor = (made: S2sDaemon, as: string): ContractRouterClient<typeof sandboxContract>["liveCalls"] => {
    const client: ContractRouterClient<typeof sandboxContract> = createORPCClient(new OpenAPILink(sandboxContract, { url: `http://${made.host}`, headers: { "x-test-as": as }, fetch }));
    return client.liveCalls;
};

// A browser in the call, reading its stream until it closes.
const seated = async (asking: ReturnType<typeof editor>, id: string, seat: string) => {
    const frames: LiveFrame[] = [];
    const closing = new AbortController();
    const stream = await asking.watch({ id, seat }, { signal: closing.signal });
    const reading = (async () => {
        try {
            for await (const frame of stream) {
                frames.push(frame);
            }
        } catch (error) {
            if (!closing.signal.aborted) {
                throw error;
            }
        }
    })();
    const made = {
        frames,
        signals: (): LiveSignal[] => frames.flatMap((frame) => (frame.kind === "signals" ? frame.signals : [])),
        names: (): string[] => {
            const last = frames.findLast((frame) => frame.kind === "call");
            return last?.kind === "call" ? last.call.seats.filter((each) => each.state === "in").map((each) => each.name ?? "") : [];
        },
        over: () => frames.some((frame) => frame.kind === "ended"),
        close: async () => {
            closing.abort();
            await reading;
        },
    };
    open.push(made);
    return made;
};

const ringing = async (asking: ReturnType<typeof editor>) => {
    await until("it rings", async () => (await asking.list()).calls.some((call) => call.ring !== undefined));
    const call = (await asking.list()).calls.find((each) => each.ring !== undefined);
    if (call?.ring === undefined) {
        throw new Error("it stopped ringing");
    }
    return { call, ring: call.ring };
};
const linesOf = async (made: S2sDaemon): Promise<S2sThreadMessage[]> => (await made.s2s.threads.list()).flatMap((thread) => thread.messages as unknown as S2sThreadMessage[]).filter((message) => message.kind === "call");

test("three sandboxes in one call, two of which know only the third", async () => {
    const [a, b, c] = await Promise.all([daemon("a"), daemon("b"), daemon("c")]);
    const [ab, ac] = await Promise.all([pair(a, b), pair(a, c)]);
    const host = editor(a, a.owner);
    const bob = editor(b, b.owner);
    const cyn = editor(c, MAX);

    expect(await host.ice({ contact: ab.there })).toMatchObject({ relay: false, iceServers: [expect.objectContaining({ urls: expect.any(Array) })] });
    const made = await host.start({ ring: [{ contact: ab.there, sdp: "offer to b" }, { contact: ac.there, sdp: "offer to c" }], video: true });
    const at = await seated(host, made.call.id, made.seat);

    // Each reads the caller's offer in the ring, and no address of anybody's.
    const atB = await ringing(bob);
    expect(atB.call).toMatchObject({ by: "Owner of a", contact: ab.back, video: true, host: false });
    expect(atB.ring.signals).toEqual([{ kind: "offer", from: made.seat, to: atB.ring.seat, seq: 0, sdp: "offer to b" }]);
    expect(JSON.stringify(atB.call)).not.toContain("@");

    const answering = (await bob.join({ id: made.call.id, seat: atB.ring.seat, signals: [{ kind: "answer", from: atB.ring.seat, to: made.seat, seq: 0, of: 0, sdp: "answer of b" }] })).seat;
    const inB = await seated(bob, made.call.id, answering);
    await until("the answer is back", () => at.signals().some((signal) => signal.kind === "answer" && signal.sdp === "answer of b"));
    expect((await bob.list()).calls[0]?.ring).toBeUndefined();

    const atC = await ringing(cyn);
    const late = await cyn.join({ id: made.call.id, seat: atC.ring.seat, signals: [] });
    const inC = await seated(cyn, made.call.id, late.seat);
    await cyn.signal({ id: made.call.id, seat: late.seat, signals: [{ kind: "offer", from: late.seat, to: answering, seq: 0, sdp: "c to b" }] });
    await until("b has c's offer", () => inB.signals().some((signal) => signal.kind === "offer" && signal.sdp === "c to b"));
    await until("everybody sees everybody", () => [at, inB, inC].every((window) => window.names().length === 3));
    expect(inB.names()).toEqual(["Owner of a", "Owner of b", "max"]);

    await bob.leave({ id: made.call.id, seat: answering });
    await until("b is gone for c", () => inC.names().length === 2);
    await host.leave({ id: made.call.id, seat: made.seat });
    await until("over for all", () => at.over() && inC.over());
    expect((await cyn.list()).calls).toEqual([]);

    await until("a line in every conversation", async () => (await linesOf(a)).length === 2 && (await linesOf(b)).length === 1 && (await linesOf(c)).length === 1);
    expect((await linesOf(c))[0]).toMatchObject({ direction: "in", read: true, call: { outcome: "answered", video: true, people: 3, by: "Owner of a" } });
});

test("who may ring, answer and listen is who may use the contact", async () => {
    const [a, b] = await Promise.all([daemon("a"), daemon("b")]);
    const { there } = await pair(a, b);
    // A viewer uses no contact of the sandbox's: they neither call it nor see that it calls.
    expect(await errorCode(editor(a, VIC).start({ ring: [{ contact: there }], video: false }))).toBe("NOT_FOUND");
    const made = await editor(a, MAX).start({ ring: [{ contact: there }], video: false });
    const { call, ring } = await ringing(editor(b, MAX));
    const viewer = editor(b, VIC);
    expect((await viewer.list()).calls).toEqual([]);
    expect(await errorCode(viewer.join({ id: call.id, seat: ring.seat }))).toBe("NOT_FOUND");
    expect(await errorCode(viewer.decline({ id: call.id }))).toBe("NOT_FOUND");
    // A turn is nobody who could speak, whomever it acts for, and nobody at all is nobody.
    expect((await a.http(undefined, "POST", "/s2s/live-calls", { ring: [{ contact: there }], video: false })).status).toBe(403);
    // Another's seat is neither read nor spoken from, by the owner either.
    const owner = editor(a, a.owner);
    expect(await errorCode(owner.watch({ id: made.call.id, seat: made.seat }))).toBe("NOT_FOUND");
    expect(await errorCode(owner.signal({ id: made.call.id, seat: made.seat, signals: [{ kind: "restart", from: made.seat, to: ring.seat, seq: 0 }] }))).toBe("NOT_FOUND");
    await owner.leave({ id: made.call.id, seat: made.seat });
    expect((await owner.list()).calls).toHaveLength(1);

    await editor(b, b.owner).decline({ id: call.id });
    await until("both say so", async () => (await linesOf(a)).length === 1 && (await linesOf(b)).length === 1);
    expect([...(await linesOf(a)), ...(await linesOf(b))].map((line) => line.call?.outcome)).toEqual(["declined", "declined"]);
});

test("a call that never got through waits like a message, and is missed when it arrives", async () => {
    const [a, b] = await Promise.all([daemon("a"), daemon("b")]);
    const { there } = await pair(a, b, { wake: true });
    await until("a holds b's wake secret", async () => (await a.s2s.secrets.theirs(there)) !== undefined);
    const asking = editor(a, a.owner);
    let knocked = 0;
    // Asleep behind an edge that has nobody to start it, until the letter comes.
    a.intercept = (url) => {
        knocked += url.includes("/s2s/inbox?wake=") ? 1 : 0;
        return url.startsWith(`http://${b.host}`) ? new Response("asleep", { status: 503 }) : undefined;
    };
    const made = await asking.start({ ring: [{ contact: there }], video: false });
    const window = await seated(asking, made.call.id, made.seat);
    await until("its sandbox is knocked on", () => knocked > 0);
    a.intercept = undefined;
    await window.close();
    await asking.leave({ id: made.call.id, seat: made.seat });
    await until("word of it arrives", async () => (await linesOf(b)).length > 0);
    expect((await linesOf(b))[0]).toMatchObject({ read: false, call: { outcome: "missed", by: "Owner of a" } });
});
