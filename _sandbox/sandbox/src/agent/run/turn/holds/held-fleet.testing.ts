import type { ErrorFrame } from "../../frames/classify-failure.js";
import type { AccountUsage, ProviderRefusal, TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { FleetStore } from "../../../../conversations/registry/agents-registry.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";
import { createTurnResumeScheduler } from "../turn-resume.js";
import type { HeldTurn } from "./held-turn.js";

export const PROMPT = "Port the parser";

interface FleetGiven {
    // The owner's answers, as the settings document holds them.
    readonly settings?: Record<string, unknown>;
    // The Claude accounts connected, by id, and what the records say of any provider's.
    readonly claude?: readonly string[];
    readonly gemini?: readonly TranslatorAccount[];
    readonly usage?: Record<string, AccountUsage>;
    readonly refusals?: Record<string, readonly ProviderRefusal[]>;
    readonly over?: Partial<Services>;
    // What the conversations are kept in, for a second fleet opened on it: the daemon after a restart.
    readonly store?: FleetStore;
}

/**
 * Real actors and a real registry over the settings the resume pass reads, with every turn a pass starts kept in
 * `started` and every queue it lets go in `drained`; nothing runs. `answer` changes the settings as an owner does, heard
 * by the registry.
 */
export const heldFleet = async ({ settings = {}, claude = [], gemini = [], usage = {}, refusals = {}, over = {}, store }: FleetGiven = {}) => {
    let current = SandboxSettingsSchema.parse(settings);
    const written = new Set<() => void>();
    const onSet = (listener: () => void): (() => void) => {
        written.add(listener);
        return () => written.delete(listener);
    };
    const { agents, conversations } = memoryFleet(store, { settings: { get: async () => current, onSet } });
    await agents.init();
    const started: TurnInput[] = [];
    const drained: string[] = [];
    const services = unstubbed<Services>("services", {
        agents,
        conversations,
        logger: pino({ level: "silent" }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => current }),
        resources: unstubbed<Services["resources"]>("resources", { roomSince: async () => undefined }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => claude.map((id) => ({ id, label: id, connectedAt: 0 })) }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => usage }),
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [...gemini] }) }),
        providerAccounts: async () => [],
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => refusals }),
        turns: unstubbed<Services["turns"]>("turns", {
            drain: async (id) => void drained.push(id),
            start: async (turn) => {
                started.push(turn);
                return { id: `run-${started.length}`, async *frames() {} };
            },
        }),
        ...over,
    });
    // One conversation's turn begun at `at`, ended on `frame` where one is given, held, and settled ten seconds on.
    const strand = async (held: HeldTurn, at: number, frame?: ErrorFrame): Promise<void> => {
        const { conversationId, prompt, agent, harness, account } = held.input;
        await beginTurn(conversations, { conversationId, isolated: true, prompt, profile: { agent, harness, account } }, at);
        if (frame !== undefined) {
            conversations.send(conversationId, { kind: "frame", frame }, at);
        }
        conversations.send(conversationId, { kind: "turn-held", held }, at);
        await conversations.send(conversationId, { kind: "settle" }, at + 10_000).settled;
    };
    return {
        agents,
        conversations,
        services,
        started,
        drained,
        strand,
        held: (id = "c1") => conversations.state(id)?.resume.held,
        tick: (now: number): Promise<void> => createTurnResumeScheduler(services).tick(now),
        answer: (next: Record<string, unknown>): void => {
            current = SandboxSettingsSchema.parse(next);
            for (const listener of written) {
                listener();
            }
        },
    };
};
