import { leadingPark, whyOf } from "@intentic/sandbox-contract/models/board/why";
import type { AgentAttention, AgentStatus, AgentSummary, LandFailure } from "@intentic/sandbox-contract/schemas/agents";
import { formatCount } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { failureKind, failureOpensChat, failureWord } from "./agentStatus-failure";
import { keptSeparate } from "./agentStatus-meta";
import {
    type AgentStanding,
    type ClientAgentStatus,
    landBroken,
    limited,
    memoryHeld,
    turnWorking,
    unregistered,
} from "./agentStatus-standing";

// One table for the chip word and drill-in verb per attention flag, in the contract's rank (leadingPark), so the two can't
// drift apart as they did before. `satisfies Record<keyof AgentAttention, …>` makes a new wire flag a build error until
// both words exist. Kept short: the chip is `shrink-0` beside the title, so every character taken grows at the
// agent name's expense; and the verb sits in the closing row's reading, which never shrinks (AgentCard's `min-w-max`),
// so a verb opens on what it shows ("What it needs →"), the arrow already saying "see".
const attentionWords = () =>
    ({
        plan: { chip: t(`agents.agentStatus.approvalNeeded`), verb: t(`agents.agentStatus.reviewPlan`) },
        // Outranks a question: parked on a setup only the user can do. Verb names the work, since this click leads into a
        // flow rather than a one-press approval.
        capability: { chip: t(`agents.agentStatus.setupNeeded`), verb: t(`agents.words.setUp`) },
        // Waits for an exact list of addresses the owner named; the daemon refuses everybody else
        // (secrets/credential-gate.ts). Ranked above a question, below setup: it blocks outright like a setup but is a
        // yes/no rather than a decision to read. Verb names the destination, not the action ("Release" would promise
        // something the reader may be unable to do).
        credential: { chip: t(`agents.agentStatus.releaseNeeded`), verb: t(`agents.agentStatus.seeRequest`) },
        // Something the agent asked a person for that outlives the turn (a connection, a secret, reach, a tool): ranked
        // with a setup, since it is one, and worded for what the reader does, which is answer it where it is drawn.
        need: { chip: t(`agents.agentStatus.needsYou`), verb: t(`agents.agentStatus.seeWhatItNeeds`) },
        // "Question" alone, as "Permission" below: "Question for you" pushed a lane-width title onto a second line, and the
        // Answer press beside it already says whose it is. The chat's waiting bar, which has the room, keeps it whole.
        question: { chip: t(`agents.agentStatus.question`), verb: t(`ui.action.answer`) },
        // Ranked last, the most routine and cheapest park to clear: a plan, a spend or a setup wants reading first. Chip
        // reads "Permission" alone, not "Approval needed" (a plan's word) or "Permission needed" (too long at the card's
        // lane width, and the only thing naming the state on mobile where the drill-in verb doesn't render).
        permission: { chip: t(`agents.agentStatus.permission`), verb: t(`ui.action.approve`) },
        // Verb names the report, not the fix: the fix is its own button one line above the drill-in (AgentCard). Two
        // controls both promising to resolve the conflict, only one of which does, is worse than one of each.
        conflict: { chip: t(`agents.agentStatus.landConflict`), verb: t(`agents.agentStatus.seeWhatBlocked`) },
        // Its last turn said it left work undone (AgentSummary.leftOpen): ranked last, since nothing waits mid-turn, but a
        // chip all the same, so a card a skimmed reply would have filed as finished says it is not.
        leftOpen: { chip: t(`agents.agentStatus.leftOpen`), verb: t(`agents.agentStatus.seeWhatIsLeft`) },
    }) as const satisfies Record<keyof AgentAttention, { chip: string; verb: string }>;

// The one refusal whose chip reads "Your edits": the card leads with a land conflict only the reader's own uncommitted
// edits stand in. What a surface that names the Sandbox pages behind such a refusal keys off (settingsChip), never the
// word itself.
export const editsRefusal = (agent: AgentStanding): boolean => whyOf(agent) === `edits`;

// The one-line "why this card needs you" label, shared by the card chip, the Changes legend's hover card, and any
// future toast: the reason is the daemon's (AgentSummary.board, the contract's whyOf), and this says it in words.
export const attentionReason = (agent: AgentStanding): string | undefined => {
    const why = whyOf(agent);
    switch (why) {
        case `none`:
            return undefined;
        // "Limit": the vendor's own word, not "allowance" which reads as jargon. Naming the condition here is the whole fix;
        // the card's body is left to say what the card is rather than what happened to it. One word, since the chip is
        // `shrink-0` beside the agent's name and every letter it takes comes out of the title; the hovers that have room
        // say "Usage limit" whole.
        case `limit`:
            return t(`agents.agentStatus.limit`);
        // The word the reader acts on ("send anyway"): "error" sent people hunting a fault.
        case `held`:
            return t(`agents.agentStatus.held`);
        // Same length as the generic word it replaces, and it names the half of the report the reader can act on:
        // "Land conflict" beside a button only they can press read as the agent's problem.
        case `edits`:
            return t(`agents.agentStatus.edits`);
        case `couldntLand`:
            return useVocabulary().value.couldntLand;
        // Its own short word, since a chip beside the name has no room for "Waiting for input": the readout says that, with
        // the clock.
        case `needsInput`:
            return t(`agents.agentStatus.needsInput`);
        // A failure the daemon classified says what kind it was ("No access", "Provider down"), never the bare "Error" a
        // crash wears: the kind is what tells the reader whether to switch account, wait, or read what broke. The daemon
        // may know a code this build does not.
        case `failure`: {
            const kind = failureKind(agent);
            return kind === undefined ? endingReason(agent.status) : failureWord(kind);
        }
        case `error`:
        case `interrupted`:
        case `stopping`:
        case `stopped`:
            return endingReason(agent.status);
        case `waitingOn`:
            return t(`agents.agentStatus.waitingOn`);
        default:
            // The `?.` is unreachable by types but kept: a newer sandbox can send a reason this build has no word for.
            return attentionWords()[why]?.chip ?? t(`agents.agentStatus.needsYou`);
    }
};

// A land that broke: the daemon ran git to carry the work into the workspace and git refused, or the agent's copy lost
// its link to it, which is a different thing from the agent erring, and the one ending a card must never let read as
// finished. The sandbox keeps it on the card until a land goes through (`landFailure`, landBroken) and says which kind it
// was; the words git or the runner failed with stay in the report's details. Only a failure in the sandbox's own sentence
// (`off_main_line`, or no code) is said as it came.
const landWords = (): Partial<Record<string, string>> => ({
    unlinked: t(`agents.agentStatus.lostLink`),
    forker_exited: t(`agents.agentStatus.landProcessStopped`),
    too_many_paths: t(`agents.agentStatus.landTooManyPaths`),
    output_limit: t(`agents.agentStatus.landOutputLimit`),
    repo_corrupt: t(`agents.agentStatus.landRepoCorrupt`),
    git_refused: t(`agents.agentStatus.gitRefused`),
});
// compat(daemon<1.470.0): such a sandbox sends git's own words with no code.
const landCode = ({ reason, code }: LandFailure): string | undefined => code ?? (/^Command failed: git\b/u.test(reason) ? `git_refused` : undefined);

/** Why a land that broke did, in the reader's words; undefined for every other card, and while a turn or a land runs. */
export const landFailure = (agent: AgentStanding): string | undefined => {
    const broke = agent.landFailure;
    return broke === undefined || !landBroken(agent) ? undefined : (landWords()[landCode(broke) ?? ``] ?? broke.reason);
};

// Worth another try: a git process that stopped, and damaged storage, which the sandbox repairs by itself as it sees it.
const RETRYABLE: ReadonlySet<string | undefined> = new Set([`forker_exited`, `repo_corrupt`]);
export const retryLand = (agent: AgentStanding): boolean => landBroken(agent) && RETRYABLE.has(agent.landFailure?.code);

// Used by both the report and the card's hover, with the count formatted in the reader's locale by i18n.
export const workspaceOverlap = (count: number): string | undefined =>
    count > 3_000 ? t(`agents.agentStatus.workspaceOverlap`, { count: formatCount(count) }) : undefined;

// The word an ending says itself in, for a surface naming how a turn ended rather than why its card is waiting
// ("Didn't start", "Interrupted"); undefined for a status that is no ending of that kind.
export const endingReason = (status: AgentStanding["status"]): string | undefined => endingReasons()[status];

// The endings, tabled rather than chained since a sixth condition (`limited`) has to be checked ahead of them.
// Absent means the card isn't in Attention for a reason worth a chip.
const endingReasons = (): Partial<Record<AgentStatus | ClientAgentStatus, string>> => ({
    error: t(`agents.agentStatus.error`),
    // Names the whole of what happened, in the right tense: not "failed" (nothing ran) or "error" (no agent to have
    // erred). Stops the card reading as a live agent at all.
    failed: t(`agents.agentStatus.didntStart`),
    // The turn didn't fail or finish, its daemon went away. Sending a message starts a fresh turn on the same session.
    interrupted: t(`agents.agentStatus.interrupted`),
    // The user's own decision, so the chip reports it rather than addressing them ("Stopped", not "Stopped by you").
    // `stopping` is the same ending a beat earlier, in the tense it's actually in: still unwinding.
    stopping: t(`agents.agentStatus.stopping2`),
    stopped: t(`agents.agentStatus.stopped`),
});

// THE VERB SAYS THE NOUN (2026-12-21): "Answer" is only ever said of a question and "What's left" of work left open, so a
// card whose footer press is its park's verb needn't name the park again in its corner; the press wears the tone instead
// (AgentCard). Not the two parks whose verb leaves the noun out: "See the request" never says a release is needed, nor
// "What blocked it" that the land conflicted (or that your edits did). Nor a park a spent allowance or a held message
// outranks in the corner, where the verb is the park's and the word is not.
const VERB_LEAVES_OUT: ReadonlySet<keyof AgentAttention> = new Set([`credential`, `conflict`]);
export const verbNamesReason = (agent: AgentStanding): boolean => {
    const park = leadingPark(agent);
    return park !== undefined && !VERB_LEAVES_OUT.has(park) && attentionReason(agent) === attentionWords()[park].chip;
};

// The card's drill-in label (desktop): the verb for what the reader does next, where the card spells one out (the
// Attention card's summary row, the chat's land strip). A draft has no worktree yet, so none. Order: a pending park
// first, then a special ending, then the diff. Undefined for a card with nothing to act on and nothing written: there
// used to be a "Details" here, and it led to a diff page that said only that nothing had changed (2026-11-04). Nothing
// that opens the diff says "review": that word belongs to the fresh Code review session (freshSession.ts), and the two
// sat side by side in one menu reading as the same press.
export const reviewAction = (
    agent: AgentStanding & Pick<AgentSummary, "autoLand" | "landRequested"> & { readonly branch?: string; readonly diff?: { files: number } },
): string | undefined => {
    if (unregistered(agent.status) || agent.branch === undefined) {
        return undefined;
    }
    // The same flag the chip led with, so the corner's noun and the card's verb are always about the same park.
    const park = leadingPark(agent);
    if (park !== undefined) {
        return attentionWords()[park].verb;
    }
    if (retryLand(agent) || keptSeparate(agent)) { return t(`agents.agentStatus.viewChanges`); }
    // A spent allowance is not an error to view: there's nothing to diagnose in the transcript, and the destination is
    // the conversation itself. Checked before the `error` branch below, which it would otherwise fall into.
    // Neither is a held message: the press that sends it is in the conversation. Nor a bare park on a browser or a
    // terminal, whose hand-off card is drawn there too (drillTarget).
    if (limited(agent) || memoryHeld(agent) || agent.status === `awaiting`) {
        return t(`agents.agentStatus.openChat`);
    }
    // Nor is a classified failure whose way on is a choice the conversation offers (failureOpensChat); a turn cut short
    // is a report of how far it got, named as a stop's is.
    const kind = failureKind(agent);
    if (kind !== undefined && landFailure(agent) === undefined) {
        return failureOpensChat(kind) ? t(`agents.agentStatus.openChat`) : t(`agents.agentStatus.seeWhereStopped`);
    }
    return endingActions()[agent.status] ?? ((agent.diff?.files ?? 0) > 0 ? t(`agents.agentStatus.viewChanges`) : undefined);
};

// Where the card's drill-in leads. The review page (/agents/:id on a desktop) draws the diff and the reports about
// landing it (a conflict, a refused land) and nothing else, so only those lead there. An ask answered on its own card (a
// plan, a question, a permission, a setup, a release, a need, a hand-off), a spent allowance, an error and a stop all
// lead to the chat, where that card, the error and the cut-off tool call are drawn: "View error" and "See where it
// stopped" used to open the diff, which shows neither (2026-11-04).
export const drillTarget = (agent: AgentStanding): `chat` | `review` => {
    const park = leadingPark(agent);
    if (park !== undefined) {
        return park === `conflict` ? `review` : `chat`;
    }
    if (landFailure(agent) !== undefined) {
        return `review`;
    }
    const ended = failureKind(agent) !== undefined || agent.status === `error` || agent.status === `stopped` || agent.status === `interrupted`;
    return ended || limited(agent) || memoryHeld(agent) || agent.status === `awaiting` ? `chat` : `review`;
};

// Whether the agent's review page has anything on it: written work, or a report about landing it (drillTarget). Every
// surface offers that page as "View changes" with the diff icon exactly when this holds, whatever else the card's state
// says, so the same press always looks the same and never opens a page that only says nothing changed. A draft has no
// branch to read. A working turn counts too: `diff` is refreshed only by a land, so mid-turn it is the last land's (often
// zero) while the page streams what the turn is writing now; gating on it hid a running agent's edits (2026-11-05).
export const changesToRead = (agent: AgentStanding & { readonly branch?: string; readonly diff?: { files: number } }): boolean =>
    !unregistered(agent.status) &&
    agent.branch !== undefined &&
    ((agent.diff?.files ?? 0) > 0 || turnWorking(agent) || leadingPark(agent) === `conflict` || landFailure(agent) !== undefined);

// Endings whose destination is named by the ending itself rather than by the diff; tabled for the same reason as
// `endingReasons`. Anything absent falls to the diff reading below.
const endingActions = (): Partial<Record<AgentStatus | ClientAgentStatus, string>> => ({
    // Destination is the transcript (drillTarget), where the turn's last words say what went wrong.
    error: t(`agents.agentStatus.viewError`),
    // Destination is the transcript, where the cut-off tool call is itself the report. One label for both endings:
    // whether the daemon died or the user stopped it, the question is the same, how far did it get?
    interrupted: t(`agents.agentStatus.seeWhereStopped`),
    stopped: t(`agents.agentStatus.seeWhereStopped`),
    // Names both halves of the destination: reading the held work and landing it. The card's own primary button lands
    // without the trip (AgentCard).
    ready: useVocabulary().value.reviewAndLand,
});
