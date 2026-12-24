import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { RESTART_LOSSES, RESUME_NOTES, withResumeNote, withoutResumeNote } from "@intentic/sandbox-contract/events/resume";
import { RETRY_LADDER_MS, RETRY_LADDER_TRIES } from "@intentic/sandbox-contract/schemas/turn-break";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { setupsFromRoleLists } from "@intentic/sandbox-contract/models/model-setups";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import { sqliteAgentsStore } from "../../../../conversations/registry/agents-store.js";
import { conversationsDbPath, openConversationsDb } from "../../../../store/conversations-db.js";
import { fileHeldWakesStore } from "../../../../automations/held-wakes-store.js";
import { fileAutomationsStore } from "../../../../automations/automations-store.js";
import { resumeInterruptedFires } from "../../../../automations/durable/restart.testing.js";
import type { Services } from "../../../../composition.js";
import { unstubbed } from "@intentic/testing";
import type { TranscriptAgent } from "../../../../sessions/agent-transcript.js";
import { testMintedSlices } from "../../../../runtimes/minted/minted-provider.testing.js";
import { cliPartsFake } from "../../../../runtimes/vendor-cli/vendor-cli.testing.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { conversationEntry } from "../../../../conversations/registry/agents-store.testing.js";
import { drivenBy } from "../../../../seams/turn-starter.testing.js";
import { fleetStoreOver, memoryFleet, notedFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { automationConfig } from "../../../../harness/route-stores.testing.js";
import { guardrailsAt } from "../../../../guardrails/guardrails.testing.js";
import { fileTranscriptRecord } from "../../../../sessions/transcript-record.js";
import { fileSandboxSettingsStore } from "../../../../settings/settings-store.js";
import { OUTAGE_MAX_ATTEMPTS, recordProviderFailure, recordProviderSuccess } from "../../../../usage/serviceability/provider-health.js";
import { providerReadiness } from "../../../providers/provider-registry.js";
import { PROVIDER_MODULES } from "../../../../runtimes/runtime-table.js";
import { type JournalledTurn, MAX_PARKED_RESTORES, sqliteTurnJournal, type TurnJournal } from "../../../../store/journals/turn-journal.js";
import { turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import type { Said, StartedRun, TurnInput, TurnStarter } from "../../../../seams/turn-starter.js";
import type { BeginRefusal } from "../../../../conversations/actor/conversation-decide.js";
import { sendableAt } from "../../../../conversations/actor/limit-booking.js";
import { claudeLimitRefusal } from "../../../providers/claude/claude-usage.testing.js";
import { createTurnResumeScheduler, fireHeldResume, startConversationTurn } from "../turn-resume.js";
import { resumeInterruptedTurns } from "../recovery/cut-turns.testing.js";
import { nudgeResumesOn } from "../holds/resume-nudges.js";
import type { HeldOf, HeldTurn } from "../holds/held-turn.js";
import { TurnRun } from "../turn-runs.js";
import { openRunLog, readRunLog, unrecordedRuns } from "../../../../sessions/run-log.js";
import { conversationUnit } from "../../../../store/conversation-units.js";
import { parkedCards } from "../../../../conversations/actor/parked-cards.js";
import { opt } from "../../../../opt.js";
import { restartResume } from "../recovery/restart-resume-policy.js";
import { memoryBlocks } from "../../../../blocks/blocks-slice.testing.js";

// SAFETY: a matcher standing in for a row's id, which the run or the record mints; compared only by toEqual.
const ROW_ID = expect.any(String) as string;
// Rows as read back: each named, whatever it was named.
const withIds = <T extends object>(rows: readonly T[]): (T & { rowId: string })[] => rows.map((row) => ({ ...row, rowId: ROW_ID }));

// `takes` answers each abandon attempt (false: the turn is still unwinding); `armed`/`limitArmed` are per-conversation
// overrides for outage/limit resume, a missing id follows the sandbox default.
const fakeServices = (
    root: string,
    abandoned: string[] = [],
    takes: () => boolean = () => true,
    armed: ReadonlyMap<string, boolean> = new Map(),
    limitArmed: ReadonlyMap<string, boolean> = new Map(),
): Services => {
    const record = fileTranscriptRecord(root);
    // On the same database file the journal below is, so a turn this suite resumes journals where the boot pass reads.
    const { conversations } = memoryFleet(fleetStoreOver(openConversationsDb(conversationsDbPath(root))));
    return unstubbed<Services>("services", {
        // Nobody signs in here, so a card only the owner may answer is anybody's; a test that has an owner says so.
        auth: undefined,
        // Parked with the same actors, so a restored card is the one a reply resolves.
        cards: parkedCards(conversations),
        // Not a runner: a sandbox's own words start its own turns, never a parent's (runners/ownership/wake.ts).
        runnerParent: {},
        sandboxSettings: fileSandboxSettingsStore(join(root, "settings.json")),
        // The owner's guardrails as a fresh sandbox has them (Comfort): a re-fired wake reads `outside.strangers` at the gate.
        guardrails: guardrailsAt(),
        // Read as data by run-role health, so it has to be a real seam: the helpers below spread this object, and a
        // spread keeps only own keys, dropping unstubbed's throwing proxy. Empty ledger: no rung has a failing streak.
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [] }),
        // No provider connected: a run role with no pin keeps the wire's default. `withProviders` wires real ones.
        providerReadiness: async () =>
            Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, false])) as Awaited<ReturnType<Services["providerReadiness"]>>,
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        // Real actors hold the stranded records; only an abandon is answered here, `takes` saying whether the turn had
        // unwound enough for it to land.
        conversations: {
            ...conversations,
            send: (id, event, now) => {
                if (event.kind !== "resume-abandoned") {
                    return conversations.send(id, event, now);
                }
                abandoned.push(id);
                const reply = takes();
                return { reply, settled: Promise.resolve(reply) } as never;
            },
        },
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) =>
                armed.has(id) || limitArmed.has(id)
                    ? conversationEntry({
                          id,
                          postures: {
                              ...(armed.has(id) ? { outage: armed.get(id) === true ? "retry" : "wait" } : {}),
                              ...(limitArmed.has(id) ? { limit: limitArmed.get(id) === true ? "resend" : "wait" } : {}),
                          },
                      })
                    : undefined,
        }),
        // Heard by nobody: what reacts to a turn is composition's to subscribe, not this suite's.
        events: createDomainEvents(() => {}),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        // Where each conversation's unit is, and with it the log its running turn writes (run-log.ts).
        config: unstubbed<Services["config"]>("config", { historyRoot: root }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            append: (agent: TranscriptAgent, messages: readonly TranscriptRow[]) => record.append(agent.id, messages),
            // Real record, not stubbed, so this suite reads transcripts in the same order the daemon does.
            count: (agent: TranscriptAgent) => record.count(agent.id),
            page: (agent: TranscriptAgent, window = {}) => record.window(agent.id, window),
        }),
    });
};

// What a settlement tells the conversation it belongs to, sent the way it sends it, and what a pass reads back.
const recordHeldTurn = (services: Services, held: HeldTurn, now?: number): void =>
    void services.conversations.send(held.input.conversationId, { kind: "turn-held", held }, now);
const clearPendingResume = (services: Services, conversationId: string): void =>
    void services.conversations.send(conversationId, { kind: "resume-superseded" });
const clearStopLadder = (services: Services, conversationId: string): void =>
    void services.conversations.send(conversationId, { kind: "turn-got-somewhere" });
const heldTurn = (services: Services, conversationId: string): HeldTurn | undefined => services.conversations.state(conversationId)?.resume.held;

const fakeWake = (prompts: string[], events: AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* (input) {
        prompts.push(input.prompt);
        yield* events;
    };

// The run a start made, for a case whose start must not be refused.
const made = <R extends StartedRun>(run: R | BeginRefusal): R => {
    if (typeof run === "string") {
        throw new Error(`the start was refused: ${run}`);
    }
    return run;
};

// Waits for a fire's detached run to finish; its wake lands after tick() returns, one I/O round-trip later.
const settle = async (services: Pick<Services, "conversations">, conversationId: string): Promise<void> => {
    await turnRunOf(services.conversations, conversationId)?.waitUntilFinished();
};

test("a started turn records its settled transcript, whatever provider ran it", async () => {
    const root = mkdtempSync(join(tmpdir(), "turn-resume-"));
    const record = fileTranscriptRecord(root);
    const started = made(
        await startConversationTurn(fakeServices(root), fakeWake([], [{ kind: "delta", text: "shipped" }, { kind: "done" }]), {
            prompt: "ship it",
            messageId: "m-ship",
            conversationId: "tr-record",
            agent: "codex",
            harness: "native",
        }),
    );
    await waitFor(async () => expect(await record.read("tr-record")).toHaveLength(2), SETTLES);
    // The run each row came from is part of the record: within its retention window that run is still attachable, and
    // a window redrawing from here has to recognise its rows when the head arrives.
    expect(await record.read("tr-record")).toEqual([
        { role: "user", text: "ship it", sentAt: expect.any(Number), messageId: "m-ship", run: started.id, rowId: ROW_ID },
        { role: "assistant", text: "shipped", openedAt: expect.any(Number), run: started.id, rowId: ROW_ID },
    ]);
});

// `connected` names which providers are reachable, ordered (first entry is the head of the list); `routed` is the
// cheapest fake behind the readiness sweep.
const routed = (provider: string, connected: readonly string[]): { name: string; label: string }[] =>
    connected.includes(provider) ? [{ name: "acct", label: "Account" }] : [];

// The real readiness sweep over the real modules, asking these stores, as the daemon composes it.
const withProviders = (services: Services, connected: readonly string[]): Services => {
    const wired: Services = {
        ...services,
        providerModules: PROVIDER_MODULES,
        providerReadiness: () => providerReadiness(wired),
        config: unstubbed<Services["config"]>("config", {
            historyRoot: services.config.historyRoot,
            translator: { url: "http://translator.test", token: "tok" },
            claudeCodeOauthToken: "",
            anthropicApiKey: "",
        }),
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({
                codex: routed("codex", connected),
                grok: routed("grok", connected),
                kimi: routed("kimi", connected),
                gemini: routed("gemini", connected),
            }),
        }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => (connected.includes("claude") ? [{ id: "acct", label: "Claude", connectedAt: 0 }] : []),
        }),
        // Cursor answers from a stored key, not the translator's map, so it can't ride `routed` like the others.
        cursorStore: unstubbed<Services["cursorStore"]>("cursorStore", {
            credentials: async () => (connected.includes("cursor") ? [{ id: "acct", apiKey: "key", connectedAt: 0 }] : []),
        }),
        // Devin answers from a stored key too, read the same way.
        devinStore: unstubbed<Services["devinStore"]>("devinStore", {
            credentials: async () => (connected.includes("devin") ? [{ id: "acct", apiKey: "key", connectedAt: 0 }] : []),
        }),
        // No model endpoints configured.
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        // Present with nobody signed in: the sweep iterates every provider module, so a missing slice throws.
        minted: testMintedSlices(),
        // OpenCode's own xAI sign-in, absent: it runs a Grok turn by itself, so Grok's readiness asks for it.
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
        // The CLI loops' account stores, empty: Kimi's and Grok's readiness reads them beside the translator's.
        kimiCli: cliPartsFake("Kimi CLI's default"),
        grokBuild: cliPartsFake("Grok Build's default"),
    };
    return wired;
};

// Shared role id for every agent-run test below; what's under test is the fill, so any real role name works.
const ROLE = "pipeline-fix" as const;

const ranWith = async (
    settings: Partial<SandboxSettings>,
    turn: AgentTurn & { conversationId: string },
    connected: readonly string[] = ["claude", "codex", "gemini"],
): Promise<AgentTurn> => {
    const services = withProviders(fakeServices(mkdtempSync(join(tmpdir(), "agent-run-model-"))), connected);
    await services.sandboxSettings.set({ ...SandboxSettingsSchema.parse({}), ...settings });
    const seen: AgentTurn[] = [];
    await startConversationTurn(
        services,
        async function* (input) {
            seen.push(input);
            yield { kind: "done" };
        },
        turn,
    );
    await settle(services, turn.conversationId);
    return seen[0]!;
};

test("a turn carrying a run role takes that role's model, provider and effort", async () => {
    const ran = await ranWith(setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6", effort: "high" }] }), {
        prompt: "fix CI",
        conversationId: "ar-fill",
        runRole: ROLE,
    });
    expect(ran).toMatchObject({ agent: "codex", model: "gpt-5.6", effort: "high" });
});

test("every knob the pin carries rides onto the turn, and the ones it doesn't stay absent", async () => {
    const ran = await ranWith(
        setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6", effort: "xhigh", thinking: true, harness: "claude-code" }] }),
        { prompt: "fix CI", conversationId: "ar-knobs", runRole: ROLE },
    );
    expect(ran).toMatchObject({ agent: "codex", model: "gpt-5.6", effort: "xhigh", thinking: true, harness: "claude-code" });
    expect(ran.fast).toBeUndefined();
});

test("a knob the turn already carries is not overwritten by the pin's", async () => {
    const ran = await ranWith(setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6", effort: "low" }] }), {
        prompt: "fix CI",
        conversationId: "ar-knob-kept",
        runRole: ROLE,
        effort: "max",
    });
    expect(ran).toMatchObject({ agent: "codex", model: "gpt-5.6", effort: "max" });
});

test("the head of the list wins while its account is connected", async () => {
    const ran = await ranWith(
        setupsFromRoleLists({
            [ROLE]: [
                { provider: "codex", model: "gpt-5.6" },
                { provider: "claude", model: "claude-opus-4-5" },
            ],
        }),
        { prompt: "fix CI", conversationId: "ar-head", runRole: ROLE },
    );
    expect(ran).toMatchObject({ agent: "codex", model: "gpt-5.6" });
});

test("a disconnected head is stepped over, and the entry that answers brings its own knobs", async () => {
    const ran = await ranWith(
        setupsFromRoleLists({
            [ROLE]: [
                { provider: "codex", model: "gpt-5.6", effort: "low" },
                { provider: "claude", model: "claude-opus-4-5", effort: "max" },
            ],
        }),
        { prompt: "fix CI", conversationId: "ar-fallback", runRole: ROLE },
        ["claude"],
    );
    expect(ran).toMatchObject({ agent: "claude", model: "claude-opus-4-5", effort: "max" });
});

test("a list with nothing reachable left leaves the turn unset: it does not reach for a connected account", async () => {
    const ran = await ranWith(
        setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6" }] }),
        { prompt: "fix CI", conversationId: "ar-none", runRole: ROLE },
        ["claude", "gemini"],
    );
    expect(ran.model).toBeUndefined();
    // Nothing chose a provider, so the turn runs on the wire's default, named once where it came in.
    expect(ran.agent).toBe("claude");
});

test("a turn that names its own model keeps it", async () => {
    const ran = await ranWith(setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6" }] }), {
        prompt: "walk the story",
        conversationId: "ar-explicit",
        runRole: ROLE,
        agent: "claude",
        model: "claude-opus-4-5",
    });
    expect(ran).toMatchObject({ agent: "claude", model: "claude-opus-4-5" });
});

// Injects a role store the base fixture lacks; a turn that names no role never reaches it.
const withRoles = (services: Services, cards: readonly Role[]): Services => ({
    ...services,
    roles: unstubbed<Services["roles"]>("roles", { get: async (id) => cards.find((card) => card.id === id) }),
});

const ranAs = async (
    cards: readonly Role[],
    settings: Partial<SandboxSettings>,
    turn: AgentTurn & { conversationId: string },
): Promise<AgentTurn> => {
    const services = withRoles(withProviders(fakeServices(mkdtempSync(join(tmpdir(), "agent-run-model-"))), ["claude", "codex", "gemini"]), cards);
    await services.sandboxSettings.set({ ...SandboxSettingsSchema.parse({}), ...settings });
    const seen: AgentTurn[] = [];
    await startConversationTurn(
        services,
        async function* (input) {
            seen.push(input);
            yield { kind: "done" };
        },
        turn,
    );
    await settle(services, turn.conversationId);
    return seen[0]!;
};

test("the role's own ladder outranks the role's list, and brings its knobs", async () => {
    const ran = await ranAs(
        [{ id: "backend", capabilities: [], models: [{ provider: "claude", model: "claude-opus-4-5", effort: "max" }] }],
        setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6", effort: "low" }] }),
        { prompt: "fix CI", conversationId: "ar-role", runRole: ROLE, actsAs: "backend" },
    );
    expect(ran).toMatchObject({ agent: "claude", model: "claude-opus-4-5", effort: "max" });
});

test("a role with no ladder, or none reachable, leaves the question to the role", async () => {
    const roles = setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6" }] });
    const silent = await ranAs([{ id: "quiet", capabilities: [] }], roles, {
        prompt: "fix CI",
        conversationId: "ar-role-silent",
        runRole: ROLE,
        actsAs: "quiet",
    });
    expect(silent).toMatchObject({ agent: "codex", model: "gpt-5.6" });
    // Kimi isn't connected in this fixture.
    const unreachable = await ranAs([{ id: "far", capabilities: [], models: [{ provider: "kimi", model: "k2" }] }], roles, {
        prompt: "fix CI",
        conversationId: "ar-role-far",
        runRole: ROLE,
        actsAs: "far",
    });
    expect(unreachable).toMatchObject({ agent: "codex", model: "gpt-5.6" });
    // A role nobody has behaves like an empty ladder.
    const missing = await ranAs([], roles, { prompt: "fix CI", conversationId: "ar-role-missing", runRole: ROLE, actsAs: "gone" });
    expect(missing).toMatchObject({ agent: "codex", model: "gpt-5.6" });
});

test("a turn that names its own model keeps it over the role's ladder too", async () => {
    const ran = await ranAs(
        [{ id: "backend", capabilities: [], models: [{ provider: "claude", model: "claude-opus-4-5" }] }],
        {},
        { prompt: "fix CI", conversationId: "ar-role-explicit", runRole: ROLE, actsAs: "backend", agent: "codex", model: "gpt-5.6" },
    );
    expect(ran).toMatchObject({ agent: "codex", model: "gpt-5.6" });
});

test("a chat naming neither role nor role is left alone", async () => {
    // Carrying no pin source is what gates this: a chat whose catalog hadn't loaded also sends no model, and no role
    // list may answer for it.
    const ran = await ranWith(setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6" }] }), {
        prompt: "hello",
        conversationId: "ar-chat",
    });
    expect(ran.model).toBeUndefined();
    // Nothing chose a provider, so the turn runs on the wire's default, named once where it came in.
    expect(ran.agent).toBe("claude");
});

// Audience and model routing are separate questions: a run somebody pressed and is watching still has nobody at a
// caret, so the flag may not change which model answers for it.
test("who is watching does not move the pin: the same role answers either way", async () => {
    const roles = setupsFromRoleLists({ [ROLE]: [{ provider: "codex", model: "gpt-5.6", effort: "high" }] });
    const watched = await ranWith(roles, { prompt: "fix CI", conversationId: "ar-watched", runRole: ROLE });
    const unwatched = await ranWith(roles, { prompt: "fix CI", conversationId: "ar-unwatched", runRole: ROLE, unattended: true });
    expect(watched).toMatchObject({ agent: "codex", model: "gpt-5.6", effort: "high" });
    expect([unwatched.agent, unwatched.model, unwatched.effort]).toEqual([watched.agent, watched.model, watched.effort]);
});

test("an empty agent-run list leaves the turn unset rather than inventing one", async () => {
    const ran = await ranWith(setupsFromRoleLists({ [ROLE]: [] }), { prompt: "fix CI", conversationId: "ar-unpinned", runRole: ROLE });
    expect(ran.model).toBeUndefined();
});

// The row reads "chat default", and a provider nobody connected is no default: a Fix pressed on a sandbox with only
// another provider connected once opened on Claude and failed at once.
test("an unpinned run opens on the provider this sandbox has connected, not on one it has not", async () => {
    const ran = await ranWith({ roleSetups: {} }, { prompt: "fix CI", conversationId: "ar-connected", runRole: ROLE }, ["codex"]);
    expect([ran.agent, ran.model]).toEqual(["codex", undefined]);
});

test("an unpinned run keeps the default provider while it is connected", async () => {
    const ran = await ranWith({ roleSetups: {} }, { prompt: "fix CI", conversationId: "ar-default", runRole: ROLE }, ["gemini", "claude"]);
    expect([ran.agent, ran.model]).toEqual(["claude", undefined]);
});

// The three doors a subsystem starts a turn through (turn-doors.ts) route a turn the same way, so a role's pin binds the
// loop iteration and the extension review as it binds a fix press. `run` and `stream` once defaulted the provider and
// stopped there, which left both roles' settings rows doing nothing.
type DoorName = "start" | "run" | "stream";
const DOORS: readonly DoorName[] = ["start", "run", "stream"];

const throughDoors = async (
    settings: Partial<SandboxSettings>,
    turn: AgentTurn,
    connected: readonly string[] = ["claude", "codex", "gemini"],
    cards: readonly Role[] = [],
): Promise<Record<DoorName, AgentTurn>> => {
    const services = withRoles(withProviders(fakeServices(mkdtempSync(join(tmpdir(), "door-routing-"))), connected), cards);
    await services.sandboxSettings.set({ ...SandboxSettingsSchema.parse({}), ...settings });
    const seen = new Map<string, AgentTurn>();
    const doors = drivenBy(services, async function* (input) {
        seen.set(input.conversationId ?? "", input);
        yield { kind: "done" };
    }).turns;
    // Each is followed to its end, so the body has seen the turn.
    await Array.fromAsync(made(await doors.start({ ...turn, conversationId: "door-start" })).frames());
    await Array.fromAsync(made(doors.run({ ...turn, conversationId: "door-run" })).frames());
    await Array.fromAsync(doors.stream({ ...turn, conversationId: "door-stream" }, undefined));
    return { start: seen.get("door-start")!, run: seen.get("door-run")!, stream: seen.get("door-stream")! };
};

const pinnedOf = (turn: AgentTurn): readonly unknown[] => [turn.agent, turn.model, turn.effort, turn.harness];

test("every door gives a turn naming a run role the model that role pins, with its knobs", async () => {
    const settings = setupsFromRoleLists({ "loop-iteration": [{ provider: "codex", model: "gpt-5.6", effort: "high", harness: "claude-code" }] });
    const ran = await throughDoors(settings, { prompt: "next iteration", runRole: "loop-iteration", unattended: true });
    for (const door of DOORS) {
        expect([door, pinnedOf(ran[door])]).toEqual([door, ["codex", "gpt-5.6", "high", "claude-code"]]);
    }
});

test("every door gives a role's own ladder precedence over the run role's list", async () => {
    const ran = await throughDoors(
        setupsFromRoleLists({ "extension-review": [{ provider: "codex", model: "gpt-5.6" }] }),
        { prompt: "read the diff", runRole: "extension-review", actsAs: "backend" },
        undefined,
        [{ id: "backend", capabilities: [], models: [{ provider: "claude", model: "claude-opus-4-5", effort: "max" }] }],
    );
    for (const door of DOORS) {
        expect([door, pinnedOf(ran[door])]).toEqual([door, ["claude", "claude-opus-4-5", "max", "native"]]);
    }
});

// With only a non-default provider connected, a role with no pin of its own once opened on Claude and failed at once;
// the review of an extension update was one such job, started through `stream`.
test("every door opens an unpinned run role on the provider this sandbox has connected", async () => {
    const ran = await throughDoors({ roleSetups: {} }, { prompt: "read the diff", runRole: "extension-review", unattended: true }, ["codex"]);
    for (const door of DOORS) {
        expect([door, ran[door].agent, ran[door].model]).toEqual([door, "codex", undefined]);
    }
});

// An automation's fire walks its own model ladder and a runner's dispatched turn names what the parent chose; naming
// either one is the answer, and no role or role pin moves it, on any door.
test("every door leaves a turn that already names its model or provider as it came", async () => {
    const settings = setupsFromRoleLists({ "loop-iteration": [{ provider: "codex", model: "gpt-5.6", effort: "high" }] });
    const cards: readonly Role[] = [{ id: "backend", capabilities: [], models: [{ provider: "claude", model: "claude-opus-4-5" }] }];
    const named: readonly [string, AgentTurn][] = [
        [
            "a walked ladder's rung",
            { prompt: "go", runRole: "loop-iteration", actsAs: "backend", agent: "gemini", model: "gemini-3-pro", effort: "low" },
        ],
        ["a dispatched provider and loop", { prompt: "go", runRole: "loop-iteration", actsAs: "backend", agent: "gemini", harness: "native" }],
        ["a model alone", { prompt: "go", runRole: "loop-iteration", actsAs: "backend", model: "gemini-3-pro" }],
    ];
    for (const [label, turn] of named) {
        const ran = await throughDoors(settings, turn, undefined, cards);
        for (const door of DOORS) {
            expect([label, door, ran[door].agent, ran[door].model, ran[door].effort]).toEqual([
                label,
                door,
                turn.agent ?? "claude",
                turn.model,
                turn.effort,
            ]);
        }
    }
});

// Both doors claim at once: a run door's caller reads the run's frames from the instant it returns (a loop, a spawned
// child), and of two starts in one moment the second must be told the conversation is taken, not find out behind the
// first one's routing. The model is routed by the run itself, before its provider is asked.
test.each(["run", "start"] as const)("the %s door claims the conversation before routing, and its starter still sees the first frame", async (door) => {
    const services = withProviders(fakeServices(mkdtempSync(join(tmpdir(), "door-claim-"))), ["codex"]);
    await services.sandboxSettings.set({
        ...SandboxSettingsSchema.parse({}),
        ...setupsFromRoleLists({ "loop-iteration": [{ provider: "codex", model: "gpt-5.6" }] }),
    });
    const seen: AgentTurn[] = [];
    const followed = Promise.withResolvers<void>();
    const doors = drivenBy(services, async function* (input) {
        seen.push(input);
        await followed.promise;
        yield { kind: "delta", text: "first words" };
        yield { kind: "done" };
    }).turns;
    const turn = { prompt: "next iteration", conversationId: "door-claim", runRole: "loop-iteration" } as const;

    // Called, not yet awaited: the claim is made by the time either door has returned.
    const first = doors[door](turn);
    expect(doors.run(turn)).toBe("busy");
    expect(await doors.start(turn)).toBe("busy");
    const frames = Array.fromAsync(made(await first).frames());
    followed.resolve();

    expect(await frames).toEqual([{ kind: "delta", text: "first words" }, { kind: "done" }]);
    expect(seen.map((input) => [input.agent, input.model])).toEqual([["codex", "gpt-5.6"]]);
});

test("a turn whose routing cannot be read fails as that turn, on every door", async () => {
    const base = withProviders(fakeServices(mkdtempSync(join(tmpdir(), "door-unroutable-"))), ["codex"]);
    const services: Services = {
        ...base,
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => {
                throw new Error("settings unreadable");
            },
        }),
    };
    const ran: string[] = [];
    const doors = drivenBy(services, async function* (input) {
        ran.push(input.prompt);
        yield { kind: "done" };
    }).turns;
    const turn = { prompt: "next iteration", runRole: "loop-iteration", conversationId: "door-unroutable" } as const;

    for (const start of [() => doors.run(turn), () => doors.start({ ...turn, conversationId: "door-unroutable-start" })]) {
        const frames = await Array.fromAsync(made(await start()).frames());
        expect(frames).toEqual([{ kind: "error", message: "settings unreadable" }, { kind: "done" }]);
    }
    await expect(Array.fromAsync(doors.stream({ ...turn, conversationId: "door-unroutable-stream" }, undefined))).rejects.toThrow(
        "settings unreadable",
    );
    expect(ran).toEqual([]);
});

// A loop that carries on in its conversation's session asks the door to decide it, since the provider its job routes to is
// known only once the door has routed it: a role pin can move the turn off the provider the conversation last ran on.
const continuingThroughRun = async (
    rung: { readonly provider: "claude" | "codex"; readonly model: string },
    options?: { readonly continuing: true },
) => {
    const base = withProviders(fakeServices(mkdtempSync(join(tmpdir(), "door-continuing-"))), ["claude", "codex"]);
    const services: Services = {
        ...base,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) => conversationEntry({ id, profile: { provider: "codex", harness: "native" } }),
        }),
        conversations: { ...base.conversations, sessionIdOf: () => "sess-codex" },
    };
    await services.sandboxSettings.set({ ...SandboxSettingsSchema.parse({}), ...setupsFromRoleLists({ "loop-iteration": [rung] }) });
    const seen: AgentTurn[] = [];
    const doors = drivenBy(services, async function* (input) {
        seen.push(input);
        yield { kind: "done" };
    }).turns;
    await Array.fromAsync(
        made(
            doors.run({ prompt: "next iteration", conversationId: "door-continuing", runRole: "loop-iteration", sessionId: "sess-named" }, options),
        ).frames(),
    );
    return seen[0];
};

test("the run door, asked to continue, carries on in the conversation's session where the pinned model is on the provider that minted it", async () => {
    const turn = await continuingThroughRun({ provider: "codex", model: "gpt-5.6" }, { continuing: true });
    expect([turn?.agent, turn?.sessionId]).toEqual(["codex", "sess-codex"]);
});

test("the run door, asked to continue, opens a fresh session where the pinned model moved the turn to another provider", async () => {
    const turn = await continuingThroughRun({ provider: "claude", model: "claude-opus-4-5" }, { continuing: true });
    expect([turn?.agent, turn?.sessionId]).toEqual(["claude", undefined]);
});

test("the run door leaves the session a turn names alone unless asked to continue", async () => {
    const turn = await continuingThroughRun({ provider: "claude", model: "claude-opus-4-5" });
    expect([turn?.agent, turn?.sessionId]).toEqual(["claude", "sess-named"]);
});

test("every door leaves a turn naming neither role nor role on the wire's defaults", async () => {
    const ran = await throughDoors(setupsFromRoleLists({ "loop-iteration": [{ provider: "codex", model: "gpt-5.6" }] }), { prompt: "hello" });
    for (const door of DOORS) {
        expect([door, ran[door].agent, ran[door].model, ran[door].harness]).toEqual([door, "claude", undefined, "native"]);
    }
});

// A token rotation retires every in-flight turn's snapshotted credential at once, failing them with `401 OAuth access
// token has been revoked`; the fix is an automatic re-mint and re-run.

// Represents the store after rotation already succeeded: it holds the successor token, so resume adopts it without
// refreshing again.
const fakeStore = (stored: { accessToken: string; revokedAt?: number }): Services["claudeStore"] =>
    unstubbed<Services["claudeStore"]>("claudeStore", {
        read: async () => ({ id: "acct", label: "Claude", connectedAt: 0, refreshToken: "rt", ...stored }),
        write: async () => {},
        clear: async () => {},
        list: async () => [],
        withRefreshLock: async (_id, act) => act(),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
    });

// A store that fails outright (endpoint unreachable, timeout, disk write refused): the question is never answered,
// unlike a revoked account's clear no.
const brokenStore = (): Services["claudeStore"] =>
    unstubbed<Services["claudeStore"]>("claudeStore", {
        read: async () => {
            throw new Error("claude token endpoint unreachable");
        },
        write: async () => {},
        clear: async () => {},
        list: async () => [],
        withRefreshLock: async (_id, act) => act(),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
    });

// A turn whose Claude credential the API refused mid-flight, held for its re-mint.
const authHold = (conversationId: string): HeldTurn => ({
    input: { prompt: "finish the report", conversationId, isolated: true },
    reason: "auth",
    ran: false,
    remint: { account: "acct", refusedToken: "tok-1" },
});

const authServices = (root: string, claudeStore: Services["claudeStore"], abandoned: string[] = [], takes: () => boolean = () => true): Services =>
    unstubbed<Services>("services", { ...fakeServices(root, abandoned, takes), claudeStore });

test("a turn the API refused mid-flight is re-minted and re-run on the next pass", async () => {
    const services = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), fakeStore({ accessToken: "tok-2" }));
    const prompts: string[] = [];
    recordHeldTurn(services, authHold("auth-1"));
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick();
    await settle(services, "auth-1");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("finish the report");
    expect(prompts[0]).toMatch(/renew/i);
});

test("no resume when the credential is genuinely dead, the error frame's reconnect prompt is the real fix", async () => {
    // revokedAt marks it: rotate answers undefined for an already-revoked account.
    const abandoned: string[] = [];
    const services = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), fakeStore({ accessToken: "tok-1", revokedAt: 1 }), abandoned);
    const prompts: string[] = [];
    recordHeldTurn(services, authHold("auth-2"));
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick();
    expect(prompts).toHaveLength(0);
    expect(abandoned).toEqual(["auth-2"]);
});

test("the next turn on the conversation supersedes a pending auth resume", async () => {
    const services = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), fakeStore({ accessToken: "tok-2" }));
    const prompts: string[] = [];
    recordHeldTurn(services, authHold("auth-4"));
    clearPendingResume(services, "auth-4");
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick();
    expect(prompts).toHaveLength(0);
});

test("a re-mint that cannot be attempted keeps its place, then gives the card up once the minute is out", async () => {
    const abandoned: string[] = [];
    const services = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), brokenStore(), abandoned);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    recordHeldTurn(services, authHold("auth-5"), 1_000);
    await scheduler.tick(1_000);
    expect(prompts).toHaveLength(0);
    expect(abandoned).toEqual([]);
    await scheduler.tick(30_000);
    expect(abandoned).toEqual([]);
    await scheduler.tick(61_002);
    expect(abandoned).toEqual(["auth-5"]);
    // Idempotent: a later tick must not abandon it again.
    await scheduler.tick(90_000);
    expect(abandoned).toEqual(["auth-5"]);
    expect(prompts).toHaveLength(0);
});

test("an abandon lost to a turn still unwinding is made good on the next pass", async () => {
    const abandoned: string[] = [];
    let unwound = false;
    const services = authServices(
        mkdtempSync(join(tmpdir(), "turn-resume-")),
        fakeStore({ accessToken: "tok-1", revokedAt: 1 }),
        abandoned,
        () => unwound,
    );
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    recordHeldTurn(services, authHold("auth-6"), 1_000);
    await scheduler.tick(1_000);
    expect(abandoned).toEqual(["auth-6"]);
    unwound = true;
    await scheduler.tick(2_000);
    expect(abandoned).toEqual(["auth-6", "auth-6"]);
    // Consumed once landed; a further tick doesn't re-abandon.
    await scheduler.tick(3_000);
    expect(abandoned).toEqual(["auth-6", "auth-6"]);
    expect(prompts).toHaveLength(0);
});

// 2026-12-08 (sub-noodle-tkpu): a runner's turn is held the moment its frame says the token was refused, while that run
// still holds the conversation; every re-run was refused busy until the minute ran out, fifteen minutes before it ended.
test("a refusal held while its run still holds the conversation waits that run out, its minute counted from the end", async () => {
    const abandoned: string[] = [];
    const services = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), fakeStore({ accessToken: "tok-2" }), abandoned);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    await beginTurn(services.conversations, { conversationId: "auth-7", isolated: true, prompt: "finish the report", profile: {} }, 1_000);
    recordHeldTurn(services, authHold("auth-7"), 1_000);
    await scheduler.tick(1_000);
    await scheduler.tick(16 * 60_000);
    expect([prompts, abandoned, heldTurn(services, "auth-7")?.reason]).toEqual([[], [], "auth"]);
    // The refused run is over: the first pass to find it so re-mints and sends the turn again.
    await services.conversations.send("auth-7", { kind: "settle" }, 16 * 60_000).settled;
    await scheduler.tick(16 * 60_000 + 1);
    await settle(services, "auth-7");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("finish the report");
    expect(abandoned).toEqual([]);
});

test("a sign-in that renewed, its re-run refused by a conversation still busy, is given up without a word of reconnecting", async () => {
    const reasons: string[] = [];
    const base = authServices(mkdtempSync(join(tmpdir(), "turn-resume-")), fakeStore({ accessToken: "tok-2" }));
    const services: Services = {
        ...base,
        conversations: {
            ...base.conversations,
            send: (id, event, now) => {
                if (event.kind === "resume-abandoned") {
                    reasons.push(event.reason);
                }
                return base.conversations.send(id, event, now);
            },
        },
    };
    const driven = drivenBy(services, fakeWake([]));
    // Whatever took the conversation between the pass finding it free and the re-run's start still holds it.
    const refused: string[] = [];
    const scheduler = createTurnResumeScheduler({
        ...driven,
        turns: {
            ...driven.turns,
            start: async (turn) => {
                refused.push(turn.prompt);
                return "busy";
            },
        },
    });
    recordHeldTurn(services, authHold("auth-8"), 1_000);
    await scheduler.tick(1_000);
    await scheduler.tick(61_002);
    expect(refused).toHaveLength(1);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/renewed/);
    expect(reasons[0]).not.toMatch(/reconnect/);
});

// The breaker's wait lives in provider-health.ts; this module only picks which stranded turn spends it. Each test uses
// its own provider name since the breaker is process-wide.

const OUT_NOW = 5_000_000;

// A turn the provider's outage stranded; the provider that served it is the breaker's key.
const outage = (conversationId: string, provider: string): HeldTurn => ({
    input: { prompt: "finish the report", conversationId, isolated: true, agent: provider },
    reason: "outage",
    ran: false,
});

// `turnBreaks.outage` is the sandbox-wide answer; `armed` is the per-conversation override that takes precedence.
const outageServices = async (
    root: string,
    resumeAfterOutage = true,
    abandoned: string[] = [],
    armed: ReadonlyMap<string, boolean> = new Map(),
): Promise<Services> => {
    const services = fakeServices(root, abandoned, () => true, armed);
    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, turnBreaks: { ...settings.turnBreaks, outage: resumeAfterOutage ? "retry" : "wait" } });
    return services;
};

test("a stranded turn resumes once the provider's wait elapses, under a note saying why", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    const { retryAt } = recordProviderFailure("out-fire", OUT_NOW);
    recordHeldTurn(services, outage("out-1", "out-fire"), OUT_NOW);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));

    await scheduler.tick(retryAt - 1);
    await settle(services, "out-1");
    expect(prompts).toEqual([]);

    await scheduler.tick(retryAt);
    await settle(services, "out-1");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("finish the report");
    expect(prompts[0]).toMatch(/unavailable|outage/i);
    expect(heldTurn(services, "out-1")).toBeUndefined();
});

test("an outage costs ONE turn per window however many conversations are stranded on it", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    const { retryAt } = recordProviderFailure("out-herd", OUT_NOW);
    for (const id of ["herd-1", "herd-2", "herd-3", "herd-4"]) {
        recordHeldTurn(services, outage(id, "out-herd"), OUT_NOW);
    }
    const prompts: string[] = [];
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick(retryAt);
    await settle(services, "herd-1");

    // Firing moves the breaker's clock, so the other three are refused within this same pass.
    expect(prompts).toHaveLength(1);
    expect(heldTurn(services, "herd-1")).toBeUndefined();
    expect(heldTurn(services, "herd-2")).toEqual(expect.any(Object));
    expect(heldTurn(services, "herd-4")).toEqual(expect.any(Object));
    for (const id of ["herd-2", "herd-3", "herd-4"]) {
        clearPendingResume(services, id);
    }
});

test("evidence that the provider is back releases the stranded set without waiting out the backoff", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    recordProviderFailure("out-back", OUT_NOW);
    recordHeldTurn(services, outage("back-1", "out-back"), OUT_NOW);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(OUT_NOW);
    await settle(services, "back-1");
    expect(prompts).toEqual([]);

    recordProviderSuccess("out-back");
    await scheduler.tick(OUT_NOW + 1);
    await settle(services, "back-1");
    expect(prompts).toHaveLength(1);
});

test("with the toggle off the turn is remembered, not resumed: turning it on arms that same turn", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")), false);
    const { retryAt } = recordProviderFailure("out-toggle", OUT_NOW);
    recordHeldTurn(services, outage("toggle-1", "out-toggle"), OUT_NOW);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    await scheduler.tick(retryAt);
    await settle(services, "toggle-1");
    expect(prompts).toEqual([]);
    expect(heldTurn(services, "toggle-1")).toEqual(expect.any(Object));

    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, turnBreaks: { ...settings.turnBreaks, outage: "retry" } });
    await scheduler.tick(retryAt);
    await settle(services, "toggle-1");
    expect(prompts).toHaveLength(1);
});

test("a conversation armed on its own resumes while the sandbox default leaves the rest alone", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")), false, [], new Map([["own-armed", true]]));
    const { retryAt } = recordProviderFailure("out-own", OUT_NOW);
    recordHeldTurn(services, outage("own-armed", "out-own"), OUT_NOW);
    recordHeldTurn(services, outage("own-quiet", "out-own"), OUT_NOW + 1);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));

    await scheduler.tick(retryAt);
    await settle(services, "own-armed");
    expect(prompts).toHaveLength(1);
    // Remembered without ever spending the breaker's window.
    expect(heldTurn(services, "own-quiet")).toEqual(expect.any(Object));
    // Process-wide map: an uncleared entry here would leak into the next test's pass.
    clearPendingResume(services, "own-quiet");
});

test("a conversation that opted out stays stopped even though the sandbox default resumes", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")), true, [], new Map([["own-off", false]]));
    const { retryAt } = recordProviderFailure("out-opt", OUT_NOW);
    recordHeldTurn(services, outage("own-off", "out-opt"), OUT_NOW);
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));

    await scheduler.tick(retryAt);
    await settle(services, "own-off");
    expect(prompts).toEqual([]);
    expect(heldTurn(services, "own-off")).toEqual(expect.any(Object));
    clearPendingResume(services, "own-off");
});

test("a stranded turn nobody resumed within the hour is dropped rather than sprung back to life", async () => {
    const abandoned: string[] = [];
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")), true, abandoned);
    recordHeldTurn(services, outage("stale-1", "out-stale"), OUT_NOW - 61 * 60_000);
    const prompts: string[] = [];
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick(OUT_NOW);
    expect(prompts).toEqual([]);
    expect(heldTurn(services, "stale-1")).toBeUndefined();
    expect(abandoned).toEqual(["stale-1"]);
});

test("a pass that comes round while the last one still runs joins it, so a hold is given up once", async () => {
    const abandoned: string[] = [];
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")), true, abandoned);
    recordHeldTurn(services, outage("overlap-1", "out-overlap"), OUT_NOW - 61 * 60_000);
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake([])));
    // The second starts while the first awaits its abandon, before it has dropped the hold.
    await Promise.all([scheduler.tick(OUT_NOW), scheduler.tick(OUT_NOW + 5_000)]);
    expect(abandoned).toEqual(["overlap-1"]);
    expect(heldTurn(services, "overlap-1")).toBeUndefined();
});

test("a held turn that throws leaves the rest of the pass to run", async () => {
    const abandoned: string[] = [];
    let broken = true;
    const takes = (): boolean => {
        if (broken) {
            broken = false;
            throw new Error("the first abandon fails");
        }
        return true;
    };
    const services = fakeServices(mkdtempSync(join(tmpdir(), "turn-resume-")), abandoned, takes);
    recordHeldTurn(services, outage("throws-1", "out-throws"), OUT_NOW - 62 * 60_000);
    recordHeldTurn(services, outage("throws-2", "out-throws"), OUT_NOW - 61 * 60_000);
    await createTurnResumeScheduler(drivenBy(services, fakeWake([]))).tick(OUT_NOW);
    expect(abandoned).toEqual(["throws-1", "throws-2"]);
    expect(heldTurn(services, "throws-2")).toBeUndefined();
    expect(heldTurn(services, "throws-1")).toEqual(expect.any(Object));
    clearPendingResume(services, "throws-1");
});

test("once the attempt budget is spent the failure stands: the retrying is finite by design", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    const prompts: string[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, fakeWake(prompts)));
    let now = OUT_NOW;
    // Each iteration: a window releases one attempt, the attempt fails again, and the failure re-records the turn.
    for (let i = 0; i < OUTAGE_MAX_ATTEMPTS + 2; i += 1) {
        const { retryAt } = recordProviderFailure("out-spent", now);
        recordHeldTurn(services, outage("spent-1", "out-spent"), now);
        now = retryAt;
        await scheduler.tick(now);
        // Settles to avoid racing the next window's resume under the one-turn-per-conversation rule.
        await settle(services, "spent-1");
    }
    expect(prompts).toHaveLength(OUTAGE_MAX_ATTEMPTS);
    clearPendingResume(services, "spent-1");
});

test("the next turn on the conversation supersedes a pending outage resume", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    const { retryAt } = recordProviderFailure("out-super", OUT_NOW);
    recordHeldTurn(services, outage("super-1", "out-super"), OUT_NOW);
    clearPendingResume(services, "super-1");
    const prompts: string[] = [];
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick(retryAt);
    expect(prompts).toEqual([]);
});

test("one provider's outage never gates a conversation on another", async () => {
    const services = await outageServices(mkdtempSync(join(tmpdir(), "turn-resume-")));
    recordProviderFailure("out-claude", OUT_NOW);
    recordHeldTurn(services, outage("iso-claude", "out-claude"), OUT_NOW);
    recordHeldTurn(services, outage("iso-codex", "out-codex"), OUT_NOW);
    const prompts: string[] = [];
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick(OUT_NOW);
    await settle(services, "iso-codex");
    expect(prompts).toHaveLength(1);
    expect(heldTurn(services, "iso-codex")).toBeUndefined();
    expect(heldTurn(services, "iso-claude")).toEqual(expect.any(Object));
    clearPendingResume(services, "iso-claude");
});

// Boot pass over the turn journal: every surviving entry is a turn or fire cut off by the daemon dying; each is
// consumed exactly once.

// The real journal on a temp dir, filing each turn after the conversation row its begin would have written first: an
// interrupted turn seeded the way a daemon that died under it left one.
const journalOver = (root: string): TurnJournal => {
    const db = openConversationsDb(conversationsDbPath(root));
    const registry = sqliteAgentsStore(db);
    const journal = sqliteTurnJournal(db);
    return {
        ...journal,
        recordTurn: async (entry) => {
            if (!registry.has(entry.turn.conversationId)) {
                registry.save([conversationEntry({ id: entry.turn.conversationId })]);
            }
            await journal.recordTurn(entry);
        },
    };
};

// autoResumeOnRestart is opt-in and off by default, so a test expecting a re-run must set it explicitly.
const journalServices = async (root: string, autoResumeOnRestart = true): Promise<Services> => {
    const services = unstubbed<Services>("services", {
        ...fakeServices(root),
        turnJournal: journalOver(root),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        blocks: memoryBlocks(),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        // The provider's session store holds nothing to recover, so an interrupted turn records from its prompt.
        sessions: unstubbed<Services["sessions"]>("sessions", { readTail: async () => [] }),
    });
    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, autoResumeOnRestart });
    return services;
};

const journalled = (conversationId: string, extra: Partial<JournalledTurn> = {}): JournalledTurn => ({
    kind: "turn",
    turn: { prompt: "finish the report", messageId: "m-report", conversationId, isolated: true },
    startedAt: 10_000,
    attempts: 0,
    ...extra,
});

// Just inside the six-hour staleness cap, measured from the entry's startedAt.
const BOOT_AT = 10_000 + 60_000;

test("an interrupted chat turn is re-run under the restart note, on the session holding its partial work", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.turnJournal.recordTurn(journalled("rs-1", { sessionId: "s-partial" }));
    const prompts: string[] = [];
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        inputs.push(input);
        yield { kind: "done" };
    };
    await resumeInterruptedTurns(drivenBy(services, capture), BOOT_AT);

    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toMatch(/restarted/i);
    expect(prompts[0]).toContain("finish the report");
    expect(inputs[0]?.sessionId).toBe("s-partial");
});

// The composer's Start fresh is spent once its turn has a session of its own: asked again by the re-run, it would leave
// that session, and the work in it, for another. A turn cut before any session opened still owes it.
test("a re-run asks for a fresh session again only where the cut turn never opened one", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    const asked = (id: string) => ({ ...journalled(id).turn, startFresh: true as const });
    await services.turnJournal.recordTurn(journalled("rs-fresh-open", { sessionId: "s-partial", turn: asked("rs-fresh-open") }));
    await services.turnJournal.recordTurn(journalled("rs-fresh-owed", { turn: asked("rs-fresh-owed") }));
    const inputs: AgentTurn[] = [];
    await resumeInterruptedTurns(drivenBy(services, heldWake(inputs)), BOOT_AT);

    await waitFor(() => expect(inputs).toHaveLength(2), SETTLES);
    const by = new Map(inputs.map((input) => [input.conversationId, [input.sessionId, input.startFresh]]));
    expect(by.get("rs-fresh-open")).toEqual(["s-partial", undefined]);
    expect(by.get("rs-fresh-owed")).toEqual([undefined, true]);
});

// The re-run used to learn only that the sandbox restarted, and went looking for dev servers and /tmp files the restart
// had taken: it is now told what the restart cost it, after the note every reader recognises.
test("a cut turn's re-run is told what the restart cost it, and its words still come back out whole", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.turnJournal.recordTurn(journalled("rs-cost", { sessionId: "s-partial" }));
    const prompts: string[] = [];
    const cost = "The whole container restarted, so every process in it ended. /tmp was emptied, so anything written there is gone.";
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT, { resume: true, asked: false }, cost);

    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toBe(`${RESUME_NOTES.restart} ${RESTART_LOSSES} ${cost}\n\nfinish the report`);
    expect(withoutResumeNote(prompts[0] ?? "")).toBe("finish the report");
});

// The cut turn never settled, so nothing recorded the user's message; the re-run's notice stands in for a bubble that
// only exists if the boot writes it first.
test("a resumed restart keeps the user's message on the record, under the re-run's notice and with no second bubble", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root);
    await services.turnJournal.recordTurn(journalled("rs-kept", { sessionId: "s-partial" }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([], [{ kind: "delta", text: "report done" }, { kind: "done" }])), BOOT_AT);
    // The re-run's own rows land once it settles: the assistant's reply is the last thing written.
    await waitFor(async () => expect((await fileTranscriptRecord(root).read("rs-kept")).at(-1)?.text).toBe("report done"), SETTLES);

    const rows = await fileTranscriptRecord(root).read("rs-kept");
    expect(rows.map(({ role, text }) => ({ role, text }))).toEqual([
        { role: "user", text: "finish the report" },
        { role: "notice", text: "Sandbox back; picked up where it left off. Its background jobs ended." },
        { role: "assistant", text: "report done" },
    ]);
    expect(rows[0]).toMatchObject({ sentAt: 10_000, messageId: "m-report" });
});

// What a run drew, written as a live daemon writes it: the run's log in its conversation's unit (run-log.ts).
const loggedRun = async (root: string, conversationId: string, events: readonly AgentEvent[], settled = false): Promise<TurnRun> => {
    const run = new TurnRun([{ role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report" }], 10_000);
    const log = openRunLog(conversationUnit(root, conversationId), { run: run.id, startedAt: run.startedAt, rows: [...run.rows] }, () => {});
    run.tap = log.append;
    for (const event of events) {
        run.push(event);
    }
    if (settled) {
        await log.close(false);
        return run;
    }
    // The daemon died with the log open: what it had written stays, as the file a live run leaves.
    const file = join(conversationUnit(root, conversationId), `running-${run.id}.jsonl`);
    await log.flush();
    const written = await readFile(file, "utf8");
    await log.close(true);
    await writeFile(file, written);
    return run;
};

const codexWork: AgentEvent[] = [
    { kind: "delta", text: "Two chapters in." },
    {
        kind: "tool_call",
        id: "t1",
        name: "Bash",
        category: "execute",
        status: "completed",
        target: "pnpm build",
        content: [{ type: "text", text: "built" }],
    },
    { kind: "steer", text: "and add the appendix", sentAt: 20_000, messageId: "m-steer" },
];

// A Codex, Cursor or Gemini turn the daemon died under kept nothing but its prompt: no provider store is read for them.
test("a turn cut mid-run is recorded from its run's log, whatever runtime ran it, and the log goes", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root, false);
    const run = await loggedRun(root, "rs-logged", codexWork);
    await services.turnJournal.recordTurn(
        journalled("rs-logged", {
            turn: { prompt: "finish the report", messageId: "m-report", conversationId: "rs-logged", isolated: true, agent: "codex" },
            run: { id: run.id },
        }),
    );
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    const rows = await fileTranscriptRecord(root).read("rs-logged");
    expect(rows.slice(0, -1)).toEqual([...run.rows]);
    expect(rows.at(-1)).toMatchObject({ role: "notice", noticeCode: { code: "restartInterrupted" } });
    expect(await readRunLog(conversationUnit(root, "rs-logged"), run.id)).toBeUndefined();
    expect(await services.turnJournal.list()).toEqual([]);
});

// The steer may never have reached the CLI before the daemon died; the re-run is told, whatever its session holds.
test("a cut turn's re-run hears what was said into it while it ran", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root);
    const run = await loggedRun(root, "rs-steered", codexWork);
    await services.turnJournal.recordTurn(journalled("rs-steered", { sessionId: "s-partial", run: { id: run.id } }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);

    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain("- and add the appendix");
    expect(withoutResumeNote(prompts[0] ?? "")).toBe("finish the report");
});

// A crash between the record taking the run and the journal letting it go: the boot finds the entry, not a second copy.
test("a cut turn whose rows are already on the record is not written a second time", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root, false);
    const run = await loggedRun(root, "rs-twice", codexWork);
    await fileTranscriptRecord(root).append("rs-twice", [...run.rows]);
    await services.turnJournal.recordTurn(journalled("rs-twice", { run: { id: run.id } }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect(await fileTranscriptRecord(root).read("rs-twice")).toEqual([...run.rows]);
});

// A record that refused a settled turn's rows: the boot writes them from the log the run kept, and runs nothing.
test("a settled turn the record refused is recorded at the next boot, never run again", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root);
    const run = await loggedRun(root, "rs-settled", [...codexWork, { kind: "delta", text: "Done." }], true);
    await services.turnJournal.recordTurn(journalled("rs-settled", { run: { id: run.id, rows: [...run.rows], settled: true } }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);

    expect(prompts).toEqual([]);
    expect(await fileTranscriptRecord(root).read("rs-settled")).toEqual([...run.rows]);
    expect(await services.turnJournal.list()).toEqual([]);
    expect(await unrecordedRuns(conversationUnit(root, "rs-settled"))).toEqual([]);
});

// Turns land in the order they ran: an earlier one the record missed goes first, the next one beneath it.
test("a turn's rows wait behind an earlier run the record missed, which goes down first", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root);
    const missed = await loggedRun(root, "rs-order", [{ kind: "delta", text: "the first answer" }], true);
    const started = made(
        await startConversationTurn(services, fakeWake([], [{ kind: "delta", text: "the second answer" }, { kind: "done" }]), {
            prompt: "and now this",
            conversationId: "rs-order",
            isolated: true,
        }),
    );
    await started.waitUntilRecorded();

    const texts = (await fileTranscriptRecord(root).read("rs-order")).map((row) => row.text);
    expect(texts).toEqual(["finish the report", "the first answer", "and now this", "the second answer"]);
    expect(missed.id).not.toBe(started.id);
});

test("a resumed restart whose record write fails keeps the journal entry and runs nothing yet", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root);
    const services = unstubbed<Services>("services", {
        ...base,
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            ...base.transcripts,
            append: async () => {
                throw new Error("disk unavailable");
            },
        }),
    });
    await services.turnJournal.recordTurn(journalled("rs-unwritten"));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);

    expect(prompts).toEqual([]);
    // Untouched, attempt unspent: the next boot gets the same choice this one had.
    expect(await services.turnJournal.list()).toEqual([expect.objectContaining({ kind: "turn", attempts: 0 })]);
});

test("the attempt is spent on disk BEFORE the turn restarts, so a turn that kills the daemon cannot loop the boot", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const real = journalOver(root);
    await real.recordTurn(journalled("rs-spend"));
    // The order log avoids a race with the resumed run's own fire-and-forget journal write.
    const order: string[] = [];
    const services = unstubbed<Services>("services", {
        ...(await journalServices(root)),
        turnJournal: {
            ...real,
            recordTurn: async (entry: JournalledTurn) => {
                order.push(`record:attempts=${entry.attempts}`);
                await real.recordTurn(entry);
            },
        },
    });
    const wake: TurnStarter["stream"] = async function* () {
        order.push(`wake`);
        yield { kind: "done" };
    };
    await resumeInterruptedTurns(drivenBy(services, wake), BOOT_AT);
    await waitFor(() => expect(order).toContain(`wake`), SETTLES);

    expect(order[0]).toBe(`record:attempts=1`);
    expect(order.indexOf(`record:attempts=1`)).toBeLessThan(order.indexOf(`wake`));
});

test("an entry whose attempt is already spent is dropped WITHOUT running: no boot loop on a turn that kills the daemon", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.turnJournal.recordTurn(journalled("rs-spent", { attempts: 1 }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    expect(prompts).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
});

// 2026-11-17, the shinobi-society audit: a second restart twelve minutes after the first cut the same working re-run,
// which then stood "its one re-run is already spent" until the owner typed Continue.
test("a re-run cut after real progress earns another, up to the ceiling and no further", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    const tools = ["t1", "t2", "t3"].map((id) => ({ id, name: "Bash", category: "execute" as const, status: "completed" as const }));
    const rows: TranscriptRow[] = [
        { role: "user", text: "finish the report" },
        { role: "assistant", text: "Capturing.", tools },
    ];
    await services.turnJournal.recordTurn(journalled("rs-earned", { attempts: 1, run: { id: "run-earned", rows } }));
    await services.turnJournal.recordTurn(journalled("rs-ceiling", { attempts: 3, run: { id: "run-ceiling", rows } }));
    const ran: string[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        ran.push(input.conversationId ?? "");
        yield { kind: "done" };
    };
    await resumeInterruptedTurns(drivenBy(services, capture), BOOT_AT);
    await waitFor(() => expect(ran).toEqual(["rs-earned"]), SETTLES);
    expect(
        (await services.turnJournal.list()).map((entry) => (entry.kind === "turn" ? entry.turn.conversationId : entry.conversationId)),
    ).not.toContain("rs-ceiling");
});

test("an entry older than the staleness cap is dropped: a sandbox off for the weekend must not wake mid-thought", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.turnJournal.recordTurn(journalled("rs-stale"));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), 10_000 + 7 * 60 * 60_000);
    expect(prompts).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
});

test("autoResumeOnRestart off records the interruption and re-runs nothing", async () => {
    // Off is the SandboxSettingsSchema default: the journal drains and records the interruption, but nothing runs.
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root, false);

    await services.turnJournal.recordTurn(journalled("rs-off"));
    await services.automations.upsert(automationConfig("nightly", { prompt: "sweep" }));
    await services.turnJournal.recordFire({
        kind: "automation",
        automationId: "nightly",
        conversationId: "a-nightly-1",
        startedAt: 10_000,
        attempts: 0,
    });

    const prompts: string[] = [];
    const driven = drivenBy(services, fakeWake(prompts));
    await resumeInterruptedTurns(driven, BOOT_AT);
    await resumeInterruptedFires(driven, BOOT_AT);
    expect(prompts).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
    // Written to the transcript with an explicit notice before the journal entry drains.
    expect(await fileTranscriptRecord(root).read("rs-off")).toEqual(
        withIds([
            { role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report" },
            {
                role: "notice",
                text: `The sandbox restarted mid-turn; its background jobs ended. Continue picks it up.`,
                noticeCode: { code: "restartInterrupted" },
            },
        ]),
    );
    expect((await services.automations.get("nightly"))?.runs[0]).toMatchObject({ outcome: "interrupted" });
});

// E2: after a rebuild the owner started with agents mid-turn, and asked in the dialog to continue them, the cut turns
// run again by themselves even though autoResumeOnRestart is off; the next plain restart leaves them to wait again.
test("a restart the owner asked to pick up after resumes the cut turns with autoResumeOnRestart off", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")), false);
    await services.turnJournal.recordTurn(journalled("rs-asked", { sessionId: "s-partial" }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(
        drivenBy(services, fakeWake(prompts)),
        BOOT_AT,
        restartResume({ ownerAsked: true, storm: false, autoResumeOnRestart: false }),
    );
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toMatch(/restarted/i);
    expect(prompts[0]).toContain("finish the report");
});

// 2026-10-05: a boot in a restart storm (system/boot/boot-history.ts) resumes nothing, the owner's ask included: each
// resume could be what brings the next restart, so the cut turns stand interrupted on the record.
test("a restart storm's boot resumes nothing, ask or setting, and leaves each cut turn interrupted on the record", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const services = await journalServices(root, true);
    await services.turnJournal.recordTurn(journalled("rs-storm", { sessionId: "s-partial" }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(
        drivenBy(services, fakeWake(prompts)),
        BOOT_AT,
        restartResume({ ownerAsked: true, storm: true, autoResumeOnRestart: true }),
    );
    expect(prompts).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
    expect((await fileTranscriptRecord(root).read("rs-storm")).at(-1)).toMatchObject({ role: "notice", noticeCode: { code: "restartInterrupted" } });
});

// What a boot pass said and filed: every log line it wrote, and every ledger row it appended.
const witnessed = (base: Services): { services: Services; lines: { fields: Record<string, unknown>; message: string }[]; rows: unknown[] } => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    const rows: unknown[] = [];
    const say = (fields: Record<string, unknown>, message: string): void => void lines.push({ fields, message });
    const services = unstubbed<Services>("services", {
        ...base,
        logger: unstubbed<Services["logger"]>("logger", { info: say as never, warn: say as never, error: say as never, debug: () => {} }),
        usage: unstubbed<Services["usage"]>("usage", {
            turns: async () => [],
            record: async (row) => void rows.push(row),
        }),
    });
    return { services, lines, rows };
};

// A turn a restart cut never settled, so nothing wrote its ledger row, and the one line it got named its conversation
// alone (2026-10-11): the boot pass now says which run it was, which run it became and where it runs, and files the row.
test("a cut turn's re-run is one line naming the run it was, the run it became and where it runs, and one ledger row", async () => {
    const { services, lines, rows } = witnessed(await journalServices(mkdtempSync(join(tmpdir(), "restart-"))));
    await services.turnJournal.recordTurn(journalled("rs-line", { sessionId: "s-partial", run: { id: "run-cut" } }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    const fired = lines.find((line) => line.message.startsWith("restart auto-resume fired"));
    const rerun = String(fired?.fields["run"]);
    expect(fired?.fields).toMatchObject({
        conversationId: "rs-line",
        previousRun: "run-cut",
        run: expect.any(String),
        sessionId: "s-partial",
        provider: "claude",
        harness: "native",
        why: "autoResumeOnRestart",
        headroom: "not known spent",
    });
    expect(rerun).not.toBe("run-cut");
    await waitFor(() => expect(rows).toHaveLength(1), SETTLES);
    expect(rows[0]).toMatchObject({
        provider: "claude",
        outcome: "cancelled",
        errorCode: "interrupted",
        errorMessage: `cut by a daemon restart; re-run as run ${rerun}`,
        conversationId: "rs-line",
        run: "run-cut",
        sessionId: "s-partial",
        turns: 0,
        costUsd: 0,
    });
    // The re-run's own lines: accepted under its new run as the sandbox's auto-resume, and ended.
    await waitFor(() => expect(lines.map((line) => line.message)).toContain("turn ended"), SETTLES);
    expect(lines.find((line) => line.message === "turn accepted")?.fields).toMatchObject({ run: rerun, startedBy: "auto-resume" });
    expect(lines.find((line) => line.message === "turn ended")?.fields).toMatchObject({ run: rerun, outcome: "ok" });
});

test("a cut turn left on the record says why on its line, and its ledger row says so too", async () => {
    const { services, lines, rows } = witnessed(await journalServices(mkdtempSync(join(tmpdir(), "restart-")), false));
    await services.turnJournal.recordTurn(journalled("rs-left", { run: { id: "run-left" } }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect(lines.find((line) => line.message.startsWith("interrupted turn not resumed"))?.fields).toMatchObject({
        conversationId: "rs-left",
        previousRun: "run-left",
        why: "autoResumeOnRestart is off",
    });
    await waitFor(() => expect(rows).toHaveLength(1), SETTLES);
    expect(rows[0]).toMatchObject({
        outcome: "cancelled",
        errorCode: "interrupted",
        errorMessage: "cut by a daemon restart; not resumed: autoResumeOnRestart is off",
        run: "run-left",
        durationMs: BOOT_AT - 10_000,
    });
});

// The transcript record is appended per settled turn, so an interrupted turn recorded nothing; boot reads the session's
// streamed tail before consuming its journal entry, the last moment it can.
test("an interrupted turn is recorded from the work it did, not from its prompt alone", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root, false);
    const services = unstubbed<Services>("services", {
        ...base,
        sessions: unstubbed<Services["sessions"]>("sessions", {
            ...base.sessions,
            readTail: async (_dir: string, id: string, since: number) => [
                { role: "user", text: "finish the report" },
                { role: "assistant", text: `two chapters in, on ${id} since ${since}` },
            ],
        }),
    });
    await services.turnJournal.recordTurn(journalled("rs-work", { sessionId: "s-partial" }));

    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect(await fileTranscriptRecord(root).read("rs-work")).toEqual(
        withIds([
            // sentAt is the turn's own start time, not the provider's, and the id is its sender's, as on every other user row.
            { role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report" },
            // Reads the session the journal recorded, from the turn's own start; the registry entry may predate it.
            { role: "assistant", text: "two chapters in, on s-partial since 10000" },
            {
                role: "notice",
                text: `The sandbox restarted mid-turn; its background jobs ended. Continue picks it up.`,
                noticeCode: { code: "restartInterrupted" },
            },
        ]),
    );
});

// A window that followed the cut run holds its rows as drawn, and finds the record's copy of them by the run they name
// (the editor's mergeRecorded). Unnamed, both copies stood in the chat (ocean-bsfs, 2026-12-24).
test("rows read back from the provider's store name the run the restart cut", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root, false);
    const services = unstubbed<Services>("services", {
        ...base,
        sessions: unstubbed<Services["sessions"]>("sessions", {
            ...base.sessions,
            readTail: async () => [
                { role: "user", text: "finish the report" },
                { role: "assistant", text: "two chapters in" },
            ],
        }),
    });
    await services.turnJournal.recordTurn(journalled("rs-named", { sessionId: "s-partial", run: { id: "run-cut" } }));

    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    const rows = await fileTranscriptRecord(root).read("rs-named");
    expect(rows.slice(0, 2).map(({ text, run }) => [text, run])).toEqual([
        ["finish the report", "run-cut"],
        ["two chapters in", "run-cut"],
    ]);
});

// The provider's store keeps an ask with no answer as a card still up; its waiter died with the daemon.
test("an interrupted turn's card is recorded as nobody's decision, never as one still waiting", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root, false);
    const services = unstubbed<Services>("services", {
        ...base,
        sessions: unstubbed<Services["sessions"]>("sessions", {
            readTail: async () => [
                { role: "user", text: "finish the report" },
                { role: "assistant", text: "", question: { requestId: "toolu_1", questions: [], status: "pending" } },
            ],
        }),
    });
    await services.turnJournal.recordTurn(journalled("rs-asked", { sessionId: "s-partial" }));

    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect((await fileTranscriptRecord(root).read("rs-asked"))[1]?.question?.status).toBe("cancelled");
});

// A re-run journals its own prompt, which opens with the resume note; cut again, the session's first user row is that
// note and the repeated request, which is no new message from anyone.
test("a re-run cut by a second restart records its notice, not its repeated prompt as a user bubble", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root, false);
    const prompt = withResumeNote("finish the report", RESUME_NOTES.restart);
    const services = unstubbed<Services>("services", {
        ...base,
        sessions: unstubbed<Services["sessions"]>("sessions", {
            readTail: async () => [
                { role: "user", text: prompt },
                { role: "assistant", text: "chapter three" },
            ],
        }),
    });
    await services.turnJournal.recordTurn(
        journalled("rs-again", {
            sessionId: "s-partial",
            attempts: 1,
            turn: { prompt, messageId: "m-report", conversationId: "rs-again", isolated: true },
        }),
    );

    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect((await fileTranscriptRecord(root).read("rs-again")).map(({ role, text }) => ({ role, text }))).toEqual([
        { role: "notice", text: "Sandbox back; picked up where it left off. Its background jobs ended." },
        { role: "assistant", text: "chapter three" },
        { role: "notice", text: `The sandbox restarted mid-turn; its background jobs ended. Continue picks it up.` },
    ]);
});

test("a failed interrupted-transcript append retains the journal for a later boot", async () => {
    const root = mkdtempSync(join(tmpdir(), "restart-"));
    const base = await journalServices(root, false);
    const services = unstubbed<Services>("services", {
        ...base,
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            ...base.transcripts,
            append: async () => {
                throw new Error("disk unavailable");
            },
        }),
    });
    await services.turnJournal.recordTurn(journalled("rs-retry"));

    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    expect((await services.turnJournal.list()).map((entry) => entry.kind === "turn" && entry.turn.conversationId)).toEqual(["rs-retry"]);
});

test("an interrupted fire records `interrupted`, then re-fires with its snapshotted payload through the guard", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    // The guard passes only because the payload reached it: proof the re-fire runs the real gate, not around it.
    await services.automations.upsert(
        automationConfig("hook", { trigger: { kind: "event" }, guard: `test "$AUTOMATION_PAYLOAD" = "ping"`, prompt: "handle it" }),
    );
    const origin = { automationId: "hook", provider: "webhook" };
    await services.turnJournal.recordFire({
        kind: "automation",
        automationId: "hook",
        conversationId: "a-hook-1",
        payload: "ping",
        origin,
        startedAt: 10_000,
        attempts: 0,
    });

    const prompts: string[] = [];
    await resumeInterruptedFires(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await waitFor(async () => expect((await services.automations.get("hook"))?.runs).toHaveLength(2), SETTLES);

    const runs = (await services.automations.get("hook"))?.runs ?? [];
    // runs sorts newest first: the completed re-fire sits above the interrupted record it replaced.
    expect(runs[0]?.outcome).toBe("completed");
    expect(runs[1]?.outcome).toBe("interrupted");
    expect(runs.map((run) => run.conversationId)).toEqual(["a-hook-1", "a-hook-1"]);
    expect(prompts).toEqual(["handle it\n\n--- Event payload ---\nping"]);
});

test("a re-fire skips the approval gate: the wake was already past it when the daemon died", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.automations.upsert(automationConfig("gated", { prompt: "sweep", requireApproval: true }));
    await services.turnJournal.recordFire({ kind: "automation", automationId: "gated", conversationId: "a-gated-1", startedAt: 10_000, attempts: 0 });

    const prompts: string[] = [];
    await resumeInterruptedFires(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await waitFor(() => expect(prompts).toEqual(["sweep"]), SETTLES);
    // Re-holding it would ask a question the owner has already answered.
    expect(await services.heldWakes.list()).toEqual([]);
});

test("an entry for an automation since deleted or disabled is consumed, not left to invent a run on every boot", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    await services.automations.upsert(automationConfig("off", { prompt: "sweep", enabled: false }));
    await services.turnJournal.recordFire({ kind: "automation", automationId: "off", conversationId: "a-off-1", startedAt: 10_000, attempts: 0 });
    await services.turnJournal.recordFire({
        kind: "automation",
        automationId: "deleted",
        conversationId: "a-deleted-1",
        startedAt: 10_000,
        attempts: 0,
    });

    const prompts: string[] = [];
    await resumeInterruptedFires(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    expect(prompts).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
    expect((await services.automations.get("off"))?.runs[0]?.outcome).toBe("interrupted");
});

test("an empty journal is a no-op: a clean shutdown reads the settings for nothing", async () => {
    const services = await journalServices(mkdtempSync(join(tmpdir(), "restart-")));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    expect(prompts).toEqual([]);
});

// Rehydration is not a re-run: parked cards restore verbatim under their original request ids, and nothing spends a
// token until the user answers. autoResumeOnRestart (kept off here) gates unattended re-runs only, not this.
const parkedServices = async (root: string): Promise<{ services: Services; observed: AgentEvent[]; resuming: string[] }> => {
    const observed: AgentEvent[] = [];
    const resuming: string[] = [];
    const services = unstubbed<Services>("services", {
        ...(await journalServices(root, false)),
        // The placeholder's frames are what the fleet would see; a promised resume is noted by conversation. On the
        // journal's own database file, where the placeholder re-journals the turn it rehydrates.
        ...notedFleet(
            (id, event) => {
                if (event.kind === "frame") {
                    observed.push(event.frame);
                }
                if (event.kind === "resume-promised") {
                    resuming.push(id);
                }
            },
            fleetStoreOver(openConversationsDb(conversationsDbPath(root))),
        ),
    });
    return { services, observed, resuming };
};

const planRequest = (requestId: string): ParkedRequest => ({ kind: "plan", requestId, text: "1. Ship it" });
const questionRequest = (requestId: string): ParkedRequest => ({
    kind: "question",
    requestId,
    questions: [
        {
            question: "Deploy now?",
            header: "Deploy",
            multiSelect: false,
            options: [
                { label: "Yes", description: "ship it" },
                { label: "No", description: "hold it" },
            ],
        },
    ],
});
const permissionRequest = (requestId: string): ParkedRequest => ({
    kind: "permission",
    requestId,
    toolName: "Bash",
    title: "Claude wants to run pnpm deploy",
});

const parkedEntry = (conversationId: string, cards: ParkedRequest[], extra: Partial<JournalledTurn> = {}): JournalledTurn =>
    journalled(conversationId, { sessionId: "s-parked", parked: cards, ...extra });

// True once the cards' frames have folded through registry observe, the same moment the fleet and any attached window
// render them.
const cardsUp = async (observed: AgentEvent[], kind: ParkedRequest["kind"]): Promise<void> => {
    await waitFor(() => expect(observed.map((event) => event.kind)).toContain(kind), SETTLES);
};

test("a parked turn is rehydrated at boot: the cards go back up as they stood, and nothing runs until the user answers", async () => {
    const { services, observed, resuming } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-up", [planRequest("r-up")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "plan");

    // Session frame comes first, then the card verbatim: same id and text, so a saved answer draft still matches.
    expect(observed[0]).toEqual({ kind: "session", sessionId: "s-parked", provider: "claude" });
    expect(observed[1]).toEqual(planRequest("r-up"));
    expect(prompts).toEqual([]);
    // Re-journals through the ordinary frame loop, so a second restart rehydrates it again.
    await waitFor(async () => {
        const [entry] = await services.turnJournal.list();
        expect(entry?.kind === "turn" ? (entry.parked ?? []).map((card) => card.requestId) : []).toEqual(["r-up"]);
    }, SETTLES);

    // Stopping a rehydrated park behaves like stopping a live turn: cards resolve without a reply and the journal entry
    // drains.
    expect(services.conversations.abort("pk-up")).toBe(true);
    await settle(services, "pk-up");
    expect(observed).toContainEqual({ kind: "resolved", requestId: "r-up" });
    expect(prompts).toEqual([]);
    expect(resuming).toEqual([]);
    await waitFor(async () => expect(await services.turnJournal.list()).toEqual([]), SETTLES);
});

test("approving the restored plan resumes the session in the posture a live approval grants", async () => {
    const { services, observed, resuming } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-plan", [planRequest("r-plan")]));
    const prompts: string[] = [];
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        inputs.push(input);
        yield { kind: "done" };
    };
    await resumeInterruptedTurns(drivenBy(services, capture), BOOT_AT);
    await cardsUp(observed, "plan");

    expect(services.cards.resolve({ kind: "plan", requestId: "r-plan", approve: true, feedback: "Keep the API compatible" })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]?.startsWith(RESUME_NOTES.answered)).toBe(true);
    expect(prompts[0]).toContain("The user approved the plan with these instructions:\nKeep the API compatible");
    // bypassPermissions is POST_PLAN_MODE; a restart must not re-add per-tool prompts a live approval already spared.
    expect(inputs[0]).toMatchObject({ conversationId: "pk-plan", sessionId: "s-parked", permissionMode: "bypassPermissions" });
    expect(observed.map((event) => event.kind)).toContain("mode");
    // `resuming` holds the card out of Finished for the blink between placeholder and resumed turn.
    expect(resuming).toEqual(["pk-plan"]);
    await settle(services, "pk-plan");
});

test("rejecting the restored plan with feedback goes back into plan mode carrying it", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-rej", [planRequest("r-rej")]));
    const prompts: string[] = [];
    const inputs: AgentTurn[] = [];
    const capture: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        inputs.push(input);
        yield { kind: "done" };
    };
    await resumeInterruptedTurns(drivenBy(services, capture), BOOT_AT);
    await cardsUp(observed, "plan");

    // Notes that read like consent ("proceed, but…") must stay a rejection, framed as the live gate frames it.
    const feedback = "Proceed, but use pnpm, not npm.";
    expect(services.cards.resolve({ kind: "plan", requestId: "r-rej", approve: false, feedback })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain(`The user rejected the plan. It is not approved for execution. Feedback:\n${feedback}`);
    expect(inputs[0]).toMatchObject({ permissionMode: "plan" });
    await settle(services, "pk-rej");
});

test("answering the restored question resumes with the picks, worded as a live answer is", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-q", [questionRequest("r-q")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "question");

    expect(services.cards.resolve({ kind: "question", requestId: "r-q", answers: { "Deploy now?": ["Yes"] } })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    // formatAnswers' own wording, so a restart reads identically to a live answer.
    expect(prompts[0]).toMatch(/user answered/i);
    expect(prompts[0]).toContain("Yes");
    await settle(services, "pk-q");
});

// A page the agent asked on, put back as itself: nothing runs until the person answers, and the answer is told as the
// ask tool would have told it.
test("answering a restored page ask resumes with the page's own answer", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    const page: ParkedRequest = {
        kind: "page_ask",
        requestId: "r-page",
        page: { id: "p-palette", title: "Pick a palette", path: "pages/palette.html" },
    };
    await services.turnJournal.recordTurn(parkedEntry("pk-page", [page]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "page_ask");

    expect(services.cards.resolve({ kind: "page_ask", requestId: "r-page", value: '{"palette":"dusk"}' })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain('The user answered on the page "Pick a palette":\n{"palette":"dusk"}');
    await settle(services, "pk-page");
});

// A starter that does not wait behind the promised resume (an automation's fire, a re-run) can take the conversation in
// the moment between the placeholder letting go and the answer's turn starting; the answer then waits behind it.
test("an answer whose turn another start beat to the conversation is said as the person's, not dropped", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-beaten", [questionRequest("r-beaten")]));
    const prompts: string[] = [];
    const driven = drivenBy(services, fakeWake(prompts));
    const said: Said[] = [];
    const beaten: Services = unstubbed<Services>("services", {
        ...driven,
        turns: {
            ...driven.turns,
            start: async (turn, options) => (turn.resume === "answered" ? "busy" : await driven.turns.start(turn, options)),
            say: async (words) => {
                said.push(words);
                return { delivered: "queued" };
            },
        },
    });
    await resumeInterruptedTurns(beaten, BOOT_AT);
    await cardsUp(observed, "question");

    expect(services.cards.resolve({ kind: "question", requestId: "r-beaten", answers: { "Deploy now?": ["Yes"] } })).toBe("settled");
    await waitFor(() => expect(said).toHaveLength(1), SETTLES);
    expect(said[0]).toMatchObject({ voice: "person", turn: { conversationId: "pk-beaten", resume: "answered", sessionId: "s-parked" } });
    expect(said[0]?.turn.prompt).toContain("Yes");
    expect(prompts).toEqual([]);
});

// 2026-10-06: a restart while a question was up brought the turn back as a new run that told its prompt again, so a window
// still showing the run drew the prompt and the card a second time beneath it, both answerable, and the record kept
// neither what the turn had done before it asked nor the hour the prompt was sent.
test("a parked run comes back as itself: its id, its start and its rows, the card raised again where it stood", async () => {
    const root = mkdtempSync(join(tmpdir(), "parked-"));
    const { services, observed } = await parkedServices(root);
    const asked = questionRequest("r-same");
    const card = { requestId: "r-same", questions: asked.kind === "question" ? asked.questions : [], status: "pending" as const };
    const prompt: TranscriptRow = { role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report", run: "run-parked" };
    const work: TranscriptRow = { role: "assistant", text: "Typecheck passed.", run: "run-parked" };
    const raised: TranscriptRow = { role: "assistant", text: "", question: card, run: "run-parked" };
    const drawn = [prompt, work, raised];
    await services.turnJournal.recordTurn(parkedEntry("pk-same", [asked], { run: { id: "run-parked", rows: drawn } }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "question");

    // A window showing run-parked finds its rows by that id and redraws them in place; three rows, not five.
    const carried = turnRunOf(services.conversations, "pk-same");
    expect(carried?.id).toBe("run-parked");
    expect(carried?.startedAt).toBe(10_000);
    // Named as the run that drew them named them; this journal entry's rows, written by hand, carried none.
    expect(carried?.rows).toEqual(withIds(drawn));
    // A second restart finds the same run, rows and all, to bring back again: under the same ids, so a window holding
    // them still recognises every row.
    await waitFor(async () => {
        const [entry] = await services.turnJournal.list();
        expect(entry?.kind === "turn" ? entry.run : undefined).toEqual({ id: "run-parked", rows: [...(carried?.rows ?? [])] });
    }, SETTLES);

    expect(services.cards.resolve({ kind: "question", requestId: "r-same", answers: { "Deploy now?": ["Yes"] } })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    const record = fileTranscriptRecord(root);
    await waitFor(async () => expect(await record.read("pk-same")).toHaveLength(4), SETTLES);
    const [recordedPrompt, recordedWork, answered, answer] = await record.read("pk-same");
    // What it did before it asked, the prompt at the hour it was sent, and the card answered once, where it stood.
    expect([recordedPrompt, recordedWork]).toEqual([prompt, work].map((row, at) => ({ ...row, rowId: carried?.rows[at]?.rowId })));
    expect(answered).toEqual({
        ...raised,
        question: { ...card, status: "answered", answers: { "Deploy now?": ["Yes"] } },
        rowId: carried?.rows[2]?.rowId,
    });
    // The answer is a message of its own, never wearing the prompt's id.
    expect(answer).toMatchObject({ role: "user", messageId: expect.any(String) });
    expect(answer?.messageId).not.toBe("m-report");
});

test("a carried run's card that nothing raises again is frozen as nobody's decision, not left to answer into nothing", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    const asked = questionRequest("r-up");
    const drawn: TranscriptRow[] = [
        { role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report", run: "run-two" },
        {
            role: "assistant",
            text: "",
            browserHelp: { requestId: "r-browser", session: "s-browser", account: "github", message: "Solve the captcha", status: "pending" },
            run: "run-two",
        },
    ];
    await services.turnJournal.recordTurn(parkedEntry("pk-stale", [asked], { run: { id: "run-two", rows: drawn } }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);
    await cardsUp(observed, "question");

    const rows = turnRunOf(services.conversations, "pk-stale")?.rows ?? [];
    expect(rows[1]?.browserHelp?.status).toBe("cancelled");
    expect(rows[2]?.question).toMatchObject({ requestId: "r-up", status: "pending" });
    expect(services.conversations.abort("pk-stale")).toBe(true);
    await settle(services, "pk-stale");
});

// The rehydrate line once read as a success at the very moment a parked run came back as a new one; it now says which.
test("a parked run's line says whether it came back under its own run id or a new one", async () => {
    const parked = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    const { services, lines } = witnessed(parked.services);
    const drawn: TranscriptRow[] = [{ role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report", run: "run-own" }];
    await services.turnJournal.recordTurn(parkedEntry("pk-own", [questionRequest("r-own")], { run: { id: "run-own", rows: drawn } }));
    await services.turnJournal.recordTurn(parkedEntry("pk-new", [questionRequest("r-new")]));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);
    await cardsUp(parked.observed, "question");

    const own = lines.find((line) => line.fields["conversationId"] === "pk-own" && line.message.startsWith("parked turn"));
    expect(own?.message).toMatch(/under its own run id/);
    expect(own?.fields).toMatchObject({ run: "run-own", previousRun: "run-own", rows: 1, requests: 1, sessionId: "s-parked" });
    await waitFor(
        () => expect(lines.some((line) => line.fields["conversationId"] === "pk-new" && line.message.startsWith("parked turn"))).toBe(true),
        SETTLES,
    );
    const fresh = lines.find((line) => line.fields["conversationId"] === "pk-new" && line.message.startsWith("parked turn"));
    expect(fresh?.message).toMatch(/under a new run id/);
    expect(fresh?.fields["previousRun"]).toBeUndefined();
    for (const id of ["pk-own", "pk-new"]) {
        services.conversations.abort(id);
        await settle(services, id);
    }
});

// An entry an older build journalled carries no run: it opens on its prompt again, still at the hour it was sent.
test("a parked turn journalled without its run opens on its prompt at the time it was sent", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-old", [questionRequest("r-old")]));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);
    await cardsUp(observed, "question");

    const run = turnRunOf(services.conversations, "pk-old");
    expect(run?.startedAt).toBe(10_000);
    expect(run?.rows[0]).toMatchObject({ role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report" });
    expect(services.conversations.abort("pk-old")).toBe(true);
    await settle(services, "pk-old");
});

test("dismissing the restored question ends the turn quietly, exactly as a live dismissal does", async () => {
    const { services, observed, resuming } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-dis", [questionRequest("r-dis")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "question");

    expect(services.cards.resolve({ kind: "question", requestId: "r-dis", cancelled: true })).toBe("settled");
    await settle(services, "pk-dis");
    expect(prompts).toEqual([]);
    expect(resuming).toEqual([]);
    await waitFor(async () => expect(await services.turnJournal.list()).toEqual([]), SETTLES);
});

test("allowing the restored permission resumes the turn told to run the tool", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-allow", [permissionRequest("r-allow")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "permission");

    expect(services.cards.resolve({ kind: "permission", requestId: "r-allow", decision: "once" })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]?.startsWith(RESUME_NOTES.answered)).toBe(true);
    expect(prompts[0]).toMatch(/allowed Bash/i);
    await settle(services, "pk-allow");
});

test("denying the restored permission with feedback resumes as a redirection; a bare deny ends the turn", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-redir", [permissionRequest("r-redir")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "permission");
    const feedback = "Read the file instead.";
    expect(services.cards.resolve({ kind: "permission", requestId: "r-redir", decision: "deny", feedback })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toContain(feedback);
    await settle(services, "pk-redir");

    // A bare deny is the user pulling the plug, as live: nothing resumes.
    const bare = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await bare.services.turnJournal.recordTurn(parkedEntry("pk-bare", [permissionRequest("r-bare")]));
    const barePrompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(bare.services, fakeWake(barePrompts)), BOOT_AT);
    await cardsUp(bare.observed, "permission");
    expect(bare.services.cards.resolve({ kind: "permission", requestId: "r-bare", decision: "deny" })).toBe("settled");
    await settle(bare.services, "pk-bare");
    expect(barePrompts).toEqual([]);
    expect(bare.resuming).toEqual([]);
});

test("one answer resumes a turn parked on several cards: the others freeze cancelled", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-multi", [questionRequest("r-mq"), permissionRequest("r-mp")]));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), BOOT_AT);
    await cardsUp(observed, "permission");

    expect(services.cards.resolve({ kind: "permission", requestId: "r-mp", decision: "once" })).toBe("settled");
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    expect(prompts[0]).toMatch(/allowed Bash/i);
    expect(observed).toContainEqual({ kind: "resolved", requestId: "r-mq" });
    await settle(services, "pk-multi");
});

// 2026-10-05: a parked turn whose cards cannot come back (its conversation archived) was tried at every boot, for ever.
test("a parked turn refused at every boot is given up once its tries are spent, and stands interrupted on the record", async () => {
    const root = mkdtempSync(join(tmpdir(), "parked-"));
    const { services, observed } = await parkedServices(root);
    await services.turnJournal.recordTurn(parkedEntry("pk-spent", [questionRequest("r-spent")], { attempts: MAX_PARKED_RESTORES }));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);
    expect(observed).toEqual([]);
    expect(await services.turnJournal.list()).toEqual([]);
    expect((await fileTranscriptRecord(root).read("pk-spent")).at(-1)).toMatchObject({ role: "notice", noticeCode: { code: "restartInterrupted" } });
});

// Given up, it records what it had drawn, as journalled while it waited, and the card it was waiting on stands as
// nobody's decision: left pending, the record would offer an answer that goes nowhere.
test("a parked turn given up records the rows it had drawn, its card frozen as nobody's decision", async () => {
    const root = mkdtempSync(join(tmpdir(), "parked-"));
    const { services } = await parkedServices(root);
    const asked = questionRequest("r-given");
    const card = { requestId: "r-given", questions: asked.kind === "question" ? asked.questions : [], status: "pending" as const };
    const opened: TranscriptRow = { role: "user", text: "finish the report", sentAt: 10_000, messageId: "m-report", run: "run-given" };
    const asking: TranscriptRow = {
        role: "assistant",
        text: "Two chapters in.",
        question: card,
        run: "run-given",
        tools: [{ id: "unfinished", name: "Bash", category: "execute", status: "in_progress" }],
    };
    await services.turnJournal.recordTurn(
        parkedEntry("pk-given", [asked], { attempts: MAX_PARKED_RESTORES, run: { id: "run-given", rows: [opened, asking] } }),
    );
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);

    const [prompt, work, notice] = await fileTranscriptRecord(root).read("pk-given");
    expect(prompt).toEqual({ ...opened, rowId: ROW_ID });
    expect(work).toEqual({
        ...asking,
        question: { ...card, status: "cancelled" },
        rowId: ROW_ID,
        tools: [{ id: "unfinished", name: "Bash", category: "execute", status: "interrupted" }],
    });
    expect(notice).toMatchObject({ role: "notice", noticeCode: { code: "restartInterrupted" } });
});

test("a parked turn its conversation refuses spends a try, and comes back at the next boot until the tries run out", async () => {
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await beginTurn(services.conversations, { conversationId: "pk-filed", isolated: true, prompt: "finish the report", profile: {} }, 1_000);
    await services.conversations.send("pk-filed", { kind: "settle" }, 2_000).settled;
    await services.agents.setArchived(["pk-filed"], 3_000);
    await services.turnJournal.recordTurn(parkedEntry("pk-filed", [questionRequest("r-filed")]));
    await resumeInterruptedTurns(drivenBy(services, fakeWake([])), BOOT_AT);
    expect(observed).toEqual([]);
    const [entry] = await services.turnJournal.list();
    expect(entry).toMatchObject({ kind: "turn", attempts: 1 });
});

test("rehydration answers to none of the resume gates: spent, stale and toggle-off all still restore the card", async () => {
    // Every gate that stops a re-run (stale, spent, toggle off) is set here; rehydrating a parked card answers to none
    // of them.
    const { services, observed } = await parkedServices(mkdtempSync(join(tmpdir(), "parked-")));
    await services.turnJournal.recordTurn(parkedEntry("pk-gates", [questionRequest("r-gates")], { attempts: 1, startedAt: 0 }));
    const prompts: string[] = [];
    await resumeInterruptedTurns(drivenBy(services, fakeWake(prompts)), 10_000 + 7 * 60 * 60_000);
    await cardsUp(observed, "question");
    expect(prompts).toEqual([]);

    services.conversations.abort("pk-gates");
    await settle(services, "pk-gates");
});

// A spent allowance is never auto-resumed; only a user press re-runs the held turn, and each press builds a fresh
// prompt rather than replaying provider filler messages.

// Captures whole turns, not just prompts: which session a re-run lands on is half of what these tests assert.
const heldWake = (turns: AgentTurn[]): TurnStarter["stream"] =>
    async function* (input) {
        turns.push(input);
        yield { kind: "done" } as AgentEvent;
    };

test("a turn refused before it ran is sent again in full, and NOT onto the session it left behind", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-1", isolated: true },
        sessionId: "s-void",
        ran: false,
    });

    expect(await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-1")).toEqual(expect.any(Object));
    await settle(services, "lim-1");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.prompt).toContain("ship the parser");
    // The alternative notes ("continue from that point") would instruct a model to resume work that never happened.
    expect(turns[0]!.prompt).toMatch(/no part of the request below/i);
    expect(turns[0]!.prompt).not.toMatch(/continue from that point/i);
    // Dropping s-void avoids the CLI materializing a "Continue from where you left off." / "No response requested."
    // pair per press; a fresh session gets the same seeded handoff a provider switch does.
    expect(turns[0]!.sessionId).toBeUndefined();

    clearPendingResume(services, "lim-1");
});

test("a limit reached mid-flight keeps the session holding its work, and says so", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-2", isolated: true },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-2");
    await settle(services, "lim-2");

    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.prompt).toMatch(/allowance ran out/i);
    expect(turns[0]!.prompt).toMatch(/continue from that point/i);

    clearPendingResume(services, "lim-2");
});

test("a press on a switched account runs on it, and cannot take the old account's session with it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-moved", isolated: true, account: "spent-one" },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-moved", { agent: "claude", harness: "native", account: "with-room" });
    await settle(services, "lim-moved");

    expect(turns[0]!.account).toBe("with-room");
    // A session belongs to the credential that minted it: switching accounts can't reuse it, so the re-run opens a
    // fresh one seeded from the record.
    expect(turns[0]!.sessionId).toBeUndefined();
    // Not the mid-flight note: it points at a session this turn no longer has.
    expect(turns[0]!.prompt).toMatch(/sent again on a different account/i);
    expect(turns[0]!.prompt).toContain("ship the parser");

    clearPendingResume(services, "lim-moved");
});

// Same routing isn't a switch: the session survives. The held turn leaves provider/harness implicit (absent means
// claude/native); the press spells them out, and that alone must not read as a move.
test("a press that names the routing the turn already had resumes its session", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-same", isolated: true },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-same", { agent: "claude", harness: "native", model: "claude-sonnet-4-5" });
    await settle(services, "lim-same");

    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.prompt).toMatch(/continue from that point/i);
    // A same-provider model swap doesn't retire the session: the session outlives the model it was minted under.
    expect(turns[0]!.model).toBe("claude-sonnet-4-5");

    clearPendingResume(services, "lim-same");
});

// A turn the safety classifier stopped waits for the person, who either sends it again on the same model or picks
// another. Either way it resumes its own session cut back to before the stopped response, so the model never reads it.
const cutDone: AgentEvent = { kind: "done" };
const cutWake = (turns: TurnInput[]): TurnStarter["stream"] =>
    async function* (input) {
        turns.push(input);
        yield cutDone;
    };
const flaggedHold = (conversationId: string, change: Partial<Omit<HeldOf<"flagged">, "reason">> = {}): HeldTurn => ({
    reason: "flagged",
    input: { prompt: "ship the parser", conversationId, isolated: true, model: "claude-opus-5-5" },
    sessionId: "s-real",
    ran: true,
    resumeAt: "entry-7",
    ...change,
});

test("a flagged turn pressed again resumes its own session cut before the stopped response, on the same model", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: TurnInput[] = [];
    recordHeldTurn(services, flaggedHold("flag-same"));

    await fireHeldResume(drivenBy(services, cutWake(turns)), "flag-same");
    await settle(services, "flag-same");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.resumeAt).toBe("entry-7");
    expect(turns[0]!.resume).toBe("flagged");
    expect(turns[0]!.model).toBe("claude-opus-5-5");
    expect(turns[0]!.prompt).toMatch(/safety classifier stopped the previous attempt/i);
    expect(turns[0]!.prompt).toContain("ship the parser");

    clearPendingResume(services, "flag-same");
});

test("a flagged turn pressed on another model keeps its session and its cut, on the model picked", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: TurnInput[] = [];
    recordHeldTurn(services, flaggedHold("flag-other"));

    await fireHeldResume(drivenBy(services, cutWake(turns)), "flag-other", { agent: "claude", harness: "native", model: "claude-opus-4-8" });
    await settle(services, "flag-other");

    expect(turns[0]!.model).toBe("claude-opus-4-8");
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.resumeAt).toBe("entry-7");

    clearPendingResume(services, "flag-other");
});

test("a flagged turn with no cut named resumes its session whole, and a cut never outlives the turn it was made for", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: TurnInput[] = [];
    recordHeldTurn(services, flaggedHold("flag-whole", { resumeAt: undefined }));
    await fireHeldResume(drivenBy(services, cutWake(turns)), "flag-whole");
    await settle(services, "flag-whole");
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.resumeAt).toBeUndefined();
    clearPendingResume(services, "flag-whole");

    // The retry itself ran out of allowance after doing more work: its cut pointed at the session as it stood then.
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "flag-then-limit", isolated: true, sessionId: "s-real", resumeAt: "entry-7" },
        sessionId: "s-real",
        ran: true,
    });
    await fireHeldResume(drivenBy(services, cutWake(turns)), "flag-then-limit");
    await settle(services, "flag-then-limit");
    expect(turns[1]!.sessionId).toBe("s-real");
    expect(turns[1]!.resumeAt).toBeUndefined();
    clearPendingResume(services, "flag-then-limit");
});

test("the resume pass never sends a flagged turn again by itself, whatever the conversation answers for a stopped one", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    await services.sandboxSettings.set({ ...(await services.sandboxSettings.get()), turnBreaks: { stopped: "retry" } });
    const prompts: string[] = [];
    recordHeldTurn(services, flaggedHold("flag-pass"), 0);
    await createTurnResumeScheduler(drivenBy(services, fakeWake(prompts))).tick(10 * 60_000);
    expect(prompts).toEqual([]);
    expect(heldTurn(services, "flag-pass")?.reason).toBe("flagged");
    clearPendingResume(services, "flag-pass");
});

test("a press on a switched account still says nothing ran, when nothing ran", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-door", isolated: true, account: "spent-one", model: "claude-opus-4-1" },
        sessionId: "s-void",
        ran: false,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-door", { agent: "claude", harness: "native", account: "with-room" });
    await settle(services, "lim-door");

    expect(turns[0]!.account).toBe("with-room");
    expect(turns[0]!.prompt).toMatch(/no part of the request below/i);
    // No model in the press (unloaded catalog) leaves the refused turn's own model standing.
    expect(turns[0]!.model).toBe("claude-opus-4-1");

    clearPendingResume(services, "lim-door");
});

// A composer that hasn't read the conversation's account sends a press naming none. That chose nothing: it used to drop
// the held account, retire the session, and tell the model it had been moved to a different account it was never on.
test("a press naming the runtime but no account keeps the held account and its session", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-unnamed", isolated: true, account: "spent-one" },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-unnamed", { agent: "claude", harness: "native" });
    await settle(services, "lim-unnamed");

    expect(turns[0]).toMatchObject({ account: "spent-one", sessionId: "s-real" });
    expect(turns[0]!.prompt).toMatch(/continue from that point/i);
    expect(turns[0]!.prompt).not.toMatch(/different account/i);

    clearPendingResume(services, "lim-unnamed");
});

// Onto another runtime the held account belongs to the one being left, so it never rides across unnamed.
test("a press onto another runtime naming no account carries none of the old runtime's", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-runtime", isolated: true, account: "spent-one" },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-runtime", { agent: "codex", harness: "native" });
    await settle(services, "lim-runtime");

    expect(turns[0]!.agent).toBe("codex");
    expect(turns[0]!.account).toBeUndefined();
    expect(turns[0]!.sessionId).toBeUndefined();

    clearPendingResume(services, "lim-runtime");
});

for (const ran of [false, true]) {
    test(`a Kimi limit resume runs on the selected Claude model (ran=${ran})`, async () => {
        const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
        const input = {
            prompt: "ship the parser",
            conversationId: "lim-opus",
            agent: "kimi",
            harness: "native",
            model: "kimi-k3.1-pro",
            effort: "high",
            thinking: true,
            fast: true,
            account: "spent-kimi",
        } as const;
        recordHeldTurn(services, { reason: "limit", input, sessionId: "kimi-session", ran });
        const turns: TurnInput[] = [];

        await fireHeldResume(drivenBy(services, cutWake(turns)), input.conversationId, {
            agent: "claude",
            harness: "native",
            model: "claude-opus-5-5",
            effort: "max",
        });
        await settle(services, input.conversationId);

        expect(turns).toHaveLength(1);
        expect([
            turns[0]!.agent,
            turns[0]!.model,
            turns[0]!.effort,
            turns[0]!.thinking,
            turns[0]!.fast,
            turns[0]!.account,
            turns[0]!.sessionId,
        ]).toEqual(["claude", "claude-opus-5-5", "max", undefined, undefined, undefined, undefined]);
        expect(turns[0]!.resume).toBe(ran ? "switched" : "refused");
        expect(withoutResumeNote(turns[0]!.prompt)).toBe(input.prompt);
        clearPendingResume(services, input.conversationId);
    });
}

test("a cross-provider resume without a model drops the refused model and its tier settings", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: TurnInput[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: {
            prompt: "ship the parser",
            conversationId: "lim-kimi",
            agent: "kimi",
            harness: "native",
            model: "kimi-k3.1-pro",
            effort: "high",
            thinking: true,
            fast: true,
            account: "spent-kimi",
        },
        sessionId: "kimi-session",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, cutWake(turns)), "lim-kimi", { agent: "claude", harness: "native" });
    await settle(services, "lim-kimi");

    expect(turns).toHaveLength(1);
    expect([turns[0]!.agent, turns[0]!.model, turns[0]!.effort, turns[0]!.thinking, turns[0]!.fast, turns[0]!.account, turns[0]!.sessionId]).toEqual([
        "claude",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
    expect(turns[0]!.resume).toBe("switched");
    expect(withoutResumeNote(turns[0]!.prompt)).toBe("ship the parser");
    clearPendingResume(services, "lim-kimi");
});

test("a press that names no routing runs the turn exactly as it was", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: {
            prompt: "ship the parser",
            conversationId: "lim-bare",
            isolated: true,
            account: "spent-one",
            agent: "codex",
            harness: "claude-code",
        },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-bare");
    await settle(services, "lim-bare");

    expect(turns[0]).toMatchObject({ account: "spent-one", agent: "codex", harness: "claude-code", sessionId: "s-real" });

    clearPendingResume(services, "lim-bare");
});

test("pressing again after a re-run was refused too states the note once, not once per press", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    const wake = heldWake(turns);
    recordHeldTurn(services, { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-3", isolated: true }, ran: false });

    await fireHeldResume(drivenBy(services, wake), "lim-3");
    await settle(services, "lim-3");
    // Re-held using the prompt the last fire built, simulating a second refusal.
    recordHeldTurn(services, { reason: "limit", input: { ...turns[0]!, conversationId: "lim-3" }, ran: false });
    await fireHeldResume(drivenBy(services, wake), "lim-3");
    await settle(services, "lim-3");

    expect(turns).toHaveLength(2);
    expect(turns[1]!.prompt).toBe(turns[0]!.prompt);
    expect(turns[1]!.prompt.match(/no part of the request below/gu)).toHaveLength(1);

    clearPendingResume(services, "lim-3");
});

test("a turn that ran before it was refused stops claiming nothing had been done", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    const wake = heldWake(turns);
    recordHeldTurn(services, { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-4", isolated: true }, ran: false });
    await fireHeldResume(drivenBy(services, wake), "lim-4");
    await settle(services, "lim-4");

    // This retry got partway before failing again, crossing to the ran:true arm.
    recordHeldTurn(services, { reason: "limit", input: { ...turns[0]!, conversationId: "lim-4" }, sessionId: "s-partial", ran: true });
    await fireHeldResume(drivenBy(services, wake), "lim-4");
    await settle(services, "lim-4");

    // Keep resume notes idempotent so replacement reasons remain current.
    expect(turns[1]!.prompt).toMatch(/allowance ran out/i);
    expect(turns[1]!.prompt).not.toMatch(/no part of the request below/i);
    expect(turns[1]!.prompt).toContain("ship the parser");

    clearPendingResume(services, "lim-4");
});

test("nothing held answers with nothing, so the press falls back to saying carry on", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    expect(await fireHeldResume(drivenBy(services, heldWake([])), "lim-none")).toBeUndefined();
});

// A turn the sandbox started itself (a fix press, a peer's message, a re-run) has no composer holding its words. The
// bug this exists for: a fix press turned away for memory lost its whole prompt, and nothing offered to send it.
const TURNED_AWAY: AgentEvent[] = [{ kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low." }, { kind: "done" }];

test("a turn the sandbox started is kept when the door turns it away, its message recorded under the refusal", async () => {
    const root = mkdtempSync(join(tmpdir(), "door-"));
    const record = fileTranscriptRecord(root);
    const services = fakeServices(root);
    const started = made(
        await startConversationTurn(services, fakeWake([], TURNED_AWAY), {
            prompt: "fix the pipeline",
            messageId: "m-fix",
            conversationId: "door-kept",
            isolated: true,
        }),
    );
    await settle(services, "door-kept");

    expect(heldTurn(services, "door-kept")).toMatchObject({
        reason: "door",
        ran: false,
        run: started.id,
        input: { prompt: "fix the pipeline", isolated: true },
    });
    await waitFor(async () => expect(await record.read("door-kept")).toHaveLength(2), SETTLES);
    expect(await record.read("door-kept")).toEqual([
        { role: "user", text: "fix the pipeline", sentAt: expect.any(Number), messageId: "m-fix", run: started.id, rowId: ROW_ID },
        expect.objectContaining({ role: "notice", noticeAction: "sendAnyway", sandboxHeld: true, run: started.id }),
    ]);

    // A person's words go back to the conversation's queue: a second copy kept here would be sent twice.
    await startConversationTurn(
        services,
        fakeWake([], TURNED_AWAY),
        { prompt: "fix the pipeline", conversationId: "door-sent" },
        { senderKeeps: true },
    );
    await settle(services, "door-sent");
    expect(heldTurn(services, "door-sent")).toBeUndefined();
    expect(await record.read("door-sent")).toEqual([]);

    clearPendingResume(services, "door-kept");
});

// Whether to go past a memory hold, a dead credential or a missing model is a person's call, never a clock's: the
// resume pass leaves the turn alone however long it waits, and only the press sends it.
test("a turn the door turned away waits for a press, which sends it whole, on the session it already had", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "door-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "door",
        input: { prompt: "fix the pipeline", conversationId: "door-press", isolated: true, sessionId: "s-live", runRole: "pipeline-fix" },
        ran: false,
        run: "run-refused",
    });

    await createTurnResumeScheduler(drivenBy(services, heldWake(turns))).tick(Date.now() + 24 * 60 * 60_000);
    expect(turns).toEqual([]);

    await fireHeldResume(drivenBy(services, heldWake(turns)), "door-press");
    await settle(services, "door-press");

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ isolated: true, sessionId: "s-live", runRole: "pipeline-fix" });
    expect(turns[0]!.prompt).toBe(withResumeNote("fix the pipeline", RESUME_NOTES.door));
    // The refused run recorded these same words; a session seeded from the record must not read them twice.
    expect(turns[0]).toMatchObject({ unseenRuns: ["run-refused"] });

    clearPendingResume(services, "door-press");
});

// Pressed before its cause was fixed, the re-run is turned away too: every refused copy of the words stays unseen.
test("a turn turned away again names every refused run before it, not only the last", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "door-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "door",
        input: { prompt: withResumeNote("fix the pipeline", RESUME_NOTES.door), conversationId: "door-again", unseenRuns: ["run-first"] },
        ran: false,
        run: "run-second",
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "door-again");
    await settle(services, "door-again");

    expect(turns[0]).toMatchObject({ unseenRuns: ["run-first", "run-second"] });
    // One note however many presses it took.
    expect(turns[0]!.prompt).toBe(withResumeNote("fix the pipeline", RESUME_NOTES.door));

    clearPendingResume(services, "door-again");
});

test("a turn a dead runtime cut short is sent again on its own session, with no allowance in the note", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "stopped",
        input: { prompt: "ship the parser", conversationId: "stop-1", isolated: true },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "stop-1");
    await settle(services, "stop-1");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.prompt).toContain("ship the parser");
    expect(turns[0]!.prompt).toMatch(/stopped before it finished/i);
    expect(turns[0]!.prompt).toMatch(/continue from that point/i);
    // The word itself is what this whole path exists to keep out of the record.
    expect(turns[0]!.prompt).not.toMatch(/allowance/i);

    clearPendingResume(services, "stop-1");
});

test("a stopped turn whose provider never answered opens fresh, since its session holds nothing", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "stopped",
        input: { prompt: "ship the parser", conversationId: "stop-2", isolated: true },
        sessionId: "s-void",
        ran: false,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "stop-2");
    await settle(services, "stop-2");

    expect(turns[0]!.sessionId).toBeUndefined();
    expect(turns[0]!.prompt).toMatch(/stopped before it finished/i);

    clearPendingResume(services, "stop-2");
});

// The session that overflowed is the one thing that cannot be resumed: however much ran, the re-run opens fresh, seeded
// from the record, and its note replaces whatever note the overflowing attempt carried.
test("a turn whose session outgrew the model's window is sent again in a fresh session, under a note saying so", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "overflow",
        input: { prompt: withResumeNote("ship the parser", RESUME_NOTES.stopped), conversationId: "over-1", isolated: true },
        sessionId: "s-full",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "over-1");
    await settle(services, "over-1");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.sessionId).toBeUndefined();
    expect(turns[0]!.prompt).toBe(withResumeNote("ship the parser", RESUME_NOTES.overflow));

    clearPendingResume(services, "over-1");
});

// The daemon's own remedy, not a wall the reader answers for: it fires on the next pass whatever the stop policy says,
// and once, since a fresh session that overflows too is held no longer.
test("an overflow is re-run fresh on the next pass, on no policy, and only once", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, turnBreaks: { ...settings.turnBreaks, stopped: "wait" } });
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        { reason: "overflow", input: { prompt: "ship the parser", conversationId: "over-2", isolated: true }, sessionId: "s-full", ran: true },
        RECORDED,
    );

    await scheduler.tick(RECORDED + 5_000);
    await settle(services, "over-2");
    await scheduler.tick(RECORDED + 10_000);
    await settle(services, "over-2");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.sessionId).toBeUndefined();
    expect(turns[0]!.prompt).toBe(withResumeNote("ship the parser", RESUME_NOTES.overflow));
    clearPendingResume(services, "over-2");
});

// "Fired at once" is now true: recording the hold nudges a started pass, so the re-run goes out without waiting for a
// beat; the scheduler's backstop here is an hour, so only the nudge could have sent it (2026-10-20).
test("an overflow is re-run the moment it is held, with no pass's beat to wait for", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    const driven = drivenBy(services, heldWake(turns));
    const scheduler = createTurnResumeScheduler(driven, 60 * 60_000);
    scheduler.start();
    const headroom = unstubbed<Services["headroom"]>("headroom", { onChange: () => () => undefined });
    const unhear = nudgeResumesOn(
        { conversations: driven.conversations, events: driven.events, sandboxSettings: driven.sandboxSettings, headroom },
        scheduler,
    );
    try {
        recordHeldTurn(services, {
            reason: "overflow",
            input: { prompt: "ship the parser", conversationId: "over-now", isolated: true },
            sessionId: "s-full",
            ran: true,
        });
        await waitFor(() => expect(turns).toHaveLength(1), { timeout: 3_000, interval: 10 });
        await settle(services, "over-now");
        expect(turns[0]!.prompt).toBe(withResumeNote("ship the parser", RESUME_NOTES.overflow));
    } finally {
        unhear();
        scheduler.stop();
    }
    clearPendingResume(services, "over-now");
});

// 2026-12-20 (fix-intentic-n93x2eb): a turn records its hold before its own run has unwound, and the pass that wakes ran
// 0.1 s before the run let the conversation go. The start was refused as busy with the hold's one dispatch spent, so the
// re-run it stated never came. The order is forced here: the run is kept unwinding until a pass has gone by.
test.each(["overflow", "outage"] as const)("a turn held for its %s while its own run still unwinds is re-run once that run is over", async (reason) => {
    const id = `unwinding-${reason}`;
    const services = await outageServices(mkdtempSync(join(tmpdir(), "held-")));
    const { retryAt } = recordProviderFailure(id, OUT_NOW);
    const unwinding = Promise.withResolvers<void>();
    const recorded = Promise.withResolvers<void>();
    const prompts: string[] = [];
    const driven = drivenBy(services, async function* (input) {
        prompts.push(input.prompt);
        if (prompts.length === 1) {
            recordHeldTurn(services, { reason, input: { prompt: input.prompt, conversationId: id, isolated: true, agent: id }, ran: true }, OUT_NOW);
            recorded.resolve();
            await unwinding.promise;
        }
        yield { kind: "done" };
    });
    const scheduler = createTurnResumeScheduler(driven);
    const first = made(await driven.turns.start({ prompt: "ship the parser", conversationId: id, isolated: true, agent: id }));
    await recorded.promise;

    await scheduler.tick(retryAt);
    expect(prompts).toHaveLength(1);
    expect(services.conversations.state(id)?.resume.held).toMatchObject({ reason, fired: false });

    unwinding.resolve();
    await settle(services, id);
    await scheduler.tick(retryAt);
    expect(turnRunOf(services.conversations, id)?.id).not.toBe(first.id);
    await settle(services, id);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("ship the parser");
    clearPendingResume(services, id);
});

// Only a person reopens an archived conversation: the pass spends the hold's one dispatch and runs nothing, the card stays
// filed away, and a press, being a person's, still sends it.
test("the resume pass runs nothing on an archived conversation and leaves it archived, where a press, reopening it, still sends it", async () => {
    const fleet = memoryFleet();
    const services: Services = {
        ...fakeServices(mkdtempSync(join(tmpdir(), "held-"))),
        conversations: fleet.conversations,
        cards: parkedCards(fleet.conversations),
    };
    await beginTurn(fleet.conversations, { conversationId: "over-filed", isolated: true, prompt: "ship the parser", profile: {} }, 1_000);
    await fleet.conversations.send("over-filed", { kind: "settle" }, 2_000).settled;
    await fleet.agents.setArchived(["over-filed"], 3_000);
    const sent: TurnInput[] = [];
    const body: TurnStarter["stream"] = async function* (input) {
        sent.push(input);
        yield { kind: "done" };
    };
    recordHeldTurn(
        services,
        { reason: "overflow", input: { prompt: "ship the parser", conversationId: "over-filed", isolated: true }, sessionId: "s-full", ran: true },
        RECORDED,
    );

    await createTurnResumeScheduler(drivenBy(services, body)).tick(RECORDED + 5_000);
    expect(sent).toEqual([]);
    expect(turnRunOf(fleet.conversations, "over-filed")).toBeUndefined();
    expect(fleet.agents.entry("over-filed")?.archivedAt).toBe(3_000);

    // A press refuses nothing on its own: the archived conversation is still refused until its door reopens it.
    expect(await fireHeldResume(drivenBy(services, body), "over-filed")).toBeUndefined();
    expect(sent).toEqual([]);
    await fleet.agents.clearArchived(["over-filed"]);
    await fireHeldResume(drivenBy(services, body), "over-filed");
    await settle(services, "over-filed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ conversationId: "over-filed" });
    clearPendingResume(services, "over-filed");
});

test("the next turn on the conversation supersedes the held one, whatever started it", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    recordHeldTurn(services, { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-5", isolated: true }, ran: false });
    // Simulates the user typing instead of pressing: the pending hold must not survive their new message.
    clearPendingResume(services, "lim-5");

    expect(await fireHeldResume(drivenBy(services, heldWake([])), "lim-5")).toBeUndefined();
});

// RECORDED is when the refusal happened; REOPENS is the window it named. Every test below pins some gate around that
// pair.
const RECORDED = 1_700_000_000_000;
const REOPENS = Math.round((RECORDED + 4 * 60 * 60 * 1000) / 1000);

test("an armed conversation sends the held turn again once the window reopens, and not before", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([["lim-auto-1", true]]));
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-1", isolated: true }, ran: false, reopensAt: REOPENS },
        RECORDED,
    );

    // An hour into a four-hour window: still shut, so firing here would repeat the same refusal.
    await scheduler.tick(RECORDED + 60 * 60 * 1000);
    expect(turns).toHaveLength(0);
    // The reset itself is the provider's clock, which may not have turned over yet (2026-10-26): it waits the grace out.
    await scheduler.tick(REOPENS * 1000 + 1);
    expect(turns).toHaveLength(0);

    await scheduler.tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-auto-1");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.prompt).toContain("ship the parser");
    clearPendingResume(services, "lim-auto-1");
});

// The entry survives its own fire, unlike the outage pass's delete-then-fire, so a press still works after the
// automatic one.
test("an armed conversation fires exactly once per hold", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([["lim-auto-2", true]]));
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-2", isolated: true }, ran: false, reopensAt: REOPENS },
        RECORDED,
    );

    await scheduler.tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-auto-2");
    await scheduler.tick(sendableAt(REOPENS) + 5_000);
    await scheduler.tick(sendableAt(REOPENS) + 10_000);
    await settle(services, "lim-auto-2");

    expect(turns).toHaveLength(1);
    clearPendingResume(services, "lim-auto-2");
});

// Unarmed waits indefinitely; the turn stays held, so a press still works.
test("an unarmed conversation is never fired for, however long the window has been open", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-3", isolated: true }, ran: false, reopensAt: REOPENS },
        RECORDED,
    );

    await scheduler.tick(REOPENS * 1000 + 24 * 60 * 60 * 1000);
    expect(turns).toHaveLength(0);
    expect(await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-auto-3")).toEqual(expect.any(Object));
    await settle(services, "lim-auto-3");
    clearPendingResume(services, "lim-auto-3");
});

test("the sandbox setting arms a conversation that has said nothing itself", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, turnBreaks: { ...settings.turnBreaks, limit: "resend" } });
    const turns: AgentTurn[] = [];
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-4", isolated: true }, ran: false, reopensAt: REOPENS },
        RECORDED,
    );

    await createTurnResumeScheduler(drivenBy(services, heldWake(turns))).tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-auto-4");
    expect(turns).toHaveLength(1);
    clearPendingResume(services, "lim-auto-4");
});

// Grok and Cursor publish no readable quota reset, so their refusals carry no instant to schedule against; armed or
// not, only the press remains.
test("a limit that named no reset instant is never fired for, armed or not", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([["lim-auto-5", true]]));
    const turns: AgentTurn[] = [];
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-5", isolated: true }, ran: false },
        RECORDED,
    );

    await createTurnResumeScheduler(drivenBy(services, heldWake(turns))).tick(RECORDED + 24 * 60 * 60 * 1000);
    expect(turns).toHaveLength(0);
    clearPendingResume(services, "lim-auto-5");
});

// A stale reset instant must not read as "open now": firing on it would re-refuse, re-record the same instant, and loop
// forever.
test("a reset instant that had already passed when the refusal happened is never fired for", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([["lim-auto-6", true]]));
    const turns: AgentTurn[] = [];
    const stale = Math.round((RECORDED - 60 * 60 * 1000) / 1000);
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-auto-6", isolated: true }, ran: false, reopensAt: stale },
        RECORDED,
    );

    await createTurnResumeScheduler(drivenBy(services, heldWake(turns))).tick(RECORDED + 5_000);
    expect(turns).toHaveLength(0);
    clearPendingResume(services, "lim-auto-6");
});

// A session is a file the daemon keeps; a credential is per-turn env. `carry` keeps the session across an account
// change; the model isn't told its context is read on another allowance.
test("a press that carries keeps the session across the account change, and says so", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "held-")));
    const turns: AgentTurn[] = [];
    recordHeldTurn(services, {
        reason: "limit",
        input: { prompt: "ship the parser", conversationId: "lim-carry", isolated: true, account: "spent-one" },
        sessionId: "s-real",
        ran: true,
    });

    await fireHeldResume(drivenBy(services, heldWake(turns)), "lim-carry", { agent: "claude", harness: "native", account: "with-room", carry: true });
    await settle(services, "lim-carry");

    expect(turns[0]!.account).toBe("with-room");
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.prompt).toMatch(/in this same session/i);
    expect(turns[0]!.prompt).toContain("ship the parser");

    clearPendingResume(services, "lim-carry");
});

// A refused carry is tried once, then falls back fresh via `carryRefused` and a move to the account the turn's already
// on.
// Only the owner's `move` answer books a move (bookLimitMove), and the pass asks it again before firing one.
const answerLimitsWithMove = async (services: ReturnType<typeof fakeServices>): Promise<void> => {
    await services.sandboxSettings.set({ ...(await services.sandboxSettings.get()), turnBreaks: { limit: "move" } });
};

test("a carry the other account refused re-runs fresh on that account, once", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    await answerLimitsWithMove(services);
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        {
            reason: "limit",
            input: { prompt: "ship the parser", conversationId: "lim-refused-carry", isolated: true, account: "with-room" },
            sessionId: "s-real",
            ran: true,
            carryRefused: true,
            move: { account: "with-room", carry: false },
        },
        RECORDED,
    );

    await scheduler.tick(RECORDED + 5_000);
    await settle(services, "lim-refused-carry");
    await scheduler.tick(RECORDED + 10_000);
    await settle(services, "lim-refused-carry");

    expect(turns).toHaveLength(1);
    expect(turns[0]!.account).toBe("with-room");
    expect(turns[0]!.sessionId).toBeUndefined();
    expect(turns[0]!.prompt).toMatch(/sent again on a different account/i);
    clearPendingResume(services, "lim-refused-carry");
});

// A person picked another account while the hold waited: the appointment is theirs now, at that account's reopen as the
// records say it at every pass, and on that account, in a fresh session since the pick did not carry it. The refused
// account's own reset fires nothing more.
test("an armed hold re-pointed by a pick fires at the picked account's reopen, on that account", async () => {
    const sooner = REOPENS - 2 * 60 * 60;
    // The picked account refused another turn, until `sooner`: the records' word on when it reopens.
    const picked = claudeLimitRefusal({ account: "picked", resetsAt: sooner, at: RECORDED });
    const services = unstubbed<Services>("services", {
        ...fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([["lim-repoint", true]])),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => [
                { id: "spent-one", label: "spent-one", connectedAt: 0 },
                { id: "picked", label: "picked", connectedAt: 0 },
            ],
        }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: [picked] }) }),
    });
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        {
            reason: "limit",
            input: { prompt: "ship the parser", conversationId: "lim-repoint", isolated: true, account: "spent-one" },
            sessionId: "s-real",
            ran: true,
            reopensAt: REOPENS,
        },
        RECORDED,
    );
    expect(services.conversations.send("lim-repoint", { kind: "held-repointed", account: "picked", carry: false }).reply).toBe(true);

    // The pass the pick nudges reads the picked account's wall; a pass inside the grace after its reset keeps waiting it out.
    await scheduler.tick(RECORDED + 5_000);
    expect(turns).toHaveLength(0);
    await scheduler.tick(sendableAt(sooner) - 1_000);
    expect(turns).toHaveLength(0);
    await scheduler.tick(sendableAt(sooner) + 1);
    await settle(services, "lim-repoint");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.account).toBe("picked");
    expect(turns[0]!.sessionId).toBeUndefined();

    await scheduler.tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-repoint");
    expect(turns).toHaveLength(1);
    clearPendingResume(services, "lim-repoint");
});

// A booked move (LimitFailure.move) fires on the very next pass, no instant needed, and only once: the entry keeps a
// `fired` stamp like the appointment does.
test("a booked move fires on the next pass, with the session the policy said to carry, and only once", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    await answerLimitsWithMove(services);
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        {
            reason: "limit",
            input: { prompt: "ship the parser", conversationId: "lim-move", isolated: true, account: "spent-one" },
            sessionId: "s-real",
            ran: true,
            reopensAt: REOPENS,
            move: { account: "with-room", carry: true },
        },
        RECORDED,
    );

    await scheduler.tick(RECORDED + 5_000);
    await settle(services, "lim-move");
    expect(turns).toHaveLength(1);
    expect(turns[0]!.account).toBe("with-room");
    expect(turns[0]!.sessionId).toBe("s-real");
    expect(turns[0]!.prompt).toMatch(/in this same session/i);

    // One hold, one fire: neither the next pass nor the reset fires it again.
    await scheduler.tick(RECORDED + 10_000);
    await scheduler.tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-move");
    expect(turns).toHaveLength(1);
    clearPendingResume(services, "lim-move");
});

// The move was booked at the failure, but the owner answered the card with `wait` before the pass came round: moving the
// conversation to another account anyway would be a switch they had just said no to.
test("a booked move the owner took back before the pass stays held on its own account", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        {
            reason: "limit",
            input: { prompt: "ship the parser", conversationId: "lim-withdrawn", isolated: true, account: "spent-one" },
            sessionId: "s-real",
            ran: true,
            reopensAt: REOPENS,
            move: { account: "with-room", carry: true },
        },
        RECORDED,
    );

    await scheduler.tick(RECORDED + 5_000);
    await scheduler.tick(sendableAt(REOPENS) + 1);
    await settle(services, "lim-withdrawn");

    expect(turns).toEqual([]);
    clearPendingResume(services, "lim-withdrawn");
});

test("a held turn with no booked move and no arming stays held", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")));
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));
    recordHeldTurn(
        services,
        { reason: "limit", input: { prompt: "ship the parser", conversationId: "lim-unbooked", isolated: true }, ran: false, reopensAt: REOPENS },
        RECORDED,
    );

    await scheduler.tick(RECORDED + 5_000);
    await scheduler.tick(sendableAt(REOPENS) + 1);
    expect(turns).toHaveLength(0);
    clearPendingResume(services, "lim-unbooked");
});

// A watch firing on a conversation stranded behind a spent allowance: the turn it opened was refused at the door within
// seconds, and the refusal took the held turn's place, so the press re-ran a watch report on a fresh session instead of
// the work. The admission clock is the system's, so each case sets it where the tick's own clock stands.
describe("the sandbox's words to a conversation stranded behind a spent allowance", () => {
    const SHUT = RECORDED + 60 * 60 * 1000;
    const REOPENED = sendableAt(REOPENS) + 1;
    const PROMPT = "Watch fired: the downloads finished.";
    afterEach(() => jest.setSystemTime());

    // `null`: the provider named no instant (an `undefined` would take the default).
    const stranded = (conversationId: string, limitArmed = false, reopensAt: number | null = REOPENS) => {
        jest.setSystemTime(new Date(SHUT));
        const services = fakeServices(mkdtempSync(join(tmpdir(), "limit-")), [], () => true, new Map(), new Map([[conversationId, limitArmed]]));
        const turns: AgentTurn[] = [];
        const driven = drivenBy(services, heldWake(turns));
        recordHeldTurn(
            services,
            {
                reason: "limit",
                input: { prompt: "ship the parser", conversationId, isolated: true },
                sessionId: "s-work",
                ran: true,
                ...opt("reopensAt", reopensAt ?? undefined),
            },
            RECORDED,
        );
        const say = (voice: "sandbox" | "person", prompt = PROMPT) => driven.turns.say({ voice, turn: { prompt, conversationId, isolated: true } });
        return { services, turns, driven, say };
    };

    it("wait in its queue while the window is shut, leaving the held turn where a press finds it", async () => {
        const { services, turns, say } = stranded("lim-wake-shut");

        expect(await say("sandbox")).toEqual({ delivered: "queued" });
        expect(turns).toEqual([]);
        expect(services.conversations.queued("lim-wake-shut").items.map((item) => item.turn.prompt)).toEqual([PROMPT]);
        expect(heldTurn(services, "lim-wake-shut")).toMatchObject({ reason: "limit", sessionId: "s-work", input: { prompt: "ship the parser" } });
        clearPendingResume(services, "lim-wake-shut");
    });

    // A Send now that let nothing go used to answer nothing at all, which the window drew as a press that did nothing.
    it("say why a press while the window is shut let nothing go", async () => {
        const { services, turns, driven, say } = stranded("lim-wake-press");
        await say("sandbox");

        const released = await driven.turns.release({ conversationId: "lim-wake-press" });

        expect(released.run).toBeUndefined();
        expect(released.reason).toContain("limit until");
        expect(turns).toEqual([]);
        clearPendingResume(services, "lim-wake-press");
    });

    it("go by themselves once the window reopens, even where the answer to the limit is to wait", async () => {
        const { services, turns, driven, say } = stranded("lim-wake-open");
        await say("sandbox");

        jest.setSystemTime(new Date(REOPENED));
        await createTurnResumeScheduler(driven).tick(REOPENED);
        await settle(services, "lim-wake-open");

        expect(turns.map((turn) => turn.prompt)).toEqual([PROMPT]);
        expect(services.conversations.queued("lim-wake-open").items).toEqual([]);
    });

    it("go behind the resend the policy fires at the reopening, never in its place", async () => {
        const { services, turns, driven, say } = stranded("lim-wake-armed", true);
        await say("sandbox");

        jest.setSystemTime(new Date(REOPENED));
        await createTurnResumeScheduler(driven).tick(REOPENED);
        await settle(services, "lim-wake-armed");

        expect(turns[0]?.prompt).toContain("ship the parser");
        expect(turns[0]?.sessionId).toBe("s-work");
    });

    it("hold back nothing a person sends", async () => {
        const { services, turns, say } = stranded("lim-wake-person");

        expect(await say("person", "try it anyway")).toEqual({ delivered: "started", run: expect.any(String) });
        await settle(services, "lim-wake-person");
        expect(turns.map((turn) => turn.prompt)).toEqual(["try it anyway"]);
    });

    it("are not held where the provider named no instant to wait for", async () => {
        const { services, turns, say } = stranded("lim-wake-unknown", false, null);

        expect(await say("sandbox")).toEqual({ delivered: "started", run: expect.any(String) });
        await settle(services, "lim-wake-unknown");
        expect(turns.map((turn) => turn.prompt)).toEqual([PROMPT]);
    });
});

// A turn that stopped short with nothing to repair: the ladder that re-runs it used to live in a browser tab, where it
// could not fire with the tab closed and read as a second, differently-named automation beside the daemon's own. Its
// rungs, its cap and its stand-down are the daemon's now.

// `stopArmed` is the sandbox-wide answer for this ending, since a stopped turn's entry carries no per-conversation
// override in these fixtures.
const stopServices = async (root: string, retry: boolean, abandoned: string[] = [], takes: () => boolean = () => true): Promise<Services> => {
    const services = fakeServices(root, abandoned, takes);
    const settings = await services.sandboxSettings.get();
    await services.sandboxSettings.set({ ...settings, turnBreaks: { ...settings.turnBreaks, stopped: retry ? "retry" : "wait" } });
    return services;
};

const stopHeld = (services: Services, conversationId: string, at: number): void => {
    recordHeldTurn(services, { reason: "stopped", input: { prompt: "ship the parser", conversationId, isolated: true }, ran: true }, at);
};

test("a stopped turn waits for a press unless this sandbox says otherwise", async () => {
    const services = await stopServices(mkdtempSync(join(tmpdir(), "stop-")), false);
    const turns: AgentTurn[] = [];
    stopHeld(services, "stop-1", RECORDED);

    await createTurnResumeScheduler(drivenBy(services, heldWake(turns))).tick(RECORDED + 60_000);
    expect(turns).toHaveLength(0);
    clearPendingResume(services, "stop-1");
    clearStopLadder(services, "stop-1");
});

test("an armed stop climbs its ladder rung by rung, and re-runs the held turn rather than saying anything", async () => {
    const services = await stopServices(mkdtempSync(join(tmpdir(), "stop-")), true);
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));

    // RETRY_LADDER_MS, read from the contract rather than transcribed, so a change to the rungs moves this with it.
    for (const [rung, delay] of RETRY_LADDER_MS.entries()) {
        const recordedAt = RECORDED + rung * 60_000;
        stopHeld(services, "stop-2", recordedAt);
        // A second short of the rung: nothing fires, so the wait is the ladder's and not the poll interval's.
        await scheduler.tick(recordedAt + delay - 1);
        expect(turns, `rung ${rung}`).toHaveLength(rung);
        await scheduler.tick(recordedAt + delay);
        await settle(services, "stop-2");
        expect(turns, `rung ${rung}`).toHaveLength(rung + 1);
        // The fire's own turn start would clear the entry; these fixtures never reach it.
        clearPendingResume(services, "stop-2");
    }
    expect(turns).toHaveLength(RETRY_LADDER_TRIES);
    expect(turns[0]!.prompt).toContain("ship the parser");
    clearStopLadder(services, "stop-2");
});

test("a spent ladder stands down and says so, rather than leaving the card promising a return", async () => {
    const abandoned: string[] = [];
    const services = await stopServices(mkdtempSync(join(tmpdir(), "stop-")), true, abandoned);
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));

    for (const [rung, delay] of RETRY_LADDER_MS.entries()) {
        const recordedAt = RECORDED + rung * 60_000;
        stopHeld(services, "stop-3", recordedAt);
        await scheduler.tick(recordedAt + delay);
        await settle(services, "stop-3");
        clearPendingResume(services, "stop-3");
    }
    expect(turns).toHaveLength(RETRY_LADDER_TRIES);

    // One more hold, with the ladder spent: nothing fires, and the conversation is told why, once.
    const lastAt = RECORDED + RETRY_LADDER_TRIES * 60_000;
    stopHeld(services, "stop-3", lastAt);
    await scheduler.tick(lastAt + 24 * 60 * 60 * 1000);
    await scheduler.tick(lastAt + 25 * 60 * 60 * 1000);
    expect(turns).toHaveLength(RETRY_LADDER_TRIES);
    expect(abandoned).toEqual(["stop-3"]);

    // The hold outlives the stand-down: a press re-runs the turn itself, where a dropped hold left it only a
    // "Continue" message to send.
    expect(heldTurn(services, "stop-3")?.input.prompt).toBe("ship the parser");
    await fireHeldResume(drivenBy(services, heldWake(turns)), "stop-3");
    await settle(services, "stop-3");
    expect(turns).toHaveLength(RETRY_LADDER_TRIES + 1);
    expect(turns.at(-1)!.prompt).toContain("ship the parser");
    clearPendingResume(services, "stop-3");
    clearStopLadder(services, "stop-3");
});

// The one proof the run is getting somewhere. Without it a run that keeps dying would climb forever, and with too
// broad a reset it would never reach the cap.
test("a turn that settles with nothing held puts the ladder back at its first rung", async () => {
    const services = await stopServices(mkdtempSync(join(tmpdir(), "stop-")), true);
    const turns: AgentTurn[] = [];
    const scheduler = createTurnResumeScheduler(drivenBy(services, heldWake(turns)));

    stopHeld(services, "stop-4", RECORDED);
    await scheduler.tick(RECORDED + RETRY_LADDER_MS[0]!);
    await settle(services, "stop-4");
    clearPendingResume(services, "stop-4");
    expect(turns).toHaveLength(1);

    // Second rung next, had nothing intervened.
    const afterProgress = RECORDED + 60_000;
    clearStopLadder(services, "stop-4");
    stopHeld(services, "stop-4", afterProgress);
    await scheduler.tick(afterProgress + RETRY_LADDER_MS[0]! - 1);
    expect(turns).toHaveLength(1);
    await scheduler.tick(afterProgress + RETRY_LADDER_MS[0]!);
    await settle(services, "stop-4");
    expect(turns).toHaveLength(2);
    clearPendingResume(services, "stop-4");
    clearStopLadder(services, "stop-4");
});
