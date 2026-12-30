import { landConflictWords, landedWords, listed, type NewsSubject } from "@intentic/sandbox-contract/events/child-news";
import { sharedTitleOf } from "../seal/seal-family.js";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import type { Services } from "../../composition.js";
import { plural } from "@intentic/base/format";
import { parentOfActor } from "../../auth/principal.js";
import { inWorkspace } from "./branch/unlanded-paths.js";
import { holdsChildren, recordedTargetOf, runnerOfParent } from "./land-target.js";
import type { LandStanding } from "./standing.js";
import { conversationProfile, isIsolated, type PersistedAgent } from "../registry/agents-store.js";
import { deliverWake } from "../../seams/wake-delivery.js";
import { opt } from "../../opt.js";

// What becomes of a child's work after its turn ends is its parent's news while the parent still supervises: the work
// landed, or a land hit a conflict. A parent sequencing its next step on those found them by polling `agents show` and
// git. Said into the parent's live turn, where a parked wait hands the turn back for them. A parent with no live turn is
// not woken: its supervising is over, and the owner is the one landing.

// Who started a conversation and on what it runs, whether its parent has a live turn, and the door words go through.
export interface ChildNewsDeps {
    readonly agents: Pick<Services["agents"], "entry">;
    readonly conversations: Pick<Services["conversations"], "running">;
    readonly turns: Pick<Services["turns"], "say">;
    readonly logger: Pick<Services["logger"], "info" | "warn">;
}

// What the parent's chat names as having spoken.
const SOURCE = "subagents";

// Paths a conflict note names before counting the rest.
const PATHS_NAMED = 5;

// The parent that started this conversation, while that parent has a live turn to hear news in.
const supervisorOf = (deps: ChildNewsDeps, childId: string): { readonly parent: string; readonly who: NewsSubject } | undefined => {
    const entry = deps.agents.entry(childId);
    const parent = parentOfActor(entry?.identity.startedBy);
    if (parent === undefined || !deps.conversations.running(parent)) {
        return undefined;
    }
    return { parent, who: { child: childId, title: entry === undefined ? undefined : sharedTitleOf(entry) } };
};

/**
 * Says news to a parent, live turn or not: `said` into its turn or as a turn of its own, `queued` behind a turn that takes
 * no words, `none` where it took nothing (archived, gone, refused). Never throws: it runs off the child's own turn, a land
 * or a reading, none of which may fail with it. `messageId` names news that must not be said twice: a parent that has it
 * already answers with where it went the first time, and it can be taken back out of the queue under it.
 */
export const wakeParent = async (
    deps: Omit<ChildNewsDeps, "conversations">,
    parent: string,
    prompt: string,
    { source = SOURCE, messageId }: { readonly source?: string; readonly messageId?: string } = {},
): Promise<"said" | "queued" | "none"> => {
    const entry = deps.agents.entry(parent);
    if (entry === undefined || entry.archivedAt !== undefined) {
        return "none";
    }
    try {
        const receipt = await deliverWake({ turns: deps.turns }, { conversationId: parent, prompt, voice: "sandbox", source, profile: conversationProfile(entry), ...opt("messageId", messageId) });
        if ("invalid" in receipt || "why" in receipt) {
            deps.logger.info({ parent, receipt }, "child news: the parent took nothing");
            return "none";
        }
        return receipt.delivered === "queued" ? "queued" : "said";
    } catch (error) {
        deps.logger.warn({ err: error, parent }, "child news: could not be said to the parent");
        return "none";
    }
};

/** Says news about one of its children into a parent's live turn; nothing when it has none. Whether the parent has it. */
export const sayToParent = async (deps: ChildNewsDeps, parent: string, prompt: string): Promise<boolean> =>
    deps.conversations.running(parent) && (await wakeParent(deps, parent, prompt)) === "said";

// When a booked re-run comes: at its instant, or, due already and kept back beside its siblings, once there is room.
const rerunWhen = (rerun: { readonly at?: number | undefined; readonly room?: true }): string => {
    if (rerun.room === true) {
        return " as soon as there is room for it beside what already runs";
    }
    return rerun.at === undefined ? " shortly" : ` at ${new Date(rerun.at * 1000).toISOString().slice(11, 16)} UTC`;
};

/**
 * What a child's failure tells its parent when the sandbox booked a re-run of that same turn, so the parent neither
 * sends the task again nor hands it to another agent. `at` is when it fires, in epoch seconds, where one is known;
 * `room`, that it is due and waits for the fan-out budget (paused-children.ts rerunWaitsForRoom).
 */
export const bookedRerunWords = (rerun: { readonly at?: number | undefined; readonly room?: true }, child?: string): string =>
    `The sandbox runs this same turn again by itself${rerunWhen(rerun)}, and its report reaches you when that ends: do not send it the task again or give the task to another agent meanwhile.${
        child === undefined ? "" : ` To have it not run again, stop it (the stop tool, or \`agents stop ${child}\`), then decide yourself.`
    }`;

// A conflict report's paths as a parent names them: workspace-relative, a nested repo's under its folder.
const conflictPaths = (conflicts: readonly LandConflict[]): string[] =>
    conflicts.flatMap(({ repo, paths }) => paths.map(({ path }) => inWorkspace(repo, path)));

// A parent that judges its children's work first (land-target.ts holdsChildren) holds it off its checkout until it merges
// it: before the first merge, and again once a later turn left more of it on the branch.
const heldForParent = (
    agents: { readonly entry: (id: string) => PersistedAgent | undefined; readonly standingOf?: (id: string) => LandStanding },
    childId: string,
    target: ReturnType<typeof recordedTargetOf>,
    landedHere: boolean,
    files: number,
): boolean => target.kind === "parent" && holdsChildren(agents.entry(target.parent)) && files > 0 && (!landedHere || agents.standingOf?.(childId) === "ready");

// What such a parent is told of the work waiting for it, and how its policy judges it before it merges.
const heldWords = (childId: string, files: number): string =>
    `Its changes (${plural(files, "file")}) wait on its branch for you: nothing of them is in your checkout yet. Judge them first where your ` +
    `policy asks it (spawn a review or test session on them with \`freshOf: { conversationId: "${childId}", kind: "review" }\` or ` +
    `\`kind: "test"\`), send it what must be fixed, then bring what you accept in with the merge tool (\`agents merge ${childId}\` ` +
    "from a shell). Work you leave unmerged never lands.";

/**
 * What a parent running on a runner is told of a child it starts (land-target.ts runnerOfParent): its checkout is out of
 * reach, so the child neither reads the parent's unlanded edits nor brings its own back into them.
 */
export const runnerParentWords = (runner: string): string =>
    `You run on the runner "${runner}", whose checkout this sandbox cannot write into, so this subagent is cut from the main line, ` +
    "not from your current work, and its finished work lands in the main tree on its own, under the owner's landing rules " +
    "(where they hold it, it waits for the owner's Land): nothing of it comes into your checkout, and it never reads your " +
    "unlanded edits. Give it work that stands without them, or do that part yourself.";

// Where such a child's work stands once its turn ended: in the main tree, held off it by a clash (sent back to the child
// where work lands by itself, settle/resolve-conflict.ts, else the owner's), or waiting for the owner there.
const runnerChildWords = (runner: string, landed: boolean, files: number, clashing: readonly string[]): string => {
    const bound = `You run on the runner "${runner}", so its changes (${plural(files, "file")}) go to the main tree, not your checkout: `;
    if (clashing.length > 0) {
        return `${bound}they clash with the main line on ${listed(clashing, PATHS_NAMED)}, so nothing of its last turn is there yet. That is not yours to settle: where finished work lands by itself it resolves the clash in a turn of its own, elsewhere the owner has it resolved. Its work brought in from your side as well would clash with it again.`;
    }
    return `${bound}${
        landed
            ? "they have landed there, and reach your checkout when your branch next moves onto the main line."
            : "they wait there for the owner's Land, under the landing rules. Build nothing of yours on them until they land."
    }`;
};

// Where a child's landed work is to be read. Its parent's checkout may have been put away while it rested, and then the
// agent above took the work (land-target.ts landTargetOf).
const whereLandedWords = (target: ReturnType<typeof recordedTargetOf>, landedInto: string | undefined, where: string, files: number): string =>
    target.kind === "parent" && landedInto !== target.parent
        ? `Its changes (${plural(files, "file")}) went into the checkout of an agent above you, since yours was put away while you rested: they reach yours when your branch next moves onto that work.`
        : `Its changes (${plural(files, "file")}) are in ${where} now, uncommitted, as an in-process subagent's edits would be: read them there before you build on them.`;

/**
 * Where a settled child's work went, as its parent reads it beside the report: in the parent's own checkout, as an
 * in-process subagent's edits are, or held off it by a clash with the parent's edits, with the door that brings it in.
 * Undefined for a child that lands as any conversation does because its parent is gone or filed away, and for one
 * whose turn left nothing to bring; a parent on a runner hears that its child's work went to the main tree instead.
 */
export const childLandingWords = (
    agents: { readonly entry: (id: string) => PersistedAgent | undefined; readonly standingOf?: (id: string) => LandStanding },
    childId: string,
): string | undefined => {
    const child = agents.entry(childId);
    if (child === undefined || !isIsolated(child)) {
        return undefined;
    }
    const target = recordedTargetOf(agents, child);
    const clashing = conflictPaths(child.landing.conflicts ?? []);
    if (target.kind === "main" && target.ruled) {
        const runner = runnerOfParent(agents.entry(parentOfActor(child.identity.startedBy) ?? ""));
        const files = child.landing.diff?.files ?? 0;
        const landed = child.placement.repos.some(({ landedTip }) => landedTip !== undefined);
        return runner === undefined || files === 0 ? undefined : runnerChildWords(runner, landed, files, clashing);
    }
    const where = target.kind === "parent" ? "your checkout" : "the main tree you work in";
    if (clashing.length > 0) {
        return `Its changes clash with the edits in ${where} on ${listed(clashing, PATHS_NAMED)}, so nothing of them was written there: they wait on its branch. This is yours to settle: the owner is not asked about it. Bring them in with conflict markers to resolve yourself (the merge tool, or \`agents merge ${childId}\` from a shell). If you bring them in some other way (a patch, a port by hand), say so with \`alreadyIn\` on the merge tool (\`agents settle ${childId}\`). If you leave them out, say in your reply what is missing and why.`;
    }
    const { landedInto, repos } = child.placement;
    const landedHere = target.kind === "parent" ? landedInto !== undefined : repos.some(({ landedTip }) => landedTip !== undefined);
    const files = child.landing.diff?.files ?? 0;
    if (heldForParent(agents, childId, target, landedHere, files)) {
        return heldWords(childId, files);
    }
    if (!landedHere || files === 0) {
        return undefined;
    }
    return whereLandedWords(target, landedInto, where, files);
};

/**
 * Whether a clash holds a settled child's work off the checkout its parent works in, which only that parent can settle:
 * its card asks the owner nothing (models/board/places.ts underParent), so the parent must hear of it.
 */
export const clashesWithParent = (agents: { readonly entry: (id: string) => PersistedAgent | undefined; readonly standingOf: (id: string) => LandStanding }, childId: string): boolean => {
    const child = agents.entry(childId);
    if (child === undefined || !isIsolated(child) || agents.standingOf(childId) !== "conflict") {
        return false;
    }
    const target = recordedTargetOf(agents, child);
    return target.kind === "parent" || !target.ruled;
};

/** A child's work reached the main tree: its parent hears so. */
export const reportChildLanded = async (deps: ChildNewsDeps, event: WorkspaceEvent): Promise<void> => {
    if (event.event !== "agent.landed" || event.outcome !== "landed") {
        return;
    }
    const supervisor = supervisorOf(deps, event.agentId);
    if (supervisor === undefined) {
        return;
    }
    const repos = event.repos.map(({ repo }) => repo);
    await wakeParent(deps, supervisor.parent, landedWords(supervisor.who, repos));
};

/** A press of Land on a child hit a conflict: nothing reached the main tree, and its parent may be sequencing on it. */
export const reportChildConflict = async (deps: ChildNewsDeps, childId: string, paths: readonly string[]): Promise<void> => {
    const supervisor = supervisorOf(deps, childId);
    if (supervisor === undefined) {
        return;
    }
    await wakeParent(deps, supervisor.parent, landConflictWords(supervisor.who, paths));
};
