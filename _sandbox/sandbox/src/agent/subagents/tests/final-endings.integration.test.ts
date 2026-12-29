import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { unstubbed } from "@intentic/testing";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childActor } from "../../../auth/principal.js";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { haltConversation } from "../../../conversations/actor/conversation-halt.js";
import { turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { conversationProfile } from "../../../conversations/registry/agents-store.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint } from "../../../guard/turn-taint.js";
import { guardrailsAt } from "../../../guardrails/guardrails.testing.js";
import { type SpawnOverrides, spawnServices } from "../../../harness/spawn-services.testing.js";
import { readKinds, RESUMES } from "../../../seams/restart/in-flight.testing.js";
import type { ConversationTurn, TurnInput, TurnStarter } from "../../../seams/turn-starter.js";
import { drivenBy } from "../../../seams/turn-starter.testing.js";
import type { RestartResume } from "../../run/turn/recovery/restart-resume-policy.js";
import { conversationIdentity, mainTreePlacement, placedTurn } from "../../run/placement/turn-placement.js";
import { CHILDREN, isWorker } from "../child-records.js";
import { reportChildTurn } from "../child-report.js";
import { cutChildrenInFlight, spawnedChildrenInFlight } from "../child-restore.js";
import { adoptChildTurn, childMovingOn, type ChildSpawnSpec, resetChildrenForTest, spawnChild } from "../children.js";
import { cancelChild, cancelFamily, familyOf } from "../family/child-cancel.js";
import { markFamilyEnded } from "../family/family-cancel.js";
import { type SpawnedChild, spawnedChildren } from "../spawned-children.js";
import { listSubagentSessions, resetSubagents, subagentEndingReported, waitForSubagent } from "../subagents.js";
import { waitForWork } from "../waiting/work-wait.js";

// An ending no run of the child's reports (its move onto a fallback failed, its booked re-run was given up, its start was
// refused on release, a restart cut it), driven through the spawn engine's real entry points over a real fleet, for a
// parent whose turn has ended: what reaches it, under which id, and what must not.

const PARENT = "conv-parent";
const parent = { conversationId: PARENT };
const SONNET = { provider: "claude", model: "claude-sonnet-4-6" } as const;
const CURSOR = { provider: "cursor", model: "composer-2.5" } as const;
const REFUSED = "[role_forbidden] Cloud Agent is not available for non-billable admins.";
const WALL = "You're out of usage.";

const says = (text: string): readonly AgentEvent[] => [{ kind: "delta", text }, { kind: "text_end" }, { kind: "done" }];
const fails = (message: string, more: object = {}): readonly AgentEvent[] => [{ kind: "error", message, ...more }, { kind: "done" }];
const gated = () => Promise.withResolvers<void>();

type Reply = (input: TurnInput) => readonly AgentEvent[] | Promise<readonly AgentEvent[]>;
const refusedOnCursor: Reply = (input) => (input.agent === "cursor" ? fails(REFUSED, { code: "account-not-entitled" }) : says("Done on claude."));
const stopping: Reply = () => fails(WALL, { autoResume: "scheduled" });

/** One message the sandbox handed a conversation. */
interface Told {
    readonly to: string;
    readonly id: string | undefined;
    readonly prompt: string;
}

// The daemon with a parent whose turn has ended, a settled child turn reported as boot-schedulers.ts wires it, and
// everything handed to a conversation kept in `told`. `queues`: the parent's admission files the words instead.
const resting = async (reply: Reply, over: SpawnOverrides = {}, more: Partial<Services> = {}) => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    const opens = async (id: string, startedBy?: string): Promise<void> => {
        await beginTurn(fleet.conversations, { conversationId: id, isolated: startedBy !== undefined, prompt: "Audit the tests", profile: {}, ...(startedBy === undefined ? {} : { startedBy }) }, 1_000);
        await fleet.conversations.send(id, { kind: "settle" }, 2_000).settled;
    };
    await opens(PARENT);
    // The parent's own turn, where a case has it at work, runs until this opens.
    const parentTurn = gated();
    const body: TurnStarter["stream"] = async function* opened(input) {
        const id = input.conversationId ?? "";
        await beginTurn(fleet.conversations, conversationIdentity(input, id, { isolated: true, runner: undefined }), Date.now());
        yield* placedTurn(
            fleet.conversations,
            id,
            mainTreePlacement(async function* () {
                yield* await (id === PARENT ? parentTurn.promise.then(() => says("Audited.")) : reply(withRuntimeDefaults(input)));
            }),
        );
    };
    const root = await mkdtemp(join(tmpdir(), "final-endings-"));
    const driven = drivenBy(
        unstubbed<Services>("services", {
            ...spawnServices(over, [], fleet.conversations),
            agents: fleet.agents,
            config: unstubbed<Services["config"]>("config", { historyRoot: root }),
            ...more,
        }),
        body,
    );
    const told: Told[] = [];
    const hears = { queues: false };
    const joinsQueue = (turn: ConversationTurn): Promise<unknown> =>
        fleet.conversations.send(turn.conversationId, { kind: "queue-joined", item: { id: turn.messageId ?? "unnamed", voice: "sandbox", queuedAt: Date.now(), turn } }).settled;
    const services = unstubbed<Services>("services", {
        ...driven,
        turns: {
            ...driven.turns,
            say: async ({ turn }) => {
                told.push({ to: turn.conversationId, id: turn.messageId, prompt: turn.prompt });
                if (hears.queues) {
                    await joinsQueue(turn);
                    return { delivered: "queued" };
                }
                return { delivered: "started", run: `run-${told.length}` };
            },
        },
    });
    services.events.subscribe("run.settled", (settled) =>
        reportChildTurn(
            {
                doors: { turns: services.turns },
                logger: services.logger,
                conversations: fleet.conversations,
                entryOf: (id) => {
                    const entry = fleet.agents.entry(id);
                    return entry === undefined ? undefined : { startedBy: entry.identity.startedBy, title: entry.social.title?.text };
                },
                profileOf: (id) => {
                    const entry = fleet.agents.entry(id);
                    return entry === undefined ? undefined : conversationProfile(entry);
                },
                killNote: async () => undefined,
                landingOf: () => undefined,
                movingOn: (id) => childMovingOn(fleet.conversations, id),
                worker: (id) => isWorker(fleet.conversations, id),
            },
            settled,
        ),
    );
    const files = spawnedChildren(root, { warn: () => {} });
    const conversations = fleet.conversations;
    return {
        fleet,
        services,
        told,
        hears,
        files,
        // What the parent was told that is no report of a turn: the endings and the news this suite is about.
        news: (): readonly Told[] => told.filter(({ prompt }) => /stays stopped|did not start|did not carry on|is working|moved itself|starts again/u.test(prompt)),
        spawned: async (spec: ChildSpawnSpec): Promise<string> => {
            const result = await spawnChild(services, parent, spec);
            if (!result.ok) {
                throw new Error(result.message);
            }
            return result.id;
        },
        rowOf: (id: string): SubagentSession | undefined => listSubagentSessions(conversations).find((session) => session.id === id),
        reads: (id: string, status: SubagentSession["status"]): Promise<void> =>
            waitFor(() => expect(listSubagentSessions(conversations).find((session) => session.id === id)?.status).toBe(status), SETTLES),
        waited: (id: string, until: "finished" | "blocked" = "finished") => waitForSubagent(conversations, PARENT, { target: id, until: [until], timeoutMs: SETTLES.timeout }),
        // One child as its file held it when the daemon went down, its conversation on the registry.
        onFile: async (id: string, held: Partial<SpawnedChild> = {}): Promise<void> => {
            await opens(id, childActor(PARENT));
            files.write(id, {
                parent: PARENT,
                spec: { prompt: "Port the parser", description: `Port ${id}`, ...SONNET },
                depth: 1,
                cwd: "",
                opened: true,
                startedAt: 1_000,
                state: "running",
                turns: 1,
                at: Date.now(),
                ...held,
            });
        },
        // What a restart leaves of this process's memory: nothing. The boot reads the files back, then settles what was cut.
        boot: async (resume: RestartResume = RESUMES, between?: () => void): Promise<void> => {
            await files.list();
            resetSubagents(conversations);
            resetChildrenForTest(conversations);
            const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
            await restoring?.recover(resume);
            between?.();
            await cut?.recover(resume);
        },
        // A turn of the parent's own, live until released.
        parentWorks: async (): Promise<() => void> => {
            expect(services.turns.run({ conversationId: PARENT, prompt: "Audit them again" })).not.toBe("busy");
            await waitFor(() => expect(conversations.running(PARENT)).toBe(true), SETTLES);
            return parentTurn.resolve;
        },
    };
};
type Kit = Awaited<ReturnType<typeof resting>>;

// Long enough for anything still on its way to have been said.
const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

const drops = async (kit: Kit, id: string): Promise<void> => {
    jest.useFakeTimers();
    await kit.fleet.conversations.send(id, { kind: "resume-dropped" }).settled;
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
};

// Each ending that is no turn's own, brought about from the spawn on, `spec` being what a case changes of the child.
const refusedEverywhere = async (spec: Partial<ChildSpawnSpec> = {}): Promise<readonly [Kit, string]> => {
    const kit = await resting(refusedOnCursor, { subagentsPerTurn: 1 });
    return [kit, await kit.spawned({ prompt: "ws4", description: "Port the parser", ...CURSOR, fallbacks: [SONNET], ...spec })];
};
const paused = async (spec: Partial<ChildSpawnSpec> = {}): Promise<readonly [Kit, string]> => {
    const kit = await resting(stopping);
    const id = await kit.spawned({ prompt: "go", description: "Port the parser", ...SONNET, ...spec });
    await kit.reads(id, "paused");
    return [kit, id];
};
const waitingForSeat = async (spec: Partial<ChildSpawnSpec> = {}): Promise<readonly [Kit, string, () => void]> => {
    const gate = gated();
    const kit = await resting(() => gate.promise.then(() => says("First is done.")), { subagentsAtOnce: 1, subagentsPerTurn: 1 });
    await kit.spawned({ prompt: "first", ...SONNET });
    const id = await kit.spawned({ prompt: "second", description: "Port the lexer", ...SONNET, ...spec });
    expect(kit.rowOf(id)?.status).toBe("pending");
    return [kit, id, gate.resolve];
};

afterEach(() => {
    clearTurnTaint(PARENT);
    jest.useRealTimers();
});

describe("an ending no run of the child's reports reaches a parent whose turn has ended", () => {
    it("of a refused child none of whose fallbacks could take it", async () => {
        const [kit, id] = await refusedEverywhere();
        await kit.reads(id, "failed");
        await waitFor(() => expect(kit.told).toHaveLength(1), SETTLES);
        expect(kit.told[0]).toEqual({
            to: PARENT,
            id: `child-report-${id}:${kit.fleet.conversations.holdings(CHILDREN).get(id)?.startedAt}`,
            prompt: expect.stringMatching(/^Your subagent `[^`]+` \("Port the parser"\) stays stopped: none of its fallbacks could take it\. .*role_forbidden/u),
        });
        expect(subagentEndingReported(kit.fleet.conversations, id)).toBe(true);
    });

    it("of a paused child whose promised re-run was given up", async () => {
        const [kit, id] = await paused();
        await drops(kit, id);
        await waitFor(() => expect(kit.news()).toHaveLength(1), SETTLES);
        expect(kit.news()[0]).toEqual({
            to: PARENT,
            id: `child-report-${id}:${kit.fleet.conversations.holdings(CHILDREN).get(id)?.startedAt}`,
            prompt: expect.stringMatching(/^Your subagent `[^`]+` \("Port the parser"\) stays stopped: You're out of usage\. .*is not coming back by itself\.$/u),
        });
        expect(subagentEndingReported(kit.fleet.conversations, id)).toBe(true);
    });

    it("of a start waiting for a seat that was refused on release", async () => {
        const [kit, id, release] = await waitingForSeat();
        release();
        await waitFor(() => expect(kit.news()).toHaveLength(1), SETTLES);
        expect(kit.news()[0]).toEqual({
            to: PARENT,
            id: `child-report-${id}:start`,
            prompt: expect.stringMatching(/^Your subagent `[^`]+` \("Port the lexer"\) did not start: .*lifetime budget/u),
        });
        expect(subagentEndingReported(kit.fleet.conversations, id)).toBe(true);
    });

    it("of a child a restart cut that nothing resumed", async () => {
        const kit = await resting(() => says("Never runs."));
        await kit.onFile("sub-cut");
        await kit.boot();
        await waitFor(() => expect(kit.told).toHaveLength(1), SETTLES);
        expect(kit.told[0]).toEqual({
            to: PARENT,
            id: "child-report-sub-cut:1000",
            prompt: 'Your subagent `sub-cut` ("Port sub-cut") stays stopped: The sandbox restarted during its turn and did not pick the turn back up. Its work so far stays in its worktree.',
        });
        expect(subagentEndingReported(kit.fleet.conversations, "sub-cut")).toBe(true);
    });

    it("in one message for several children of one parent a restart cut, whatever became of each", async () => {
        const kit = await resting(() => says("Never runs."), { subagentsPerTurn: 1 });
        await kit.onFile("sub-one");
        await kit.onFile("sub-two", { state: "paused", pausedOn: WALL });
        // Its brief was never read, so it goes again by itself, and the parent's lifetime budget refuses it.
        await kit.onFile("sub-three", { briefRead: false });
        await kit.boot();
        await quiet();
        expect(kit.told).toHaveLength(1);
        const [message] = kit.told;
        expect(message?.to).toBe(PARENT);
        expect(message?.prompt).toMatch(/^The sandbox restarted, and 3 of your subagents did not carry on\.\n\n- Your subagent `sub-/u);
        expect(message?.prompt.split("\n").filter((line) => line.startsWith("- Your subagent"))).toHaveLength(3);
        expect(["sub-one", "sub-two", "sub-three"].map((id) => subagentEndingReported(kit.fleet.conversations, id))).toEqual([true, true, true]);
    });

    // Their approval cards went with the parent's turn, which did not come back.
    it("in one message for several starts the owner had yet to allow when the restart came", async () => {
        const kit = await resting(() => says("Never runs."));
        await kit.onFile("sub-asked", { state: "held", opened: false, briefRead: false, startHold: { kind: "start", order: 1 } });
        await kit.onFile("sub-asked-too", { state: "held", opened: false, briefRead: false, startHold: { kind: "start", order: 2 } });
        await kit.boot();
        await quiet();
        expect(kit.told).toHaveLength(1);
        expect(kit.told[0]?.prompt.split("\n").filter((line) => /^- Your subagent `sub-asked(?:-too)?` .* did not start: .* there is no live turn on which to raise its approval card\.$/u.test(line))).toHaveLength(2);
    });

    // The daemon can go down between the message and the file that says the child ended: the next boot says it again, under
    // the id its admission already answered.
    it.each([
        ["one child", ["sub-one"]],
        ["several", ["sub-one", "sub-two"]],
    ])("under the same id when the next boot finds %s cut again", async (_what, ids) => {
        const kit = await resting(() => says("Never runs."));
        for (let boots = 0; boots < 2; boots += 1) {
            for (const id of ids) {
                await kit.onFile(id);
            }
            await kit.boot();
            await quiet();
        }
        expect(kit.told).toHaveLength(2);
        expect(kit.told[0]?.id).toBeString();
        expect(kit.told[0]?.id?.length).toBeLessThanOrEqual(128);
        expect(kit.told[1]?.id).toBe(kit.told[0]?.id ?? "");
    });

    // A parent busy with a turn that takes no words: the queued copy goes once its waits hand the same endings over.
    it("queued, and taken back out once the parent's waits handed every ending in it over", async () => {
        const kit = await resting(() => says("Never runs."));
        kit.hears.queues = true;
        await kit.onFile("sub-one");
        await kit.onFile("sub-two");
        await kit.boot();
        const queued = () => kit.fleet.conversations.queued(PARENT).items.length;
        await waitFor(() => expect(queued()).toBe(1), SETTLES);
        const takes = (target: string) => waitForWork(kit.fleet.conversations, PARENT, { target, until: ["finished"], timeoutMs: SETTLES.timeout });
        expect(await takes("sub-one")).toMatchObject({ outcome: "finished" });
        expect(queued()).toBe(1);
        expect(await takes("sub-two")).toMatchObject({ outcome: "finished" });
        expect(queued()).toBe(0);
    });
});

describe("nothing is said", () => {
    const heardBy = async (kit: Kit): Promise<readonly Told[]> => {
        await quiet();
        return kit.news();
    };
    const stopAll = (kit: Kit): Promise<unknown> => cancelFamily(kit.services, familyOf(kit.services, [PARENT]), "stopped");

    // The refused child is stopped while its move is being arranged, the one moment it can be.
    const moving = async () => {
        const [arranging, gate] = [gated(), gated()];
        let ran = false;
        const base = spawnServices({ subagentsPerTurn: 1 }).sandboxSettings;
        const kit = await resting(
            (input) => {
                ran = true;
                return refusedOnCursor(input);
            },
            { subagentsPerTurn: 1 },
            {
                sandboxSettings: unstubbed<Services["sandboxSettings"]>("settings", {
                    get: async () => {
                        if (ran) {
                            arranging.resolve();
                            await gate.promise;
                        }
                        return base.get();
                    },
                }),
            },
        );
        const id = await kit.spawned({ prompt: "ws5", ...CURSOR, fallbacks: [SONNET] });
        await arranging.promise;
        return { kit, id, goesOn: gate.resolve };
    };

    describe.each<[string, (kit: Kit, id: string) => Promise<unknown>]>([
        ["the parent cancelled", (kit, id) => cancelChild(kit.services, parent, id)],
        ["the owner stopped", (kit) => stopAll(kit)],
    ])("of a child %s", (_who, stops) => {
        it("while it was moving onto a fallback", async () => {
            const { kit, id, goesOn } = await moving();
            await stops(kit, id);
            goesOn();
            await kit.reads(id, "killed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("while it was paused", async () => {
            const [kit, id] = await paused();
            await stops(kit, id);
            await drops(kit, id);
            expect(kit.rowOf(id)?.status).toBe("killed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("while it waited for a seat", async () => {
            const [kit, id, release] = await waitingForSeat();
            // A Stop all waits for the sibling at work too, whose turn ends as it is let go.
            const stopped = stops(kit, id);
            release();
            await stopped;
            await kit.reads(id, "killed");
            expect(await heardBy(kit)).toEqual([]);
        });
    });

    it("of a child a cancel stopped as the boot was settling what the restart cut", async () => {
        const kit = await resting(() => says("Never runs."));
        await kit.onFile("sub-cut");
        await kit.boot(RESUMES, () => haltConversation(kit.fleet.conversations, "sub-cut", "person"));
        expect(kit.rowOf("sub-cut")?.status).toBe("failed");
        expect(await heardBy(kit)).toEqual([]);
    });

    // An agent above the parent cancelled everything below it: a turn of the parent's own would start the work again.
    it("to a parent whose own family was just ended", async () => {
        const [kit, id] = await paused();
        markFamilyEnded(kit.fleet.conversations, PARENT, Date.now());
        await drops(kit, id);
        await kit.reads(id, "failed");
        expect(await heardBy(kit)).toEqual([]);
    });

    describe("of a script run's worker, whose endings its run reads", () => {
        const run = { run: { id: "run-1" } };
        it("refused everywhere", async () => {
            const [kit, id] = await refusedEverywhere(run);
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("whose re-run was given up", async () => {
            const [kit, id] = await paused(run);
            await drops(kit, id);
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("refused its seat", async () => {
            const [kit, id, release] = await waitingForSeat(run);
            release();
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("cut by a restart", async () => {
            const kit = await resting(() => says("Never runs."));
            await kit.onFile("sub-worker", { spec: { prompt: "Port the parser", ...SONNET, ...run } });
            await kit.boot();
            expect(await heardBy(kit)).toEqual([]);
        });
    });

    describe("to an archived parent", () => {
        const archives = (kit: Kit): Promise<void> => kit.fleet.agents.setArchived([PARENT], Date.now());
        it("of a child whose re-run was given up", async () => {
            const [kit, id] = await paused();
            await archives(kit);
            await drops(kit, id);
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("of a start refused its seat", async () => {
            const [kit, id, release] = await waitingForSeat();
            await archives(kit);
            release();
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("of a child refused everywhere", async () => {
            const { kit, id, goesOn } = await moving();
            await archives(kit);
            goesOn();
            await kit.reads(id, "failed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("of a child a restart cut", async () => {
            const kit = await resting(() => says("Never runs."));
            await kit.onFile("sub-cut");
            await archives(kit);
            await kit.boot();
            expect(await heardBy(kit)).toEqual([]);
        });
    });

    // A wake spends allowance, which this boot was told not to: a parent at rest is left at rest, one at work hears it.
    it.each<[string, RestartResume]>([
        ["the owner's setting resumes nothing", { resume: false, why: "off" }],
        ["this boot is one of a restart storm", { resume: false, why: "storm" }],
    ])("to a resting parent when %s, while one at work still hears it", async (_why, resume) => {
        const atRest = await resting(() => says("Never runs."), { subagentsPerTurn: 1 });
        await atRest.onFile("sub-cut");
        await atRest.onFile("sub-seat", { state: "held", opened: false, briefRead: false, startHold: { kind: "seat", order: 1 } });
        await atRest.boot(resume);
        await atRest.reads("sub-cut", "failed");
        await atRest.reads("sub-seat", "failed");
        expect(await heardBy(atRest)).toEqual([]);

        const working = await resting(() => says("Never runs."));
        await working.onFile("sub-cut");
        const release = await working.parentWorks();
        await working.boot(resume);
        await waitFor(() => expect(working.news()).toMatchObject([{ to: PARENT, id: "child-report-sub-cut:1000" }]), SETTLES);
        release();
    });

    it("when a wait of the parent's already took the ending", async () => {
        const [kit, id] = await paused();
        const ended = kit.waited(id);
        await drops(kit, id);
        expect(await ended).toMatchObject({ outcome: "finished", matched: { status: "failed" } });
        expect(await heardBy(kit)).toEqual([]);
    });

    describe("to a resting parent of what is only progress", () => {
        it("a child that moved itself onto a fallback", async () => {
            const kit = await resting(refusedOnCursor);
            const id = await kit.spawned({ prompt: "ws4", ...CURSOR, fallbacks: [SONNET] });
            await kit.reads(id, "completed");
            expect(await heardBy(kit)).toEqual([]);
        });

        it("a child whose turn the sandbox sent again", async () => {
            const gate = gated();
            const kit = await resting(async (input) => {
                await (input.prompt === "go" ? undefined : gate.promise);
                return input.prompt === "go" ? stopping(input) : says("Done on the re-run.");
            });
            const id = await kit.spawned({ prompt: "go", ...SONNET });
            await kit.reads(id, "paused");
            expect(kit.services.turns.run({ conversationId: id, prompt: "go again" })).not.toBe("busy");
            adoptChildTurn(kit.services, { conversationId: id, speaker: { kind: "sandbox" }, prompt: "go again", resume: "limit", errand: undefined });
            expect(kit.rowOf(id)?.status).toBe("running");
            expect(await heardBy(kit)).toEqual([]);
            gate.resolve();
            await kit.reads(id, "completed");
        });

        it("a child a restart cut before it began, going again by itself", async () => {
            const kit = await resting(() => says("Ported."));
            await kit.onFile("sub-unread", { briefRead: false });
            await kit.boot();
            await kit.reads("sub-unread", "completed");
            expect(await heardBy(kit)).toEqual([]);
        });
    });

    // The card was the owner's to answer, as the parent was told when it asked; woken, it would only ask again.
    it("to a resting parent of a start nobody allowed before its turn ended", async () => {
        const kit = await resting(() => says("Never runs."), {}, { guardrails: guardrailsAt({ useCases: { "agents.spawnAfterOutside": "ask" } }) });
        const taint = createTurnTaint();
        taint.mark("webchat");
        publishTurnTaint(PARENT, taint);
        const release = await kit.parentWorks();
        const id = await kit.spawned({ prompt: "go", ...SONNET });
        await waitFor(() => expect(turnRunOf(kit.fleet.conversations, PARENT)?.rows.some((row) => row.permission?.status === "pending")).toBe(true), SETTLES);
        release();
        await kit.reads(id, "failed");
        expect(await heardBy(kit)).toEqual([]);
    });
});
