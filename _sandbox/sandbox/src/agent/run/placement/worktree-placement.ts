import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import type { RepoBase } from "@intentic/sandbox-contract/schemas/agent";
import type { SnapshotTurn } from "@intentic/sandbox-contract/schemas/history";
import { defaultGit, inGitCallerPart, withGitCallerPart } from "@intentic/base/git";
import { rebasedByHand, type RepoSync, type SyncGate, syncConversation, syncMoved } from "../../../conversations/land/sync.js";
import { mainLineSha } from "../../../git/main-line-tip.js";
import type { MainCatchUp } from "../main-catch-up.js";
import { opt } from "../../../opt.js";
import { branchLinesOf } from "../../../conversations/land/branch/branch-land.js";
import { agentRepoReview, anchorOf } from "../../../conversations/land/agent-changes.js";
import { headSha } from "../../../git/changes/changes.js";
import { readOnFeed } from "../../../git/feed/checkout-feed.js";
import { committedGitlinks } from "../../../git/gitlinks/gitlinks.js";
import { followedParent, landTargetOf, type Upstream, upstreamOf, underLeases } from "../../../conversations/land/land-target.js";
import { isIsolated, worktreeOf } from "../../../conversations/registry/agents-store.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { siblingOpener } from "../../../conversations/worktrees/siblings/sibling-hooks.js";
import { carryStrayWork, type RefSnapshot, snapshotRefs } from "../../../conversations/worktrees/stray-work.js";
import { carryGeneratedSkills } from "../../../conversations/worktrees/generated-skills.js";
import type { Services } from "../../../composition.js";
import { forkWorktreeBase } from "../../checkpoints/checkpoint-worktree.js";
import type { TurnInput } from "../../../seams/turn-starter.js";
import { placementClock } from "../turn/preflight-clock.js";
import { type LandBooks, type LandingDeps, type LandingHooks, landTurn, settleLandBooks } from "../../../conversations/land/turn-landing.js";
import { anchorIsolatedTurn, type Placement, worktreeFrame } from "./turn-placement.js";
import { settleCheckout } from "./settle-checkouts.js";
import { coverCheckpoints, giveCheckouts, turnTakesRepos } from "./sibling-checkouts.js";
import type { ReachWatch } from "./turn-reach.js";
import { type TargetServices, turnTargets } from "./turn-targets.js";
import { composeWithChildDiskRoom } from "./child-disk-room.js";
import { unlessStopped } from "../frames/stop-grace.js";

// An isolated conversation's own worktree: composed and rebased onto today's main line before the model reads it,
// rebased again whenever a parked card settles, after a tool call where the main line moved nothing it changed and at
// its Stop (main-catch-up.ts), and once more before the land, and announced each time it moves. A
// spawned child cut from its parent's checkout is rebased onto that checkout instead (land-target.ts).

// The worktree a turn runs in, as the turn's body is handed it.
export interface WorktreeRun {
    readonly id: string;
    readonly cwd: string;
    // The fence the checkout was cut to, which the turn's sandbox is built from; absent for the whole workspace.
    readonly fence: Fence;
    readonly synced: readonly RepoSync[];
    // Re-syncs after a settled card, answering the frame to restate where the branch stands, or nothing if it didn't move.
    readonly resync: () => Promise<AgentEvent | undefined>;
    // Keeps the running turn on a main line that moves under it (main-catch-up.ts); absent for a pinned or fenced turn.
    readonly catchUp?: MainCatchUp;
    // The repositories' refs as the turn opened, which a daemon that takes its agent over needs (run/held).
    readonly refs: RefSnapshot;
}

const MAIN_LINE: Upstream = { kind: "main" };

// What the conversation's branch follows right now: read fresh, since a parent can be archived between two syncs.
const upstreamNow = async (deps: Pick<Services, "agents" | "agentWorktrees">, conversationId: string): Promise<Upstream> => {
    const current = deps.agents.entry(conversationId);
    return current === undefined || !isIsolated(current) ? MAIN_LINE : upstreamOf(current, await landTargetOf(deps, current));
};

// What the conversation carries now: what its turn opened on, and each repository it was given while the turn ran
// (sibling-checkouts.ts).
const carriedNow = (deps: Pick<Services, "agents">, conversationId: string, worktree: ConversationWorktree): ConversationWorktree["repos"] => {
    const joined = (worktreeOf(deps.agents.entry(conversationId))?.repos ?? []).filter(({ repo }) => !worktree.repos.some((opened) => opened.repo === repo));
    return [...worktree.repos, ...joined];
};

// Rebases the conversation's repos onto their upstream, remembering where each moved repo now sits (`onto`) and
// restarting its span there, since a mid-turn rebase orphans the span's sha. Timed, since a rebase and a merge-base
// check differ by orders of magnitude and an unmeasured one would misattribute a slow start. Takes no lease itself: a
// land already holds them, and every other caller runs it under `underLeases`.
const rebaser =
    (
        deps: Pick<Services, "agents" | "perf" | "agentWorktrees" | "branchCheckouts">,
        conversationId: string,
        worktree: ConversationWorktree,
        onto: Map<string, string>,
        books: LandBooks,
    ) =>
    async (upstream: Upstream, gate: SyncGate = "always"): Promise<RepoSync[]> => {
        // Read fresh every call, since a land in between moves `landedTip`, and a sync onto a parent moves `base`.
        const current = deps.agents.entry(conversationId);
        const recorded = new Map((worktreeOf(current)?.repos ?? []).map((composed) => [composed.repo, composed]));
        // A repo started from a branch follows that branch's checkout, brought to its tip first (branch-land.ts).
        const lines = await branchLinesOf(deps, worktreeOf(current));
        const carried = carriedNow(deps, conversationId, worktree).map(({ repo, base }) => ({ repo, base: recorded.get(repo)?.base ?? base, landedTip: recorded.get(repo)?.landedTip, line: lines.get(repo)?.dir }));
        const { standing, synced } = await deps.perf.track("agent.sync", { id: conversationId }, async () => {
            const stands = await rebasedByHand(deps.agentWorktrees, conversationId, carried, upstream);
            return { standing: stands, synced: await syncConversation(deps.agentWorktrees, conversationId, stands, current?.social.title?.text, upstream, defaultGit, gate) };
        });
        const byHand = standing.filter((repo, at) => repo.base !== carried[at]?.base);
        const moved = synced.filter(syncMoved);
        if (byHand.length === 0 && moved.length === 0) {
            return synced;
        }
        for (const { repo, base } of byHand) {
            onto.set(repo, base);
        }
        for (const repo of moved) {
            onto.set(repo.repo, repo.onto);
        }
        // `base` is where the branch sits on its upstream; stale, it reads a fast-forward as real work.
        await deps.agents.recordWorktree(
            conversationId,
            // Each route returns a fresh immutable record.
            (worktreeOf(deps.agents.entry(conversationId))?.repos ?? worktree.repos).map((composed) => ({ ...composed, base: onto.get(composed.repo) ?? composed.base })),
        );
        books.span = books.span.map((repo) => ({ repo: repo.repo, from: onto.get(repo.repo) ?? repo.from, dir: repo.dir }));
        return synced;
    };

/**
 * A runner's mirror of a spawned child cut from its parent's checkout, moved onto that checkout's newest work as a local
 * child's checkout is as its turn opens, under the same leases: the parent's remainder committed, the child's own
 * commits replayed. The runner then takes the branch as it is and pins its turn there (runner-dispatch.ts FollowedLine).
 * A child whose parent can no longer take its work stays where it stands, as a local one does. Answers what moved and
 * where each moved repo now sits.
 */
export const followParentCheckout = async (
    deps: Pick<Services, "agents" | "perf" | "agentWorktrees" | "branchCheckouts" | "conversations">,
    conversationId: string,
    worktree: ConversationWorktree,
): Promise<{ readonly synced: readonly RepoSync[]; readonly onto: ReadonlyMap<string, string> }> => {
    const onto = new Map<string, string>();
    const upstream = await upstreamNow(deps, conversationId);
    if (upstream.kind !== "parent") {
        return { synced: [], onto };
    }
    // No span to restart: the turn's own books are the runner's, and this sandbox measures the mirror after it.
    const books: LandBooks = { span: [], branch: worktree.branch, outcome: undefined, reconciled: false };
    const rebase = rebaser(deps, conversationId, worktree, onto, books);
    const synced = await underLeases(deps.conversations, conversationId, upstream.parent, () => rebase(upstream));
    return { synced, onto };
};

// Where a repo stood before this turn, as a commit its branch descends from: where a rebase this turn moved it, else
// its last land's tip while the branch still descends from it, else where the branch sits on main (checkpointOf, the
// anchor the review measures from too). A last tip a rebase by hand orphaned is no such commit: measuring from one
// would charge the land with everything main had gained since.
const spanFrom = async (
    deps: Pick<Services, "agentWorktrees">,
    conversationId: string,
    recorded: { readonly repo: string; readonly base: string; readonly landedTip: string | undefined; readonly parent: string | undefined },
    onto: ReadonlyMap<string, string>,
): Promise<string> => {
    const moved = onto.get(recorded.repo);
    if (moved !== undefined) {
        return moved;
    }
    const fallback = recorded.landedTip ?? recorded.base;
    const dir = deps.agentWorktrees.worktreeDir(conversationId, recorded.repo);
    try {
        const tip = await headSha(dir);
        return tip === undefined
            ? fallback
            : await anchorOf({ parent: recorded.parent }, dir, deps.agentWorktrees.mainDir(recorded.repo), tip, recorded.landedTip, recorded.base);
    } catch {
        // a checkout git cannot read keeps the recorded anchor, as every turn before this did.
        return fallback;
    }
};

// Every row of the conversation's review counted in the background once a turn settles, so opening the review after it
// reads each code count from cache instead of waiting on a tokenizer.
const warmReview = (deps: Pick<Services, "agents" | "agentWorktrees" | "logger">, conversationId: string): void => {
    const entry = deps.agents.entry(conversationId);
    if (entry === undefined || !isIsolated(entry)) {
        return;
    }
    for (const composed of entry.placement.repos) {
        agentRepoReview(deps.agentWorktrees, entry, composed).catch((error: unknown) =>
            deps.logger.debug({ err: error, id: conversationId, repo: composed.repo }, "agents: counting the review ahead failed"),
        );
    }
};

// Carries what the turn committed on a branch of its own back onto `agent/<id>` (stray-work.ts), under the
// conversation's land lease so a land pressed meanwhile queues behind it rather than reading the branch mid-move. Never
// throws: work it could not carry stays where the agent left it, and the review says so.
const carryStray = async (deps: LandingDeps, conversationId: string, repos: ConversationWorktree["repos"], snapshot: RefSnapshot): Promise<void> => {
    try {
        const carries = await deps.conversations.withLandLease(conversationId, () => carryStrayWork(deps.agentWorktrees, conversationId, repos, snapshot));
        for (const carry of carries) {
            if (carry.refused !== undefined) {
                deps.logger.warn({ id: conversationId, ...carry }, "agents: work on a branch of its own could not be carried to the conversation's branch");
            } else if (carry.carried > 0) {
                deps.logger.info({ id: conversationId, ...carry }, "agents: carried a turn's commits off a branch of its own");
            }
        }
    } catch (error) {
        deps.logger.warn({ err: error, id: conversationId }, "agents: carrying work off a branch of its own failed");
    }
};

// Where each repo's main line stood when the turn last looked: a main line that has not moved since is not asked again.
type MainHeads = ReadonlyMap<string, string | undefined>;

const mainHeadsOf = async (deps: Pick<Services, "agentWorktrees">, repos: ConversationWorktree["repos"]): Promise<MainHeads> =>
    new Map(
        await Promise.all(
            repos.map(async ({ repo }) => {
                // a main line git cannot read is not known to have moved, so nothing is asked; the
                // land's own rebase still reads it, and reports what it finds.
                const head = await mainLineSha(deps.agentWorktrees.mainDir(repo)).catch(() => undefined);
                return [repo, head] as const;
            }),
        ),
    );

// What a catch-up came to, as perf.jsonl and the log file it (agent.catchup, agent.stop-sync): enough to count how often
// a turn was kept on the main line, held back from it, or asked to resolve a clash in the turn instead of a later one.
const catchUpOutcome = (synced: readonly RepoSync[]): "rebased" | "held" | "conflict" | "current" => {
    if (synced.some((repo) => repo.blocked === true)) {
        return "conflict";
    }
    if (synced.some(syncMoved)) {
        return "rebased";
    }
    return synced.length > 0 ? "held" : "current";
};

// The running turn's catch-up with the main line (main-catch-up.ts), under the conversation's land lease as every
// rebase outside the land. Never a pinned step, which stays on its snapshot, nor a fenced checkout, which has no git
// to resolve a clash in. Main-line conversations only: a child follows its parent's checkout, which moves with work in
// flight rather than with lands, and a branch's line is that branch's.
const mainCatchUp = (
    deps: LandingDeps,
    conversationId: string,
    worktree: ConversationWorktree,
    rebase: (upstream: Upstream, gate?: SyncGate) => Promise<RepoSync[]>,
    frame: (moved: readonly RepoSync[]) => AgentEvent,
): MainCatchUp => {
    // Seeded as the turn opens, just after its own rebase: what it opened on is the main line it already holds.
    const heads = (): Promise<MainHeads> => mainHeadsOf(deps, carriedNow(deps, conversationId, worktree));
    let seen = heads();
    const timed = async (op: string, gate: SyncGate, upstream: Upstream): Promise<RepoSync[]> => {
        const started = performance.now();
        const synced = await underLeases(deps.conversations, conversationId, undefined, () => rebase(upstream, gate));
        const outcome = catchUpOutcome(synced);
        deps.perf.record(op, performance.now() - started, { id: conversationId, outcome });
        if (outcome !== "current") {
            const repos = synced.map(({ repo, commits, overlap }) => ({ repo, commits, overlap: overlap.length }));
            deps.logger.info({ id: conversationId, op, outcome, repos }, "agents: caught a running turn up with the main line");
        }
        return synced;
    };
    return {
        midTurn: async (quiet) => {
            const before = await seen;
            const now = await heads();
            if ([...now].every(([repo, head]) => head === undefined || head === before.get(repo))) {
                return undefined;
            }
            const upstream = await upstreamNow(deps, conversationId);
            if (upstream.kind === "main" && !(await quiet())) {
                return undefined; // Busy: asked again after the next call, the main line still unseen.
            }
            // Seen now, whatever comes of it: a repo held back stays held until the main line moves again.
            seen = Promise.resolve(now);
            if (upstream.kind !== "main") {
                return undefined;
            }
            const moved = (await timed("agent.catchup", "clear", upstream)).filter(syncMoved);
            return moved.length === 0 ? undefined : frame(moved);
        },
        atStop: async () => {
            const upstream = await upstreamNow(deps, conversationId);
            if (upstream.kind !== "main") {
                return [];
            }
            seen = heads();
            const synced = await timed("agent.stop-sync", "always", upstream);
            return synced.filter((repo) => repo.blocked === true).map(({ repo, onto, overlap }) => ({ repo, onto, overlap }));
        },
    };
};

const settleAll = (deps: Pick<Services, "agentWorktrees" | "logger">, conversationId: string, repos: ConversationWorktree["repos"]): void => {
    for (const { repo } of repos) {
        settleCheckout(deps.agentWorktrees.worktreeDir(conversationId, repo)).catch((error: unknown) =>
            deps.logger.debug({ err: error, id: conversationId, repo }, "agents: settling a checkout's index failed"),
        );
    }
};

export interface WorktreeSteps extends LandingHooks {
    // Creates the conversation's worktree on its first turn or repairs its composition, with the repos it carries
    // decided once and handed back on every later turn. `targets` are the ones to check out, every one when undefined.
    readonly compose: (base: readonly RepoBase[] | undefined, targets: readonly string[] | undefined) => Promise<ConversationWorktree>;
    // Commits the owner's own edits on the main tree where the version rule stands: they reach the assistant only as
    // commits, since the rebase reads HEAD.
    readonly versionMain: (repos: readonly string[]) => Promise<unknown>;
    readonly run: (worktree: WorktreeRun) => AsyncIterable<AgentEvent>;
}

// Whether a main checkout holds nothing a version commit would take: nothing uncommitted, an executable bit included, and
// no gitlink in HEAD, which such a commit may take out (git/remote/root-repo.ts nothingToCapture, asked again under the
// lock wherever this says otherwise). Read once per change netd counted there (git/feed), so a checkout nobody touched
// since the last turn opened costs no git.
const nothingToVersion = async (main: string): Promise<boolean> => {
    try {
        return await readOnFeed("nothing-to-version", main, defaultGit, async () => {
            const status = ["--no-optional-locks", "-c", "core.fileMode=true", "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"];
            if ((await defaultGit(main, status)).stdout !== "") {
                return false;
            }
            const head = await headSha(main);
            return head !== undefined && (await committedGitlinks(main, head)).length === 0;
        });
    } catch {
        // a checkout git cannot answer for is the version step's to try, and to say why it could not.
        return false;
    }
};

// The owner's own edits committed in those of `repos` that hold any (WorktreeSteps.versionMain), the rest left alone
// (2026-12-29): each took its repository's lock to find that out, one after another, and so waited out every land and
// checkout going on in repositories the turn had nothing to read from.
const versionEdited = async (deps: Pick<Services, "agentWorktrees">, steps: Pick<WorktreeSteps, "versionMain">, repos: readonly string[]): Promise<void> => {
    const clean = await Promise.all(repos.map((repo) => nothingToVersion(deps.agentWorktrees.mainDir(repo))));
    const edited = repos.filter((_, at) => clean[at] !== true);
    await (edited.length === 0 ? undefined : steps.versionMain(edited));
};

// The sandbox's generated skills, which git does not carry, handed to the checkout (generated-skills.ts). After the
// rebase, which can take a branch's committed copies away, so the turn opens on the live ones. A fenced checkout is cut
// to its folders and never held `.agents`, so it is left as it is, as is the checkout of a child that only answers, which
// holds no folder at all. Best-effort: a turn without them still runs.
const carrySkills = async (deps: Pick<LandingDeps, "agents" | "agentWorktrees" | "logger">, conversationId: string, fence: Fence): Promise<void> => {
    if (fence !== undefined || deps.agents.entry(conversationId)?.identity.checkoutPaths?.length === 0) {
        return;
    }
    try {
        await carryGeneratedSkills(deps.agentWorktrees.mainDir("root"), deps.agentWorktrees.worktreeDir(conversationId, "root"));
    } catch (error) {
        deps.logger.warn({ err: error, id: conversationId }, "agents: could not hand the checkout the sandbox's generated skills");
    }
};

// A pass run once however many of the turn's steps ask for it, its answer shared. One with nothing to read yet has not
// run: the next step to ask starts it.
const sharedPass = (start: () => Promise<void> | undefined): (() => Promise<void>) => {
    let started: Promise<void> | undefined;
    return () => {
        started ??= start();
        return started ?? Promise.resolve();
    };
};

export const worktreePlacement = (
    deps: LandingDeps & TargetServices,
    turn: {
        readonly input: TurnInput;
        readonly conversationId: string;
        readonly snapshot: SnapshotTurn;
        readonly signal: AbortSignal | undefined;
        // Where the turn's work went besides its branch: installs read once its copy is composed, the rest at the close.
        readonly reach?: ReachWatch;
        // Set where the turn's agent is at work in the checkout already (run/held): the checkout is left exactly as it
        // stands, and the turn's own commits are told apart by the refs an earlier daemon read as it opened.
        readonly takeover?: { readonly refs: RefSnapshot };
    },
    steps: WorktreeSteps,
): Placement => {
    const { input, conversationId } = turn;
    const books: LandBooks = { span: [], branch: "", outcome: undefined, reconciled: false };
    // Workflow steps stay on the run's snapshot; rebasing would reintroduce the removed race.
    const pinned = input.worktreeBase !== undefined;
    let rebase = async (_upstream: Upstream, _gate?: SyncGate): Promise<RepoSync[]> => [];
    // A rebase outside the land, under the leases of every checkout it reads and writes (land-target.ts).
    const rebaseLeased = async (): Promise<RepoSync[]> => {
        const upstream = await upstreamNow(deps, conversationId);
        return underLeases(deps.conversations, conversationId, followedParent(upstream), () => rebase(upstream));
    };
    // The refs as the turn opened, once its copy is composed and synced: what tells the turn's own commits on a branch
    // it switched to from that branch's history. Carried once per turn, before a clean turn's land and in any turn's close.
    let opened: { readonly repos: ConversationWorktree["repos"]; readonly refs: RefSnapshot } | undefined;
    // A repository the conversation is given as the turn runs, told apart from what stood before as the opening ones are.
    const takeRepos = async (joined: ConversationWorktree["repos"]): Promise<void> => {
        const refs = await snapshotRefs(deps.agentWorktrees, joined);
        opened = { repos: [...(opened?.repos ?? []), ...joined], refs: new Map([...(opened?.refs ?? []), ...refs]) };
        books.span = [...books.span, ...joined.map(({ repo, base }) => ({ repo, from: base, dir: deps.agentWorktrees.worktreeDir(conversationId, repo) }))];
        settleAll(deps, conversationId, joined);
    };
    let releaseSiblings = (): void => {};
    const carryOnce = sharedPass(() => (opened === undefined ? undefined : carryStray(deps, conversationId, opened.repos, opened.refs)));
    // Where the turn's work went besides its branch, read once as its body ends and so beside its land, which it neither
    // reads nor waits on: read after it, a dozen statuses stood between a finished turn and its card (2026-12-22). Clones
    // are read in the checkouts the turn opened on; one that never came up has none to strand.
    const reachOnce = sharedPass(() => turn.reach?.close((opened?.repos ?? []).map(({ repo }) => ({ repo, dir: deps.agentWorktrees.worktreeDir(conversationId, repo) }))));
    return {
        async *open () {
            const clock = placementClock(conversationId);
            const entry = deps.agents.entry(conversationId);
            // A fork wanting the files as they were starts at the source's own commit, for comparability.
            const openingBase = input.worktreeBase ?? (await forkWorktreeBase(deps.turnCheckpoints, input.forkOf));
            const compose = async (): Promise<ConversationWorktree> => {
                const targets = await turnTargets(deps, input, conversationId);
                clock.mark("targets");
                return steps.compose(openingBase, targets);
            };
            const worktree = await unlessStopped(turn.signal, composeWithChildDiskRoom(deps, conversationId, turn.signal, compose));
            clock.mark("compose");
            const onto = new Map<string, string>();
            rebase = pinned ? rebase : rebaser(deps, conversationId, worktree, onto, books);
            // Reported per turn, not once at boot: it depends on how the container launched. A fenced checkout is
            // enforced by its sandbox, and a turn without one is refused before it runs (stream-agent.ts).
            const enforced = worktree.fence !== undefined ? await deps.turnIsolation.sandboxAvailable() : await deps.turnIsolation.available();
            const before = new Set((worktreeOf(entry)?.repos ?? []).map(({ repo }) => repo));
            await (before.size === 0 ? undefined : coverCheckpoints(deps, conversationId, worktree.repos.filter(({ repo }) => !before.has(repo))));
            clock.mark("cover");
            const { takeover } = turn;
            let synced: RepoSync[] = [];
            if (takeover === undefined) {
                await versionEdited(deps, steps, worktree.repos.map(({ repo }) => repo));
                clock.mark("version-main");
                synced = await unlessStopped(turn.signal, rebaseLeased());
                clock.mark("rebase");
                await carrySkills(deps, conversationId, worktree.fence);
                clock.mark("skills");
            }
            opened = { repos: worktree.repos, refs: new Map([...(await snapshotRefs(deps.agentWorktrees, worktree.repos)), ...(takeover?.refs ?? [])]) };
            clock.mark("refs");
            void turn.reach?.open();
            books.branch = worktree.branch;
            books.span = await Promise.all(
                worktree.repos.map(async ({ repo, base }) => ({
                    repo,
                    from: await spanFrom(
                        deps,
                        conversationId,
                        {
                            repo,
                            base,
                            landedTip: worktreeOf(entry)?.repos.find((recorded) => recorded.repo === repo)?.landedTip,
                            parent: worktreeOf(deps.agents.entry(conversationId))?.parent,
                        },
                        onto,
                    ),
                    dir: deps.agentWorktrees.worktreeDir(conversationId, repo),
                })),
            );
            // From here a repository can join under the turn; one that did while it was opening is taken in first.
            const releases = [
                turnTakesRepos(conversationId, takeRepos),
                siblingOpener(worktree.cwd, async (repos) => {
                    await versionEdited(deps, steps, repos);
                    await giveCheckouts(deps, conversationId, repos);
                }),
            ];
            releaseSiblings = () => releases.forEach((release) => release());
            await takeRepos(carriedNow(deps, conversationId, worktree).slice(worktree.repos.length));
            if (takeover === undefined) {
                yield worktreeFrame(worktree, onto, enforced, synced, "turn-open");
                // Recorded after the rebase: "before this message" means the branch the agent is about to read.
                yield* inGitCallerPart("turn.checkpoint", anchorIsolatedTurn(deps, conversationId, worktree.repos, turn.snapshot));
            }
            clock.mark("checkpoint");
            clock.report(deps.logger);
            // A fresh checkout, the rebase and the anchor leave racy entries; settled, statuses stop re-reading them.
            settleAll(deps, conversationId, worktree.repos);
            // Only a question's picks or an approved plan resync, never a permission card, whose tool call was already
            // computed against the old tree. Must never cost the user their answer: best-effort and logged.
            const resync = async (): Promise<AgentEvent | undefined> => {
                try {
                    const moved = await withGitCallerPart("turn.resync", rebaseLeased);
                    return moved.length === 0 ? undefined : worktreeFrame(worktree, onto, enforced, moved, "answer");
                } catch (error) {
                    deps.logger.warn({ err: error, id: conversationId }, "agents: sync on a settled card failed");
                    return undefined;
                }
            };
            const catchUp = pinned || worktree.fence !== undefined ? undefined : mainCatchUp(deps, conversationId, worktree, rebase, (moved) => worktreeFrame(worktree, onto, enforced, moved, "between-tools"));
            return steps.run({ id: conversationId, cwd: worktree.cwd, fence: worktree.fence, synced, resync, refs: opened.refs, ...opt("catchUp", catchUp) });
        },
        async *land(failed, wake) {
            void reachOnce();
            await carryOnce();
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
                    sync: (upstream) => rebase(upstream),
                },
                books,
            );
        },
        // A person-ended turn skipped the land, so its books are settled here; an errored one is left as it is. Its
        // commits on a branch of its own are carried either way, so the review shows them.
        close: async (failed) => {
            releaseSiblings();
            await carryOnce();
            if (!books.reconciled && !failed) {
                await settleLandBooks(deps, conversationId);
            }
            await reachOnce();
        },
        // Once per turn, whatever the outcome; an empty span means the worktree never came up.
        settled: (ending) => {
            if (books.span.length === 0) {
                return;
            }
            const title = deps.agents.entry(conversationId)?.social.title?.text;
            deps.events.publish("workspace", {
                event: "turn.settled",
                agentId: conversationId,
                ...(title !== undefined ? { title } : {}),
                branch: books.branch,
                outcome: ending === "failed" ? "error" : (books.outcome ?? "idle"),
                repos: books.span,
            });
            warmReview(deps, conversationId);
        },
        thrown: "agent turn failed",
    };
};
