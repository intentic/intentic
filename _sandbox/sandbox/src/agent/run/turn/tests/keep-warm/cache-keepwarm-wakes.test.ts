import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../../../composition.js";
import { ROSTER } from "../../../../../conversations/actor/subagent-roster.js";
import { fakeTurns } from "../../../../../seams/turn-starter.testing.js";
import { memoryWatchJournal } from "../../../../../store/journals/watch-journal.js";
import { openSpawnedChild, settleSpawnedChild } from "../../../../subagents/subagents.js";
import { armWatcher, cancelWatchersFor, startWatcherRuntime, type WatcherRuntime } from "../../../../verification/watchers.js";
import { armKeepWarm, autoKeepWarm, keepWarmDueOf, landedKeepWarm, stopKeepWarm, tendKeepWarm } from "../../cache-keepwarm.js";
import { type Harness, HOUR, harness, hold, ID, keep, landedIn, MINUTE, PERSON, refreshed, releaseRequests, ROOMY, settled, T0 } from "./keep-warm.testing.js";

// The holds armed for a wake that comes by itself: a subagent's report, a watch.

afterEach(releaseRequests);

describe("subagents at work", () => {
    const KID = "kid-1";

    // A subagent this conversation spawned, at work as its turn settles.
    const spawnKid = (deps: Services, id = KID): void =>
        openSpawnedChild({ conversationId: ID, conversations: deps.conversations, subagentsDir: undefined }, { id });
    const kidEnded = (deps: Services, id = KID): void => settleSpawnedChild(deps.conversations, id, { status: "completed", report: "done" });

    // A settled turn with a subagent still at work, and the after-turn arming, a sandbox wake by default.
    const working = async (
        frames: readonly AgentEvent[],
        opts: Parameters<typeof harness>[1] & { readonly speaker?: TurnSpeaker } = {},
    ): Promise<Harness> => {
        const built = harness(frames, opts);
        await settled(built.deps);
        keep(built.deps);
        spawnKid(built.deps);
        await autoKeepWarm(built.deps, { conversationId: ID, speaker: opts.speaker, failure: undefined }, T0 + MINUTE);
        return built;
    };

    test("arms after any turn, a sandbox wake included, and reaches as far as refreshing is worth", async () => {
        const { deps } = await working([]);
        // An hour's entry, nine refreshes fifty minutes apart: no end of its own, unlike a person's `hours`.
        expect(hold(deps)).toEqual({ since: T0 + MINUTE, until: T0 + HOUR + 9 * 50 * MINUTE, refreshes: 0 });
        expect(keepWarmDueOf(deps, ID)).toBe(T0 + 50 * MINUTE);
        stopKeepWarm(deps);
    });

    test("leaves a subagent that is paused or waiting on a person, or one already done, to wake it whenever that is", async () => {
        const { deps } = harness([]);
        await settled(deps);
        keep(deps);
        spawnKid(deps, "paused");
        spawnKid(deps, "blocked");
        spawnKid(deps, "done");
        deps.conversations.holdings(ROSTER).get("paused")!.status = "paused";
        deps.conversations.holdings(ROSTER).get("blocked")!.status = "blocked";
        kidEnded(deps, "done");
        await autoKeepWarm(deps, { conversationId: ID, speaker: undefined, failure: undefined }, T0 + MINUTE);
        expect(hold(deps)).toBeUndefined();
    });

    test("leaves a conversation smaller than the floor, or a failed turn, alone", async () => {
        const small = harness([]);
        await settled(small.deps);
        keep(small.deps);
        spawnKid(small.deps);
        small.deps.conversations.send(ID, { kind: "frame", frame: { kind: "context_usage", tokens: 50_000, contextWindow: 1_000_000 } });
        await autoKeepWarm(small.deps, { conversationId: ID, speaker: undefined, failure: undefined }, T0 + MINUTE);
        expect(hold(small.deps)).toBeUndefined();
        const failed = harness([]);
        await settled(failed.deps);
        keep(failed.deps);
        spawnKid(failed.deps);
        await autoKeepWarm(failed.deps, { conversationId: ID, speaker: undefined, failure: "boom" }, T0 + MINUTE);
        expect(hold(failed.deps)).toBeUndefined();
    });

    test("refreshes while one is still at work", async () => {
        const { deps, sent } = await working(refreshed(T0 + 51 * MINUTE));
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(1);
        expect(hold(deps)?.refreshes).toBe(1);
        stopKeepWarm(deps);
    });

    test("costs nothing when they finish while the cache still has time left", async () => {
        const { deps, sent } = await working(refreshed(T0 + 51 * MINUTE));
        kidEnded(deps);
        await tendKeepWarm(deps, ID, T0 + 30 * MINUTE);
        expect(sent).toHaveLength(0);
        expect(hold(deps)?.ended).toBeUndefined();
        stopKeepWarm(deps);
    });

    test("ends instead of spending the refresh once none is at work", async () => {
        const { deps, sent, rows } = await working(refreshed(T0 + 51 * MINUTE));
        kidEnded(deps);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(0);
        expect(rows).toHaveLength(0);
        expect(hold(deps)?.ended).toEqual({ at: T0 + 51 * MINUTE, reason: "elapsed", detail: "nothing is about to wake it any more" });
        expect(keepWarmDueOf(deps, ID)).toBeUndefined();
    });

    test("goes on as the person's own hold once they are done, when a person asked for the turn", async () => {
        const { deps, sent } = await working(refreshed(T0 + 51 * MINUTE), { usage: ROOMY, speaker: PERSON });
        expect(hold(deps)?.until).toBe(T0 + HOUR + 9 * 50 * MINUTE);
        kidEnded(deps);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        // Cut back to the sandbox's own hours, and looked at again before anything is spent.
        expect(hold(deps)).toMatchObject({ until: T0 + MINUTE + 4 * HOUR, refreshes: 0 });
        expect(sent).toHaveLength(0);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(1);
        stopKeepWarm(deps);
    });

    test("ends with the subagents where the work landed meanwhile, with no hold of the person's behind it", async () => {
        const { deps, sent } = await working(refreshed(T0 + 51 * MINUTE), { usage: ROOMY, speaker: PERSON });
        landedKeepWarm(deps, ID, T0 + 10 * MINUTE);
        // Still held: the subagent's report wakes it yet.
        expect(hold(deps)?.ended).toBeUndefined();
        kidEnded(deps);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(0);
        expect(hold(deps)?.ended).toEqual({ at: T0 + 51 * MINUTE, reason: "elapsed", detail: "nothing is about to wake it any more" });
    });

    test("a hold a person moves by hand runs to their end, whatever the subagents do", async () => {
        const { deps, sent } = await working(refreshed(T0 + 51 * MINUTE));
        armKeepWarm(deps, ID, T0 + 2 * HOUR, T0 + 2 * MINUTE);
        kidEnded(deps);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(1);
        expect(hold(deps)).toMatchObject({ until: T0 + 2 * HOUR, refreshes: 1 });
        stopKeepWarm(deps);
    });
});

describe("a watch armed", () => {
    let stop: () => void = () => undefined;
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(T0);
    });
    afterEach(() => {
        stop();
        jest.useRealTimers();
    });

    // A settled turn that armed a watch giving up `timeoutMs` after T0, and the after-turn arming.
    const watching = async (
        timeoutMs: number,
        opts: Parameters<typeof harness>[1] & { readonly speaker?: TurnSpeaker; readonly landed?: boolean } = {},
    ): Promise<Harness> => {
        const built = harness(refreshed(T0 + 51 * MINUTE), opts);
        stop = startWatcherRuntime(
            unstubbed<WatcherRuntime>("watcher runtime", {
                logger: pino({ level: "silent" }),
                runCheck: async () => ({ exitCode: 1, output: "still waiting" }),
                turns: fakeTurns().turns,
                journal: memoryWatchJournal(),
                conversations: built.deps.conversations,
                disarmed: () => undefined,
            }),
        );
        await settled(built.deps);
        keep(built.deps);
        await armWatcher({ conversationId: ID, command: "ci-status", note: "CI", intervalSeconds: 1_800, timeoutSeconds: timeoutMs / 1_000, cwd: WORKSPACE_ROOT, env: {}, profile: {} });
        const deps = opts.landed === true ? landedIn(built.deps) : built.deps;
        await autoKeepWarm(deps, { conversationId: ID, speaker: opts.speaker, failure: undefined }, T0 + MINUTE);
        return built;
    };

    test("holds to its deadline, whoever asked and though the work has landed, since it wakes the conversation by then", async () => {
        const { deps, sent } = await watching(2 * HOUR, { landed: true });
        expect(hold(deps)).toEqual({ since: T0 + MINUTE, until: T0 + 2 * HOUR + 5 * MINUTE, refreshes: 0 });
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(1);
        expect(hold(deps)?.refreshes).toBe(1);
        stopKeepWarm(deps);
    });

    // Seventeen hours of refreshes cost what the cold resume does, and midnight ends the cache under them.
    test("is not started for one a hold cannot reach, however long it was given", async () => {
        const { deps } = await watching(17 * HOUR);
        expect(hold(deps)).toBeUndefined();
        expect(keepWarmDueOf(deps, ID)).toBeUndefined();
    });

    test("is not started for one that ends before the cache does", async () => {
        const { deps } = await watching(30 * MINUTE);
        expect(hold(deps)).toBeUndefined();
    });

    test("leaves the person's own hold to a turn they asked for, where the watch is out of reach", async () => {
        const { deps } = await watching(17 * HOUR, { usage: ROOMY, speaker: PERSON });
        expect(hold(deps)?.until).toBe(T0 + MINUTE + 4 * HOUR);
        stopKeepWarm(deps);
    });

    test("ends instead of spending the refresh once the watch was stopped", async () => {
        const { deps, sent } = await watching(2 * HOUR);
        await cancelWatchersFor(ID);
        await tendKeepWarm(deps, ID, T0 + 51 * MINUTE);
        expect(sent).toHaveLength(0);
        expect(hold(deps)?.ended).toEqual({ at: T0 + 51 * MINUTE, reason: "elapsed", detail: "nothing is about to wake it any more" });
    });
});
