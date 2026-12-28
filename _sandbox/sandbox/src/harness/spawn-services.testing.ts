import { afterEach } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import type { Services } from "../composition.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { MemoryReading } from "@intentic/constants/memory-room";
import { budgetOn, ROOMY_READING } from "../agent/run/turn/turn-plan.testing.js";
import { testProviderCatalogs } from "../agent/providers/providers-slice.testing.js";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { RUNNER_CAPABILITIES, type RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { measureHereForTest } from "../runners/fleet-advice.js";
import { resetChildPlacementForTest } from "../agent/subagents/child-placement-live.js";
import { type DelegationNarrowing, narrowDelegationForTest } from "../agent/subagents/starting/limits.js";

// The daemon as a child spawn sees it (agent/subagents/children.ts): the settings it budgets by, the transcript a child
// turn appends to, the fleet it may be placed onto, and the actors its records, cards and runs are held by. Anything
// else names itself if a spawn reaches for it; the turn body is the suite's, bound with drivenBy (testing.ts).

// One scratch history volume per suite process, made the first time a spawn needs one.
let scratch: string | undefined;
const scratchHistory = (): string => {
    scratch ??= mkdtempSync(join(tmpdir(), "spawn-history-"));
    return scratch;
};

// Nothing restores a stubbed var on its own, so the queue's folder below would outlive the test that spawned.
afterEach(() => unstubAllEnvs());

// The fleet a spawn can be placed onto; empty by default, so a spawn places nothing and runs here.
export interface FakeRunner {
    readonly id: string;
    readonly online: boolean;
    readonly cpus?: number;
    readonly inFlight?: number;
    // Runs a build from before runners were lent their sandbox's sign-ins (runners/sign-ins/reach.ts).
    readonly older?: boolean;
    // Runs a build from before a turn's policy travelled with it, which takes no subagent's turn (runner-dispatch.ts tooOldForChild).
    readonly beforePolicy?: boolean;
}

// `conversations` are the actors the spawn's records, cards and runs are held by; a fresh fleet's unless the suite reads
// them itself. `memory` is the box a child waits on for room, roomy unless the suite makes it short; read afresh on every
// look, so a suite frees memory by changing what it returns.
// How this sandbox measures, for the fleet's placement (runners/fleet-advice.ts): full by default, so a child nobody
// placed goes to any runner with room, as the cases that name a fleet expect; `HERE_CALM` keeps one here.
const HERE_FULL: RunnerFacts = { cpus: 16, memoryMb: 32_768, freeDiskMb: 100_000, load: 2, memoryFreeMb: 512 };
export const HERE_CALM: RunnerFacts = { cpus: 16, memoryMb: 32_768, freeDiskMb: 100_000, load: 0.1, memoryFreeMb: 28_000 };

// What a suite changes of a fresh sandbox: any setting, and the delegation bounds the engine holds (limits.ts), read afresh
// from the object each time so a case may change one between its steps.
export type SpawnOverrides = Partial<SandboxSettings> & DelegationNarrowing;

export const spawnServices = (
    over: SpawnOverrides = {},
    fleet: readonly FakeRunner[] = [],
    conversations: ConversationActors = memoryFleet().conversations,
    memory: () => MemoryReading = () => ROOMY_READING,
    here: RunnerFacts = HERE_FULL,
): Services => {
    measureHereForTest(async () => here);
    // A spawn's answer names whoever holds this machine's quiet lane (quiet-lane-words.ts), so the queue's folder is the
    // suite's own: another conversation timing something beside the suite failed the cases that compare an answer whole.
    stubEnv("INTENTIC_QUEUE_DIR", join(scratchHistory(), "queue"));
    resetChildPlacementForTest();
    narrowDelegationForTest(conversations, () => over);
    return unstubbed<Services>("services", {
        // Off, as a fresh sandbox has it: a child is placed by the scheduler alone.
        privacyShield: privacySliceFake().privacyShield,
        resources: budgetOn(memory, { waitDeadlineMs: 10_000 }),
        // No conversation here was placed on a runner before, so a follow-up runs where a first turn would.
        // Nor in the registry's spawn links: a cancel walks this sandbox's own records of who started whom.
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined, ids: () => [] }),
        // Every row the database holds is one this build reads: a conversation the registry lacks is gone, not unreadable.
        conversationUnits: unstubbed<Services["conversationUnits"]>("conversationUnits", { owners: { has: () => false, any: () => false, recreated: false } }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => ({ ...SandboxSettingsSchema.parse({}), ...over }),
        }),
        // Comfort, as a fresh sandbox has it: a suite that holds a move after outside content sets its own (guardrailsAt).
        guardrails: guardrailsAt(),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { append: async () => {} }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
        config: unstubbed<Services["config"]>("config", {
            // Where a child is written down for the next boot (its own file, children.ts): a scratch volume of the suite's.
            historyRoot: scratchHistory(),
            // Only the fields the scheduler's parity read touches (runningBuild); the rest throw by name instead of being
            // invented. No base and no digest: a build from a checkout, which names only its image.
            sandbox: unstubbed<Services["config"]["sandbox"]>("config.sandbox", {
                image: "ghcr.io/intentic/sandbox:2",
                baseImage: "",
                baseDigest: "",
                channel: "stable",
                environmentHash: "",
            }),
        }),
        runners: unstubbed<Services["runners"]>("runners", { list: async () => fleet.map((runner) => ({ id: runner.id, card: runner.id })) }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
            // Connected exactly when the fleet says it is online; a refresh keeps the facts below, as a quiet runner's does.
            // SAFETY: placement only asks whether a client exists, never calls one, so an empty one stands in for it.
            client: (id: string) => (fleet.some((runner) => runner.id === id && runner.online) ? ({} as never) : undefined),
            refresh: async () => undefined,
            state: (id: string) => {
                const found = fleet.find((runner) => runner.id === id);
                return found === undefined || !found.online
                    ? { online: false }
                    : {
                          online: true,
                          // No definitionToml: a hand-started runner never declares one, which placement tests don't
                          // care about.
                          announced: {
                              version: "0.0.0",
                              image: "ghcr.io/intentic/sandbox:2",
                              channel: "stable",
                              capabilities: RUNNER_CAPABILITIES.filter(
                                  (capability) => (found.older !== true || !capability.startsWith("lent-")) && (found.beforePolicy !== true || capability !== "turn-policy"),
                              ),
                          },
                          facts: { cpus: found.cpus ?? 8, memoryMb: 32_768, freeDiskMb: 100_000, load: 0.1 },
                      };
            },
        }),
        // Real actors, but for how many turns each runner has in flight, which the fleet above says.
        conversations: {
            ...conversations,
            inFlightByRunner: () =>
                new Map(fleet.flatMap((runner) => (runner.inFlight === undefined ? [] : [[runner.id, runner.inFlight] as const]))),
        },
        cards: parkedCards(conversations),
        // Nothing refused and no account any provider's own door lists: every model a spawn names is servable, by the one
        // rule the spawn gate and the governor read (usage/serviceability/serviceability.ts).
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
        providerAccounts: async () => [],
        providerCatalogs: testProviderCatalogs,
        // Heard by nobody: what reacts to a child's settled run is composition's to subscribe.
        events: createDomainEvents(() => {}),
    });
};
