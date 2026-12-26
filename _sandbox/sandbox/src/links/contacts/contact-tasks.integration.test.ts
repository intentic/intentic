import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { childActor } from "../../auth/principal.js";
import type { Services } from "../../composition.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { type S2sDaemon, s2sDaemon } from "../../s2s/s2s.testing.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { onLinkTaskStatusNudge } from "../link-task-status-wait.js";
import { contactTasksDocument, fileContactTasks } from "./contact-tasks-store.js";
import { type ContactTaskServices, startContactTasks } from "./contact-tasks.js";

// WHAT MOVES A HANDED-OVER TASK'S STATUS IN THE RUNNING DAEMON, over its real events: the state of the task is its turns'
// (link-tasks.ts), and beside it its work landing and the subagents below it, at any depth, which this wiring hears.

const TASK = "link-brave-otter-1a2b";
const SUBAGENT = "quick-hare-2b3c";
const ITS_OWN = "calm-wren-3c4d";
const STARTED_BY: Readonly<Record<string, string>> = { [SUBAGENT]: childActor(TASK), [ITS_OWN]: childActor(SUBAGENT) };

const OWNER = "owner@a.test";
let made: S2sDaemon;
let stops: (() => void)[] = [];

const started = async () => {
    made = await s2sDaemon("a", { roster: { [OWNER]: { email: OWNER, tier: "owner" } } });
    const events = createDomainEvents((_name, error) => {
        throw error;
    });
    const fleet = memoryFleet();
    const services = unstubbed<ContactTaskServices>("services", {
        s2s: made.s2s,
        contactTasks: fileContactTasks(join(made.root, "history", contactTasksDocument.path)),
        contactSends: unstubbed<Services["contactSends"]>("contactSends", {}),
        linkedChildren: unstubbed<Services["linkedChildren"]>("linkedChildren", {}),
        events,
        turns: unstubbed<Services["turns"]>("turns", {}),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {}),
        config: unstubbed<Services["config"]>("config", { historyRoot: join(made.root, "history") }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined }),
        conversations: fleet.conversations,
        agents: {
            ...fleet.agents,
            // Only who started a conversation is read of an entry here.
            entry: (id: string) => {
                const startedBy = STARTED_BY[id];
                return startedBy === undefined ? undefined : unstubbed<PersistedAgent>("entry", { identity: unstubbed<PersistedAgent["identity"]>("identity", { startedBy }) });
            },
        },
        services: unstubbed<Services["services"]>("services", {}),
        accessProfiles: unstubbed<Services["accessProfiles"]>("accessProfiles", {}),
        members: unstubbed<Services["members"]>("members", {}),
        ownerEmail: async () => OWNER,
    });
    const nudged: string[] = [];
    stops = [startContactTasks(services), onLinkTaskStatusNudge((conversationId) => nudged.push(conversationId))];
    return { events, conversations: fleet.conversations, nudged };
};

afterEach(async () => {
    for (const stop of stops) {
        stop();
    }
    await made.close();
});

const landed = (agentId: string) => ({ event: "agent.landed" as const, agentId, branch: `agent/${agentId}`, outcome: "landed" as const, repos: [] });

test("a task's work landing, and a subagent at any depth of it starting and ending, are read again for the sandbox that asked", async () => {
    const { events, nudged } = await started();

    events.publish("run.began", { conversationId: ITS_OWN, run: "run-1" });
    events.publish("run.settled", { conversationId: SUBAGENT, run: "run-2", actor: undefined, speaker: undefined, failure: undefined, closing: "Done." });
    events.publish("workspace", landed(TASK));

    expect(nudged).toEqual([TASK, TASK, TASK]);
});

test("a report that will open no turn after all is heard, so a task waiting on it alone can end", async () => {
    const { conversations, nudged } = await started();

    conversations.send(SUBAGENT, { kind: "turn-not-coming" });

    expect(nudged).toEqual([TASK]);
});

test("work nobody handed over here moves no task", async () => {
    const { events, nudged } = await started();

    events.publish("run.began", { conversationId: "sunny-newt-4d5e", run: "run-1" });
    events.publish("workspace", landed("sunny-newt-4d5e"));

    expect(nudged).toEqual([]);
});
