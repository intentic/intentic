import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { z } from "zod";
import { memoryBlocks } from "../blocks/blocks-slice.testing.js";
import { fileCapabilitiesStore } from "../capabilities/capabilities-store.js";
import type { Services } from "../composition.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { automationConfig } from "../harness/route-stores.testing.js";
import type { Audience } from "../push/push-audience.js";
import { createDomainEvents } from "../seams/domain-events.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { fileThreadSessionsStore } from "../sessions/thread-sessions.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import { sqliteTurnJournal } from "../store/journals/turn-journal.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { type AutomationRecord, fileAutomationsStore } from "./automations-store.js";
import { automationIdle, fireAutomation } from "./fire/automation-fire.js";
import type { FireOptions, FireOutcome } from "./fire/fire-options.js";
import { fileHeldWakesStore } from "./held-wakes-store.js";
import { fileScheduleCoverageStore } from "./schedule-coverage.js";
import { fileSendersStore } from "./senders-store.js";

// What an automation's fire reaches, over the real stores in a folder of its own: the manifest and its ledgers, the holds,
// the turn journal, the threads and the senders. The turn itself is the suite's to script.

export interface DaemonSetup {
    /** Where its state is; a fresh folder unless a suite boots a second daemon on the same one. */
    readonly root?: string;
    readonly settings?: z.input<typeof SandboxSettingsSchema>;
    /** Comfort unless a test sets its own. */
    readonly guardrails?: Partial<Guardrails>;
    /** Where the image's extensions are baked; none unless a test bakes one. */
    readonly extensionsDir?: string;
    /** Live turns and the conversations on record, both read as they stand at the moment of the call. */
    readonly live?: readonly string[];
    readonly registry?: readonly PersistedAgent[];
    readonly over?: Partial<Services>;
}

export const automationServices = ({
    root = mkdtempSync(join(tmpdir(), "automations-")),
    settings = {},
    guardrails,
    extensionsDir = "",
    live = [],
    registry = [],
    over = {},
}: DaemonSetup = {}): Services =>
    unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", {
            ids: () => registry.map((entry) => entry.id),
            entry: (id) => registry.find((entry) => entry.id === id),
        }),
        // Real actors under a wake's detached run (turn-runs.ts): the archived check, and the run it holds while live.
        conversations: unstubbed<Services["conversations"]>("conversations", {
            ...memoryFleet().conversations,
            liveSessionIds: () => [...live],
            sessionIdOf: (id) => registry.find((entry) => entry.id === id)?.sessionId,
        }),
        // Heard by nobody: what reacts to a wake's settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse(settings),
            onSet: () => () => undefined,
        }),
        guardrails: guardrailsAt(guardrails),
        capabilities: fileCapabilitiesStore(join(root, "capabilities.json")),
        threadSessions: fileThreadSessionsStore(join(root, "thread-sessions.json"), () => false),
        senders: fileSendersStore(join(root, "senders.json")),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        blocks: memoryBlocks(),
        config: unstubbed<Services["config"]>("config", { historyRoot: join(root, "history"), extensionsDir }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        scheduleCoverage: fileScheduleCoverageStore(join(root, "automation-schedule.json")),
        turnJournal: sqliteTurnJournal(openConversationsDb(conversationsDbPath(root))),
        // An empty record, whatever is added to it: a cut run is looked for there before its fire is run again.
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            read: async () => [],
            append: async () => {},
            page: async () => ({ rows: [], from: 0, more: false }),
            count: async () => 0,
        }),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        pushSender: recordingPushes().pushSender,
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
        ...over,
    });

export interface Pushed extends PushNotification {
    readonly to: Audience;
    /** Sent only because its people were away. */
    readonly ifAway: boolean;
}

/** A push sender that keeps what it was given to send. */
export const recordingPushes = (): { readonly pushSender: Services["pushSender"]; readonly pushed: Pushed[] } => {
    const pushed: Pushed[] = [];
    const sending = (ifAway: boolean) => async (notification: PushNotification, to: Audience) => {
        pushed.push({ ...notification, to, ifAway });
        return { delivered: 1, failed: 0 };
    };
    return { pushed, pushSender: unstubbed<Services["pushSender"]>("pushSender", { notify: sending(false), notifyIfAway: sending(true) }) };
};

/** A turn that keeps what it was given and answers with `events`. */
export const answering = (turns: AgentTurn[], events: readonly AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* (input) {
        turns.push(input);
        yield* events;
    };

/** Turns held open until their conversation is released; the next turn on it waits on a gate of its own. */
export const heldTurns = () => {
    const turns: AgentTurn[] = [];
    const gates = new Map<string, PromiseWithResolvers<void>>();
    const gateOf = (conversationId: string): PromiseWithResolvers<void> => {
        const gate = gates.get(conversationId) ?? Promise.withResolvers<void>();
        gates.set(conversationId, gate);
        return gate;
    };
    let open = false;
    return {
        turns,
        release: (conversationId: string): void => {
            gateOf(conversationId).resolve();
            gates.delete(conversationId);
        },
        /** Lets every turn go, those running and those still to come. */
        releaseAll: (): void => {
            open = true;
            for (const gate of gates.values()) {
                gate.resolve();
            }
        },
        async *wake(input: AgentTurn): AsyncGenerator<AgentEvent> {
            const gate = gateOf(input.conversationId ?? "");
            turns.push(input);
            yield { kind: "session", sessionId: `sess-${turns.length}` };
            if (!open) {
                await gate.promise;
            }
            yield { kind: "done" };
        },
    };
};

/** The automation as stored; a test that names one it never saved is broken. */
export const savedAutomation = async (services: Pick<Services, "automations">, id: string): Promise<AutomationRecord> => {
    const record = await services.automations.get(id);
    if (record === undefined) {
        throw new Error(`${id} was not saved`);
    }
    return record;
};

/** The services above with turns that answer at once, and the short words a suite drives them with. */
export const automationDaemon = (setup: DaemonSetup = {}) => {
    const turns: AgentTurn[] = [];
    const stores = automationServices(setup);
    const services = drivenBy(stores, answering(turns));
    return {
        services,
        turns,
        prompts: (): string[] => turns.map((turn) => turn.prompt),
        save: (id: string, extra: Partial<Automation> = {}): Promise<void> => stores.automations.upsert(automationConfig(id, extra)),
        get: (id: string): Promise<AutomationRecord> => savedAutomation(stores, id),
        /** One fire to its end, on the record as it is stored; `wake` scripts its turn. */
        fire: async (id: string, options: FireOptions = {}, wake?: TurnStarter["stream"]): Promise<FireOutcome> =>
            fireAutomation(wake === undefined ? services : drivenBy(stores, wake), await savedAutomation(stores, id), options),
        /** Its newest run, once nothing of it is in flight. */
        lastRun: async (id: string) => {
            await automationIdle(id, stores);
            return (await savedAutomation(stores, id)).runs[0];
        },
    };
};
