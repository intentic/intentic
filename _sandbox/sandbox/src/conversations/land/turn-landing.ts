import { sharedTitleOf } from "../seal/seal-family.js";
import { waitForRunBuilds } from "../../hosts/runs/run-builds.js";
import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { isLandConflict } from "@intentic/sandbox-contract/events/land-conflict";
import { clashesAnew } from "./clashes-anew.js";
import { landAgent, type LandOutcome } from "./land.js";
import { afterLand } from "./rederive.js";
import { landFailureOf } from "./land-failure.js";
import { holdsChildren, intoOf, type LandTarget, landTargetOf, type Upstream, upstreamOf, underLeases } from "./land-target.js";
import { landingPaths } from "./landing-paths.js";
import { keptSeparate } from "./kept-separate.js";
import { noteLandHeldForWake } from "./wake-held.js";
import { landBehindLands } from "./behind-lands.js";
import { versionOwed, type VersionOwed } from "./version-landed.js";
import { branchLinesOf } from "./branch/branch-land.js";
import { mainTreeRepos } from "./branch/branch-repos.js";
import { widenedSpan } from "./patch/whole-branch.js";
import { type IsolatedAgent, isIsolated, reposOf } from "../registry/agents-store.js";
import type { Services } from "../../composition.js";
import { landingVerdict, type RuleFacts, standing } from "../../rules/rules.js";
import type { DependencyLandOrigin } from "../../workspace/deps/dependency-origin.js";
import type { ReconcileOutcome } from "../../workspace/deps/reconcile-deps.js";
import { opt } from "../../opt.js";
import { homeOwnerLands } from "../../auth/operator.js";
import { parentOfActor } from "../../auth/principal.js";
import { landWaits, type Wake } from "../actor/conversation-state.js";

// A finished isolated turn's land, step 4 of the turn's close (turn-close.ts). Whether its work reaches the main tree or
// waits on its branch is decided purely, from the rules and the paths it touched; no check holds it, and none runs after
// it either: CI checks what the owner pushes. The land runs as the sequence below: decide, land under the lease (a git
// operation only; the repository's derived files are written again where the work landed after it, in the background,
// rederive.ts), record, reconcile the installed tree, announce. A spawned child's work goes
// into its parent's checkout instead (land-target.ts), as the parent's in-process subagents' edits do: no rule decides
// that, and nothing of the main tree's after-land (its version commit, its installed tree, its announcements) follows.

// What the land did, for the turn's `turn.settled` event; the card's standing is derived elsewhere.
export type LandedOutcome = "landed" | "conflict" | "ready";

// A decision's side of the settings feed: a hold is news where a land is self-evident, and the rule that decided is
// stamped as fired.
export type LandingWrite = { readonly kind: "held"; readonly content: string } | { readonly kind: "fired"; readonly rule: string };

export interface LandingDecision {
    // `check` lands what passes; `measure` runs the same pass and leaves the work on its branch.
    readonly mode: "check" | "measure";
    readonly writes: readonly LandingWrite[];
}

// A per-agent override wins over the rules table.
export const landingDecision = (rules: readonly Rule[], facts: RuleFacts, override: boolean | undefined): LandingDecision => {
    const decided = landingVerdict(rules, facts, override);
    const ruled: LandingWrite[] =
        decided.rule === undefined
            ? []
            : [
                  { kind: "fired", rule: decided.rule.id },
                  ...(decided.land ? [] : [{ kind: "held" as const, content: `"${decided.rule.label}" held this work on its branch instead of landing it.` }]),
              ];
    return { mode: decided.land ? "check" : "measure", writes: ruled };
};

// What became of a land that changed something: held on its branch, in the main tree, or in conflict with it.
export const landedOutcomeOf = (landed: LandOutcome): LandedOutcome => {
    if (landed.held === true) {
        return "ready";
    }
    return landed.landed ? "landed" : "conflict";
};

export const landedFrame = (landed: LandOutcome, deps: ReconcileOutcome | undefined, land?: string): Extract<AgentEvent, { kind: "landed" }> => ({
    kind: "landed",
    landed: landed.landed,
    ...opt("conflicts", landed.conflicts),
    ...(landed.held === true ? { held: true } : {}),
    ...opt("deps", deps),
    ...opt("into", landed.into),
    ...opt("land", land),
});

// The turn's books its land shares with its placement: the span a rebase moves, and what the land did.
export interface LandBooks {
    // Where each repo stood before this turn; empty until the worktree came up.
    span: WorkspaceEvent["repos"];
    branch: string;
    outcome: LandedOutcome | undefined;
    // Whether the end-of-turn pass ran; the placement settles the books itself when it didn't.
    reconciled: boolean;
}

export type LandingDeps = Pick<
    Services,
    | "agents"
    | "conversations"
    | "sandboxSettings"
    | "agentWorktrees"
    | "branchCheckouts"
    | "logger"
    | "perf"
    | "activity"
    | "ruleFirings"
    | "events"
    | "dependencies"
    | "auth"
    | "members"
    | "ownerEmail"
    | "runBuilds"
    | "agentOrigins"
    | "runnerParent"
>;

// What settling a conversation's land books reads: its record, its checkouts, and the branch checkouts it lands onto.
export type BooksDeps = Pick<Services, "agents" | "conversations" | "perf" | "agentWorktrees" | "branchCheckouts" | "logger" | "activity" | "events">;

// The hand-off a land makes that needs the whole daemon, bound by the caller that has it.
export interface LandingHooks {
    // Drafts what a land did and commits it where the version rule stands, off the turn's clock. `land` names the land
    // as its transcript row does, where a home files the commit (version-landed.ts fileHomeCommit).
    readonly settleLanding: (conversationId: string, land?: string) => void;
    // Hands a clash with the main tree back to its conversation to resolve while it is warm (settle/resolve-conflict.ts), off
    // the turn's clock.
    readonly resolveConflict: (conversationId: string, conflicts: LandOutcome["conflicts"]) => void;
}

export interface LandingTurn {
    readonly conversationId: string;
    readonly prompt: string;
    readonly autoLand: boolean | undefined;
    // A failed turn must not auto-land half-done work, and a stopped one lands nothing either.
    readonly failed: boolean;
    readonly aborted: boolean;
    // What runs the conversation again by itself (turn-close.ts): nothing lands while that wake finishes the work.
    readonly wake: Wake;
    // The rebase onto the branch's upstream (today's main line, or a child's parent's checkout), run once more under the
    // lease since the top-of-turn one is stale by now.
    readonly sync: (upstream: Upstream) => Promise<unknown>;
}

// Keeps a land that broke on the card (AgentSummary.landFailure). Never throws, so the error the land itself ended on
// is still what its caller reports.
// `check`: the end-of-turn check that measures held work broke, not a land (AgentsRegistry.recordLandFailure).
export const keepLandFailure = async (deps: Pick<Services, "agents" | "logger" | "events">, conversationId: string, cause: unknown, check = false): Promise<void> => {
    const failure = landFailureOf(cause);
    deps.events.publish("land.broke", { conversationId, ...failure });
    try {
        await deps.agents.recordLandFailure(conversationId, { ...failure, ...(check ? { check: true } : {}) });
    } catch (recording) {
        deps.logger.warn({ err: recording, id: conversationId }, "agents: keeping a broken land on its card failed");
    }
};

export const performLandingWrites = (deps: Pick<Services, "activity" | "ruleFirings" | "logger">, conversationId: string, writes: readonly LandingWrite[]): void => {
    for (const write of writes) {
        if (write.kind === "fired") {
            void deps.ruleFirings.stamp(write.rule, Date.now()).catch((error: unknown) => deps.logger.warn({ err: error }, "rule firing stamp failed"));
        } else {
            void deps.activity
                .append({ direction: "system", type: "rule.held_work", content: write.content, conversationId })
                .catch((error: unknown) => deps.logger.warn({ err: error }, "rule activity append failed"));
        }
    }
};

// Best-effort: a failed rebase lands on the old base. Re-read after it, since the frozen composition would hand the
// checkpoint an orphaned base.
const landOnce = async (
    deps: LandingDeps,
    turn: LandingTurn,
    finished: IsolatedAgent,
    mode: LandingDecision["mode"],
    target: LandTarget,
    owed: VersionOwed | undefined,
): Promise<LandOutcome> => {
    const id = turn.conversationId;
    try {
        await turn.sync(upstreamOf(finished, target));
    } catch (error) {
        deps.logger.warn({ err: error, id }, "agents: pre-land sync failed, landing on the old base");
    }
    const resynced = deps.agents.entry(id);
    const landing = resynced !== undefined && isIsolated(resynced) ? resynced : finished;
    return deps.perf.track("agent.land", { id, mode, span: "outstanding" }, async () =>
        landAgent(deps.agentWorktrees, landing, mode, "outstanding", intoOf(target), await branchLinesOf(deps, landing.placement), undefined, deps.perf, owed?.wrote),
    );
};

const landUnderLease = async (
    deps: LandingDeps,
    turn: LandingTurn,
    finished: IsolatedAgent,
    mode: LandingDecision["mode"],
    target: LandTarget,
    owed: VersionOwed | undefined,
): Promise<LandOutcome> => {
    const id = turn.conversationId;
    const land = (): Promise<LandOutcome> => landOnce(deps, turn, finished, mode, target, owed);
    // Behind the lands of others, which only the main tree takes uncommitted: a parent's checkout has no version commit to
    // wait for, nor a branch's, which takes its land committed (branch-land.ts).
    const behind = async (): Promise<LandOutcome> => {
        const repos = mainTreeRepos(finished.placement).map(({ repo }) => repo);
        // A run's build compiling one of these repositories first (hosts/runs/run-builds.ts): it reads one version.
        if (mode !== "measure") {
            await waitForRunBuilds(deps, id, repos);
        }
        return (await landBehindLands(deps, id, repos, async () => ({ outcome: await land() }))).outcome;
    };
    const outcome = await (target.kind === "main" ? behind() : land());
    afterLand(deps, id, outcome);
    if (outcome.into === undefined && outcome.landed && outcome.changed) {
        deps.events.publish("tree.written", { conversationId: id });
    }
    return outcome;
};

// What a land decision reads: the span's repos, and the paths only where a rule narrows by them (a git pass per repo).
// A turn that reached its land ended clean: a failed or stopped one never gets here.
const landingFacts = async (
    deps: Pick<Services, "agentWorktrees" | "logger">,
    rules: readonly Rule[],
    finished: IsolatedAgent,
    span: LandBooks["span"],
): Promise<RuleFacts> => {
    const narrows = standing(rules, "agent.finished").some((rule) => (rule.when?.paths?.length ?? 0) > 0);
    const paths = narrows ? await landingPaths(deps, finished, span) : undefined;
    return { repos: span.map(({ repo }) => repo), paths, outcome: "clean" };
};

// Whether a land's clash goes straight back to its conversation (settle/resolve-conflict.ts) rather than waiting on its card:
// where the work was meant to land by itself, and for a home, whose person presses nothing. Held work's clash waits for
// a Resolve press, as its land waits for a Land press.
export const resolvesAtOnce = (automatic: boolean, finished: Pick<IsolatedAgent, "identity">): boolean => automatic || finished.identity.home === true;

// Whether this turn is one a clash may be sent back from: any but a resolve turn, recognised by its prompt whoever sent
// it, whose own clash goes back only where it is a new one (clashes-anew.ts), so one that outlives its resolve cannot loop.
const mayResolveNext = async (deps: Pick<LandingDeps, "agentWorktrees">, turn: Pick<LandingTurn, "prompt">, finished: IsolatedAgent, landed: LandOutcome): Promise<boolean> =>
    !isLandConflict(turn.prompt) || (await clashesAnew(deps.agentWorktrees, finished, landed));

// A land that changed something: recorded, verified against the whole repository off the turn's clock where it reached
// the tree, reported, and announced. One into a parent's checkout is recorded and framed only: the main tree did not
// move, and the parent's own land is what reaches it.
async function* recordLand(
    deps: LandingDeps,
    hooks: LandingHooks,
    turn: LandingTurn,
    finished: IsolatedAgent,
    books: LandBooks,
    landed: LandOutcome,
    // The land was meant to reach the main tree by itself: its clash is resolved at once rather than waiting on a press.
    automatic: boolean,
): AsyncGenerator<AgentEvent> {
    const id = turn.conversationId;
    await deps.agents.recordLanded(id, landed);
    books.outcome = landedOutcomeOf(landed);
    await askToLandHome(deps, finished, books.outcome);
    if (landed.into !== undefined) {
        yield landedFrame(landed, undefined);
        await settleParentBooks(deps, landed);
        return;
    }
    // A home's land is named, so the commit it becomes can be told on the very row that says it landed.
    const land = landed.landed && finished.identity.home === true ? randomUUID() : undefined;
    if (landed.landed) {
        hooks.settleLanding(id, land);
    }
    // Wider where the land put the whole branch back (patch/whole-branch.ts): what follows must see all it wrote.
    const span = widenedSpan(books.span, landed);
    // The moment a dependency change starts costing every later turn's node_modules.
    const origin: DependencyLandOrigin = { kind: "land", agentId: id, ...opt("title", sharedTitleOf(finished)), branch: books.branch, repos: span };
    const reconciled = landed.landed ? await deps.dependencies.reconcileLand(origin) : undefined;
    yield landedFrame(landed, reconciled, land);
    if (!landed.landed) {
        // Counted beside the turn's own catch-up (agent.catchup, agent.stop-sync): the clashes that still reached a land.
        if (books.outcome === "conflict") {
            deps.perf.record("agent.land-conflict", 0, { id, resolveTurn: isLandConflict(turn.prompt) });
        }
        if (books.outcome === "conflict" && resolvesAtOnce(automatic, finished) && (await mayResolveNext(deps, turn, finished, landed))) {
            hooks.resolveConflict(id, landed.conflicts);
        }
        return;
    }
    // The main tree just changed, announced before the land itself: history files its turn checkpoint first. Named after the
    // conversation, never the turn's prompt: that is often the sandbox's own ("The sandbox restarted while…"), and every
    // member reads the list a private conversation's would stand on.
    deps.events.publish("tree.changed", { label: sharedTitleOf(finished) ?? id });
    deps.events.publish("workspace", {
        event: "agent.landed",
        agentId: id,
        ...opt("title", sharedTitleOf(finished)),
        branch: books.branch,
        outcome: "landed",
        repos: span,
    });
}

// A home conversation lands what it accepted by itself, when its owner may merge here (home-conversation.ts). Held instead
// (its owner is a collaborator, or a landing rule kept it), it asks a maintainer in its owner's name, as its owner would
// press Request, since nobody reviews its work by hand: the ask is what reaches a maintainer's board.
export const askToLandHome = async (deps: Pick<LandingDeps, "agents">, finished: IsolatedAgent, outcome: LandedOutcome): Promise<void> => {
    const owner = finished.social.owner;
    if (outcome === "ready" && finished.identity.home === true && owner !== undefined) {
        await deps.agents.requestLand(finished.id, { email: owner.email, ...opt("name", owner.name) }, Date.now());
    }
};

// A parent's card reads its branch: what a child just put into its checkout is committed there and measured, as an ended
// turn's own work is, so a parent at rest reads what it now holds. A parent whose own turn is live does that at its land.
export const settleParentBooks = async (
    deps: BooksDeps,
    landed: { readonly into?: string | undefined; readonly landed: boolean },
): Promise<void> => {
    if (landed.into !== undefined && landed.landed && !deps.conversations.running(landed.into)) {
        await settleLandBooks(deps, landed.into);
    }
};

// What lands with no rule to ask: a child's work into its parent, as the parent's in-process subagents' edits go there.
const UNRULED: LandingDecision = { mode: "check", writes: [] };
// A child of a parent that judges its work first (land-target.ts holdsChildren): measured into that checkout, written
// nowhere, so it waits on its branch for the parent's merge.
const HELD_FOR_PARENT: LandingDecision = { mode: "measure", writes: [] };

/**
 * Whether a finished turn's work lands by itself, going where `target` says: what the sandbox's landing rules say of work
 * reaching the owner's tree, `autoLand` being the turn's own answer (the conversation's posture where it gave none, then
 * a hold on the conversation that started it, kept-separate.ts); a child's work into its parent's checkout asks no rule.
 * The one decision a turn's close makes, and so does a land run later with nobody pressing (rest/land-unpressed.ts).
 */
export const decideLanding = async (
    deps: Pick<Services, "sandboxSettings" | "agentWorktrees" | "logger" | "auth" | "members" | "ownerEmail"> & {
        readonly agents: Pick<Services["agents"], "entry">;
    },
    target: LandTarget,
    finished: IsolatedAgent,
    autoLand: boolean | undefined,
    span: LandBooks["span"],
): Promise<LandingDecision> => {
    if (target.kind === "parent" && holdsChildren(deps.agents.entry(target.parent))) {
        return HELD_FOR_PARENT;
    }
    if (target.kind !== "main" || !target.ruled) {
        return UNRULED;
    }
    const { rules } = await deps.sandboxSettings.get();
    const facts = await landingFacts(deps, rules, finished, span);
    const own = autoLand ?? finished.postures.autoLand;
    // One that gave no answer of its own is held where the conversation that started it is kept separate.
    const answer = own === undefined && keptSeparate(finished, (id) => deps.agents.entry(id)) ? false : own;
    return landingDecision(rules, facts, await homeOverride(deps, finished, answer));
};

// A home's own answer to landing is its owner's authority now (auth/operator.ts homeOwnerLands), whatever its opening
// latched or anyone set on it since: lands when they may land, else the rules decide as for anyone's work.
// (2026-10-25) A "hold" set on a home used to hold, and every later turn of it with it: the person only chats with their
// home, nothing on the home view lands held work or lifts the hold, so its work stayed on its branch for good.
const homeOverride = async (
    deps: Pick<Services, "auth" | "members" | "ownerEmail">,
    finished: IsolatedAgent,
    asked: boolean | undefined,
): Promise<boolean | undefined> => {
    if (finished.identity.home !== true) {
        return asked;
    }
    return (await homeOwnerLands(deps, finished.social.owner?.email)) ? true : undefined;
};

// Lands a clean turn, or runs the same pass in `measure` where it is held; nothing at all for a failed or stopped one,
// nor for one that ended while its own work goes on, whose wake is the turn that finishes it.
export async function* landTurn(deps: LandingDeps, hooks: LandingHooks, turn: LandingTurn, books: LandBooks): AsyncGenerator<AgentEvent> {
    const id = turn.conversationId;
    const finished = deps.agents.entry(id);
    const isolated = finished !== undefined && isIsolated(finished);
    // A clean turn whose wake finishes the work skips its land, kept for if that wake goes away without firing
    // (wake-held-land.ts); any other ending clears what an earlier one kept.
    const unfinished = landWaits(turn.wake, parentOfActor(finished?.identity.startedBy) !== undefined);
    const heldForWake = !turn.failed && !turn.aborted && unfinished && isolated;
    // On the record, since the wake it waits on outlives a restart.
    await noteLandHeldForWake(deps, id, heldForWake ? opt("autoLand", turn.autoLand) : undefined);
    if (turn.failed || turn.aborted || unfinished || !isolated) {
        return;
    }
    const target = await landTargetOf(deps, finished);
    const decision = await decideLanding(deps, target, finished, turn.autoLand, books.span);
    const owed = target.kind === "main" ? versionOwed(deps, id, reposOf(finished).map(({ repo }) => repo)) : undefined;
    try {
        // Under the land lease, so a manual land pressed meanwhile queues rather than rebasing under this one; and under the
        // parent's too where the work goes into its checkout. A land that breaks still fails the turn, and stays on the card
        // after the next turn clears that failure, until a land goes through.
        const landed = await underLeases(deps.conversations, id, intoOf(target), () => landUnderLease(deps, turn, finished, decision.mode, target, owed)).catch(
            async (cause: unknown) => {
                await keepLandFailure(deps, id, cause);
                throw cause;
            },
        );
        books.reconciled = true;
        performLandingWrites(deps, id, decision.writes);
        if (landed.changed) {
            yield* recordLand(deps, hooks, turn, finished, books, landed, target.kind === "main" && decision.mode === "check");
            return;
        }
        // A tip that moved with nothing written (a net-zero delta: an edit and its revert) is kept on the books but never
        // announced: "Changes landed" over an empty tree is a land the owner then cannot find.
        if (landed.advanced === true) {
            await deps.agents.recordLanded(id, landed);
        }
        // Nothing new to land, but earlier output already counts: it stays landed rather than dropping to idle.
        books.outcome = landed.diff.files > 0 ? "landed" : books.outcome;
    } finally {
        owed?.release();
    }
}

// Everything the end-of-turn pass does except land on the main tree, for a turn that skipped that pass: in `measure`
// mode, and never fatal, since this runs after the turn has already ended. Queued with the lands but not shown as one:
// it reads the work and carries it nowhere.
export const settleLandBooks = async (
    deps: BooksDeps,
    conversationId: string,
): Promise<void> => {
    const entry = deps.agents.entry(conversationId);
    if (entry === undefined || !isIsolated(entry)) {
        return;
    }
    try {
        // Measured against where its work goes: a child's parent's checkout already holding it is a land, not a hold.
        const into = intoOf(await landTargetOf(deps, entry));
        const measured = await deps.conversations.withLandLock(conversationId, () =>
            deps.perf.track("agent.land", { id: conversationId, mode: "measure", span: "outstanding" }, async () =>
                landAgent(deps.agentWorktrees, entry, "measure", "outstanding", into, await branchLinesOf(deps, entry.placement), undefined, deps.perf),
            ),
        );
        afterLand(deps, conversationId, measured);
        if (measured.changed || measured.advanced === true) {
            await deps.agents.recordLanded(conversationId, measured);
        }
        // Read this time: what an earlier check could not read (a passing index.lock) no longer stands on the card.
        await deps.agents.clearCheckFailure(conversationId);
    } catch (error) {
        deps.logger.warn({ err: error, id: conversationId }, "agents: settling an ended turn's land books failed");
        // A checkout its books cannot be read from is one no land can carry either: said on the card, not only in the log,
        // or it rests on the standing git reads off the main repo, which is `landed` for a branch that never moved there.
        await keepLandFailure(deps, conversationId, error, true);
    }
};
