import { WORKSPACE_ROOT } from "@intentic/constants";
import { type Capability, deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { InProcessServer, MountSpec } from "../../agent/tools/turn-mounts.js";
import { armSupervisor, type ChildSupervisor } from "../../agent/subagents/children.js";
import { CHILDREN } from "../../agent/subagents/child-records.js";
import { childRecordOf } from "../../agent/subagents/child-spec.js";
import { recordTurnStanding } from "../../conversations/actor/turn-standing.js";
import { RolePowersSchema } from "@intentic/sandbox-contract/schemas/roles";
import type { DelegateAsk } from "../linked-children.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { linkMountsOf } from "../link-mounts.js";

// A linked sandbox reaches a turn the way a connected computer does: a tool server named after its card, on the turn's
// lease, for the cards the turn was granted. Handing it work is spawning's sibling, so a turn no supervisor was armed
// for (an outside wake, a role that does not delegate) is refused.

const ops: Capability = { id: "ops", kind: "link", config: { url: "https://sandbox-ops.sbx.test", token: "ilk_x", name: "Ops box" } };
const laptop: Capability = {
    id: "laptop",
    kind: "device",
    config: { ...deviceScopesOn(["shell", "write"]), platform: "linux" },
};

const AnswerSchema = z.object({
    result: z.object({ content: z.array(z.object({ text: z.string() })).optional(), tools: z.array(z.object({ name: z.string() })).optional() }).optional(),
});

// The servers a turn's lease was handed, by name, without a door: each is called as the door would call it.
const mounted = (granted: readonly Capability[], conversationId: string | undefined, conversations = memoryFleet().conversations) => {
    const opened: MountSpec[] = [];
    const lease = {
        open: (spec: MountSpec): AgentTool => {
            opened.push(spec);
            return unstubbed<AgentTool>("tool", { name: spec.name });
        },
    };
    const about = async (_conversationId: string, link: string) => ({ to: link, sandbox: "Ops box", online: true, approve: false, turnsPerHour: 20 });
    linkMountsOf({ conversations, about }, granted, lease, conversationId);
    return opened;
};

const serverOf = (spec: MountSpec | undefined): InProcessServer => {
    if (spec?.target.kind !== "daemon") {
        throw new Error("a link is mounted as a daemon server");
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

test("each granted link card is a server of its own, named after it, beside nothing for any other kind", async () => {
    const opened = mounted([ops, laptop], "conv-a");
    expect(opened.map((spec) => spec.name)).toEqual(["ops"]);
    const server = await started(serverOf(opened[0]));
    expect((await call(server, "tools/list")).result?.tools?.map((tool) => tool.name).toSorted()).toEqual([
        "about",
        "conversation",
        "conversations",
        "delegate",
        "diagnostics",
        "read_file",
        "run_command",
        "write_file",
    ]);
    expect(JSON.parse(textOf(await call(server, "tools/call", { name: "about", arguments: {} })))).toMatchObject({ ok: true, to: "ops", online: true });
    server.close();
});

test("a turn no supervisor was armed for may not hand work on; an armed one hands it to that card", async () => {
    const { conversations } = memoryFleet();
    const refused = await started(serverOf(mounted([ops], "conv-a", conversations)[0]));
    const no = JSON.parse(textOf(await call(refused, "tools/call", { name: "delegate", arguments: { task: "Count incidents." } })));
    expect(no).toMatchObject({ ok: false, message: expect.stringContaining("may not hand work on") });

    const asked: DelegateAsk[] = [];
    const supervisor = unstubbed<ChildSupervisor>("supervisor", {
        delegate: async (ask) => {
            asked.push(ask);
            return { ok: true, id: "linked-brave-otter-1", note: "Handed over." };
        },
    });
    armSupervisor(conversations, "conv-a", supervisor);
    const server = await started(serverOf(mounted([ops], "conv-a", conversations)[0]));
    const yes = JSON.parse(textOf(await call(server, "tools/call", { name: "delegate", arguments: { task: "Count incidents.", description: "incidents" } })));
    expect(yes).toEqual({ ok: true, child: "linked-brave-otter-1", note: "Handed over." });
    expect(asked).toEqual([{ to: "ops", task: "Count incidents.", description: "incidents" }]);
    refused.close();
    server.close();
});

test("a turn that may not hand work on may not operate another sandbox either, and is refused before anything is asked", async () => {
    const server = await started(serverOf(mounted([ops], "conv-a")[0]));
    for (const [name, args] of [
        ["run_command", { command: "id" }],
        ["read_file", { path: ".git" }],
        ["write_file", { path: "x", content: "y" }],
    ] as const) {
        const no = JSON.parse(textOf(await call(server, "tools/call", { name, arguments: args })));
        expect(no).toMatchObject({ ok: false, message: expect.stringContaining("may not operate another sandbox") });
    }
    server.close();
});

// 2026-11-30: a spawned child may still spawn helpers, so its turn arms a supervisor; a hand-off to another sandbox stays
// with the conversation nobody spawned all the same, whichever door the child tries.
test("a spawned child is refused the card's delegate though its turn armed a supervisor, and is told why", async () => {
    const { conversations } = memoryFleet();
    conversations.holdings(CHILDREN).hold("conv-lead", "sub-kid", childRecordOf({ conversationId: "conv-lead", cwd: WORKSPACE_ROOT }, { prompt: "Port it", provider: "claude", model: "claude-sonnet-4-6" }, 1), "sub-kid");
    const asked: DelegateAsk[] = [];
    armSupervisor(
        conversations,
        "sub-kid",
        unstubbed<ChildSupervisor>("supervisor", {
            delegate: async (ask) => {
                asked.push(ask);
                return { ok: true, id: "linked-brave-otter-2" };
            },
        }),
    );
    const server = await started(serverOf(mounted([ops], "sub-kid", conversations)[0]));

    const no = JSON.parse(textOf(await call(server, "tools/call", { name: "delegate", arguments: { task: "Count incidents." } })));

    expect(no).toEqual({ ok: false, message: expect.stringContaining("another conversation spawned it") });
    expect(asked).toEqual([]);
    server.close();
});

test("a turn whose role does not delegate is told so by name", async () => {
    const { conversations } = memoryFleet();
    recordTurnStanding(conversations, "conv-lean", {
        at: 1,
        unattended: false,
        role: { id: "reviewer", name: "Reviewer" },
        granted: [],
        withheldByRole: [],
        withheldByGate: [],
        withheldByReach: [],
        fence: undefined,
        powers: RolePowersSchema.parse({ delegate: false }),
        runtime: "claude-code",
        secrets: "masked",
    });
    const server = await started(serverOf(mounted([ops], "conv-lean", conversations)[0]));

    const no = JSON.parse(textOf(await call(server, "tools/call", { name: "delegate", arguments: { task: "Count incidents." } })));

    expect(no).toEqual({ ok: false, message: "This conversation may not hand work on: its role (Reviewer) does not delegate." });
    server.close();
});
