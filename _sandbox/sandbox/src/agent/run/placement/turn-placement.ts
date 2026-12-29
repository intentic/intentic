import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import { inGitCallerPart, withGitCallerPart } from "@intentic/base/git";
import { type FreshSession, profileOf } from "@intentic/sandbox-contract/schemas/agent";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import type { SnapshotTurn } from "@intentic/sandbox-contract/schemas/history";
import type { WorktreeSyncCause } from "@intentic/sandbox-contract/events/sandbox-notice";
import { landAgent } from "../../../conversations/land/land.js";
import { afterLand } from "../../../conversations/land/rederive.js";
import { intoOf, landTargetOf, type Upstream, underLeases } from "../../../conversations/land/land-target.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { Wake } from "../../../conversations/actor/conversation-state.js";
import type { ParkedCards } from "../../../conversations/actor/parked-cards.js";
import { framedCard } from "../../../guard/card-offers.js";
import type { BeginRefusal, BeginTurn } from "../../../conversations/actor/conversation-decide.js";
import { isIsolated } from "../../../conversations/registry/agents-store.js";
import { type RepoSync, syncBeforeLand } from "../../../conversations/land/sync.js";
import { branchLinesOf } from "../../../conversations/land/branch/branch-land.js";
import { sharedTitleOf } from "../../../conversations/seal/seal-family.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import type { Services } from "../../../composition.js";
import { checkpointWorktree } from "../../checkpoints/checkpoint-worktree.js";
import { opt } from "../../../opt.js";
import { childActor, parentOfActor } from "../../../auth/principal.js";
import type { TurnInput } from "../../../seams/turn-starter.js";
import type { PlacedTurnEnding, TurnCloser } from "./turn-close.js";
import { type BooksDeps, keepLandFailure, type LandBooks, landedFrame, type LandingDeps, type LandingHooks, landTurn, settleLandBooks, settleParentBooks } from "../../../conversations/land/turn-landing.js";
import { CheckoutSpaceRefused } from "../../../system/resources/storage/checkout-space.js";
import type { ReachWatch } from "./turn-reach.js";
import type { MainTurnVersion } from "../../../conversations/land/saves/main-turn-version.js";
import { composeWithChildDiskRoom } from "./child-disk-room.js";
import { type CheckoutDeps, giveParentAll } from "./sibling-checkouts.js";

// Where a conversation's turn runs, as the one value its lifecycle is parameterized by: the runner, the main tree, or a
// worktree. Each announces itself, hands over the turn's body, and has its own after-turn and its own books; the
// conversation's side (every body frame to its actor, a failure marked, always settled) is the same for all three.

export interface Placement {
    // Frames announcing where the turn runs, ahead of its body; the generator returns the body itself.
    readonly open: () => AsyncGenerator<AgentEvent, AsyncIterable<AgentEvent>>;
    // After a body that ran to its end and its wakes were armed; `failed` is whether it emitted an error frame, and
    // `wake` what now runs the conversation again by itself (turn-close.ts).
    readonly land: (failed: boolean, wake: Wake) => AsyncGenerator<AgentEvent>;
    // In the turn's finally, before the conversation settles.
    readonly close: (failed: boolean) => Promise<void>;
    // After the settle, once per turn whatever happened: the one announcement of how it ended.
    readonly settled: (ending: PlacedTurnEnding) => void;
    // What a thrown error carrying no message of its own is observed as.
    readonly thrown: string;
}

/**
 * A local placement whose turn may be held before anything is set up for it (holds/spent-reading.ts, holds/turn-room.ts):
 * `first` answers what it is held on, and `held` is its body then. Nothing was opened for a held one, so nothing of it
 * lands; its close and its ending are the placement's own, which read as those of a workspace that never came up.
 */
export const heldBeforeOpening = <Refusal>(
    inner: Placement,
    first: () => AsyncGenerator<AgentEvent, Refusal | undefined>,
    held: (refusal: Refusal) => AsyncIterable<AgentEvent>,
): Placement => {
    let opened = false;
    return {
        ...inner,
        async *open() {
            const refusal = yield* first();
            if (refusal !== undefined) {
                return held(refusal);
            }
            opened = true;
            return yield* inner.open();
        },
        async *land(failed, wake) {
            if (opened) {
                yield* inner.land(failed, wake);
            }
        },
    };
};

/** The same placement, its body's cards each saying whether the sandbox answered them itself (guard/card-offers.ts framedCard). */
export const cardsFramed = (inner: Placement, cards: Pick<ParkedCards, "waitsOnPerson">): Placement => ({
    ...inner,
    async *open() {
        const body = yield* inner.open();
        return (async function* () {
            for await (const event of body) {
                yield await framedCard(cards, event);
            }
        })();
    },
});

// A stop or a closed stream, which ends a turn without failing it.
const isAbort = (error: unknown): boolean => typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";

// The conversation's lifecycle around one placed turn the caller has begun: every body frame sent to its actor, an
// error frame that ends it or a thrown error marking it failed, a thrown one sent and rethrown, and the turn's close run in its one
// order (turn-close.ts): hushed and its wakes armed once, whatever way it ended, before a clean turn's land; then the
// placement's books, the settle, and the one announcement of how it ended.
export async function* placedTurn(
    conversations: Pick<ConversationActors, "send">,
    conversationId: string,
    placement: Placement,
    closer?: TurnCloser,
    unattended = false,
): AsyncGenerator<AgentEvent> {
    let failed = false;
    let stopped = false;
    // Steps 1 to 3 run once per run: before the land when the body ran to its end, else in the finally.
    let armed: Promise<Wake> | undefined;
    const armOnce = (): Promise<Wake> => {
        if (armed === undefined) {
            closer?.hush();
            // armWakes never throws by its own contract and logs what it could not do; a close that
            // could not arm still settles, as awaiting nothing.
            armed = withGitCallerPart("turn.close", () => closer?.armWakes({ failed }) ?? Promise.resolve<Wake>("none")).catch((): Wake => "none");
        }
        return armed;
    };
    let wake: Wake = "none";
    try {
        // Each step's git is counted as that step of the turn (`<entry> › turn.open`); the body's as the turn's own.
        const body = yield* inGitCallerPart("turn.open", placement.open());
        for await (const event of body) {
            conversations.send(conversationId, { kind: "frame", frame: event });
            failed ||= event.kind === "error" && endsTurn(event.code);
            yield event;
        }
        wake = await armOnce();
        yield* inGitCallerPart("turn.land", placement.land(failed, wake));
    } catch (error) {
        stopped = isAbort(error);
        if (!stopped && !(error instanceof CheckoutSpaceRefused)) {
            failed = true;
            conversations.send(conversationId, {
                kind: "frame",
                frame: { kind: "error", message: error instanceof Error ? error.message : placement.thrown },
            });
        }
        if (error instanceof CheckoutSpaceRefused) {
            failed = true;
            const frame = { kind: "error", code: "sandbox-disk-low", message: error.message, own: true, ...opt("unattended", unattended ? true : undefined) } as const;
            conversations.send(conversationId, { kind: "frame", frame });
            yield frame;
            yield { kind: "done" };
        } else {
            throw error;
        }
    } finally {
        wake = await armOnce();
        // A close that throws still lets the conversation settle and the turn announce its ending: an unsettled one
        // stays running, and every later `begin` would be answered busy until a restart. Its error still propagates.
        try {
            await withGitCallerPart("turn.close", () => placement.close(failed));
        } finally {
            // The settle's reactions run in its sender's context (conversation-actors.ts), so they are counted here too.
            await withGitCallerPart("turn.settle", async () => {
                await conversations.send(conversationId, { kind: "settle" }).settled;
                placement.settled(endingOf(failed, stopped, wake));
            });
        }
    }
}

// The turn's ending by precedence: an error outranks a stop, and a stop outranks the wake it may still have armed.
const endingOf = (failed: boolean, stopped: boolean, wake: Wake): PlacedTurnEnding => {
    if (failed) {
        return "failed";
    }
    if (stopped) {
        return "stopped";
    }
    return wake === "none" ? "finished" : "awaiting-wake";
};

// The answers to the sandbox-wide defaults a conversation opens with: the daemon's own (a spawned child's to a spent
// allowance), and the opening message's own answer to whether its finished work lands by itself (`conversationAutoLand`,
// which the route takes only from a maintainer).
const openingPostures = (input: TurnInput): BeginTurn["postures"] =>
    input.conversationAutoLand === undefined ? input.postures : { ...input.postures, autoLand: input.conversationAutoLand };

// What a fresh session's opening turn latches: the origin it names, what for, and when, so work the origin changes
// afterwards reads as work it has not seen.
// Opened by an agent (its own subagent's work judged), it names that agent too, which it reports to (agents-store.ts
// supervisorOf).
const freshSessionOf = (input: TurnInput, now: number): FreshSession | undefined =>
    input.freshOf === undefined
        ? undefined
        : { of: input.freshOf.conversationId, kind: input.freshOf.kind, at: now, ...opt("by", parentOfActor(input.actor)) };

// Whether a person wrote this turn's words and sent them here, so its ending is theirs to hear (board/endings.ts). Not
// where they are only named for it: an extension's run names whom it runs for, a wake of an automation whom it answers,
// and a composed errand whoever pressed for it or whose work it is about.
const personSent = (input: TurnInput): boolean =>
    spokenByPerson(input.speaker) && input.extension === undefined && input.origin === undefined && input.errand === undefined;

// What a conversation's turn begins as: its profile whole, and what an opening turn decides. Placement is the
// conversation's: a fresh one takes the request's, later turns follow the registry's own record.
export const conversationIdentity = (
    input: TurnInput,
    conversationId: string,
    placement: { readonly isolated: boolean; readonly runner: string | undefined },
    now = Date.now(),
): BeginTurn => ({
    conversationId,
    isolated: placement.isolated,
    ...opt("runner", placement.runner),
    ...opt("dispatched", input.dispatched),
    prompt: input.prompt,
    profile: profileOf(input),
    ...opt("title", input.title),
    ...opt("titleSource", input.titleSource),
    ...opt("postures", openingPostures(input)),
    ...opt("origin", input.origin),
    ...opt("extension", input.extension),
    // A fresh session hangs under the conversation whose work it starts from, as that one's child would; the person
    // stays its speaker and owner.
    ...opt("typed", personSent(input) ? ("sent" as const) : undefined),
    ...opt("startedBy", input.freshOf === undefined ? input.actor : childActor(input.freshOf.conversationId)),
    ...opt("owner", input.owner),
    ...opt("areas", input.areas),
    ...opt("checkoutPaths", input.checkoutPaths),
    ...opt("runAs", input.runAs),
    ...opt("startIn", input.startIn),
    // A fork names its source once; `keep` is the cut's index in the source's own record.
    ...(input.forkOf !== undefined ? { forkedFrom: { conversationId: input.forkOf.conversationId, index: input.forkOf.keep, files: input.forkOf.files } } : {}),
    ...opt("fresh", freshSessionOf(input, now)),
    ...opt("home", input.home),
    ...opt("seal", input.seal),
});

// A fresh conversation naming a runner nobody paired, refused in the same words whether it is sent now or booked.
export const unpairedRunner = (runner: string): string =>
    `No runner named "${runner}" is paired with this sandbox — pair one first, or leave placement out to run here.`;

const REFUSED: { readonly [R in BeginRefusal]: string } = {
    busy: "This agent is already running a turn, wait for it to finish.",
    archived: "This conversation is archived: only a person's message reopens it.",
};

// What a turn whose `begin` was refused says to whoever folds its frames; `agent-busy` is the one refusal with a code.
export function* refusedBegin(refusal: BeginRefusal): Generator<AgentEvent> {
    yield refusal === "busy" ? { kind: "error", code: "agent-busy", message: REFUSED.busy, own: true } : { kind: "error", message: REFUSED.archived, own: true };
    yield { kind: "done" };
}

// This turn's before-state, as a branch commit: recorded for a reopened tab and framed for the live one, under the same
// id agent-transcript.ts synthesizes for both. Best-effort; nothing pinned means no frame.
export async function* anchorIsolatedTurn(
    deps: Pick<Services, "agentWorktrees" | "logger" | "turnCheckpoints">,
    conversationId: string,
    repos: readonly { readonly repo: string; readonly base: string }[],
    turn: SnapshotTurn,
): AsyncGenerator<AgentEvent> {
    const anchored = await checkpointWorktree(deps, conversationId, repos);
    if (anchored.length === 0) {
        return;
    }
    await deps.turnCheckpoints
        .record(turn.conversationId, turn.index, { kind: "worktree", repos: anchored })
        .catch((error: unknown) => deps.logger.warn({ err: error }, "anchors: recording the turn's commits failed"));
    yield { kind: "checkpoint", id: `worktree:${turn.index}`, index: turn.index };
}

// This turn's start checkpoint on the main tree, for a rewind or fork to name: the fence capture if any, else the
// newest one. Written down as well as streamed, since the frame alone reaches only today's browser.
export async function* mainTreeCheckpoint(
    services: Pick<Services, "history" | "logger" | "turnCheckpoints">,
    turn: SnapshotTurn,
): AsyncGenerator<AgentEvent> {
    const checkpointId = await services.history
        .snapshot("user")
        .then(async (id) => id ?? (await services.history.list())[0]?.id)
        .catch((error: unknown) => {
            services.logger.warn({ err: error }, "history: turn-start snapshot failed");
            return undefined;
        });
    if (checkpointId === undefined) {
        return;
    }
    await services.turnCheckpoints
        .record(turn.conversationId, turn.index, { kind: "tree", snapshot: checkpointId })
        .catch((error: unknown) => services.logger.warn({ err: error }, "anchors: recording the turn's checkpoint failed"));
    yield { kind: "checkpoint", id: checkpointId, index: turn.index };
}

export type WorktreeFrame = Extract<AgentEvent, { kind: "worktree" }>;

// Where the branch stands, for a worktree and a runner's mirror alike: `base` always names where it sits now,
// `unenforced` a container rewriting tool paths, and `sync` what the rebase that just ran moved or could not, and when
// (`cause`), so a catch-up between two tool calls is not told as one the agent waited through.
export const worktreeFrame = (
    worktree: ConversationWorktree,
    onto: ReadonlyMap<string, string>,
    enforced: boolean,
    synced: readonly RepoSync[],
    cause?: WorktreeSyncCause,
): WorktreeFrame => {
    const root = worktree.repos.find((repo) => repo.repo === "root") ?? worktree.repos[0];
    return {
        kind: "worktree",
        branch: worktree.branch,
        base: (root === undefined ? "" : (onto.get(root.repo) ?? root.base)).slice(0, 7),
        ...(enforced ? {} : { unenforced: true }),
        ...(synced.length > 0
            ? {
                  sync: {
                      commits: synced.filter((repo) => repo.blocked !== true).reduce((total, repo) => total + repo.commits, 0),
                      blocked: synced.filter((repo) => repo.blocked === true).map((repo) => repo.repo),
                      ...opt("cause", cause),
                  },
              }
            : {}),
    };
};

// The main tree: the body announces its own checkpoint, and there is no branch to land or books to settle. Where the
// work went besides the tree's own repos is still read, its installs as it opens and the rest as it closes, and in a
// hands-off sandbox what the turn changed is committed as it closes, however it ended (land/saves/main-turn-version.ts).
export const mainTreePlacement = (body: () => AsyncIterable<AgentEvent>, reach?: ReachWatch, version?: MainTurnVersion): Placement => ({
    // oxlint-disable-next-line require-yield -- A placement with nothing to announce hands its body over at once.
    async *open() {
        void reach?.open();
        void version?.open();
        return body();
    },
    async *land() {},
    close: async () => {
        await reach?.close([]);
        await version?.close();
    },
    settled: () => {},
    thrown: "agent turn failed",
});

// A runner child's work, once the runner delivered it to the mirror, goes into its parent's checkout as a local child's
// does (land-target.ts).
async function* landIntoParent(
    deps: BooksDeps,
    conversationId: string,
    failed: boolean,
    wake: Wake,
): AsyncGenerator<AgentEvent> {
    const entry = deps.agents.entry(conversationId);
    if (failed || wake !== "none" || entry === undefined || !isIsolated(entry)) {
        return;
    }
    const into = intoOf(await landTargetOf(deps, entry));
    if (into === undefined) {
        return;
    }
    const landed = await underLeases(deps.conversations, conversationId, into, () =>
        deps.perf.track("agent.land", { id: conversationId, mode: "check", span: "outstanding" }, () =>
            landAgent(deps.agentWorktrees, entry, "check", "outstanding", into, undefined, undefined, deps.perf),
        ),
    ).catch(async (cause: unknown) => {
        await keepLandFailure(deps, conversationId, cause);
        throw cause;
    });
    afterLand(deps, conversationId, landed);
    if (landed.advanced === true || landed.changed) {
        await deps.agents.recordLanded(conversationId, landed);
    }
    if (landed.changed) {
        yield landedFrame(landed, undefined);
        await settleParentBooks(deps, landed);
    }
}

// A runner's mirror as a land reads it: what each repo holds beyond its last land.
const mirrorSpan = (deps: Pick<Services, "agents" | "agentWorktrees">, conversationId: string): LandBooks["span"] => {
    const entry = deps.agents.entry(conversationId);
    return entry === undefined || !isIsolated(entry)
        ? []
        : entry.placement.repos.map(({ repo, base, landedTip }) => ({ repo, from: landedTip ?? base, dir: deps.agentWorktrees.worktreeDir(conversationId, repo) }));
};

// The mirror rebased onto today's main line before its land, as a pressed land rebases it (land-by-hand.ts); a repo that
// moved has its span restarted where it now sits, since the rebase orphans the commit it was measured from.
const syncMirror = async (deps: LandingDeps, conversationId: string, books: LandBooks, upstream: Upstream): Promise<void> => {
    const entry = deps.agents.entry(conversationId);
    if (entry === undefined || !isIsolated(entry)) {
        return;
    }
    const before = new Map(entry.placement.repos.map(({ repo, base }) => [repo, base]));
    const lines = await branchLinesOf(deps, entry.placement);
    const synced = await syncBeforeLand(
        deps.agentWorktrees,
        { id: conversationId, title: sharedTitleOf(entry), repos: entry.placement.repos, lines },
        deps.agents.recordWorktree,
        upstream,
    );
    const moved = new Map(synced.filter(({ repo, base }) => before.get(repo) !== base).map(({ repo, base }) => [repo, base]));
    books.span = books.span.map((span) => ({ ...span, from: moved.get(span.repo) ?? span.from }));
};

// A runner: this sandbox's worktree is a mirror for diff, standing and land, anchored here for a rewind, and settled
// whatever the remote turn said, since the mirror is what the runner delivered. Its work lands from the mirror under the
// same rules a local turn's does (turn-landing.ts), once the runner's own `landed` frame says the turn finished there and
// the dispatch says its work is here (runner-dispatch.ts). Until 2026-12-27 it always waited for a person's press, so a
// sandbox that lands finished work by itself asked for one on every conversation it had placed on another machine.
export const runnerPlacement = (
    deps: LandingDeps & CheckoutDeps,
    turn: {
        readonly input: Pick<TurnInput, "prompt" | "autoLand">;
        readonly conversationId: string;
        readonly snapshot: SnapshotTurn;
        readonly runner: string;
        readonly signal?: AbortSignal | undefined;
    },
    steps: LandingHooks & {
        // Composes the mirror with the same decision a local turn makes.
        readonly compose: () => Promise<ConversationWorktree>;
        readonly dispatch: (worktree: ConversationWorktree) => AsyncIterable<AgentEvent>;
    },
): Placement => {
    const { conversationId, input } = turn;
    const books: LandBooks = { span: [], branch: "", outcome: undefined, reconciled: false };
    let finished = false;
    // The runner's `landed` frame is read here and goes no further: this sandbox's own land says where the work went.
    const untilFinished = async function* (frames: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
        for await (const event of frames) {
            if (event.kind === "landed") {
                finished = true;
            } else {
                yield event;
            }
        }
    };
    return {
        async *open () {
            const compose = async (): Promise<ConversationWorktree> => {
                await giveParentAll(deps, conversationId);
                return steps.compose();
            };
            const worktree = await composeWithChildDiskRoom(deps, conversationId, turn.signal, compose);
            books.branch = worktree.branch;
            // The mirror was just composed: nothing rebased it, and the runner enforces its own paths.
            yield { ...worktreeFrame(worktree, new Map(), true, []), remote: turn.runner };
            yield* anchorIsolatedTurn(deps, conversationId, worktree.repos, turn.snapshot);
            return untilFinished(steps.dispatch(worktree));
        },
        async *land (failed, wake) {
            const entry = deps.agents.entry(conversationId);
            if (entry === undefined || !isIsolated(entry)) {
                return;
            }
            if ((await landTargetOf(deps, entry)).kind === "parent") {
                yield* landIntoParent(deps, conversationId, failed, wake);
                return;
            }
            // A job still running there wakes the conversation, and that turn's close lands; work that never arrived here
            // comes with the next turn. Either way the close below measures what the mirror holds.
            if (!finished) {
                return;
            }
            books.span = mirrorSpan(deps, conversationId);
            yield* landTurn(
                deps,
                steps,
                {
                    conversationId,
                    prompt: input.prompt,
                    autoLand: input.autoLand,
                    failed,
                    aborted: turn.signal?.aborted === true,
                    wake,
                    sync: (upstream) => syncMirror(deps, conversationId, books, upstream),
                },
                books,
            );
        },
        close: async () => {
            if (!books.reconciled) {
                await settleLandBooks(deps, conversationId);
            }
        },
        settled: () => {},
        thrown: "the remote turn failed",
    };
};
