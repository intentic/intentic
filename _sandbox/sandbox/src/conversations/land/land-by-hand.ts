import { sharedTitleOf } from "../seal/seal-family.js";
import { waitForRunBuilds } from "../../hosts/runs/run-builds.js";
import { includeProducedFiles } from "../produced-files.js";
import type { AgentSpan, LandMode, LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { Services } from "../../composition.js";
import { reportChildConflict } from "./child-lands.js";
import { opt } from "../../opt.js";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { agentBranchTips } from "../../git/agent-refs.js";
import { type IsolatedAgent, isIsolated, type RepoRecord, reposOf } from "../registry/agents-store.js";
import { landAgent, type LandOutcome } from "./land.js";
import { landTimings } from "./run/land-run.js";
import { afterLand } from "./rederive.js";
import { intoOf, type LandTarget, landTargetOf, recordedTargetOf, upstreamOf, underLeases } from "./land-target.js";
import { carryOn, type CarryOnDeps, type RestingLand } from "./rest/carry-on.js";
import { keepLandFailure, settleParentBooks } from "./turn-landing.js";
import { syncBeforeLand } from "./sync.js";
import { landBehindLands } from "./behind-lands.js";
import { settleLandingInBackground, versionOwed, type VersionOwed } from "./version-landed.js";
import { type BranchLines, branchLinesOf } from "./branch/branch-land.js";
import { mainTreeRepos } from "./branch/branch-repos.js";
import { inWorkspace } from "./branch/unlanded-paths.js";
import { widenedSpan } from "./patch/whole-branch.js";

// A land a person pressed: the same pre-land rebase an automatic land takes, then the installed tree reconciled behind
// it, as an automatic land does. Runs inside the conversation's land lease (landByHandLeased takes it). A spawned
// child's press goes where its turn's own land goes (land-target.ts): into its parent's checkout, under the parent's
// lease too, with none of the main tree's after-land. The same door is its parent's `merge`, in `merge` mode.

export type LandByHandDeps = Pick<Services, "agentWorktrees" | "branchCheckouts" | "agents" | "conversations" | "dependencies" | "events" | "history" | "logger" | "perf" | "turns" | "transcripts" | "activity" | "runBuilds"> &
    CarryOnDeps &
    Parameters<typeof settleLandingInBackground>[0];

// The composition a manual land applies: the same pre-land rebase as auto-land, with `base` moved onto what each
// repo now sits on. A git fault here lands on the old base instead of failing the land.
const syncedComposition = async (services: LandByHandDeps, entry: IsolatedAgent, target: LandTarget, lines: BranchLines): Promise<RepoRecord[]> => {
    try {
        return [
            ...(await syncBeforeLand(
                services.agentWorktrees,
                { id: entry.id, title: sharedTitleOf(entry), repos: entry.placement.repos, lines },
                services.agents.recordWorktree,
                upstreamOf(entry, target),
            )),
        ];
    } catch (error) {
        services.logger.warn({ err: error, id: entry.id }, "agents: pre-land sync failed, landing on the old base");
        return [...entry.placement.repos];
    }
};

// What a land that reached the tree sets in motion: the commit-box chip's draft (not awaited), the user-write
// attribution (same convention as git.discard), and the workspace event, which says whether a person pressed.
const announceLanded = (services: LandByHandDeps, entry: IsolatedAgent, span: readonly { repo: string; from: string; dir: string }[], press: LandPress): void => {
    settleLandingInBackground(services, entry.id);
    services.history.notifyUserWrite();
    services.events.publish("workspace", {
        event: "agent.landed",
        agentId: entry.id,
        ...opt("title", sharedTitleOf(entry)),
        branch: entry.placement.branch,
        outcome: "landed",
        ...(press === "approver" ? { pressed: true as const } : {}),
        repos: [...span],
    });
};

// Who pressed. The settle after the land reads it: a press files the card as done; a parent's `merge` takes a child's
// work into its own checkout and says nothing of how the child's last turn ended, so its ending stays. The workspace
// event reads it too: only the owner's or a maintainer's press (`approver`) is a yes to the workspace extensions the
// land carries (extensions/landed-extensions.ts), the same people who may press Approve. `other` is anyone or anything
// else: a member landing their own home, a control token, a panel.
export type LandPress = "approver" | "other" | "parent-merge";

/** Who pressed Land on the route: the owner or a maintainer is an approver; anyone else, and any program, is not. */
export const landPressOf = (identity: { readonly tier: string } | undefined): LandPress =>
    identity?.tier === "owner" || identity?.tier === "maintainer" ? "approver" : "other";

const landByHand = async (
    services: LandByHandDeps,
    entry: IsolatedAgent,
    mode: LandMode,
    rung: AgentSpan,
    target: LandTarget,
    press: LandPress,
    owed: VersionOwed | undefined,
): Promise<LandResult> => {
    const time = landTimings(services.perf, entry.id);
    const into = intoOf(target);
    // The branch as the last round's rebase left it, which is where the next one's starts.
    let { repos: composed } = entry.placement;
    const land = async (): Promise<{ outcome: LandOutcome; span: { repo: string; from: string; dir: string }[] }> => {
        const landing = { ...entry, placement: { ...entry.placement, repos: composed } };
        // A repo started from a branch syncs onto and lands into that branch's checkout instead (branch-land.ts).
        const lines = await time("prepare", "branchLines", () => branchLinesOf(services, entry.placement));
        const composition = await time("prepare", "sync", () => syncedComposition(services, landing, target, lines));
        composed = composition;
        // Snapshotted after the sync: a rebase orphans the sha a stale span would name.
        const span = composition.map(({ repo, base, landedTip }) => ({
            repo,
            from: rung === "cumulative" ? base : (landedTip ?? base),
            dir: services.agentWorktrees.worktreeDir(entry.id, repo),
        }));
        // A land that breaks stays on the card until one goes through (recordLandFailure); the press still hears the error.
        const outcome = await services.perf
            .track("agent.land", { id: entry.id, mode, span: rung }, () =>
                landAgent(services.agentWorktrees, { ...entry, placement: { ...entry.placement, repos: composition } }, mode, rung, into, lines, undefined, services.perf, owed?.wrote),
            )
            .catch(async (cause: unknown) => {
                await keepLandFailure(services, entry.id, cause);
                throw cause;
            });
        return { outcome, span };
    };
    // As an automatic land does (turn-landing.ts): behind other lands' version commits, so their work is history here.
    const behind = async (): ReturnType<typeof land> => {
        const repos = mainTreeRepos(entry.placement).map(({ repo }) => repo);
        // A run's build compiling one of these repositories first (hosts/runs/run-builds.ts): it reads one version.
        if (mode !== "measure") {
            await time("prepare", "builds", () => waitForRunBuilds(services, entry.id, repos));
        }
        return landBehindLands(services, entry.id, repos, land);
    };
    const { outcome: result, span } = await (into === undefined ? behind() : land());
    await time("finish", "afterLand", async () => afterLand(services, entry.id, result));
    const reached = into === undefined && result.landed && result.changed;
    if (reached) {
        services.events.publish("tree.written", { conversationId: entry.id });
    }
    // Stores the tips and conflict report and re-derives standing; the settle below clears the prior ending without a turn,
    // unless a parent's merge keeps it.
    await time("finish", "record", () => services.agents.recordLanded(entry.id, result));
    // A spawned child's parent, still supervising, is told its press met a conflict and nothing reached the tree. A
    // press into the parent's own checkout is the parent's to answer, and its door (`merge`) answers it in the reply.
    if (into === undefined && !result.landed && result.held !== true && (result.conflicts?.length ?? 0) > 0) {
        void reportChildConflict(
            services,
            entry.id,
            (result.conflicts ?? []).flatMap(({ repo, paths }) => paths.map(({ path }) => inWorkspace(repo, path))),
        );
    }
    // Only on a resting agent: a running turn would have its mutex freed and its ending overwritten. The announcement does
    // not wait for it: what hears of the land (the review, the message's draft) reads the record above, not the card.
    const settled = services.conversations.running(entry.id)
        ? undefined
        : time("finish", "settle", () => services.conversations.send(entry.id, press === "parent-merge" ? { kind: "settle", keepsEnding: true } : { kind: "settle" }).settled);
    if (reached) {
        // Wider where the land put the whole branch back (patch/whole-branch.ts): the reconcile below must see all it wrote.
        const wrote = widenedSpan(span, result);
        await time("finish", "announce", async () => announceLanded(services, entry, wrote, press));
        // The install a moved manifest owes, the same one an auto-land reconciles.
        void services.dependencies
            .reconcileLand({
                kind: "land",
                agentId: entry.id,
                ...opt("title", sharedTitleOf(entry)),
                branch: entry.placement.branch,
                repos: wrote,
            })
            .catch((error: unknown) => services.logger.warn({ err: error, id: entry.id }, "agents: the installed tree could not be reconciled after the land"));
    }
    await settled;
    return {
        landed: result.landed,
        // Carried, not dropped: a press that found nothing on the branch is the one outcome the review can't
        // see for itself, and it used to reach the button as plain success.
        changed: result.changed,
        ...(result.conflicts !== undefined ? { conflicts: result.conflicts } : {}),
        // A `merge` land's leftover-conflict paths; omitting it blanked the panel's finish-N-files strip.
        ...(result.resolving !== undefined ? { resolving: result.resolving } : {}),
        ...(result.held === true ? { held: true } : {}),
    };
};

// The press whole: where the work goes decided first, then the land under the lease of every checkout it writes, and a
// parent that took it brought up to date once those leases are free (its own measure takes its lease again), then landed
// in its turn where it rests (rest/carry-on.ts).
export const landByHandLeased = async (
    services: LandByHandDeps,
    entry: IsolatedAgent,
    mode: LandMode,
    rung: AgentSpan,
    includeDocuments = false,
    press: LandPress = "other",
): Promise<LandResult> => {
    const target = await landTargetOf(services, entry);
    const into = intoOf(target);
    const result = await underLeases(services.conversations, entry.id, into, async () => {
        if (includeDocuments && mode !== "measure") {
            await includeProducedFiles(services, entry);
        }
        const owed = into === undefined ? versionOwed(services, entry.id, reposOf(entry).map(({ repo }) => repo)) : undefined;
        try {
            return await landByHand(services, entry, mode, rung, target, press, owed);
        } finally {
            owed?.release();
        }
    });
    await settleParentBooks(services, { into, landed: result.landed });
    // Not what a `merge` left with markers to finish: that is the parent's to resolve before it goes anywhere.
    if (into !== undefined && result.landed && result.resolving === undefined) {
        await carryOn(services, into, restingLand(services));
    }
    return result;
};

// WORK BROUGHT IN BY HAND, SAID SO. A land the sandbox refused leaves the work on the branch and the card in Attention
// until a land goes through. Somebody can bring that work in themselves instead (a patch applied, a fork resolving it
// against other work), and when they adapt it on the way the standing probe cannot recognise it by content
// (standing.ts absorbedIn), so nothing they do moves the card. On 2026-10-20 a parent applied a held child's diff with
// `git apply -3`, kept both sides of 21 clashing files and renumbered a version the child had claimed, and landed: the
// child read `conflict` for good, held its parent's card in Attention with it, and the only press that cleared it was
// Discard, which deletes the conversation.
//
// This is the press that says so. It records each repo's branch tip as landed where the work was headed, the parent's
// checkout or the main tree, through the registry's one land write (recordLanded), so the conflict report goes with it
// and the card files as landed. Nothing is written into any tree, and the branch keeps every commit: a later land of the
// same conversation carries only what is newer than this tip. It runs under the conversation's land lease, so it waits
// for a land under way and reads the record that land left.

export type SettleAnswer = { readonly settled: true; readonly repos: readonly string[] } | { readonly settled: false };

export interface SettleDeps {
    readonly agents: Pick<Services["agents"], "entry" | "recordLanded">;
    readonly conversations: Pick<Services["conversations"], "withLandLease">;
    readonly agentWorktrees: Pick<Services["agentWorktrees"], "mainDir">;
    readonly logger: Pick<Services["logger"], "info">;
}

/** Records a conversation's held work as brought in by hand; `settled: false` when it held nothing to record. */
export const settleByHand = (deps: SettleDeps, conversationId: string, git: GitRunner = defaultGit, now: number = Date.now()): Promise<SettleAnswer> =>
    deps.conversations.withLandLease(conversationId, async () => {
        const entry = deps.agents.entry(conversationId);
        return entry === undefined || !isIsolated(entry) ? { settled: false } : settle(deps, entry, git, now);
    });

const settle = async (deps: SettleDeps, entry: IsolatedAgent, git: GitRunner, now: number): Promise<SettleAnswer> => {
    const settled: string[] = [];
    const repos: RepoRecord[] = [];
    for (const composed of entry.placement.repos) {
        const tip = (await agentBranchTips(deps.agentWorktrees.mainDir(composed.repo), git)).get(entry.placement.branch);
        if (tip === undefined || tip === (composed.landedTip ?? composed.base)) {
            repos.push(composed);
            continue;
        }
        // No landedHead: nothing was written, so there is no write to attribute (origins.ts) or to look for in the tree
        // (landed-presence.ts). The tip alone is the rung the next delta is measured from.
        repos.push({ repo: composed.repo, base: composed.base, landedTip: tip, landedAt: now });
        settled.push(composed.repo);
    }
    if (settled.length === 0 && (entry.landing.conflicts ?? []).length === 0) {
        return { settled: false };
    }
    const outcome: LandOutcome = {
        landed: true,
        // Nothing reached a tree, so nothing is announced and no version is owed (land-marks.ts owesVersionCommit).
        changed: false,
        advanced: true,
        conflicts: [],
        repos,
        diff: entry.landing.diff ?? { files: 0, insertions: 0, deletions: 0 },
        ...opt("into", intoOf(recordedTargetOf(deps.agents, entry))),
    };
    await deps.agents.recordLanded(entry.id, outcome);
    deps.logger.info({ conversationId: entry.id, repos: settled }, "land: held work recorded as brought in by hand, nothing written");
    return { settled: true, repos: settled };
};

/** The land of a parent nobody pressed, for work that came into it while it rested: the whole of what its branch holds. */
export const restingLand =
    (services: LandByHandDeps): RestingLand =>
    (parent) =>
        landByHandLeased(services, parent, "check", "outstanding");
