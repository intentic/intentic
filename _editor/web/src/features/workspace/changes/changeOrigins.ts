import { changeIsFrom, originsOfChange } from "@intentic/sandbox-contract/schemas/git/git-scope";
import { type GitChange, type GitDiffSide, type RepoChanges, UNATTRIBUTED_ORIGIN } from "@intentic/sandbox-contract/schemas/git/git";
import { landedCommitMessage } from "@intentic/sandbox-contract/state/landed-commit";
import type { LandedMessage, LandedMessageDraft, LandedMessageStep } from "@intentic/sandbox-contract/schemas/agents";
import type { TooltipValue } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import { askingModel, draftRunning } from "../../../models/changes/landedDraft";

// Attribution layer over each repo's `origins` map (path -> agent ids that landed it, newest first); cleared on commit.
// Only agents are ever named — an unlanded change carries no origin, and absence is the signal, not a "you" badge.

// The legend's row for unattributed files. The daemon's own name for them, so a scope sent with it resolves to exactly
// the files this row counts.
export const YOURS = UNATTRIBUTED_ORIGIN;

// Who landed a row, newest first: either leg of a rename counts, so a file renamed out of an agent's landing still
// reads as that agent's (the contract's `originsOfChange`, the same reading the daemon's scopes use). A bare path is
// a row that never moved.
export const originsOf = (repo: RepoChanges, row: string | Pick<GitChange, "path" | "from">): readonly string[] =>
    originsOfChange(typeof row === `string` ? { path: row } : row, repo.origins ?? {});

// Whether a row is that origin's work: the one predicate the daemon resolves a scope with (`changeIsFrom`), so a count,
// a discard question and the action they describe can never disagree about a file.
export const isFrom = (repo: RepoChanges, row: Pick<GitChange, "path" | "from">, id: string): boolean => changeIsFrom(row, id, repo.origins ?? {});

// One legend entry: an agent with files currently in the tree, and how many.
export interface OriginSummary {
    readonly id: string;
    readonly files: number;
}

// Every side a change can sit on; the legend's scope regardless of index state.
export const ALL_SIDES: readonly GitDiffSide[] = [`conflicted`, `staged`, `unstaged`];

// Counts distinct files (not rows) per agent, across every listed side; a file two agents landed counts for both.
// `sides` narrows what counts — the commit box passes the index alone, since only that will be recorded.
export const summarizeOrigins = (
    repos: readonly RepoChanges[],
    sides: readonly GitDiffSide[] = ALL_SIDES,
): { agents: readonly OriginSummary[]; yours: number } => {
    const files = new Map<string, number>();
    let yours = 0;
    for (const repo of repos) {
        // A path counts for every origin one of its rows is from (a path staged and edited again is two rows), read
        // row by row as the chip's own filter and scope read them, YOURS being the rows no conversation landed.
        const byPath = new Map<string, Set<string>>();
        for (const change of sides.flatMap((side) => repo[side])) {
            const ids = originsOf(repo, change);
            byPath.set(change.path, new Set([...(byPath.get(change.path) ?? []), ...(ids.length === 0 ? [YOURS] : ids)]));
        }
        for (const ids of byPath.values()) {
            for (const id of ids) {
                if (id === YOURS) {
                    yours += 1;
                } else {
                    files.set(id, (files.get(id) ?? 0) + 1);
                }
            }
        }
    }
    // Busiest agent first; ties break by id so chip order doesn't shuffle between polls.
    const agents = [...files].map(([id, count]) => ({ id, files: count })).toSorted((a, b) => b.files - a.files || (a.id < b.id ? -1 : 1));
    return { agents, yours };
};

// A chip's colour, hashed from the agent id so it's stable across reloads without persisting anything.
// Reuses the file-category hues; this panel draws no file-type colours of its own, so there's no clash.
export interface OriginHue {
    readonly text: string;
    readonly chip: string;
}

// Full class strings, never interpolated: Tailwind's scanner only sees literals.
export const ORIGIN_HUES: readonly OriginHue[] = [
    { text: `text-file-code`, chip: `bg-file-code/15 text-file-code` },
    { text: `text-file-style`, chip: `bg-file-style/15 text-file-style` },
    { text: `text-file-config`, chip: `bg-file-config/15 text-file-config` },
    { text: `text-file-data`, chip: `bg-file-data/15 text-file-data` },
    { text: `text-file-image`, chip: `bg-file-image/15 text-file-image` },
    { text: `text-file-doc`, chip: `bg-file-doc/15 text-file-doc` },
    { text: `text-file-shell`, chip: `bg-file-shell/15 text-file-shell` },
    { text: `text-file-archive`, chip: `bg-file-archive/15 text-file-archive` },
];

export const originHue = (id: string): OriginHue => {
    let hash = 0;
    for (let index = 0; index < id.length; index += 1) {
        hash = (hash * 31 + id.charCodeAt(index)) % 1_000_003;
    }
    return ORIGIN_HUES[hash % ORIGIN_HUES.length]!;
};

/** What an origin's chip says of itself, read out. */
export interface OriginChipFacts {
    readonly origin: string;
    readonly files: number;
    /** What a press does: stages its files, once they have landed (scheduledChip.ts) or now, or takes them back out. */
    readonly press: `schedule` | `light` | `clear`;
    /** The session still going, in a word. */
    readonly mark: string | undefined;
    /** What the chip gives the commit: a message being written, its session's name, or nothing. */
    readonly message: `drafting` | `names` | `none`;
}

// An origin chip's spoken name: what a press does, whose files and how many, whether the session is still going, and
// what the chip says about the commit message. Whole clauses, joined by punctuation, so none is a fragment of another.
export const originChipWords = ({ origin, files, press, mark, message }: OriginChipFacts): string => {
    const values = { origin, count: files };
    const does =
        press === `schedule`
            ? t(`workspace.reviewPanel.stageOnceLanded`, values)
            : press === `clear`
              ? t(`workspace.reviewPanel.unstageFrom`, values, files)
              : t(`workspace.reviewPanel.stageFrom`, values, files);
    const head = mark === undefined ? does : `${does}, ${mark}`;
    if (message === `none`) {
        return head;
    }
    return `${head}; ${message === `drafting` ? t(`workspace.reviewPanel.messageBeingWritten`) : t(`workspace.reviewPanel.namesTheCommit`)}`;
};

// Either carrier of a landing's message (the agent's card, or the review's origin record); same shape, one lookup.
type MessageCarrier = { readonly landedMessage?: LandedMessage } | undefined;

// A live card is the answer, message or none: it is written and pushed within seconds of the land, while the review
// refreshes only on demand, so a card whose message a newer land cleared must not fall back to the review's copy of the
// sentence it replaced (that is how one land's subject headed the next land's commit). Only an agent off the roster
// (archived) is read from the review, which keeps its sentence; undefined means nothing written yet.
export const landedMessage = (card: MessageCarrier, origin: MessageCarrier): LandedMessage | undefined =>
    card === undefined ? origin?.landedMessage : card.landedMessage;

// The commit message a landed message makes (landedCommitMessage), or undefined when nothing is written yet.
export const commitMessageOf = (landed: LandedMessage | undefined): string | undefined => (landed === undefined ? undefined : landedCommitMessage(landed));

// Formats milliseconds as seconds, or `Xm Ys` once past a minute.
const seconds = (ms: number): string => {
    const total = Math.round(ms / 1000);
    return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
};

// First clause of a refusal reason: cut at the em-dash vendors use to hang advice off the fact, or at the first
// sentence end.
const headline = (reason: string): string => {
    const dash = reason.indexOf(` — `);
    const head = (dash === -1 ? reason : reason.slice(0, dash)).trim();
    const stop = head.indexOf(`. `);
    return (stop === -1 ? head : head.slice(0, stop)).replace(/\.$/, ``).trim();
};

// One report row, split into columns (status glyph, elapsed, reason) rather than one run-on sentence.
export interface DraftReportRow {
    // Stable across ticks so the row doesn't re-key while its clock moves.
    readonly key: string;
    // A step status, or `reading`/`failed` for the two draft-level rows with no model of their own.
    readonly status: LandedMessageStep[`status`] | `reading` | `failed`;
    // What the model is called (providerCatalog.modelLabelFor); absent on the two draft-level rows.
    readonly model?: string;
    // What happened, in a few words: the reason's headline, or the phase.
    readonly detail?: string;
    // Time spent; absent for a skip, which spent none.
    readonly elapsed?: string;
    // The hover: the full model id and the time a step took, or a failure's whole reason. Absent where the row says it all.
    readonly tip?: TooltipValue;
}

const stepRow = (step: LandedMessageStep, index: number, now: number): DraftReportRow => {
    const model = modelLabelFor(step.provider, step.model);
    const elapsed =
        step.status === `asking`
            ? step.at === undefined
                ? undefined
                : seconds(Math.max(0, now - step.at))
            : step.ms === undefined
              ? undefined
              : seconds(step.ms);
    const detail =
        step.status === `asking`
            ? t(`workspace.changeOrigins.askingNow`)
            : step.status === `answered`
              ? t(`workspace.changeOrigins.wroteMessage`)
              : step.reason === undefined
                ? step.status === `skipped`
                    ? t(`workspace.changeOrigins.skippedRefused`)
                    : t(`workspace.changeOrigins.refusedLower`)
                : headline(step.reason);
    // The row already shows the model's name, the reason's headline and the time; the card adds the full model id.
    const phase =
        step.status === `asking`
            ? t(`workspace.changeOrigins.asking`)
            : step.status === `answered`
              ? t(`workspace.changeOrigins.answered`)
              : t(`workspace.changeOrigins.refused`);
    return {
        key: `${index}-${step.model}`,
        status: step.status,
        model,
        ...(detail === undefined ? {} : { detail }),
        ...(elapsed === undefined ? {} : { elapsed }),
        tip: { title: step.model, rows: [{ label: phase, value: elapsed ?? `` }] },
    };
};

// One row per step, newest last; empty when nothing was ever asked.
// A failed draft with no matching reason in its steps gets a closing row stating why.
export const draftReport = (draft: LandedMessageDraft | undefined, now: number): readonly DraftReportRow[] => {
    if (draft === undefined) {
        return [];
    }
    if (draft.steps.length === 0 && draft.outcome === undefined) {
        return [
            {
                key: `reading`,
                status: `reading`,
                detail: t(`workspace.changeOrigins.readingLandedDiff`),
            },
        ];
    }
    const rows = draft.steps.map((step, index) => stepRow(step, index, now));
    if (draft.outcome === `failed` && draft.reason !== undefined && !draft.steps.some((step) => step.reason === draft.reason)) {
        const closing = t(`workspace.changeOrigins.noMessageWritten`, { reason: draft.reason });
        return [...rows, { key: `failed`, status: `failed`, detail: closing, tip: draft.reason }];
    }
    return rows;
};

// What the commit box needs to decide its notice: which chip is lit, what it has to file, and box ownership.
export interface ChipMessageState {
    // Lit chip's name; undefined when no chip is lit.
    readonly label: string | undefined;
    // True for the "you" row, whose files have no agent-landed sentence.
    readonly yours: boolean;
    // What that chip would file, if anything exists yet.
    readonly message: string | undefined;
    // The full account of that message being drafted, when one exists (the roster's `landedMessageDraft`).
    readonly draft: LandedMessageDraft | undefined;
    // Box holds user-typed text (commitMessage's `boxIsYours`); the chip's message won't overwrite it.
    readonly boxIsYours: boolean;
}

// The model whose answer became the message, once one has.
const answeredModel = (draft: LandedMessageDraft | undefined): string | undefined => {
    const step = draft?.steps.findLast((candidate) => candidate.status === `answered`);
    return step === undefined ? undefined : modelLabelFor(step.provider, step.model);
};

// Notice explaining why the box didn't fill: ordered by what the user can act on (their own box, then a wait, then
// absence). Undefined when no chip is lit or the chip's message is already in the box.
export const chipMessageNotice = (state: ChipMessageState): string | undefined => {
    if (state.label === undefined) {
        return undefined;
    }
    if (state.yours) {
        return t(`workspace.changeOrigins.yourChangesNameIt`);
    }
    const running = draftRunning(state.draft);
    // Applies whether the message exists yet or is still being written; the box takes neither until cleared.
    if (state.boxIsYours && (state.message !== undefined || running)) {
        return t(`workspace.changeOrigins.keepingYourMessage`, { origin: state.label });
    }
    // The wait, naming the model being asked when there is one: this placeholder is the only place the box says who is
    // writing. It never names the origin (the lit chip under the box does), so every wording stays about one line: the
    // box sizes itself to its placeholder, and a long session title here would grow it for the instant between a
    // refusal and the next ask, then shrink it back. A draft that is written but whose message the review has not
    // picked up yet (the roster and the review are separate feeds) still reads as the wait, under the model that
    // answered, rather than flashing "none written" for the frames between them.
    const arriving = state.draft?.outcome === `written` && state.message === undefined;
    if (running || arriving) {
        const model = askingModel(state.draft) ?? (arriving ? answeredModel(state.draft) : undefined);
        return model === undefined ? t(`workspace.changeOrigins.writingMessage`) : t(`workspace.changeOrigins.modelWritingFor`, { model });
    }
    // No message exists and none is coming; the draft's own report row, if any, explains why.
    return state.message === undefined ? t(`workspace.changeOrigins.noMessageFor`, { origin: state.label }) : undefined;
};
