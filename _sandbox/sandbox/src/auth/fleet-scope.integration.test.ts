import type { ContractRouterClient } from "@orpc/contract";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { sandboxContract } from "@intentic/sandbox-contract";

import { createApp } from "../app.js";
import { clientFor, errorCode, proven, rejectForbidden } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryAreasStore } from "../harness/route-stores.testing.js";
import { runAgentTurn } from "../harness/route-turns.testing.js";

// A guest over the daemon's own HTTP surface: it drives its own conversations through the cards its areas reach and is
// shown nothing else. The rules are fleet-scope.test.ts and roles/role-reach.test.ts; what is pinned here is
// that every route a guest may reach applies them, reading the verified caller and never the body.

const board = (): {
    readonly client: ContractRouterClient<typeof sandboxContract>;
    readonly actAs: (email: string, role?: MemberTier, areas?: readonly string[]) => void;
} => {
    let caller = proven(`ada@example.com`, `owner`);
    const app = createApp(
        services({
            auth: { authorize: async () => caller, authorizeOwner: rejectForbidden },
            ownerEmail: async () => `ada@example.com`,
            members: {
                list: async () => [{ email: `dee@example.com`, tier: `guest`, areas: [`support`] }],
                add: async () => {},
                remove: async () => {},
            },
            areas: memoryAreasStore([
                { id: `support`, folders: [`support`] },
                { id: `sales`, folders: [`sales`] },
            ]),
        }),
    );
    return {
        client: clientFor(app, { bearer: `member` }),
        actAs: (email, role = `owner`, areas) => {
            caller = proven(email, role, [`google`], areas);
        },
    };
};

// The owner writes two cards, one homed in each area, and opens a conversation; the guest is fenced to one of those
// areas, which is what hands it that card and nothing of the owner's work.
const seeded = async (): Promise<ReturnType<typeof board>> => {
    const b = board();
    await b.client.roles.save({ id: `support`, capabilities: [], workspace: { startIn: `support` } });
    await b.client.roles.save({ id: `sales`, capabilities: [], workspace: { startIn: `sales` } });
    await runAgentTurn(b.client, { prompt: "owner's work", conversationId: "owners", isolated: true });
    b.actAs(`dee@example.com`, `guest`, [`support`]);
    return b;
};

test("a guest's roster is its own conversations, with no held wakes; the owner's stays out of get and transcript", async () => {
    const { client } = await seeded();
    expect(await client.agents.list()).toMatchObject({ agents: [], held: [] });
    expect(await errorCode(client.agents.get({ id: "owners" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.transcript({ id: "owners" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.rename({ id: "owners", title: "mine now" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.archive({ ids: ["owners"] }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agent.pick({ conversationId: "owners", agent: "codex", harness: "native" }))).toBe("FORBIDDEN");
});

test("a guest speaks only through a card its areas reach, and then owns what it starts", async () => {
    const { client } = await seeded();
    expect(await errorCode(client.agent.run({ prompt: "hi", conversationId: "d1", isolated: true }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agent.run({ prompt: "hi", conversationId: "d1", isolated: true, actsAs: "sales" }))).toBe("FORBIDDEN");
    // The owner's conversation is not the guest's to continue, whatever card it wears.
    expect(await errorCode(client.agent.run({ prompt: "hi", conversationId: "owners", isolated: true, actsAs: "support" }))).toBe("FORBIDDEN");

    await runAgentTurn(client, { prompt: "hi", conversationId: "d1", isolated: true, actsAs: "support" });
    const { agents } = await client.agents.list();
    expect(agents.map((agent) => agent.id)).toEqual(["d1"]);
    expect(agents[0]?.owner).toMatchObject({ email: "dee@example.com" });
    expect(await client.agents.get({ id: "d1" })).toMatchObject({ id: "d1" });
    expect(await client.agents.transcript({ id: "d1" })).toMatchObject({ messages: expect.any(Array) });
});

test("a guest is shown the cards its areas reach and no other", async () => {
    const { client, actAs } = await seeded();
    expect((await client.roles.list()).roles.map((card) => card.id)).toEqual(["support"]);
    actAs(`ada@example.com`, `owner`);
    expect((await client.roles.list()).roles.map((card) => card.id)).toEqual(["support", "sales"]);
});

// The fence the conversation was born with has to ride its summary, since that is the object the board filters: a
// fenced reader whose own work carried no areas would be shown an empty board and no reason for it.
test("a fenced member sees work born behind their own fence, and not work born unfenced", async () => {
    const { client, actAs } = await seeded();
    actAs(`fay@example.com`, `collaborator`, [`support`]);
    await runAgentTurn(client, { prompt: "mine", conversationId: "f1", isolated: true });
    expect((await client.agents.list()).agents.map((agent) => agent.id)).toEqual(["f1"]);

    // Wider than they hold: the owner's conversation was born with no fence at all.
    actAs(`fay@example.com`, `collaborator`, [`sales`]);
    expect((await client.agents.list()).agents.map((agent) => agent.id)).toEqual([]);
});

test("marking everything read, for a guest, marks only its own", async () => {
    const { client } = await seeded();
    await runAgentTurn(client, { prompt: "hi", conversationId: "d1", isolated: true, actsAs: "support" });
    const { agents } = await client.agents.seenAll();
    expect(agents.map((agent) => agent.id)).toEqual(["d1"]);
});

// Each person's unread badge is their own (scope/read-markers.ts): the routes stamp the caller's marker,
// and every door that answers with a card hands each caller theirs.
test("opening a conversation, or marking everything read, moves only the caller's own read marker", async () => {
    const { client, actAs } = await seeded();
    await runAgentTurn(client, { prompt: "hi", conversationId: "d1", isolated: true, actsAs: "support" });
    const seenAt = async (email: string, role: MemberTier, id: string) => {
        actAs(email, role);
        return (await client.agents.get({ id })).seenAt;
    };

    actAs(`fay@example.com`, `collaborator`);
    const fays = (await client.agents.seen({ id: "owners" })).seenAt;
    expect(fays).toEqual(expect.any(Number));
    expect(await seenAt(`ada@example.com`, `owner`, "owners")).toBeUndefined();

    const adas = (await client.agents.seen({ id: "owners" })).seenAt;
    expect(adas).toEqual(expect.any(Number));
    expect(await seenAt(`gus@example.com`, `collaborator`, "owners")).toBeUndefined();

    // Gus marks everything read: his whole board, and nobody else's.
    // The roster's order is the registry's write order, which a write moves: read it by id.
    const byId = (agents: readonly AgentSummary[]) => Object.fromEntries(agents.map((agent) => [agent.id, agent.seenAt]));
    const gus = byId((await client.agents.seenAll()).agents);
    expect(Object.keys(gus).toSorted()).toEqual(["d1", "owners"]);
    expect(Object.values(gus)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(await seenAt(`fay@example.com`, `collaborator`, "owners")).toBe(fays);
    expect(await seenAt(`ada@example.com`, `owner`, "owners")).toBe(adas);
    expect(await seenAt(`ada@example.com`, `owner`, "d1")).toBeUndefined();
    expect(byId((await client.agents.list()).agents)).toEqual({ owners: adas, d1: undefined });

    // A guest's "everything" is its own conversation, and its read marker is its own too.
    actAs(`dee@example.com`, `guest`, [`support`]);
    expect((await client.agents.seenAll()).agents.map((agent) => [agent.id, agent.seenAt !== undefined])).toEqual([["d1", true]]);
    expect(await seenAt(`ada@example.com`, `owner`, "d1")).toBeUndefined();
    expect(await seenAt(`fay@example.com`, `collaborator`, "d1")).toBeUndefined();
});

// Every route that names a conversation by id applies the same visibility as `get`, whatever its role floor: a
// maintainer fenced to one area may land and read work inside it, and nothing about the owner's wider conversation.
test("a fenced maintainer cannot read, search into or press on work born outside their fence", async () => {
    const { client, actAs } = await seeded();
    actAs(`fay@example.com`, `maintainer`, [`support`]);
    expect(await client.agents.search({ query: "owner's work" })).toMatchObject({ matches: [], scanned: 0 });
    expect(await errorCode(client.agents.toolChildren({ id: "owners", toolId: "t1" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.diff({ id: "owners" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.history({ id: "owners" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.fileDiff({ id: "owners", repo: "root", path: "a.txt" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.place({ id: "owners", text: "said for them" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.land({ id: "owners" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.agents.discard({ id: "owners" }))).toBe("FORBIDDEN");

    // The owner archives it; the archive is then partly outside the fenced maintainer's sight, so it is not theirs to empty.
    actAs(`ada@example.com`, `owner`);
    await client.agents.archive({ ids: ["owners"] });
    actAs(`fay@example.com`, `maintainer`, [`support`]);
    expect(await errorCode(client.agents.purge())).toBe("FORBIDDEN");
});
