import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Automation, WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { freshImport, SETTLES, waitFor } from "@intentic/testing/bun";
import { sqliteTurnJournal } from "../store/journals/turn-journal.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { fileHeldWakesStore } from "./held-wakes-store.js";
import { fileAutomationsStore } from "./automations-store.js";
import { mintConversationId } from "./fire/fire-sessions.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { memoryBlocks } from "../blocks/blocks-slice.testing.js";

// Chore queues and the turn chain are process-wide singletons; each test gets a fresh module so one test's unfinished
// pump can't swallow the next test's event.
const freshDispatch = (): Promise<typeof import("./workspace-events.js")> =>
    freshImport<typeof import("./workspace-events.js")>("./workspace-events.js", import.meta.url);

// Same shape as scheduler.test's fake: reaches only automations/heldWakes/activity/workspace/logger and the guardrails.
const fakeServices = (root: string): Services =>
    unstubbed<Services>("services", {
        // Heard by nobody: what reacts to a wake's settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
        // Real actors under a wake's detached run (turn-runs.ts): the archived check, and the run it holds while live. The
        // record beside them is read for a pick standing on the conversation (standing-pick.ts).
        ...memoryFleet(),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        // The owner's guardrails as a fresh sandbox has them (Comfort): a wake's gate reads `outside.strangers`.
        guardrails: guardrailsAt(),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        blocks: memoryBlocks(),
        // The automation inboxes (durable/inbox-store.ts) live beside the holds.
        config: unstubbed<Services["config"]>("config", { historyRoot: join(root, "history") }),
        turnJournal: sqliteTurnJournal(openConversationsDb(conversationsDbPath(root))),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [], append: async () => {} }),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
    });

const fakeWake = (prompts: string[], events: AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* (input) {
        prompts.push(input.prompt);
        yield* events;
    };

// A wake that parks until the test releases it: how overlap is observed without racing on timers.
const blockingWake = (prompts: string[]): { wake: TurnStarter["stream"]; release: () => void } => {
    let unblock = (): void => {};
    const gate = new Promise<void>((resolve) => {
        unblock = resolve;
    });
    return {
        release: () => unblock(),
        async *wake(input) {
            prompts.push(input.prompt);
            await gate;
            yield { kind: "done" };
        },
    };
};

const chore = (id: string, extra: Partial<Automation> = {}): Automation => ({
    id,
    trigger: { kind: "workspace", event: "turn.settled" },
    prompt: `review:${id}`,
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled: true,
    ...extra,
});

const event = (agentId: string, extra: Partial<WorkspaceEvent> = {}): WorkspaceEvent => ({
    event: "turn.settled",
    agentId,
    branch: `agent/${agentId}`,
    outcome: "landed",
    repos: [{ repo: "root", from: "abc123", dir: `/history/worktrees/${agentId}` }],
    ...extra,
});

test("a matching enabled chore wakes with the event as its payload", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    const prompts: string[] = [];

    expect(await dispatchWorkspaceEvent(drivenBy(services, fakeWake(prompts)), event("a1"))).toEqual(["review"]);
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain("review:review");
    expect(prompts[0]).toContain(`"agentId":"a1"`);
    await waitFor(async () => expect((await services.automations.get("review"))?.runs[0]?.outcome).toBe("completed"), SETTLES);
});

test("disabled chores, other events and other repos never fire", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("off", { enabled: false }));
    await services.automations.upsert(chore("landed-only", { trigger: { kind: "workspace", event: "agent.landed" } }));
    await services.automations.upsert(chore("api-only", { trigger: { kind: "workspace", event: "turn.settled", repo: "api" } }));
    await services.automations.upsert({ ...chore("cron"), trigger: { kind: "schedule", cron: "* * * * *" } });
    const prompts: string[] = [];

    expect(await dispatchWorkspaceEvent(drivenBy(services, fakeWake(prompts)), event("a1"))).toEqual([]);
    expect(prompts).toEqual([]);

    // The repo filter matches on the event's own span, so the same chore fires once that repo is in it.
    const inApi = event("a2", { repos: [{ repo: "api", from: "def456", dir: "/history/worktrees/a2/api" }] });
    expect(await dispatchWorkspaceEvent(drivenBy(services, fakeWake(prompts)), inApi)).toEqual(["api-only"]);
});

test("a chore never fires on the workspace event its own turn raised", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    const prompts: string[] = [];

    // Uses the minter itself, since recognizing its own fires is exactly what the id encodes.
    const own = mintConversationId("review", Date.now());
    expect(await dispatchWorkspaceEvent(drivenBy(services, fakeWake(prompts)), event(own))).toEqual([]);

    // Another automation's minted id is not this chore's echo, so it still fires.
    const anotherRow = mintConversationId("docs", Date.now());
    expect(await dispatchWorkspaceEvent(drivenBy(services, fakeWake(prompts)), event(anotherRow))).toEqual(["review"]);
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain(`"agentId":"${anotherRow}"`);
});

test("a burst QUEUES instead of dropping: every distinct agent gets reviewed, one turn at a time", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    const prompts: string[] = [];
    const { wake, release } = blockingWake(prompts);

    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a1"));
    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a2"));
    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a3"));
    // First turn holds the queue; nothing else has woken yet.
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain(`"agentId":"a1"`);

    release();
    await waitFor(() => expect(prompts).toHaveLength(3), SETTLES);
    expect(prompts[1]).toContain(`"agentId":"a2"`);
    expect(prompts[2]).toContain(`"agentId":"a3"`);
});

test("a second event for a waiting agent REPLACES it rather than queueing a duplicate review", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    const prompts: string[] = [];
    const { wake, release } = blockingWake(prompts);

    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a1"));
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    // Both land behind the running turn; the second supersedes the first, so a2 is reviewed once, as "error".
    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a2", { outcome: "conflict" }));
    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a2", { outcome: "error" }));

    release();
    await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
    expect(prompts[1]).toContain(`"outcome":"error"`);
});

test("two different chores on one event do not run their turns at the same time", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    await services.automations.upsert(chore("docs"));
    const prompts: string[] = [];
    const { wake, release } = blockingWake(prompts);

    expect(await dispatchWorkspaceEvent(drivenBy(services, wake), event("a1"))).toEqual(["review", "docs"]);
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);

    release();
    await waitFor(() => expect(prompts).toHaveLength(2), SETTLES);
});

test("a chore disabled while its backlog waits does not run", async () => {
    const { dispatchWorkspaceEvent } = await freshDispatch();
    const services = fakeServices(mkdtempSync(join(tmpdir(), "chore-")));
    await services.automations.upsert(chore("review"));
    const prompts: string[] = [];
    const { wake, release } = blockingWake(prompts);

    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a1"));
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    await dispatchWorkspaceEvent(drivenBy(services, wake), event("a2"));
    await services.automations.upsert(chore("review", { enabled: false }));

    release();
    // Queue re-reads the manifest per event, so a disabled chore's backlog is abandoned, not run.
    await waitFor(async () => expect((await services.automations.get("review"))?.runs).toHaveLength(1), SETTLES);
    expect(prompts).toHaveLength(1);
});
