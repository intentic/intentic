import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { RESTART_LOSSES, RESUME_NOTES, type ResumeReason, withResumeNote, withoutResumeNote } from "@intentic/sandbox-contract/events/resume";
import { RETRY_LADDER_MS, RETRY_LADDER_TRIES } from "@intentic/sandbox-contract/schemas/turn-break";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { setupsFromRoleLists } from "@intentic/sandbox-contract/models/model-setups";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import { type PersistedAgent, sqliteAgentsStore } from "../../../../conversations/registry/agents-store.js";
import { RUNTIME_ADAPTERS,PROVIDER_MODULES } from "../../../../runtimes/runtime-table.js";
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
import { type JournalledTurn, MAX_PARKED_RESTORES, sqliteTurnJournal, type TurnJournal } from "../../../../store/journals/turn-journal.js";
import { turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import type { Said, StartedRun, TurnInput, TurnStarter } from "../../../../seams/turn-starter.js";
import type { BeginRefusal } from "../../../../conversations/actor/conversation-decide.js";
import { sendableAt } from "../../../../conversations/actor/limit-booking.js";
import { claudeLimitRefusal } from "../../../providers/claude/claude-usage.testing.js";
import { CHILDREN } from "../../../subagents/child-records.js";
import { createTurnResumeScheduler, fireHeldResume, startConversationTurn } from "../turn-resume.js";
import { resumeInterruptedTurns } from "../recovery/cut-turns.testing.js";
import { provideInternet } from "../../../../system/listeners/internet.js";
import { nudgeResumesOn } from "../holds/resume-nudges.js";
import type { HeldOf, HeldTurn } from "../holds/held-turn.js";
import { TurnRun } from "../turn-runs.js";
import { openRunLog, readRunLog, unrecordedRuns } from "../../../../sessions/run-log.js";
import { conversationUnit } from "../../../../store/conversation-units.js";
import { parkedCards } from "../../../../conversations/actor/parked-cards.js";
import { restartResume } from "../recovery/restart-resume-policy.js";
import { logsRoot } from "../../../../logs/log-files.js";
import { recordPromptCache } from "../../../../logs/prompt-cache-log.js";
import { memoryBlocks } from "../../../../blocks/blocks-slice.testing.js";

// SAFETY: a matcher standing in for a row's id, which the run or the record mints; compared only by toEqual.
const ROW_ID = expect.any(String) as string;
// Rows as read back: each named, whatever it was named.
const withIds = <T extends object>(rows: readonly T[]): (T & { rowId: string })[] => rows.map((row) => ({ ...row, rowId: ROW_ID }));

const freshRoot = (): string => mkdtempSync(join(tmpdir(), "turn-resume-"));

interface Given {
    readonly root?: string;
    // Each abandon asked for lands here; `takes` answers whether it lands (false: the turn is still unwinding).
    readonly abandoned?: string[];
    readonly takes?: () => boolean;
    // One conversation's own answers to a wall, by id; any other follows the sandbox's.
    readonly postures?: Readonly<Record<string, PersistedAgent["postures"]>>;
}

const fakeServices = ({ root = freshRoot(), abandoned = [], takes = () => true, postures = {} }: Given = {}): Services => {
    const record = fileTranscriptRecord(root);
    // On the same database file the journal below is, so a turn this suite resumes journals where the boot pass reads.
    const { conversations } = memoryFleet(fleetStoreOver(openConversationsDb(conversationsDbPath(root))));
    return unstubbed<Services>("services", {
        adapters: RUNTIME_ADAPTERS,
        // Nobody signs in here, so a card only the owner may answer is anybody's.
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
        // Real actors hold the stranded records; only an abandon is answered here.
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
            entry: (id: string) => {
                const own = postures[id];
                return own === undefined ? undefined : conversationEntry({ id, postures: own });
            },
        }),
        // Heard by nobody: what reacts to a turn is composition's to subscribe, not this suite's.
        events: createDomainEvents(() => {}),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        // Where each conversation's unit is, and with it the log its running turn writes (run-log.ts).
        config: unstubbed<Services["config"]>("config", { historyRoot: root }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            append: (agent: TranscriptAgent, messages: readonly TranscriptRow[]) => record.append(agent.id, messages),
            count: (agent: TranscriptAgent) => record.count(agent.id),
            page: (agent: TranscriptAgent, window = {}) => record.window(agent.id, window),
        }),
    });
};

const setSettings = async (services: Services, change: Partial<SandboxSettings>): Promise<void> => {
    await services.sandboxSettings.set({ ...(await services.sandboxSettings.get()), ...change });
};

// What a settlement tells the conversation it belongs to, sent the way it sends it, and what a pass reads back.
const hold = (services: Services, held: HeldTurn, now?: number): void =>
    void services.conversations.send(held.input.conversationId, { kind: "turn-held", held }, now);
// The conversation's next turn takes the held one's place.
const supersede = (services: Services, conversationId: string): void =>
    void services.conversations.send(conversationId, { kind: "resume-superseded" });
const heldTurn = (services: Services, conversationId: string) => services.conversations.state(conversationId)?.resume.held;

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

const DONE: AgentEvent = { kind: "done" };

// These services with every turn they start answered by `events`, and kept to be read. `record` starts one and waits for
// its rows to be on the record.
const driving = (services: Services, events: readonly AgentEvent[] = [DONE]) => {
    const turns: TurnInput[] = [];
    const body: TurnStarter["stream"] = async function* (input) {
        turns.push(input);
        yield* events;
    };
    const record = async (...[turn, options]: Parameters<TurnStarter["start"]>): Promise<StartedRun> => {
        const run = made(await startConversationTurn(services, body, turn, options));
        await run.waitUntilRecorded();
        return run;
    };
    return { turns, driven: drivenBy(services, body), record };
};

// The resume pass over these services, each pass followed until the runs it started for `ids` are over.
const passing = (services: Services, ...ids: string[]) => {
    const { turns, driven } = driving(services);
    const scheduler = createTurnResumeScheduler(driven);
    const settled = async () => void (await Promise.all(ids.map((id) => settle(services, id))));
    const tick = async (now?: number): Promise<void> => {
        await scheduler.tick(now);
        await settled();
    };
    return { turns, driven, scheduler, tick };
};

test("a started turn records its settled transcript, whatever provider ran it", async () => {
    const root = freshRoot();
    const { record } = driving(fakeServices({ root }), [{ kind: "delta", text: "shipped" }, DONE]);
    const started = await record({ prompt: "ship it", messageId: "m-ship", conversationId: "tr-record", agent: "codex", harness: "native" });
    // The run each row came from is part of the record: within its retention window that run is still attachable, and
    // a window redrawing from here has to recognise its rows when the head arrives.
    expect(await fileTranscriptRecord(root).read("tr-record")).toEqual([
        { role: "user", text: "ship it", sentAt: expect.any(Number), messageId: "m-ship", run: started.id, rowId: ROW_ID },
        { role: "assistant", text: "shipped", openedAt: expect.any(Number), run: started.id, rowId: ROW_ID },
    ]);
});

/* WHICH MODEL A TURN NOBODY PICKED ONE FOR RUNS ON, the same through each door a subsystem starts a turn by. */

// The real readiness sweep over the real modules, asking these stores, as the daemon composes it. `connected` names which
// providers are reachable.
const withProviders = (services: Services, connected: readonly string[], cards: readonly Role[] = []): Services => {
    const translated = (provider: string) => (connected.includes(provider) ? [{ name: "acct", label: "Account" }] : []);
    const wired: Services = {
        ...services,
        roles: unstubbed<Services["roles"]>("roles", { get: async (id) => cards.find((card) => card.id === id) }),
        providerModules: PROVIDER_MODULES,
        providerReadiness: () => providerReadiness(wired),
        config: unstubbed<Services["config"]>("config", {
            historyRoot: services.config.historyRoot,
            translator: { url: "http://translator.test", token: "tok" },
            claudeCodeOauthToken: "",
            anthropicApiKey: "",
        }),
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({ codex: translated("codex"), grok: translated("grok"), kimi: translated("kimi"), gemini: translated("gemini") }),
        }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => (connected.includes("claude") ? [{ id: "acct", label: "Claude", connectedAt: 0 }] : []),
        }),
        // The sweep iterates every provider module, so each one's slice is present with nobody signed in.
        cursorStore: unstubbed<Services["cursorStore"]>("cursorStore", { credentials: async () => [] }),
        devinStore: unstubbed<Services["devinStore"]>("devinStore", { credentials: async () => [] }),
        minted: testMintedSlices(),
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
        kimiCli: cliPartsFake("Kimi CLI's default"),
        grokBuild: cliPartsFake("Grok Build's default"),
    };
    return wired;
};

const ROLE = "loop-iteration";
const CODEX = { provider: "codex", model: "gpt-5.6" } as const;
const OPUS = { provider: "claude", model: "claude-opus-4-5" } as const;
const CONNECTED = ["claude", "codex", "gemini"];
const CARDS: readonly Role[] = [
    { id: "backend", capabilities: [], models: [{ ...OPUS, effort: "max" }] },
    { id: "quiet", capabilities: [] },
    { id: "far", capabilities: [], models: [{ provider: "kimi", model: "k2" }] },
];

type Pins = Parameters<typeof setupsFromRoleLists>[0][typeof ROLE];
type Ran = readonly [agent: string, model?: string, effort?: string, thinking?: boolean, harness?: AgentTurn["harness"]];
const ROUTED: readonly [string, Pins, Partial<AgentTurn>, Ran, (readonly string[])?][] = [
    [
        "the head of its role's list, with every knob that carries",
        [{ ...CODEX, effort: "xhigh", thinking: true, harness: "claude-code" }, OPUS],
        {},
        ["codex", CODEX.model, "xhigh", true, "claude-code"],
    ],
    ["its role's model, on the knob it brought itself", [{ ...CODEX, effort: "low" }], { effort: "max" }, ["codex", CODEX.model, "max"]],
    [
        "the entry that answers where the head is not connected, with that entry's knobs",
        [
            { ...CODEX, effort: "low" },
            { ...OPUS, effort: "max" },
        ],
        {},
        ["claude", OPUS.model, "max"],
        ["claude"],
    ],
    ["the wire's default, where nothing on its list is connected", [CODEX], {}, ["claude"], ["claude", "gemini"]],
    ["the connected provider, where its role pins nothing", undefined, {}, ["codex"], ["codex"]],
    ["its job card's own ladder over the role's list", [{ ...CODEX, effort: "low" }], { actsAs: "backend" }, ["claude", OPUS.model, "max"]],
    ["its role's list, where its job card names no models", [CODEX], { actsAs: "quiet" }, ["codex", CODEX.model]],
    ["its role's list, where none of its job card's models is connected", [CODEX], { actsAs: "far" }, ["codex", CODEX.model]],
    ["its role's list, where nobody has its job card", [CODEX], { actsAs: "gone" }, ["codex", CODEX.model]],
    [
        "the model it names, over the card and the list",
        [CODEX],
        { actsAs: "backend", agent: "gemini", model: "gemini-3-pro", effort: "low" },
        ["gemini", "gemini-3-pro", "low"],
    ],
    ["the provider it names, over the card and the list", [CODEX], { actsAs: "backend", agent: "gemini", harness: "native" }, ["gemini"]],
    ["the model alone it names, over the card and the list", [CODEX], { actsAs: "backend", model: "gemini-3-pro" }, ["claude", "gemini-3-pro"]],
    // A chat whose catalog had not loaded also sends no model, and no role's list may answer for it.
    ["the wire's default, where it names no role", [CODEX], { runRole: undefined }, ["claude"]],
];

test.each(ROUTED)(
    "every door runs a turn on %s",
    async (_, pins, named, [agent, model, effort, thinking, harness = "native"], connected = CONNECTED) => {
        const services = withProviders(fakeServices(), connected, CARDS);
        await setSettings(services, pins === undefined ? { roleSetups: {} } : setupsFromRoleLists({ [ROLE]: pins }));
        const { turns, driven } = driving(services);
        const turn: AgentTurn = { prompt: "next iteration", runRole: ROLE, ...named };
        // Each is followed to its end, so the body has seen the turn.
        await Array.fromAsync(made(await driven.turns.start({ ...turn, conversationId: "start" })).frames());
        await Array.fromAsync(made(driven.turns.run({ ...turn, conversationId: "run" })).frames());
        await Array.fromAsync(driven.turns.stream({ ...turn, conversationId: "stream" }, undefined));
        const ran = { agent, model, effort, thinking, harness };
        expect(
            turns.map((to) => ({
                door: to.conversationId,
                agent: to.agent,
                model: to.model,
                effort: to.effort,
                thinking: to.thinking,
                harness: to.harness,
            })),
        ).toEqual(["start", "run", "stream"].map((door) => ({ door, ...ran })));
    },
);

// Both doors claim at once: a run door's caller reads the run's frames from the instant it returns (a loop, a spawned
// child), and of two starts in one moment the second must be told the conversation is taken, not find out behind the
// first one's routing. The model is routed by the run itself, before its provider is asked.
test.each(["run", "start"] as const)(
    "the %s door claims the conversation before routing, and its starter still sees the first frame",
    async (door) => {
        const services = withProviders(fakeServices(), ["codex"]);
        await setSettings(services, setupsFromRoleLists({ [ROLE]: [CODEX] }));
        const seen: AgentTurn[] = [];
        const followed = Promise.withResolvers<void>();
        const doors = drivenBy(services, async function* (input) {
            seen.push(input);
            await followed.promise;
            yield { kind: "delta", text: "first words" };
            yield DONE;
        }).turns;
        const turn = { prompt: "next iteration", conversationId: "door-claim", runRole: ROLE } as const;

        // Called, not yet awaited: the claim is made by the time either door has returned.
        const first = doors[door](turn);
        expect(doors.run(turn)).toBe("busy");
        expect(await doors.start(turn)).toBe("busy");
        const frames = Array.fromAsync(made(await first).frames());
        followed.resolve();

        expect(await frames).toEqual([{ kind: "delta", text: "first words" }, DONE]);
        expect(seen.map((input) => [input.agent, input.model])).toEqual([["codex", CODEX.model]]);
    },
);

test("a turn whose routing cannot be read fails as that turn, on every door", async () => {
    const unreadable = async () => {
        throw new Error("settings unreadable");
    };
    const { turns, driven } = driving({
        ...withProviders(fakeServices(), ["codex"]),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: unreadable }),
    });
    const doors = driven.turns;
    const turn = { prompt: "next iteration", runRole: ROLE } as const;

    for (const start of [() => doors.run({ ...turn, conversationId: "run" }), () => doors.start({ ...turn, conversationId: "start" })]) {
        expect(await Array.fromAsync(made(await start()).frames())).toEqual([{ kind: "error", message: "settings unreadable" }, DONE]);
    }
    await expect(Array.fromAsync(doors.stream({ ...turn, conversationId: "stream" }, undefined))).rejects.toThrow("settings unreadable");
    expect(turns).toEqual([]);
});

// A loop that carries on in its conversation's session asks the door to decide it, since the provider its job routes to is
// known only once the door has routed it: a role pin can move the turn off the provider the conversation last ran on.
test.each([
    ["asked to continue, goes on in the conversation's session on the provider that minted it", CODEX, { continuing: true }, "sess-codex"],
    ["asked to continue, opens a fresh session where the pin moved the turn to another provider", OPUS, { continuing: true }, undefined],
    ["not asked to, leaves the session the turn names alone", OPUS, undefined, "sess-named"],
] as const)("the run door, %s", async (_, pin, options, sessionId) => {
    const base = withProviders(fakeServices(), ["claude", "codex"]);
    await setSettings(base, setupsFromRoleLists({ [ROLE]: [pin] }));
    const { turns, driven } = driving({
        ...base,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) => conversationEntry({ id, profile: { provider: "codex", harness: "native" } }),
        }),
        conversations: { ...base.conversations, sessionIdOf: () => "sess-codex" },
    });
    const turn = { prompt: "next iteration", conversationId: "door-continuing", runRole: ROLE, sessionId: "sess-named" } as const;
    await Array.fromAsync(made(driven.turns.run(turn, options)).frames());
    expect(turns.map((ran) => [ran.agent, ran.sessionId])).toEqual([[pin.provider, sessionId]]);
});

/* A REFUSED CREDENTIAL. A token rotation retires every in-flight turn's snapshotted credential at once, failing them with
   `401 OAuth access token has been revoked`; the fix is an automatic re-mint and re-run. */

const authServices = (read: () => Promise<{ accessToken: string; revokedAt?: number }>, given: Given = {}): Services => ({
    ...fakeServices(given),
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
        read: async () => ({ id: "acct", label: "Claude", connectedAt: 0, refreshToken: "rt", ...(await read()) }),
        write: async () => {},
        clear: async () => {},
        list: async () => [],
        withRefreshLock: async (_id, act) => act(),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
    }),
});
// The store after a rotation that worked: it holds the successor token, which the re-run adopts.
const rotated = async () => ({ accessToken: "tok-2" });
const dead = async () => ({ accessToken: "tok-1", revokedAt: 1 });
const unreachable = async () => {
    throw new Error("claude token endpoint unreachable");
};

const authHold: HeldTurn = {
    input: { prompt: "finish the report", conversationId: "auth", isolated: true },
    reason: "auth",
    ran: false,
    remint: { account: "acct", refusedToken: "tok-1" },
};

// 2026-12-08 (sub-noodle-tkpu): a runner's turn is held the moment its frame says the token was refused, while that run
// still holds the conversation; every re-run was refused busy until the minute ran out, fifteen minutes before it ended.
test("a turn whose token was refused is re-minted and re-run once its own run is over, its minute counted from there", async () => {
    const abandoned: string[] = [];
    const services = authServices(rotated, { abandoned });
    const { turns, tick } = passing(services, "auth");
    await beginTurn(services.conversations, { conversationId: "auth", isolated: true, prompt: "finish the report", profile: {} }, 1_000);
    hold(services, authHold, 1_000);
    await tick(1_000);
    await tick(16 * 60_000);
    expect([turns, abandoned, heldTurn(services, "auth")?.reason]).toEqual([[], [], "auth"]);

    await services.conversations.send("auth", { kind: "settle" }, 16 * 60_000).settled;
    await tick(16 * 60_000 + 1);
    expect(turns.map((turn) => turn.prompt)).toEqual([withResumeNote("finish the report", RESUME_NOTES.auth)]);
    expect(abandoned).toEqual([]);
});

test("a dead credential re-runs nothing: the card is given up, again on the next pass where the turn was still unwinding", async () => {
    const abandoned: string[] = [];
    let unwound = false;
    const services = authServices(dead, { abandoned, takes: () => unwound });
    const { turns, tick } = passing(services, "auth");
    hold(services, authHold, 1_000);
    await tick(1_000);
    expect(abandoned).toEqual(["auth"]);
    unwound = true;
    await tick(2_000);
    await tick(3_000);
    expect(abandoned).toEqual(["auth", "auth"]);
    expect(turns).toEqual([]);
});

test("a re-mint that cannot be attempted keeps its place, then gives the card up once the minute is out", async () => {
    const abandoned: string[] = [];
    const services = authServices(unreachable, { abandoned });
    const { turns, tick } = passing(services, "auth");
    hold(services, authHold, 1_000);
    await tick(1_000);
    await tick(30_000);
    expect(abandoned).toEqual([]);
    await tick(61_002);
    await tick(90_000);
    expect(abandoned).toEqual(["auth"]);
    expect(turns).toEqual([]);
});

test("a sign-in that renewed, its re-run refused by a conversation still busy, is given up without a word of reconnecting", async () => {
    const reasons: string[] = [];
    const base = authServices(rotated);
    const { driven } = driving({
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
    });
    // Whatever took the conversation between the pass finding it free and the re-run's start still holds it.
    let refused = 0;
    const start = async () => {
        refused += 1;
        return "busy" as const;
    };
    const scheduler = createTurnResumeScheduler({ ...driven, turns: { ...driven.turns, start } });
    hold(base, authHold, 1_000);
    await scheduler.tick(1_000);
    await scheduler.tick(61_002);
    expect(refused).toBe(1);
    expect(reasons).toEqual([expect.stringMatching(/renewed/)]);
    expect(reasons[0]).not.toMatch(/reconnect/);
});

/* A PROVIDER'S OUTAGE. The breaker's wait lives in provider-health.ts and is process-wide, so each test uses a provider
   name of its own; this module only picks which stranded turn spends it. */

const OUT_NOW = 5_000_000;

// A turn the provider's outage stranded; the provider that served it is the breaker's key.
const outage = (conversationId: string, provider: string): HeldTurn => ({
    input: { prompt: "finish the report", conversationId, isolated: true, agent: provider },
    reason: "outage",
    ran: false,
});

const outageServices = async (given: Given = {}, answer: "retry" | "wait" = "retry"): Promise<Services> => {
    const services = fakeServices(given);
    await setSettings(services, { turnBreaks: { outage: answer } });
    return services;
};

test("a stranded turn resumes once the provider's wait elapses, under a note saying why", async () => {
    const services = await outageServices();
    const { retryAt } = recordProviderFailure("out-fire", OUT_NOW);
    hold(services, outage("c1", "out-fire"), OUT_NOW);
    const { turns, tick } = passing(services, "c1");

    await tick(retryAt - 1);
    expect(turns).toEqual([]);
    await tick(retryAt);
    expect(turns.map((turn) => turn.prompt)).toEqual([withResumeNote("finish the report", RESUME_NOTES.outage)]);
    expect(heldTurn(services, "c1")).toBeUndefined();
});

test.each([
    ["ran", true, RESUME_NOTES.outage],
    ["was not answered", false, RESUME_NOTES.refused],
])("an outage's re-run of a turn once refused that then %s says which it was", async (_case, ran, note) => {
    const services = await outageServices();
    const { retryAt } = recordProviderFailure("out-refused", OUT_NOW);
    const stranded = outage("c1", "out-refused");
    const prompt = withResumeNote("finish the report", RESUME_NOTES.refused);
    hold(services, { ...stranded, ran, input: { ...stranded.input, prompt, resume: "refused" } }, OUT_NOW);
    const { turns, tick } = passing(services, "c1");
    await tick(retryAt);
    expect(turns.map((turn) => turn.prompt)).toEqual([withResumeNote("finish the report", note)]);
});

// A press onto another provider, or a wake's ladder (wake-fallback.ts), goes now; one that names the model it is waiting
// for leaves the provider's own wait to bring it back.
test.each([
    ["ran", true, RESUME_NOTES.stopped],
    ["was not answered", false, RESUME_NOTES.door],
])("an outage's hold that %s goes on a provider somebody names instead, in a fresh session, and waits for its own", async (_case, ran, note) => {
    const services = await outageServices();
    recordProviderFailure("gemini", OUT_NOW);
    hold(services, { ...outage("c1", "gemini"), ran, sessionId: "s-gemini" }, OUT_NOW);
    const { turns, driven } = driving(services);
    expect(await fireHeldResume(driven, "c1")).toBeUndefined();
    expect(await fireHeldResume(driven, "c1", { agent: "gemini", harness: "native" })).toBeUndefined();
    expect(turns).toEqual([]);

    await fireHeldResume(driven, "c1", { agent: "codex", harness: "native", model: "gpt-6.1-sol" });
    await settle(services, "c1");
    expect(turns).toMatchObject([{ agent: "codex", model: "gpt-6.1-sol", prompt: withResumeNote("finish the report", note) }]);
    expect(turns[0]?.sessionId).toBeUndefined();
    recordProviderSuccess("gemini");
});

test("an outage costs ONE turn per window however many conversations are stranded on it, and gates no other provider's", async () => {
    const services = await outageServices();
    const { retryAt } = recordProviderFailure("out-herd", OUT_NOW);
    const herd = ["herd-1", "herd-2", "herd-3"];
    for (const id of herd) {
        hold(services, outage(id, "out-herd"), OUT_NOW);
    }
    hold(services, outage("other", "out-other"), OUT_NOW);
    const { turns, tick } = passing(services, ...herd, "other");
    await tick(OUT_NOW);
    expect(turns.map((turn) => turn.conversationId)).toEqual(["other"]);
    // Firing moves the breaker's clock, so the rest of the herd is refused within this same pass.
    await tick(retryAt);
    expect(turns.map((turn) => turn.conversationId)).toEqual(["other", "herd-1"]);
    expect(herd.map((id) => heldTurn(services, id) !== undefined)).toEqual([false, true, true]);
});

test("evidence that the provider is back releases the stranded set without waiting out the backoff", async () => {
    const services = await outageServices();
    recordProviderFailure("out-back", OUT_NOW);
    hold(services, outage("c1", "out-back"), OUT_NOW);
    const { turns, tick } = passing(services, "c1");
    await tick(OUT_NOW);
    expect(turns).toEqual([]);
    recordProviderSuccess("out-back");
    await tick(OUT_NOW + 1);
    expect(turns).toHaveLength(1);
});

test("a conversation's own answer to an outage beats the sandbox's, and turning the sandbox's on arms a turn already held", async () => {
    const postures = { eager: { outage: "retry" }, quiet: { outage: "wait" } } as const;
    const services = await outageServices({ postures }, "wait");
    let { retryAt } = recordProviderFailure("out-own", OUT_NOW);
    for (const id of ["quiet", "follows", "eager"]) {
        hold(services, outage(id, "out-own"), OUT_NOW);
    }
    const { turns, tick } = passing(services, "quiet", "follows", "eager");
    await tick(retryAt);
    expect(turns.map((turn) => turn.conversationId)).toEqual(["eager"]);

    await setSettings(services, { turnBreaks: { outage: "retry" } });
    ({ retryAt } = recordProviderFailure("out-own", retryAt));
    await tick(retryAt);
    expect(turns.map((turn) => turn.conversationId)).toEqual(["eager", "follows"]);
    expect(heldTurn(services, "quiet")).toMatchObject({ reason: "outage" });
});

test("a stranded turn nobody resumed within the hour is dropped, once, by two passes at the same time", async () => {
    const abandoned: string[] = [];
    const services = await outageServices({ abandoned });
    hold(services, outage("c1", "out-stale"), OUT_NOW - 61 * 60_000);
    const { turns, tick } = passing(services, "c1");
    // The second starts while the first awaits its abandon, before it has dropped the hold.
    await Promise.all([tick(OUT_NOW), tick(OUT_NOW + 5_000)]);
    expect(turns).toEqual([]);
    expect(abandoned).toEqual(["c1"]);
    expect(heldTurn(services, "c1")).toBeUndefined();
});

test("a held turn that throws leaves the rest of the pass to run", async () => {
    const abandoned: string[] = [];
    const takes = (): boolean => {
        if (abandoned.length === 1) {
            throw new Error("the first abandon fails");
        }
        return true;
    };
    const services = fakeServices({ abandoned, takes });
    hold(services, outage("throws", "out-throws"), OUT_NOW - 62 * 60_000);
    hold(services, outage("after", "out-throws"), OUT_NOW - 61 * 60_000);
    await passing(services).tick(OUT_NOW);
    expect(abandoned).toEqual(["throws", "after"]);
    expect(heldTurn(services, "after")).toBeUndefined();
    expect(heldTurn(services, "throws")).toMatchObject({ reason: "outage" });
});

test("once the attempt budget is spent the failure stands: the retrying is finite by design", async () => {
    const services = await outageServices();
    const { turns, tick } = passing(services, "c1");
    let now = OUT_NOW;
    // Each iteration: a window releases one attempt, the attempt fails again, and the failure re-records the turn.
    for (let i = 0; i < OUTAGE_MAX_ATTEMPTS + 2; i += 1) {
        const { retryAt } = recordProviderFailure("out-spent", now);
        hold(services, outage("c1", "out-spent"), now);
        now = retryAt;
        await tick(now);
    }
    expect(turns).toHaveLength(OUTAGE_MAX_ATTEMPTS);
});

/* THE BOOT'S PASS OVER THE TURN JOURNAL: every surviving entry is a turn or fire cut off by the daemon dying, and each is
   consumed exactly once. */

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

const STARTED_AT = 10_000;
// Well inside the six-hour staleness cap, measured from the entry's startedAt; and past it.
const BOOT_AT = STARTED_AT + 60_000;
const STALE_BOOT = STARTED_AT + 7 * 60 * 60_000;

const journalled = (conversationId: string, extra: Partial<JournalledTurn> = {}): JournalledTurn => ({
    kind: "turn",
    turn: { prompt: "finish the report", messageId: "m-report", conversationId, isolated: true },
    startedAt: STARTED_AT,
    attempts: 0,
    ...extra,
});

// A daemon come back to `entries`, and its boot pass. `tail` is what the provider's session store holds of a cut turn.
const bootOver = async (
    entries: readonly JournalledTurn[],
    {
        root = freshRoot(),
        resumes = true,
        tail = [],
        over = {},
    }: { root?: string; resumes?: boolean; tail?: readonly TranscriptRow[]; over?: Partial<Services> } = {},
    events?: readonly AgentEvent[],
) => {
    const ledger: unknown[] = [];
    const services = unstubbed<Services>("services", {
        ...fakeServices({ root }),
        turnJournal: journalOver(root),
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        heldWakes: fileHeldWakesStore(join(root, "history")),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        blocks: memoryBlocks(),
        sessions: unstubbed<Services["sessions"]>("sessions", { readTail: async () => [...tail] }),
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [], record: async (row) => void ledger.push(row) }),
        ...over,
    });
    await setSettings(services, { autoResumeOnRestart: resumes });
    for (const entry of entries) {
        await services.turnJournal.recordTurn(entry);
    }
    const { turns, driven, record } = driving(services, events);
    return {
        services,
        record,
        turns,
        driven,
        ledger,
        boot: (at = BOOT_AT, ...rest: [Parameters<typeof resumeInterruptedTurns>[2]?, string?]) => resumeInterruptedTurns(driven, at, ...rest),
        // Past the turns the boot started, so what they were given can be read.
        ran: async (count: number) => {
            await waitFor(() => expect(turns).toHaveLength(count), SETTLES);
            return turns;
        },
        left: async () =>
            (await services.turnJournal.list()).map((entry) => (entry.kind === "turn" ? entry.turn.conversationId : entry.conversationId)),
        rows: (id: string) => fileTranscriptRecord(root).read(id),
    };
};

const INTERRUPTED = expect.objectContaining({ role: "notice", noticeCode: { code: "restartInterrupted" } });
const RESUMED = expect.objectContaining({ role: "notice", noticeCode: { code: "resumed", params: { reason: "restart" } } });

// The re-run used to learn only that the sandbox restarted, and went looking for dev servers and /tmp files the restart
// had taken; and the cut turn never settled, so nothing recorded the user's message unless the boot writes it first.
test("an interrupted turn is re-run on its session, told what the restart cost, its message kept once on the record", async () => {
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", run: { id: "run-cut" } })], {}, [
        { kind: "delta", text: "report done" },
        DONE,
    ]);
    const cost = "The whole container restarted, so every process in it ended.";
    await at.boot(BOOT_AT, { resume: true, asked: false }, cost);

    const [rerun] = await at.ran(1);
    expect(rerun?.sessionId).toBe("s-partial");
    expect(rerun?.prompt).toBe(`${RESUME_NOTES.restart} ${RESTART_LOSSES} ${cost}\n\nfinish the report`);
    expect(withoutResumeNote(rerun?.prompt ?? "")).toBe("finish the report");
    // The re-run's own rows land once it settles: the assistant's reply is the last thing written.
    await waitFor(async () => expect(await at.rows("c1")).toHaveLength(3), SETTLES);
    expect(await at.rows("c1")).toEqual([
        expect.objectContaining({ role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report" }),
        RESUMED,
        expect.objectContaining({ role: "assistant", text: "report done" }),
    ]);
    // Neither the cut run nor its spend settled, so the boot files the ledger row (2026-10-11).
    await waitFor(() => expect(at.ledger).toHaveLength(1), SETTLES);
    expect(at.ledger[0]).toMatchObject({
        outcome: "cancelled",
        errorCode: "interrupted",
        conversationId: "c1",
        run: "run-cut",
        sessionId: "s-partial",
    });
});

// The daemon counting the turn died with it, but the requests it had made are in the log: 34 cut turns of four days had
// been filed at no tokens (2026-12-25).
test("a cut turn's ledger row carries what its own requests were charged up to the restart", async () => {
    const root = freshRoot();
    const line = { conversationId: "c1", lane: "main", model: "claude-opus-5-6", class: "extends", blocks: 4, shared: 3, status: 200, read: 1_000, written: 50, input: 2 } as const;
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", run: { id: "run-cut" } })], { root, resumes: false });
    const logs = logsRoot(at.services.config.historyRoot);
    for (const each of [
        { ...line, at: STARTED_AT - 1_000 },
        { ...line, at: STARTED_AT + 1_000 },
        { ...line, at: STARTED_AT + 1_500, conversationId: "c12" },
        { ...line, at: STARTED_AT + 2_000, status: 529 },
        { ...line, at: STARTED_AT + 3_000, lane: "side", model: "claude-haiku-4-5", read: 0, written: 0, input: 40 },
        { ...line, at: BOOT_AT + 1 },
    ]) {
        await recordPromptCache(logs, each);
    }
    await at.boot(BOOT_AT, restartResume({ ownerAsked: false, storm: false, autoResumeOnRestart: false }));
    await waitFor(() => expect(at.ledger).toHaveLength(1), SETTLES);
    expect(at.ledger[0]).toMatchObject({
        model: "claude-opus-5-6",
        turns: 1,
        inputTokens: 42,
        cacheReadTokens: 1_000,
        cacheCreationTokens: 50,
        outputTokens: 0,
        costUsd: 0,
        costKnown: false,
    });
});

// A turn refused once, then sent and cut an hour into its work, came back still told that nothing had been done.
test.each<[string, Partial<JournalledTurn>, keyof typeof RESUME_NOTES]>([
    ["ran", { sessionId: "s-partial" }, "restart"],
    ["never reached a session", {}, "refused"],
])("a cut re-run of a refused turn that %s is told so", async (_case, extra, note) => {
    const { turn } = journalled("c1");
    const at = await bootOver([journalled("c1", { turn: { ...turn, prompt: withResumeNote(turn.prompt, RESUME_NOTES.refused), resume: "refused" }, ...extra })]);
    await at.boot(BOOT_AT, { resume: true, asked: false });
    const [rerun] = await at.ran(1);
    expect(rerun?.resume).toBe(note);
    expect(rerun?.prompt).toStartWith(RESUME_NOTES[note]);
    expect(withoutResumeNote(rerun?.prompt ?? "")).toBe("finish the report");
});

// The composer's Start fresh is spent once its turn has a session of its own: asked again by the re-run, it would leave
// that session, and the work in it, for another. A turn cut before any session opened still owes it.
test("a re-run asks for a fresh session again only where the cut turn never opened one", async () => {
    const asked = (id: string) => ({ ...journalled(id).turn, startFresh: true as const });
    const at = await bootOver([journalled("opened", { sessionId: "s-partial", turn: asked("opened") }), journalled("owed", { turn: asked("owed") })]);
    await at.boot();
    const by = new Map((await at.ran(2)).map((turn) => [turn.conversationId, [turn.sessionId, turn.startFresh]]));
    expect(by.get("opened")).toEqual(["s-partial", undefined]);
    expect(by.get("owed")).toEqual([undefined, true]);
});

// What a run drew, written as a live daemon writes it: the run's log in its conversation's unit (run-log.ts).
const loggedRun = async (root: string, conversationId: string, events: readonly AgentEvent[], settled = false): Promise<TurnRun> => {
    const run = new TurnRun([{ role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report" }], STARTED_AT);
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

const WORK: AgentEvent[] = [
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
    const root = freshRoot();
    const run = await loggedRun(root, "c1", WORK);
    const at = await bootOver([journalled("c1", { turn: { ...journalled("c1").turn, agent: "codex" }, run: { id: run.id } })], {
        root,
        resumes: false,
    });
    await at.boot();
    expect(await at.rows("c1")).toEqual([...run.rows, INTERRUPTED]);
    expect(await readRunLog(conversationUnit(root, "c1"), run.id)).toBeUndefined();
    expect(await at.left()).toEqual([]);
});

// The steer may never have reached the CLI before the daemon died; the re-run is told, whatever its session holds.
test("a cut turn's re-run hears what was said into it while it ran", async () => {
    const root = freshRoot();
    const run = await loggedRun(root, "c1", WORK);
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", run: { id: run.id } })], { root });
    await at.boot();
    const [rerun] = await at.ran(1);
    expect(rerun?.prompt).toContain("- and add the appendix");
    expect(withoutResumeNote(rerun?.prompt ?? "")).toBe("finish the report");
});

// A crash between the record taking the run and the journal letting it go: the boot finds the entry, not a second copy.
test("a cut turn whose rows are already on the record is not written a second time", async () => {
    const root = freshRoot();
    const run = await loggedRun(root, "c1", WORK);
    await fileTranscriptRecord(root).append("c1", [...run.rows]);
    const at = await bootOver([journalled("c1", { run: { id: run.id } })], { root, resumes: false });
    await at.boot();
    expect(await at.rows("c1")).toEqual([...run.rows]);
});

// A record that refused a settled turn's rows: the boot writes them from the log the run kept, and runs nothing.
test("a settled turn the record refused is recorded at the next boot, never run again", async () => {
    const root = freshRoot();
    const run = await loggedRun(root, "c1", [...WORK, { kind: "delta", text: "Done." }], true);
    const at = await bootOver([journalled("c1", { run: { id: run.id, rows: [...run.rows], settled: true } })], { root });
    await at.boot();
    expect(at.turns).toEqual([]);
    expect(await at.rows("c1")).toEqual([...run.rows]);
    expect(await at.left()).toEqual([]);
    expect(await unrecordedRuns(conversationUnit(root, "c1"))).toEqual([]);
});

// Turns land in the order they ran: an earlier one the record missed goes first, the next one beneath it.
test("a turn's rows wait behind an earlier run the record missed, which goes down first", async () => {
    const root = freshRoot();
    await loggedRun(root, "c1", [{ kind: "delta", text: "the first answer" }], true);
    const at = await bootOver([], { root }, [{ kind: "delta", text: "the second answer" }, DONE]);
    await at.record({ prompt: "and now this", conversationId: "c1", isolated: true });
    expect((await at.rows("c1")).map((row) => row.text)).toEqual(["finish the report", "the first answer", "and now this", "the second answer"]);
});

test.each([true, false])(
    "a cut turn the record refuses keeps its journal entry, its attempt unspent, and runs nothing (resumes: %p)",
    async (resumes) => {
        const root = freshRoot();
        const append = async () => {
            throw new Error("disk unavailable");
        };
        const over = { transcripts: unstubbed<Services["transcripts"]>("transcripts", { ...fakeServices({ root }).transcripts, append }) };
        const at = await bootOver([journalled("c1")], { root, resumes, over });
        await at.boot();
        expect(at.turns).toEqual([]);
        expect(await at.services.turnJournal.list()).toEqual([expect.objectContaining({ kind: "turn", attempts: 0 })]);
    },
);

test("the attempt is spent on disk BEFORE the turn restarts, so a turn that kills the daemon cannot loop the boot", async () => {
    const at = await bootOver([journalled("c1")]);
    // Read as the re-run begins: what a daemon that dies on it would find at its next boot.
    const found: unknown[] = [];
    const driven = drivenBy(at.services, async function* () {
        found.push(...(await at.services.turnJournal.list()));
        yield DONE;
    });
    await resumeInterruptedTurns(driven, BOOT_AT);
    await waitFor(() => expect(found).toEqual([expect.objectContaining({ attempts: 1 })]), SETTLES);
});

// 2026-11-17, the shinobi-society audit: a second restart twelve minutes after the first cut the same working re-run,
// which then stood "its one re-run is already spent" until the owner typed Continue.
test("a re-run cut after real progress earns another; one that did nothing, one at the ceiling and a stale one are dropped", async () => {
    const tools = ["t1", "t2", "t3"].map((id) => ({ id, name: "Bash", category: "execute" as const, status: "completed" as const }));
    const rows: TranscriptRow[] = [
        { role: "user", text: "finish the report" },
        { role: "assistant", text: "Capturing.", tools },
    ];
    const at = await bootOver([
        journalled("spent", { attempts: 1 }),
        journalled("earned", { attempts: 1, run: { id: "run-earned", rows } }),
        journalled("ceiling", { attempts: 3, run: { id: "run-ceiling", rows } }),
        // A sandbox off for the weekend must not wake mid-thought.
        journalled("stale", { startedAt: BOOT_AT - (STALE_BOOT - STARTED_AT) }),
    ]);
    await at.boot();
    expect((await at.ran(1)).map((turn) => turn.conversationId)).toEqual(["earned"]);
    // Its own entry stands until its turn settles through the stream, which this body does not run.
    expect(await at.left()).toEqual(["earned"]);
});

// The owner's ask for this restart resumes what the setting would not, and a boot in a restart storm (2026-10-05,
// system/boot/boot-history.ts) resumes nothing whoever asks: each resume could be what brings the next restart.
test.each([
    ["the setting off", { ownerAsked: false, storm: false, autoResumeOnRestart: false }, false],
    ["the setting off and the owner's ask", { ownerAsked: true, storm: false, autoResumeOnRestart: false }, true],
    ["a restart storm, the setting on and the owner's ask", { ownerAsked: true, storm: true, autoResumeOnRestart: true }, false],
])("with %s, a cut turn is re-run or stands interrupted on the record", async (_, facts, reruns) => {
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", run: { id: "run-cut" } })], { resumes: facts.autoResumeOnRestart });
    await at.boot(BOOT_AT, restartResume(facts));
    if (reruns) {
        await at.ran(1);
        return;
    }
    expect(at.turns).toEqual([]);
    expect(await at.left()).toEqual([]);
    const prompt = { role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report", run: "run-cut", rowId: ROW_ID };
    expect(await at.rows("c1")).toEqual([prompt, INTERRUPTED]);
    await waitFor(() => expect(at.ledger).toHaveLength(1), SETTLES);
    expect(at.ledger[0]).toMatchObject({ outcome: "cancelled", errorCode: "interrupted", run: "run-cut", durationMs: BOOT_AT - STARTED_AT });
});

// The record is appended per settled turn, so an interrupted turn recorded nothing: the boot reads the session's streamed
// tail before consuming its journal entry, the last moment it can. Its rows name the run they came from, since a window
// that followed it finds the record's copy by that (ocean-bsfs, 2026-12-24); the ask left unanswered is nobody's decision,
// its waiter dead with the daemon.
test("an interrupted turn is recorded from the work its session holds, named by its run, its open card nobody's decision", async () => {
    const tail: TranscriptRow[] = [
        { role: "user", text: "finish the report" },
        { role: "assistant", text: "two chapters in" },
        { role: "assistant", text: "", question: { requestId: "toolu_1", questions: [], status: "pending" } },
    ];
    const asked: unknown[][] = [];
    const readTail = async (...args: unknown[]) => {
        asked.push(args);
        return tail;
    };
    const over = { sessions: unstubbed<Services["sessions"]>("sessions", { readTail }) };
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", run: { id: "run-cut" } })], { resumes: false, over });
    await at.boot();
    // Off the session the journal recorded, from the turn's own start; the registry entry may predate it.
    expect(asked[0]?.slice(1, 3)).toEqual(["s-partial", STARTED_AT]);
    const run = "run-cut";
    expect(await at.rows("c1")).toEqual([
        { role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report", run, rowId: ROW_ID },
        { role: "assistant", text: "two chapters in", run, rowId: ROW_ID },
        expect.objectContaining({ question: expect.objectContaining({ status: "cancelled" }), run }),
        INTERRUPTED,
    ]);
});

// A re-run journals its own prompt, which opens with the resume note; cut again, the session's first user row is that
// note and the repeated request, which is no new message from anyone.
test("a re-run cut by a second restart records its notice, not its repeated prompt as a user bubble", async () => {
    const prompt = withResumeNote("finish the report", RESUME_NOTES.restart);
    const tail: TranscriptRow[] = [
        { role: "user", text: prompt },
        { role: "assistant", text: "chapter three" },
    ];
    const entry = journalled("c1", { sessionId: "s-partial", attempts: 1, turn: { ...journalled("c1").turn, prompt } });
    const at = await bootOver([entry], { resumes: false, tail });
    await at.boot();
    expect(await at.rows("c1")).toEqual([RESUMED, expect.objectContaining({ role: "assistant", text: "chapter three" }), INTERRUPTED]);
});

/* A STOP THE RESTART CUT SHORT (2026-12-29). A stop waits for its turn to unwind, up to half a minute, and only memory held
   it: a restart in between ran the stopped turn again. It is on the turn's row from the press. */

const STOPPED = expect.objectContaining({ role: "notice", noticeCode: { code: "stopped" } });

test("a turn stopped before the restart is recorded as stopped and never run again, its card not put back", async () => {
    const root = freshRoot();
    const run = await loggedRun(root, "c1", WORK);
    const at = await bootOver([journalled("c1", { sessionId: "s-partial", parked: [PLAN], run: { id: run.id, stopped: true } })], { root });
    await at.boot();
    expect(at.turns).toEqual([]);
    expect(await at.left()).toEqual([]);
    expect(await at.rows("c1")).toEqual([...run.rows, STOPPED]);
    expect(await readRunLog(conversationUnit(root, "c1"), run.id)).toBeUndefined();
    expect(at.services.conversations.state("c1")?.phase.kind ?? "idle").toBe("idle");
});

test("a stop is on its turn's row the moment it is pressed, while the turn still unwinds, and a boot after that leaves it stopped", async () => {
    const root = freshRoot();
    const fleetOn = () => memoryFleet(fleetStoreOver(openConversationsDb(conversationsDbPath(root))));
    const fleet = fleetOn();
    const at = await bootOver([], { root, over: fleet });
    const doors = drivenBy(at.services, async function* (input) {
        await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: input.prompt, profile: {} }, STARTED_AT);
        yield { kind: "session", sessionId: "s-partial" };
        await new Promise<never>(() => undefined);
    }).turns;
    await doors.start({ prompt: "finish the report", messageId: "m-report", conversationId: "c1", isolated: true });
    const row = async () => (await at.services.turnJournal.list())[0];
    await waitFor(async () => expect(await row()).toMatchObject({ sessionId: "s-partial" }), SETTLES);
    void doors.stop({ conversationId: "c1", live: true });
    expect(await row()).toMatchObject({ run: { stopped: true } });

    const restarted = fleetOn();
    await restarted.agents.init();
    const next = await bootOver([], { root, over: restarted });
    await next.boot(Date.now());
    expect(next.turns).toEqual([]);
    expect(await next.left()).toEqual([]);
    expect(await next.rows("c1")).toEqual([expect.objectContaining({ role: "user", text: "finish the report" }), STOPPED]);
    expect(next.services.agents.entry("c1")?.ending).toEqual({ kind: "stopped" });
});

const cutFire = (automationId: string) =>
    ({ kind: "automation", automationId, conversationId: `a-${automationId}`, startedAt: STARTED_AT, attempts: 0 }) as const;

test("an interrupted fire is recorded, then re-fired with its payload through the guard, past the approval it already had", async () => {
    const at = await bootOver([]);
    // The guard passes only because the payload reached it: proof the re-fire runs the real gate, not around it.
    const guard = `test "$AUTOMATION_PAYLOAD" = "ping"`;
    await at.services.automations.upsert(automationConfig("hook", { trigger: { kind: "event" }, guard, prompt: "handle it", requireApproval: true }));
    await at.services.turnJournal.recordFire({ ...cutFire("hook"), payload: "ping", origin: { automationId: "hook", provider: "webhook" } });
    await resumeInterruptedFires(at.driven, BOOT_AT);
    const runs = async () => (await at.services.automations.get("hook"))?.runs ?? [];
    // Newest first: the completed re-fire sits above the interrupted record it replaced.
    await waitFor(async () => expect((await runs()).map((run) => run.outcome)).toEqual(["completed", "interrupted"]), SETTLES);
    expect(at.turns.map((turn) => withoutResumeNote(turn.prompt))).toEqual(["handle it\n\n--- Event payload ---\nping"]);
    // It had been running: what it was told says so, as a cut turn's re-run is told (2026-12-29).
    expect(at.turns[0]?.prompt).toStartWith(RESUME_NOTES.restart);
    // Re-holding it would ask a question the owner has already answered.
    expect(await at.services.heldWakes.list()).toEqual([]);
});

test.each([
    ["the setting is off", false, true],
    ["its automation is since disabled", true, false],
])("an interrupted fire is recorded and run no more where %s", async (_, resumes, enabled) => {
    const at = await bootOver([], { resumes });
    await at.services.automations.upsert(automationConfig("nightly", { prompt: "sweep", enabled }));
    await at.services.turnJournal.recordFire(cutFire("nightly"));
    await at.services.turnJournal.recordFire(cutFire("deleted"));
    await resumeInterruptedFires(at.driven, BOOT_AT);
    expect(at.turns).toEqual([]);
    expect(await at.left()).toEqual([]);
    expect((await at.services.automations.get("nightly"))?.runs[0]?.outcome).toBe("interrupted");
});

/* A TURN PARKED ON THE USER. Rehydration is not a re-run: the cards restore verbatim under their original request ids, and
   nothing spends a token until the user answers. autoResumeOnRestart (off here) gates unattended re-runs only. */

const PLAN: ParkedRequest = { kind: "plan", requestId: "r-plan", text: "1. Ship it" };
const QUESTION = {
    kind: "question",
    requestId: "r-question",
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
} satisfies ParkedRequest;
const PERMISSION: ParkedRequest = { kind: "permission", requestId: "r-permission", toolName: "Bash", title: "Claude wants to run pnpm deploy" };
const PAGE: ParkedRequest = { kind: "page_ask", requestId: "r-page", page: { id: "p-palette", title: "Pick a palette", path: "pages/palette.html" } };
const YES: AgentReply = { kind: "question", requestId: "r-question", answers: { "Deploy now?": ["Yes"] } };

// A daemon come back to one turn, `c1`, parked on `cards`: what its placeholder told the fleet, and which conversations it
// promised a resume.
const parkedBoot = async (
    cards: ParkedRequest[],
    extra: Partial<JournalledTurn> = {},
    at = BOOT_AT,
    prepare?: (services: Services) => Promise<void> | void,
) => {
    const root = freshRoot();
    const observed: AgentEvent[] = [];
    const promised: string[] = [];
    // On the journal's own database file, where the placeholder re-journals the turn it rehydrates.
    const fleet = notedFleet(
        (id, event) => {
            if (event.kind === "frame") {
                observed.push(event.frame);
            }
            if (event.kind === "resume-promised") {
                promised.push(id);
            }
        },
        fleetStoreOver(openConversationsDb(conversationsDbPath(root))),
    );
    const booted = await bootOver([], { root, resumes: false, over: { ...fleet, cards: parkedCards(fleet.conversations) } });
    await prepare?.(booted.driven);
    await booted.services.turnJournal.recordTurn(journalled("c1", { sessionId: "s-parked", parked: cards, ...extra }));
    await booted.boot(at);
    // True once a card's frame has folded through the registry, when the fleet and any attached window render it.
    const up = () => waitFor(() => expect(cards.every((card) => observed.some((event) => event.kind === card.kind))).toBe(true), SETTLES);
    const answer = async (reply: AgentReply): Promise<void> => {
        await up();
        expect(booted.services.cards.resolve(reply)).toBe("settled");
    };
    return { ...booted, observed, promised, up, answer, run: () => turnRunOf(booted.services.conversations, "c1") };
};

test("a parked turn's cards go back up as they stood, nothing runs, and a Stop takes them down for good", async () => {
    const at = await parkedBoot([PLAN]);
    await at.up();
    // The same id and text, so a saved answer draft still matches.
    expect(at.observed.slice(0, 2)).toEqual([{ kind: "session", sessionId: "s-parked", provider: "claude" }, PLAN]);
    // Re-journalled, so a second restart rehydrates it again.
    await waitFor(async () => expect(await at.services.turnJournal.list()).toEqual([expect.objectContaining({ parked: [PLAN] })]), SETTLES);

    expect(at.services.conversations.abort("c1")).toBe(true);
    await settle(at.services, "c1");
    expect(at.observed).toContainEqual({ kind: "resolved", requestId: "r-plan" });
    expect([at.turns, at.promised]).toEqual([[], []]);
    await waitFor(async () => expect(await at.left()).toEqual([]), SETTLES);
});

test.each<[string, ParkedRequest, AgentReply, string, TurnInput["permissionMode"]]>([
    // bypassPermissions is POST_PLAN_MODE; a restart must not re-add per-tool prompts a live approval already spared.
    [
        "a plan approved",
        PLAN,
        { kind: "plan", requestId: "r-plan", approve: true, feedback: "Keep the API compatible" },
        "The user approved the plan with these instructions:\nKeep the API compatible",
        "bypassPermissions",
    ],
    // Notes that read like consent must stay a rejection, framed as the live gate frames it.
    [
        "a plan rejected",
        PLAN,
        { kind: "plan", requestId: "r-plan", approve: false, feedback: "Proceed, but use pnpm." },
        "The user rejected the plan. It is not approved for execution. Feedback:\nProceed, but use pnpm.",
        "plan",
    ],
    ["a question answered", QUESTION, YES, "Yes", undefined],
    [
        "a page answered",
        PAGE,
        { kind: "page_ask", requestId: "r-page", value: '{"palette":"dusk"}' },
        'The user answered on the page "Pick a palette":\n{"palette":"dusk"}',
        undefined,
    ],
    ["a permission given", PERMISSION, { kind: "permission", requestId: "r-permission", decision: "once" }, "The user allowed Bash", undefined],
])("%s after the restart resumes the session with the person's answer", async (_, card, reply, words, mode) => {
    const at = await parkedBoot([card]);
    await at.answer(reply);
    const [resumed] = await at.ran(1);
    expect(resumed).toMatchObject({ conversationId: "c1", sessionId: "s-parked", resume: "answered" });
    expect(resumed?.prompt.startsWith(RESUME_NOTES.answered)).toBe(true);
    expect(resumed?.prompt).toContain(words);
    expect(resumed?.permissionMode).toBe(mode);
    // Promised, which holds the card out of Finished for the blink between placeholder and resumed turn.
    expect(at.promised).toEqual(["c1"]);
});

test.each<[string, ParkedRequest, AgentReply]>([
    ["dismissing a question", QUESTION, { kind: "question", requestId: "r-question", cancelled: true }],
    ["a bare deny", PERMISSION, { kind: "permission", requestId: "r-permission", decision: "deny" }],
])("%s after the restart ends the turn quietly, as it does live", async (_, card, reply) => {
    const at = await parkedBoot([card]);
    await at.answer(reply);
    await settle(at.services, "c1");
    await waitFor(async () => expect(await at.left()).toEqual([]), SETTLES);
    expect([at.turns, at.promised]).toEqual([[], []]);
});

test("one answer resumes a turn parked on several cards: the others freeze cancelled", async () => {
    const at = await parkedBoot([QUESTION, PERMISSION]);
    await at.answer({ kind: "permission", requestId: "r-permission", decision: "once" });
    expect((await at.ran(1))[0]?.prompt).toContain("allowed Bash");
    expect(at.observed).toContainEqual({ kind: "resolved", requestId: "r-question" });
});

// A starter that does not wait behind the promised resume (an automation's fire, a re-run) can take the conversation in
// the moment between the placeholder letting go and the answer's turn starting; the answer then waits behind it.
test("an answer whose turn another start beat to the conversation is said as the person's, not dropped", async () => {
    const said: Said[] = [];
    const at = await parkedBoot([QUESTION], {}, BOOT_AT, ({ turns }) => {
        const start = turns.start;
        Object.assign(turns, {
            start: async (...[turn, options]: Parameters<TurnStarter["start"]>) => (turn.resume === "answered" ? "busy" : await start(turn, options)),
            say: async (words: Said) => {
                said.push(words);
                return { delivered: "queued" };
            },
        });
    });
    await at.answer(YES);
    await waitFor(() => expect(said).toHaveLength(1), SETTLES);
    expect(said[0]).toMatchObject({ voice: "person", turn: { conversationId: "c1", resume: "answered", sessionId: "s-parked" } });
    expect(said[0]?.turn.prompt).toContain("Yes");
    expect(at.turns).toEqual([]);
});

const PENDING = { requestId: "r-question", questions: QUESTION.questions, status: "pending" as const };
const drawnRows = (run: string): [TranscriptRow, TranscriptRow, TranscriptRow] => [
    { role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report", run },
    { role: "assistant", text: "Typecheck passed.", run },
    { role: "assistant", text: "", question: PENDING, run },
];

// 2026-10-06: a restart while a question was up brought the turn back as a new run that told its prompt again, so a window
// still showing the run drew the prompt and the card a second time beneath it, both answerable, and the record kept
// neither what the turn had done before it asked nor the hour the prompt was sent.
test("a parked run comes back as itself: its id, its start and its rows, the card raised again where it stood", async () => {
    const drawn = drawnRows("run-parked");
    const at = await parkedBoot([QUESTION], { run: { id: "run-parked", rows: drawn } });
    await at.up();
    // A window showing run-parked finds its rows by that id and redraws them in place; three rows, not five.
    const carried = at.run();
    expect([carried?.id, carried?.startedAt]).toEqual(["run-parked", STARTED_AT]);
    expect(carried?.rows).toEqual(withIds(drawn));
    // A second restart finds the same run, rows and all, under the same ids.
    const rows = [...(carried?.rows ?? [])];
    await waitFor(
        async () => expect(await at.services.turnJournal.list()).toEqual([expect.objectContaining({ run: { id: "run-parked", rows } })]),
        SETTLES,
    );

    await at.answer(YES);
    await waitFor(async () => expect(await at.rows("c1")).toHaveLength(4), SETTLES);
    const [prompt, work, answered, answer] = await at.rows("c1");
    // What it did before it asked, the prompt at the hour it was sent, and the card answered once, where it stood.
    expect([prompt, work]).toEqual(rows.slice(0, 2));
    expect(answered).toEqual({
        ...drawn[2],
        question: { ...PENDING, status: "answered", answers: { "Deploy now?": ["Yes"] } },
        rowId: rows[2]?.rowId,
    });
    // The answer is a message of its own, never wearing the prompt's id.
    expect(answer).toMatchObject({ role: "user", messageId: expect.any(String) });
    expect(answer?.messageId).not.toBe("m-report");
});

test("a carried run's card that nothing raises again is frozen as nobody's decision, not left to answer into nothing", async () => {
    const browserHelp = { requestId: "r-browser", session: "s-browser", account: "github", message: "Solve the captcha", status: "pending" as const };
    const rows: TranscriptRow[] = [drawnRows("run-two")[0], { role: "assistant", text: "", browserHelp, run: "run-two" }];
    const at = await parkedBoot([QUESTION], { run: { id: "run-two", rows } });
    await at.up();
    expect(at.run()?.rows[1]?.browserHelp?.status).toBe("cancelled");
    expect(at.run()?.rows[2]?.question).toMatchObject({ requestId: "r-question", status: "pending" });
});

// Every gate that stops a re-run (stale, spent, toggle off) is set here, and the entry is an older build's, which carries
// no run: it opens on its prompt again, still at the hour it was sent.
test("a parked turn past every resume gate, journalled without its run, still puts its card back up on its prompt", async () => {
    const at = await parkedBoot([QUESTION], { attempts: 1 }, STALE_BOOT);
    await at.up();
    expect(at.turns).toEqual([]);
    expect(at.run()?.startedAt).toBe(STARTED_AT);
    expect(at.run()?.rows[0]).toMatchObject({ role: "user", text: "finish the report", sentAt: STARTED_AT, messageId: "m-report" });
});

// 2026-10-05: a parked turn whose cards cannot come back (its conversation archived) was tried at every boot, for ever.
test("a parked turn its conversation refuses spends a try, and comes back at the next boot until the tries run out", async () => {
    const at = await parkedBoot([QUESTION], {}, BOOT_AT, async (services) => {
        await beginTurn(services.conversations, { conversationId: "c1", isolated: true, prompt: "finish the report", profile: {} }, 1_000);
        await services.conversations.send("c1", { kind: "settle" }, 2_000).settled;
        await services.agents.setArchived(["c1"], 3_000);
    });
    expect(at.observed).toEqual([]);
    expect(await at.services.turnJournal.list()).toEqual([expect.objectContaining({ kind: "turn", attempts: 1 })]);
});

// Given up, it records what it had drawn, as journalled while it waited, and the card it was waiting on stands as
// nobody's decision: left pending, the record would offer an answer that goes nowhere.
test("a parked turn out of tries is given up, the rows it had drawn recorded with its card frozen", async () => {
    const [opened, , asking] = drawnRows("run-given");
    const tool = { id: "unfinished", name: "Bash", category: "execute", status: "in_progress" } as const;
    const rows: TranscriptRow[] = [opened, { ...asking, tools: [tool] }];
    const at = await parkedBoot([QUESTION], { attempts: MAX_PARKED_RESTORES, run: { id: "run-given", rows } });
    expect(at.observed).toEqual([]);
    expect(await at.left()).toEqual([]);
    expect(await at.rows("c1")).toEqual([
        { ...opened, rowId: ROW_ID },
        { ...asking, question: { ...PENDING, status: "cancelled" }, tools: [{ ...tool, status: "interrupted" }], rowId: ROW_ID },
        INTERRUPTED,
    ]);
});

/* A HELD TURN SENT AGAIN BY A PRESS: which runtime, account, model and session it goes on, and what it is told happened. */

const input = (over: Partial<HeldTurn["input"]> = {}): HeldTurn["input"] => ({
    prompt: "ship the parser",
    conversationId: "c1",
    isolated: true,
    ...over,
});
const limit = (over: Partial<Omit<HeldOf<"limit">, "reason" | "onto">> = {}): HeldTurn => ({
    reason: "limit",
    input: input(),
    sessionId: "s-real",
    ran: true,
    ...over,
});
const flagged = (over: Partial<Omit<HeldOf<"flagged">, "reason">> = {}): HeldTurn => ({
    reason: "flagged",
    input: input({ model: "claude-opus-5-5" }),
    sessionId: "s-real",
    ran: true,
    resumeAt: "entry-7",
    ...over,
});
// Picked by hand for the turn that was refused: no press below repeats that pick, so no re-run may be forced back onto it.
const SPENT_ON = input({ account: "spent-one", accountPicked: true, model: "claude-opus-4-1" });
const KIMI = input({ agent: "kimi", harness: "native", model: "kimi-k3.1-pro", effort: "high", thinking: true, fast: true, account: "spent-kimi" });
const CLAUDE = { agent: "claude", harness: "native" } as const;

type Press = Parameters<typeof fireHeldResume>[2];
type Sent = Pick<TurnInput, "agent" | "harness" | "account" | "accountPicked" | "model" | "effort" | "thinking" | "fast" | "sessionId" | "resumeAt">;
const PRESSES: readonly [string, HeldTurn, Press, ResumeReason, Sent][] = [
    ["refused before it ran, opens fresh: its session holds nothing", limit({ ran: false }), undefined, "refused", CLAUDE],
    ["cut mid-flight, goes on in the session holding its work", limit(), undefined, "limit", { ...CLAUDE, sessionId: "s-real" }],
    [
        "on a switched account, leaves the session that account cannot read",
        limit({ input: SPENT_ON }),
        { ...CLAUDE, account: "with-room" },
        "switched",
        { ...CLAUDE, account: "with-room", model: "claude-opus-4-1" },
    ],
    [
        "on a switched account, asked to carry, keeps the session",
        limit({ input: SPENT_ON }),
        { ...CLAUDE, account: "with-room", carry: true },
        "carried",
        { ...CLAUDE, account: "with-room", model: "claude-opus-4-1", sessionId: "s-real" },
    ],
    [
        "on a switched account, still says nothing ran where nothing ran",
        limit({ input: SPENT_ON, ran: false }),
        { ...CLAUDE, account: "with-room" },
        "refused",
        { ...CLAUDE, account: "with-room", model: "claude-opus-4-1" },
    ],
    // The held turn leaves its runtime implicit and the press spells it out, which alone must not read as a move.
    [
        "on the routing it had, with another model, keeps its session",
        limit(),
        { ...CLAUDE, model: "claude-sonnet-4-5" },
        "limit",
        { ...CLAUDE, model: "claude-sonnet-4-5", sessionId: "s-real" },
    ],
    // A composer that has not read the conversation's account names none: that chose nothing.
    [
        "naming no account, keeps the held one and its session",
        limit({ input: SPENT_ON }),
        CLAUDE,
        "limit",
        { ...CLAUDE, account: "spent-one", model: "claude-opus-4-1", sessionId: "s-real" },
    ],
    [
        "naming no routing, runs exactly as it was",
        limit({ input: input({ account: "spent-one", accountPicked: true, agent: "codex", harness: "claude-code" }) }),
        undefined,
        "limit",
        { agent: "codex", harness: "claude-code", account: "spent-one", sessionId: "s-real" },
    ],
    ["onto another provider, carries none of the old one's account, model or tier", limit({ input: KIMI }), CLAUDE, "switched", CLAUDE],
    [
        "onto another provider's model, runs on that model and its knobs alone",
        limit({ input: KIMI, ran: false }),
        { ...CLAUDE, model: "claude-opus-5-5", effort: "max" },
        "refused",
        { ...CLAUDE, model: "claude-opus-5-5", effort: "max" },
    ],
    [
        "stopped by the classifier, resumes its session cut before the stopped response",
        flagged(),
        undefined,
        "flagged",
        { ...CLAUDE, model: "claude-opus-5-5", sessionId: "s-real", resumeAt: "entry-7" },
    ],
    [
        "stopped by the classifier, keeps session and cut on another model picked",
        flagged(),
        { ...CLAUDE, model: "claude-opus-4-8" },
        "flagged",
        { ...CLAUDE, model: "claude-opus-4-8", sessionId: "s-real", resumeAt: "entry-7" },
    ],
    // The retry itself ran out of allowance after doing more work: its cut pointed at the session as it stood then.
    [
        "cut by a limit on a flagged retry, drops the cut that retry was made for",
        limit({ input: input({ sessionId: "s-real", resumeAt: "entry-7" }) }),
        undefined,
        "limit",
        { ...CLAUDE, sessionId: "s-real" },
    ],
    [
        "a dead runtime cut short, goes on in its own session",
        { reason: "stopped", input: input(), sessionId: "s-real", ran: true },
        undefined,
        "stopped",
        { ...CLAUDE, sessionId: "s-real" },
    ],
    [
        "a dead runtime cut before any answer, opens fresh",
        { reason: "stopped", input: input(), sessionId: "s-void", ran: false },
        undefined,
        "stopped",
        CLAUDE,
    ],
    // The session that overflowed is the one thing that cannot be resumed; its note replaces the one it was carrying.
    [
        "whose session outgrew the window, opens fresh",
        { reason: "overflow", input: input({ prompt: withResumeNote("ship the parser", RESUME_NOTES.stopped) }), sessionId: "s-full", ran: true },
        undefined,
        "overflow",
        CLAUDE,
    ],
];

test.each(PRESSES)("a held turn pressed %s", async (_, held, routing, resume, sent) => {
    const services = fakeServices();
    const { turns, driven } = driving(services);
    hold(services, held);
    await fireHeldResume(driven, "c1", routing);
    await settle(services, "c1");
    const { agent, harness, account, accountPicked, model, effort, thinking, fast, sessionId, resumeAt } = turns[0] ?? {};
    expect<Sent>({ agent, harness, account, accountPicked, model, effort, thinking, fast, sessionId, resumeAt }).toEqual(sent);
    expect([turns.length, turns[0]?.resume, turns[0]?.prompt]).toEqual([1, resume, withResumeNote("ship the parser", RESUME_NOTES[resume])]);
});

// A turn left to its conversation's record is held naming no account, though it ran on the record's. Until 2026-12-25 a
// press naming that very account (Try now, or a click on the account already marked) read as a move off it.
const PRESSED_BY_NAME: readonly [string, { readonly account: string; readonly carry: boolean } | undefined, NonNullable<Press>, ResumeReason, string | undefined][] = [
    ["the account it ran on, keeps the session", undefined, { ...CLAUDE, account: "mine", accountPicked: true }, "limit", "s-real"],
    ["another account, leaves the session as a move does", undefined, { ...CLAUDE, account: "with-room" }, "switched", undefined],
    ["the account a pick has re-pointed it to since, goes as that move", { account: "mine", carry: true }, { ...CLAUDE, account: "mine", carry: true }, "carried", "s-real"],
];
test.each(PRESSED_BY_NAME)("a held turn that named no account, pressed naming %s", async (_, onto, routing, resume, sessionId) => {
    const base = fakeServices();
    const services: Services = {
        ...base,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) => conversationEntry({ id, profile: { provider: "claude", harness: "native", account: "mine" } }),
        }),
    };
    const { turns, driven } = driving(services);
    hold(services, onto === undefined ? limit() : { reason: "limit", input: input(), sessionId: "s-real", ran: true, onto });
    await fireHeldResume(driven, "c1", routing);
    await settle(services, "c1");
    expect(turns.map((turn) => [turn.account, turn.resume, turn.sessionId])).toEqual([[routing.account, resume, sessionId]]);
});

test("each press states the newest refusal's note once, however many came before it", async () => {
    const services = fakeServices();
    const { turns, driven } = driving(services);
    // Refused twice before anything ran, then once partway: each re-held with the prompt the last press built.
    for (const ran of [false, false, true]) {
        hold(services, limit({ input: { ...input(), ...turns.at(-1), conversationId: "c1" }, ran }));
        await fireHeldResume(driven, "c1");
        await settle(services, "c1");
    }
    expect(turns.map((turn) => turn.prompt)).toEqual(
        (["refused", "refused", "limit"] as const).map((note) => withResumeNote("ship the parser", RESUME_NOTES[note])),
    );
});

test("a press finds nothing where nothing is held, or where a newer turn took the held one's place", async () => {
    const services = fakeServices();
    const { turns, driven } = driving(services);
    expect(await fireHeldResume(driven, "c1")).toBeUndefined();
    hold(services, limit());
    supersede(services, "c1");
    expect(await fireHeldResume(driven, "c1")).toBeUndefined();
    expect(turns).toEqual([]);
});

// A turn the sandbox started itself (a fix press, a peer's message, a re-run) has no composer holding its words. The
// bug this exists for: a fix press turned away for memory lost its whole prompt, and nothing offered to send it.
test("a turn the sandbox started is kept when the door turns it away, its message recorded under the refusal", async () => {
    const at = await bootOver([], {}, [{ kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low." }, DONE]);
    const turn = { prompt: "fix the pipeline", messageId: "m-fix", isolated: true } as const;
    const started = await at.record({ ...turn, conversationId: "kept" });
    expect(heldTurn(at.services, "kept")).toMatchObject({
        reason: "door",
        ran: false,
        run: started.id,
        input: { prompt: "fix the pipeline", isolated: true },
    });
    expect(await at.rows("kept")).toEqual([
        { role: "user", text: "fix the pipeline", sentAt: expect.any(Number), messageId: "m-fix", run: started.id, rowId: ROW_ID },
        expect.objectContaining({ role: "notice", noticeAction: "sendAnyway", sandboxHeld: true, run: started.id }),
    ]);

    // A person's words go back to the conversation's queue: a second copy kept here would be sent twice.
    await at.record({ ...turn, conversationId: "sent" }, { senderKeeps: true });
    expect(heldTurn(at.services, "sent")).toBeUndefined();
    expect(await at.rows("sent")).toEqual([]);
});

// Two approved actions turned away for memory (2026-12-25) sat for forty-five minutes with room free: nobody watched
// those turns, so nothing had kept them, and the card had nothing to send and no way to ask.
test("a turn nobody watches is kept too, but for a subagent's, which its parent sends again", async () => {
    const refused: AgentEvent = { kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low.", unattended: true };
    const at = await bootOver([], {}, [refused, DONE]);
    const turn = { prompt: "dismiss the alerts", isolated: false, unattended: true } as const;
    await at.record({ ...turn, conversationId: "approved" });
    expect(heldTurn(at.services, "approved")).toMatchObject({ reason: "door", ran: false, input: { prompt: "dismiss the alerts", unattended: true } });
    expect((await at.rows("approved")).at(-1)).toMatchObject({ role: "notice", noticeAction: "sendAnyway", sandboxHeld: true });

    at.services.conversations.holdings(CHILDREN).hold("lead", "child", unstubbed("child", {}));
    await at.record({ ...turn, conversationId: "child" });
    expect(heldTurn(at.services, "child")).toBeUndefined();
});

// The re-run carries whose it is, so the memory gate lets a person's press through at once (turn-facts.ts admitTurn); the
// pass's own, and a later re-run of the pressed turn, are nobody's press.
test("a kept turn sent by a person's press says so, and says it once", async () => {
    const services = fakeServices();
    const { turns, driven } = driving(services);
    const held = (pressed: Pick<HeldTurn["input"], "pressed">): HeldTurn => ({ reason: "door", input: input({ unattended: true, ...pressed }), ran: false, run: "run-first" });
    for (const [kept, byPerson] of [[held({}), true], [held({ pressed: true }), undefined]] as const) {
        hold(services, kept);
        await fireHeldResume(driven, "c1", undefined, byPerson);
        await settle(services, "c1");
    }
    // A spent allowance's hold told its person nothing of memory, so their Continue is warned of it as any message is.
    hold(services, limit());
    await fireHeldResume(driven, "c1", undefined, true);
    await settle(services, "c1");
    expect(turns.map((turn) => [turn.unattended, turn.pressed])).toEqual([[true, true], [true, undefined], [undefined, undefined]]);
});

// Whether to go past a memory hold, a dead credential or a missing model is a person's call, never a clock's; and whether
// to send past the classifier is too, whatever the conversation answers for a stopped turn.
test("a turn the door or the classifier turned away waits for a press, which names every refused run the session must not read", async () => {
    const services = fakeServices();
    await setSettings(services, { turnBreaks: { stopped: "retry" } });
    const { turns, driven, tick } = passing(services, "c1", "c2");
    // Turned away once already, and pressed before its cause was fixed.
    const again = input({
        prompt: withResumeNote("fix the pipeline", RESUME_NOTES.door),
        sessionId: "s-live",
        runRole: "pipeline-fix",
        unseenRuns: ["run-first"],
    });
    hold(services, { reason: "door", input: again, ran: false, run: "run-second" }, RECORDED);
    hold(services, flagged({ input: input({ conversationId: "c2" }) }), RECORDED);
    await tick(RECORDED + 24 * 60 * 60_000);
    expect(turns).toEqual([]);
    expect(heldTurn(services, "c2")?.reason).toBe("flagged");

    await fireHeldResume(driven, "c1");
    await settle(services, "c1");
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ isolated: true, sessionId: "s-live", runRole: "pipeline-fix", unseenRuns: ["run-first", "run-second"] });
    expect(turns[0]?.prompt).toBe(withResumeNote("fix the pipeline", RESUME_NOTES.door));
});

// RECORDED is when the refusal happened; REOPENS is the window it named.
const RECORDED = 1_700_000_000_000;
const REOPENS = Math.round((RECORDED + 4 * 60 * 60 * 1000) / 1000);

/* A SESSION THAT OUTGREW ITS WINDOW: the daemon's own remedy, not a wall the reader answers for. */

const overflow = (over: Partial<HeldTurn["input"]> = {}): HeldTurn => ({ reason: "overflow", input: input(over), sessionId: "s-full", ran: true });

test("an overflow is re-run fresh on the next pass, on no policy, and only once", async () => {
    const services = fakeServices();
    await setSettings(services, { turnBreaks: { stopped: "wait" } });
    const { turns, tick } = passing(services, "c1");
    hold(services, overflow(), RECORDED);
    await tick(RECORDED + 5_000);
    await tick(RECORDED + 10_000);
    expect(turns.map((turn) => [turn.sessionId, turn.resume])).toEqual([[undefined, "overflow"]]);
});

// The recording a tool returned is in the session, so it opens fresh too, and hears what was refused: the record it is
// seeded from holds the call and not the refusal, and a re-run told nothing made the same call again (t3code#54834).
test("a session refused over the input it holds is re-run fresh, told the provider's words", async () => {
    const services = fakeServices();
    const { turns, tick } = passing(services, "c1");
    hold(services, { ...overflow(), refusedInput: "Audio input is not available." }, RECORDED);
    await tick(RECORDED + 5_000);
    expect(turns.map((turn) => [turn.sessionId, turn.resume, turn.prompt])).toEqual([
        [undefined, "inputRefused", `${RESUME_NOTES.inputRefused} The provider's words: "Audio input is not available."\n\nship the parser`],
    ]);
});

// A session its runtime lost opens fresh as well, told how far the turn got: nowhere, or partway.
test.each([
    [false, "door", RESUME_NOTES.door],
    [true, "stopped", RESUME_NOTES.stopped],
] as const)("a lost session is re-run fresh (answered: %s), told %s", async (ran, resume, note) => {
    const services = fakeServices();
    const { turns, tick } = passing(services, "c1");
    hold(services, { ...overflow(), sessionLost: true, ran, ...(ran ? {} : { run: "run-7" }) }, RECORDED);
    await tick(RECORDED + 5_000);
    await tick(RECORDED + 10_000);
    expect(turns.map((turn) => [turn.sessionId, turn.resume, turn.prompt, turn.unseenRuns])).toEqual([[undefined, resume, `${note}\n\nship the parser`, ran ? undefined : ["run-7"]]]);
});

// Recording the hold nudges a started pass, so the re-run goes out without waiting for a beat; the scheduler's backstop
// here is an hour, so only the nudge could have sent it (2026-10-20).
test("an overflow is re-run the moment it is held, with no pass's beat to wait for", async () => {
    const services = fakeServices();
    const { turns, driven } = driving(services);
    const scheduler = createTurnResumeScheduler(driven, 60 * 60_000);
    scheduler.start();
    const headroom = unstubbed<Services["headroom"]>("headroom", { onChange: () => () => undefined });
    const privacyShield = unstubbed<Services["privacyShield"]>("privacyShield", { onPolicySet: () => () => undefined });
    const unhear = nudgeResumesOn(
        { conversations: driven.conversations, events: driven.events, sandboxSettings: driven.sandboxSettings, headroom, privacyShield },
        scheduler,
    );
    try {
        hold(services, overflow());
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
    } finally {
        unhear();
        scheduler.stop();
    }
});

// 2026-12-20 (fix-intentic-n93x2eb): a turn records its hold before its own run has unwound, and the pass that wakes ran
// 0.1 s before the run let the conversation go. The start was refused as busy with the hold's one dispatch spent, so the
// re-run it stated never came. The order is forced here: the run is kept unwinding until a pass has gone by.
test.each(["overflow", "outage"] as const)(
    "a turn held for its %s while its own run still unwinds is re-run once that run is over",
    async (reason) => {
        const id = `unwinding-${reason}`;
        const services = await outageServices();
        const { retryAt } = recordProviderFailure(id, OUT_NOW);
        const unwinding = Promise.withResolvers<void>();
        const recorded = Promise.withResolvers<void>();
        const prompts: string[] = [];
        const driven = drivenBy(services, async function* (sent) {
            prompts.push(sent.prompt);
            if (prompts.length === 1) {
                hold(services, { reason, input: input({ conversationId: id, agent: id }), ran: true }, OUT_NOW);
                recorded.resolve();
                await unwinding.promise;
            }
            yield DONE;
        });
        const scheduler = createTurnResumeScheduler(driven);
        made(await driven.turns.start(input({ conversationId: id, agent: id })));
        await recorded.promise;

        await scheduler.tick(retryAt);
        expect(prompts).toHaveLength(1);
        expect(heldTurn(services, id)).toMatchObject({ reason, fired: false });

        unwinding.resolve();
        await settle(services, id);
        await scheduler.tick(retryAt);
        await settle(services, id);
        expect(prompts).toEqual(["ship the parser", withResumeNote("ship the parser", RESUME_NOTES[reason])]);
    },
);

// Only a person reopens an archived conversation: the pass spends the hold's one dispatch and runs nothing, the card stays
// filed away, and a press, being a person's, still sends it.
test("the resume pass runs nothing on an archived conversation and leaves it archived, where a press, reopening it, still sends it", async () => {
    const fleet = memoryFleet();
    const services: Services = { ...fakeServices(), conversations: fleet.conversations, cards: parkedCards(fleet.conversations) };
    await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "ship the parser", profile: {} }, 1_000);
    await fleet.conversations.send("c1", { kind: "settle" }, 2_000).settled;
    await fleet.agents.setArchived(["c1"], 3_000);
    const { turns, driven, tick } = passing(services, "c1");
    hold(services, overflow(), RECORDED);

    await tick(RECORDED + 5_000);
    // A press refuses nothing on its own: the archived conversation is still refused until its door reopens it.
    expect(await fireHeldResume(driven, "c1")).toBeUndefined();
    expect(turns).toEqual([]);
    expect(fleet.agents.entry("c1")?.archivedAt).toBe(3_000);

    await fleet.agents.clearArchived(["c1"]);
    await fireHeldResume(driven, "c1");
    await settle(services, "c1");
    expect(turns).toHaveLength(1);
});

// The same of one that was waiting for the internet connection: filed away while the line was down, it stays there.
test("the internet coming back runs nothing on a conversation archived meanwhile", async () => {
    const fleet = memoryFleet();
    const services: Services = { ...(await outageServices()), conversations: fleet.conversations, cards: parkedCards(fleet.conversations) };
    await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "ship the parser", profile: {} }, 1_000);
    await fleet.conversations.send("c1", { kind: "settle" }, 2_000).settled;
    hold(services, { reason: "outage", offline: true, input: input(), ran: true }, RECORDED);
    await fleet.agents.setArchived(["c1"], 3_000);
    const { turns, tick } = passing(services, "c1");
    const undo = provideInternet({ ask: async () => "online", linkUpSince: () => undefined });
    try {
        await tick(RECORDED + 60_000);
        await tick(RECORDED + 120_000);
    } finally {
        undo();
    }
    expect(turns).toEqual([]);
    expect(heldTurn(services, "c1")).toBeUndefined();
    expect(fleet.agents.entry("c1")?.archivedAt).toBe(3_000);
});

/* A SPENT ALLOWANCE'S HELD TURN AND THE CLOCK. When it goes, read against the records, is held-verdict.test.ts's. */

const RESEND = { postures: { c1: { limit: "resend" } } } as const;

test("an armed conversation sends the held turn again once the window reopens and its grace is out, once", async () => {
    const services = fakeServices(RESEND);
    const { turns, tick } = passing(services, "c1");
    hold(services, limit({ ran: false, reopensAt: REOPENS }), RECORDED);
    // The reset itself is the provider's clock, which may not have turned over yet (2026-10-26).
    await tick(REOPENS * 1000 + 1);
    expect(turns).toHaveLength(0);
    // The entry survives its own fire, so a press still works after the automatic one; the pass sends it no more.
    await tick(sendableAt(REOPENS) + 1);
    await tick(sendableAt(REOPENS) + 5_000);
    expect(turns).toHaveLength(1);
});

test.each<[string, Given, HeldTurn]>([
    ["nobody armed it", {}, limit({ reopensAt: REOPENS })],
    // Grok and Cursor publish no readable quota reset.
    ["its refusal named no instant", RESEND, limit()],
    // A stale instant must not read as "open now": firing on it would re-refuse, re-record the same instant, and loop.
    ["the instant had already passed when it was refused", RESEND, limit({ reopensAt: REOPENS - 5 * 60 * 60 })],
    // Booked at the failure, then the owner answered the card with `wait`: a switch they had just said no to.
    ["the owner took its booked move back", {}, limit({ input: SPENT_ON, reopensAt: REOPENS, move: { account: "with-room", carry: true } })],
])("a spent allowance's hold is never sent by the pass where %s, and a press still sends it", async (_, given, held) => {
    const services = fakeServices(given);
    const { turns, driven, tick } = passing(services, "c1");
    hold(services, held, RECORDED);
    await tick(RECORDED + 5_000);
    if (held.reason === "limit" && held.reopensAt === REOPENS) {
        await tick(sendableAt(REOPENS) + 1);
    }
    expect(turns).toEqual([]);
    await fireHeldResume(driven, "c1");
    await settle(services, "c1");
    expect(turns).toHaveLength(1);
});

// Only the owner's `move` answer books a move (bookLimitMove), and the pass asks it again before firing one. A refused
// carry is tried once, then falls back fresh on the account the turn is already on.
test.each<[string, HeldTurn, string | undefined, ResumeReason]>([
    [
        "with the session it was booked to carry",
        limit({ input: SPENT_ON, reopensAt: REOPENS, move: { account: "with-room", carry: true } }),
        "s-real",
        "carried",
    ],
    [
        "fresh, where that account refused the carried session",
        limit({ input: input({ account: "with-room" }), carryRefused: true, move: { account: "with-room", carry: false } }),
        undefined,
        "switched",
    ],
])("a booked move goes on the next pass, once, %s", async (_, held, sessionId, resume) => {
    const services = fakeServices();
    await setSettings(services, { turnBreaks: { limit: "move" } });
    const { turns, tick } = passing(services, "c1");
    hold(services, held, RECORDED);
    await tick(RECORDED + 5_000);
    await tick(RECORDED + 10_000);
    await tick(sendableAt(REOPENS) + 1);
    expect(turns.map((turn) => [turn.account, turn.sessionId, turn.resume])).toEqual([["with-room", sessionId, resume]]);
});

// A person picked another account while the hold waited: the appointment is theirs now, at that account's reopen as the
// records say it at every pass, and on that account, in a fresh session since the pick did not carry it. The refused
// account's own reset fires nothing more.
test("an armed hold re-pointed by a pick fires at the picked account's reopen, on that account", async () => {
    const sooner = REOPENS - 2 * 60 * 60;
    const services: Services = {
        ...fakeServices(RESEND),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => ["spent-one", "picked"].map((id) => ({ id, label: id, connectedAt: 0 })),
        }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
        // The picked account refused another turn, until `sooner`: the records' word on when it reopens.
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
            onFile: async () => ({ claude: [claudeLimitRefusal({ account: "picked", resetsAt: sooner, at: RECORDED })] }),
        }),
    };
    const { turns, tick } = passing(services, "c1");
    hold(services, limit({ input: SPENT_ON, reopensAt: REOPENS }), RECORDED);
    expect(services.conversations.send("c1", { kind: "held-repointed", account: "picked", carry: false }).reply).toBe(true);

    // The pass the pick nudges reads the picked account's wall; a pass inside the grace after its reset keeps waiting it out.
    await tick(RECORDED + 5_000);
    await tick(sendableAt(sooner) - 1_000);
    expect(turns).toEqual([]);
    await tick(sendableAt(sooner) + 1);
    await tick(sendableAt(REOPENS) + 1);
    expect(turns.map((turn) => [turn.account, turn.sessionId])).toEqual([["picked", undefined]]);
});

// A watch firing on a conversation stranded behind a spent allowance: the turn it opened was refused at the door within
// seconds, and the refusal took the held turn's place, so the press re-ran a watch report on a fresh session instead of
// the work. The admission clock is the system's, so each case sets it where the tick's own clock stands.
describe("the sandbox's words to a conversation stranded behind a spent allowance", () => {
    const REOPENED = sendableAt(REOPENS) + 1;
    const PROMPT = "Watch fired: the downloads finished.";
    beforeEach(() => jest.setSystemTime(new Date(RECORDED + 60 * 60 * 1000)));
    afterEach(() => jest.setSystemTime());

    const stranded = (given: Given = {}, held: HeldTurn = limit({ reopensAt: REOPENS })) => {
        const services = fakeServices(given);
        const { turns, driven, tick } = passing(services, "c1");
        hold(services, held, RECORDED);
        const say = async (voice: "sandbox" | "person", prompt = PROMPT) => {
            const said = await driven.turns.say({ voice, turn: input({ prompt }) });
            await settle(services, "c1");
            return said;
        };
        const reopen = async () => {
            jest.setSystemTime(new Date(REOPENED));
            await tick(REOPENED);
        };
        return { services, turns, driven, say, reopen };
    };

    it("wait in its queue while the window is shut, a press saying why, and go by themselves at the reopening", async () => {
        const at = stranded();
        expect(await at.say("sandbox")).toEqual({ delivered: "queued" });
        // A Send now that let nothing go used to answer nothing at all, which the window drew as a press that did nothing.
        const released = await at.driven.turns.release({ conversationId: "c1" });
        expect([released.run, released.reason]).toEqual([undefined, expect.stringContaining("limit until")]);
        expect(at.turns).toEqual([]);
        expect(at.services.conversations.queued("c1").items.map((item) => item.turn.prompt)).toEqual([PROMPT]);
        // The held turn is where a press finds it.
        expect(heldTurn(at.services, "c1")).toMatchObject({ reason: "limit", sessionId: "s-real", input: { prompt: "ship the parser" } });

        await at.reopen();
        expect(at.turns.map((turn) => turn.prompt)).toEqual([PROMPT]);
        expect(at.services.conversations.queued("c1").items).toEqual([]);
    });

    it("go behind the resend the policy fires at the reopening, never in its place", async () => {
        const at = stranded(RESEND);
        await at.say("sandbox");
        await at.reopen();
        expect([at.turns[0]?.sessionId, at.turns[0]?.resume]).toEqual(["s-real", "limit"]);
    });

    it("are not held where the provider named no instant to wait for, and hold back nothing a person sends", async () => {
        const unknown = stranded({}, limit());
        expect(await unknown.say("sandbox")).toMatchObject({ delivered: "started" });
        const person = stranded();
        expect(await person.say("person", "try it anyway")).toMatchObject({ delivered: "started" });
        expect([...unknown.turns, ...person.turns].map((turn) => turn.prompt)).toEqual([PROMPT, "try it anyway"]);
    });
});

/* A TURN THAT STOPPED SHORT WITH NOTHING TO REPAIR climbs the daemon's own ladder where the sandbox answers `retry`. */

const stopHeld: HeldTurn = { reason: "stopped", input: input(), ran: true };

test("an armed stop climbs its ladder rung by rung, then stands down once, its hold left for a press", async () => {
    const abandoned: string[] = [];
    const services = fakeServices({ abandoned });
    await setSettings(services, { turnBreaks: { stopped: "retry" } });
    const { turns, driven, tick } = passing(services, "c1");
    // RETRY_LADDER_MS, read from the contract rather than transcribed, so a change to the rungs moves this with it.
    for (const [rung, delay] of RETRY_LADDER_MS.entries()) {
        const recordedAt = RECORDED + rung * 60_000;
        hold(services, stopHeld, recordedAt);
        await tick(recordedAt + delay - 1);
        expect(turns, `rung ${rung}`).toHaveLength(rung);
        await tick(recordedAt + delay);
        expect(turns, `rung ${rung}`).toHaveLength(rung + 1);
        // The fire's own turn start would clear the entry; these fixtures never reach it.
        supersede(services, "c1");
    }
    const lastAt = RECORDED + RETRY_LADDER_TRIES * 60_000;
    hold(services, stopHeld, lastAt);
    await tick(lastAt + 24 * 60 * 60 * 1000);
    await tick(lastAt + 25 * 60 * 60 * 1000);
    expect(turns).toHaveLength(RETRY_LADDER_TRIES);
    expect(abandoned).toEqual(["c1"]);

    // A press re-runs the turn itself, where a dropped hold left it only a "Continue" message to send.
    await fireHeldResume(driven, "c1");
    await settle(services, "c1");
    expect(turns).toHaveLength(RETRY_LADDER_TRIES + 1);
    expect(turns.at(-1)?.prompt).toBe(withResumeNote("ship the parser", RESUME_NOTES.stopped));
});

// The one proof the run is getting somewhere. Without it a run that keeps dying would climb forever, and with too
// broad a reset it would never reach the cap.
test("a turn that settles with nothing held puts the ladder back at its first rung", async () => {
    const services = fakeServices();
    await setSettings(services, { turnBreaks: { stopped: "retry" } });
    const { turns, tick } = passing(services, "c1");
    const [first = 0] = RETRY_LADDER_MS;
    for (const recordedAt of [RECORDED, RECORDED + 60_000]) {
        hold(services, stopHeld, recordedAt);
        await tick(recordedAt + first);
        services.conversations.send("c1", { kind: "turn-got-somewhere" });
        supersede(services, "c1");
    }
    expect(turns).toHaveLength(2);
});
