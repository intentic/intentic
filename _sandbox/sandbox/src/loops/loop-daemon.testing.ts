import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { LOOP_DIR } from "@intentic/sandbox-contract/schemas/loops";
import { unstubbed } from "@intentic/testing";
import { unpinnedRouting } from "../agent/run/turn/turn-routing.testing.js";
import type { Services } from "../composition.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../seams/domain-events.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { fileWorkflowRunsStore, fileWorkflowsStore } from "../workflows/workflows-store.js";
import { fileLoopsStore } from "./loops-store.js";

// What the loop pump and the workflow scheduler over it run on: their real stores under one root, real actors, and no git
// in the tree, so its digest never changes and every round counts as an idle one. A second set of services over the same
// root is the daemon that boots after this one died. Not part of the build.

export const tempRoot = (): string => mkdtempSync(join(tmpdir(), "loops-"));

export const loopDaemon = (root: string, over: Partial<Services> = {}): Services => {
    const fleet = memoryFleet();
    return unstubbed<Services>("services", {
        ...unpinnedRouting(),
        loops: fileLoopsStore(join(root, "loops.json")),
        workflows: fileWorkflowsStore(join(root, "workflows.json")),
        workflowRuns: fileWorkflowRunsStore(join(root, "workflow-runs.json")),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        agents: fleet.agents,
        conversations: fleet.conversations,
        events: createDomainEvents(() => {}),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { conversationDir: () => root }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { append: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
        ...over,
    });
};

// A turn that says these events and ends, keeping what it was handed.
export const saying = (turns: AgentTurn[], ...events: readonly AgentEvent[]): TurnStarter["stream"] =>
    async function* said(input) {
        turns.push(input);
        yield* events;
        yield { kind: "done" };
    };

export interface Round {
    readonly input: AgentTurn;
    readonly conversationId: string;
    // The round its brief names the output file of; 1 where it names none.
    readonly n: number;
}

// A turn that also leaves an output file, as `written` says: a document, or the file's own text.
export const writing = (root: string, written: (round: Round) => unknown, turns: AgentTurn[] = [], ...events: readonly AgentEvent[]): TurnStarter["stream"] =>
    async function* wrote(input, signal) {
        const conversationId = input.conversationId ?? "";
        const n = Number(/iteration-(\d+)\.json/.exec(input.prompt)?.[1] ?? "1");
        const document = written({ input, conversationId, n });
        await mkdir(join(root, LOOP_DIR, conversationId), { recursive: true });
        await writeFile(join(root, LOOP_DIR, conversationId, `iteration-${n}.json`), typeof document === "string" ? document : JSON.stringify(document));
        yield* saying(turns, ...events)(input, signal);
    };
