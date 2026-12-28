import { leadingPark, whyOf } from "@intentic/sandbox-contract/models/board/why";
import type { AgentAttention, AgentStatus, LandFailure } from "@intentic/sandbox-contract/schemas/agents";
import { formatCount } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { endedWord, failureKind } from "./agentStatus-failure";
import {
    type AgentStanding,
    type ClientAgentStatus,
    landBroken,
    limited,
    memoryHeld,
    turnWorking,
    unregistered,
} from "./agentStatus-standing";
import { STANDINGS, type StandingPress } from "./standings";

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
        case `couldntLand`:
            return useVocabulary().value.couldntLand;
        // A failure the daemon classified says what kind it was ("No access", "Provider down"), never the bare "Error" a
        // crash wears: the kind is what tells the reader whether to switch account, wait, or read what broke. The daemon
        // may know a code this build does not.
        case `failure`:
            return endedWord(agent) ?? endingReason(agent.status);
        case `error`:
        case `interrupted`:
        case `stopping`:
        case `stopped`:
            return endingReason(agent.status);
        default:
            // The `?.` is unreachable by types but kept: a newer sandbox can send a reason this build has no word for.
            return STANDINGS[why]?.word() ?? t(`agents.agentStatus.needsYou`);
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
    error: STANDINGS.error.word(),
    // Names the whole of what happened, in the right tense: not "failed" (nothing ran) or "error" (no agent to have
    // erred). Stops the card reading as a live agent at all.
    failed: t(`agents.agentStatus.didntStart`),
    interrupted: STANDINGS.interrupted.word(),
    stopping: STANDINGS.stopping.word(),
    stopped: STANDINGS.stopped.word(),
});

// The press of the park a card leads with (STANDINGS). `satisfies` in that table and this type make a new wire flag a
// build error until it has one.
const pressOf = (park: keyof AgentAttention): StandingPress => STANDINGS[park].press;

/** Whether the card's press names its park (StandingPress `says`), so its corner says nothing it would only repeat. Not a
 *  park a spent allowance or a held message outranks there, where the verb is the park's and the word is not. */
export const verbNamesReason = (agent: AgentStanding): boolean => {
    const park = leadingPark(agent);
    return park !== undefined && pressOf(park).says && attentionReason(agent) === STANDINGS[park].word();
};

/** The verb of the park a card leads with ("Answer", "Review plan"); undefined for a card that asks nothing. */
export const parkVerb = (agent: AgentStanding): string | undefined => {
    const park = leadingPark(agent);
    return park === undefined ? undefined : pressOf(park).verb();
};

// Where a card's press, or a double-click on a child's row, leads. The review page (/agents/:id on a desktop) draws the
// diff and the reports about landing it (a conflict, a refused land) and nothing else, so only those lead there. An ask answered on its own card (a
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
