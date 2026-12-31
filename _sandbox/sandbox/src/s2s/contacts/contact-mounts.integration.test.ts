import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { signIdentity } from "@intentic/sandbox-contract/s2s";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { LINK_EXEC_TIMEOUT_S_MAX } from "@intentic/sandbox-contract/schemas/links";
import { S2sGrantsSchema, type S2sContactScope, type S2sGrants,type S2sCallMethod } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { supervisorFor } from "../../agent/subagents/children.js";
import { sdkServerDoor } from "../../runtimes/daemon-tools/sdk-door.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { InProcessServer, MountSpec } from "../../agent/tools/turn-mounts.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { CallContact, CallResult } from "../calls/call-client.js";
import { outsideSourceOf } from "../../guard/outside-results.js";
import { contactMountsOf } from "./contact-mounts.js";
import type { ContactRow } from "./contacts-store.js";

// A contact reaches a turn the way a linked sandbox does: one tool server named after it (sanitised as a card's id), on
// the turn's lease, composed from the tool groups. Handing it work is the turn's own `spawn` with the name `about` answers,
// never a tool of the contact's (a `delegate` each until 2026-12-28).

const TASKS: S2sGrants = S2sGrantsSchema.parse({ task: { approve: true, turnsPerHour: 5, actsAs: "oncall" } });
const MESSAGES_ONLY: S2sGrants = S2sGrantsSchema.parse({});

const row = (id: string, name: string, theirGrants: S2sGrants, scope: S2sContactScope = { kind: "sandbox" }): ContactRow => ({
    id,
    address: `${id}.example`,
    document: signIdentity({ sandbox: id, name, host: `${id}.example`, domains: [], issuedAt: 1 }, keySetFor(id)),
    scope,
    state: "accepted",
    grants: MESSAGES_ONLY,
    theirGrants,
    notices: [],
    origin: "paired",
    createdAt: 1,
    updatedAt: 1,
});

// A call no test here expects to make: one made names itself.
const noCalls: CallContact = async (_row, method) => {
    throw new Error(`no call expected here, but ${method} was made`);
};

const AnswerSchema = z.object({
    result: z.object({ content: z.array(z.object({ text: z.string() })).optional(), tools: z.array(z.object({ name: z.string() })).optional() }).optional(),
});

// The servers a turn's lease was handed, by name, without a door: each is called as the door would call it.
const mounted = async (
    rows: readonly ContactRow[],
    options: {
        readonly granted?: readonly Capability[];
        readonly conversations?: ReturnType<typeof memoryFleet>["conversations"];
        readonly call?: CallContact;
        readonly taken?: ReadonlySet<string>;
    } = {},
) => {
    const opened: MountSpec[] = [];
    const lease = {
        open: (spec: MountSpec): AgentTool => {
            opened.push(spec);
            return unstubbed<AgentTool>("tool", { name: spec.name });
        },
    };
    const conversations = options.conversations ?? memoryFleet().conversations;
    const deps = {
        usable: async () => rows,
        supervisorOf: (id: string) => supervisorFor(conversations, id),
        door: sdkServerDoor,
        call: options.call ?? noCalls,
        mirrors: { status: () => undefined, sync: async () => undefined },
    };
    await contactMountsOf(deps, options.granted ?? [], lease, "conv-a", options.taken);
    return opened;
};

const serverOf = (spec: MountSpec | undefined): InProcessServer => {
    if (spec?.target.kind !== "daemon") {
        throw new Error("a contact is mounted as a daemon server");
    }
    return spec.target.server;
};

let next = 0;
const call = async (server: InProcessServer, method: string, params: Record<string, unknown> = {}) => {
    next += 1;
    return AnswerSchema.parse(await server.handle({ jsonrpc: "2.0", id: next, method, params }));
};
const started = async (server: InProcessServer) => {
    await call(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    return server;
};
const textOf = (answer: z.infer<typeof AnswerSchema>): string => (answer.result?.content ?? []).map((part) => part.text).join("");

test("each contact that gives tasks is a server named after it; one that gives none, and a name a card holds, are left alone", async () => {
    const card: Capability = { id: "ops-box", kind: "mcp", config: { url: "https://ops.sbx.test/mcp" } };
    const opened = await mounted([row("c1", "Ops Box!", TASKS), row("c2", "Quiet one", MESSAGES_ONLY), row("c3", "ops box", TASKS), row("c4", "Acme Ops", TASKS)], { granted: [card] });
    // `ops-box` is the card's; the two contacts that would take it go by their next free names.
    expect(opened.map((spec) => spec.name)).toEqual(["ops-box-2", "ops-box-3", "acme-ops"]);
    const server = await started(serverOf(opened[0]));
    expect((await call(server, "tools/list")).result?.tools?.map((tool) => tool.name).toSorted()).toEqual(["about"]);
    expect(JSON.parse(textOf(await call(server, "tools/call", { name: "about", arguments: {} })))).toEqual({
        ok: true,
        // The server's name is its suffix's, which no contact goes by, so what a spawn names it by is its id.
        to: "c1",
        contact: "Ops Box!",
        address: "c1.example",
        fingerprint: expect.stringMatching(/^isk2:/u),
        scope: "sandbox",
        allows: { message: true, report: false, task: { role: "oncall", approve: true, turnsPerHour: 5 }, records: false, operate: false },
    });
    server.close();
});

test("a directed contact's about tool includes its own description and projects", async () => {
    const about = { description: "Translations", projects: ["acme/editor"] };
    const contact = row("c1", "Languages", S2sGrantsSchema.parse({ task: { control: true } }));
    const server = await started(serverOf((await mounted([{ ...contact, about }]))[0]));
    expect(JSON.parse(textOf(await call(server, "tools/call", { name: "about", arguments: {} })))).toMatchObject({ about });
    server.close();
});

// The servers' tool names, by server, for these contacts.
const toolNames = async (rows: readonly ContactRow[], options: Parameters<typeof mounted>[1] = {}) => {
    const names: Record<string, string[] | undefined> = {};
    for (const spec of await mounted(rows, options)) {
        const server = await started(serverOf(spec));
        names[spec.name] = (await call(server, "tools/list")).result?.tools?.map((tool) => tool.name).toSorted();
        server.close();
    }
    return names;
};

test("the calls group adds the records tools where a contact shares its records, and operating only for a sandbox's own contact", async () => {
    const reads = S2sGrantsSchema.parse({ records: true });
    const operates = S2sGrantsSchema.parse({ task: {}, records: true, operate: true });
    expect(
        await toolNames([row("c1", "Reads", reads), row("c2", "Ops", operates), row("c3", "Ada ops", operates, { kind: "person", person: "ada@acme.test" })]),
    ).toEqual({
        reads: ["about", "conversation", "conversations", "diagnostics"],
        ops: ["about", "conversation", "conversations", "diagnostics", "read_file", "run_command", "write_file"],
        // A person's route never operates, whatever it says it allows.
        "ada-ops": ["about", "conversation", "conversations", "diagnostics"],
    });
});

test("the call tools reach the contact by call, and operating is refused to a turn that may not hand work on", async () => {
    const asked: { readonly contact: string; readonly method: string; readonly input: unknown }[] = [];
    const answers: CallContact = async (contact, method, input) => {
        asked.push({ contact: contact.id, method, input });
        const answer: CallResult<S2sCallMethod> =
            method === "records.diagnostics"
                ? { ok: true, value: { text: "3 restarts", sandbox: "Ops" } }
                : { ok: false, status: 404, message: "no such conversation", body: { ok: false, message: "No conversation answers to `nobody`." } };
        // SAFETY: the one method answered by value is records.diagnostics, and that is its output's shape.
        return answer as CallResult<typeof method>;
    };
    const { conversations } = memoryFleet();
    const opened = await mounted([row("c1", "Ops", S2sGrantsSchema.parse({ records: true, operate: true }))], { conversations, call: answers });
    const server = await started(serverOf(opened[0]));
    expect(textOf(await call(server, "tools/call", { name: "diagnostics", arguments: { ask: { query: "restarts" } } }))).toBe("3 restarts");
    // The far side's own refusal comes back as it worded it, as a link's records doors' does.
    expect(JSON.parse(textOf(await call(server, "tools/call", { name: "conversation", arguments: { handle: "nobody", transcript: true } })))).toEqual({
        ok: false,
        message: "No conversation answers to `nobody`.",
    });
    expect(asked).toEqual([
        { contact: "c1", method: "records.diagnostics", input: { query: "restarts" } },
        { contact: "c1", method: "records.show", input: { handle: "nobody", query: { transcript: "1" } } },
    ]);
    const refused = JSON.parse(textOf(await call(server, "tools/call", { name: "run_command", arguments: { command: "git status" } })));
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("may not operate another sandbox") });
    expect(asked).toHaveLength(2);
    server.close();
});

test("a contact is named to a spawn by its server's name while no other answers to it, and by its id once one does", async () => {
    const toOf = async (rows: readonly ContactRow[]) => {
        const names: string[] = [];
        for (const spec of await mounted(rows)) {
            const server = await started(serverOf(spec));
            const about = z.object({ to: z.string() }).parse(JSON.parse(textOf(await call(server, "tools/call", { name: "about", arguments: {} }))));
            names.push(about.to);
            server.close();
        }
        return names;
    };
    expect(await toOf([row("c1", "Acme Ops", TASKS)])).toEqual(["acme-ops"]);
    expect(await toOf([row("c1", "Acme Ops", TASKS), row("c2", "acme ops", TASKS)])).toEqual(["c1", "c2"]);
});

test("a contact never takes a daemon server's name, another server's the turn mounts, or another contact's", async () => {
    const contacts = [row("c1", "subagents", TASKS), row("c2", "Watch", TASKS), row("c3", "web", TASKS), row("c4", "GitHub", TASKS), row("c5", "github", TASKS), row("c6", "devices", TASKS)];
    const opened = await mounted(contacts, { taken: new Set(["github"]) });
    expect(opened.map((spec) => spec.name)).toEqual(["subagents-2", "watch-2", "web-2", "github-2", "github-3", "devices-2"]);
    // And what any of them answers is outside content, never a control server's own: the daemon's `subagents` is not wrapped.
    expect([outsideSourceOf("mcp__subagents-2__about", {}), outsideSourceOf("mcp__watch-2__about", {}), outsideSourceOf("mcp__subagents__wait", {})]).toEqual([
        "subagents-2",
        "watch-2",
        undefined,
    ]);
});

// Told nothing, Claude Code gives one call 60 s and then drops it, while run_command follows a command for up to ten minutes.
test("a turn's client is told to wait on a contact for longer than the longest command it may run there", async () => {
    const [opened] = await mounted([row("c1", "Ops", S2sGrantsSchema.parse({ operate: true }))]);
    expect(opened?.timeoutMs ?? 0).toBeGreaterThan(LINK_EXEC_TIMEOUT_S_MAX * 1_000);
});
