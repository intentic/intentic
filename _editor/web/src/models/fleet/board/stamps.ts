import type { TurnProof } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { CHECK_KINDS, type CheckKind } from "../freshKinds";
import type { CheckMarker } from "../freshSession";

// WHAT VOUCHES FOR A CARD'S WORK, as stamps: one per check that actually ran on it, side by side in the card's corner
// (CardStamps.vue). Each stamp is a badge whose cut-out symbol says its kind (StampBadge.vue) and whose ink says how
// the check came out. A mark beside the badge means the stamp needs you: the number of open findings, or `!` for a
// failure. A stamp with nothing beside it needs nothing.
// A check that never ran leaves no stamp, and that includes the agent's own check, so a card nobody checked has an
// empty corner. Pure functions over plain data, so the board's card and the rail's row get the same stamps.

// The agent's own check, the command it ran after its last edit, is `self`. It comes before every kind a fresh session
// can run (freshKinds.CHECK_KINDS), which keep the contract's order. That makes the order fixed, so a stamp is in the
// same place on every card.
export type StampKind = `self` | CheckKind;
const STAMP_KINDS: readonly StampKind[] = [`self`, ...CHECK_KINDS];

// How the check came out:
//   passed    the agent's check passed after its last edit, or a review found nothing (or every finding was fixed or
//             set aside)
//   findings  a review left findings open (`open` says how many)
//   failed    the agent's own last check failed, or a fresh session's check stopped before it answered
//   running   a fresh session is checking it now
//   done      a check answered in prose: it ran, and its verdict is in its chat
export type StampOutcome = `passed` | `findings` | `failed` | `running` | `done`;

export interface Stamp {
    readonly kind: StampKind;
    readonly outcome: StampOutcome;
    // Findings reported and how many are still open, for a review.
    readonly findings?: number | undefined;
    readonly open?: number | undefined;
    // The work changed after the check began, so the stamp is about an older version of it.
    readonly stale: boolean;
    // The conversation a check ran in, and whether that was the card's own chat (a typed /code-review). Absent on the
    // agent's own check, which is the card's own turn.
    readonly by?: string | undefined;
    readonly own?: boolean | undefined;
    // The agent's own check: the command that spoke, so a targeted test is never read as the whole suite, and the
    // rendered files it changed without looking at them.
    readonly check?: string | undefined;
    readonly unviewed?: number | undefined;
}

// The agent's own check (AgentSummary.proof, read off the checks the last turn chose to run after its last edit) is
// stamped only when its outcome is known. A turn that changed code and ran nothing leaves no stamp: a dashed variant of a
// passing glyph was a difference nobody could read.
const selfStamp = (proof: TurnProof | undefined): Stamp | undefined =>
    proof?.verification !== `verified` && proof?.verification !== `failing`
        ? undefined
        : { kind: `self`, outcome: proof.verification === `verified` ? `passed` : `failed`, stale: false, check: proof.check, unviewed: proof.unviewed || undefined };

const checkStamp = (check: CheckMarker): Stamp => {
    const open = check.state === `findings` ? (check.open ?? check.findings ?? 0) : undefined;
    const outcome: StampOutcome = check.state === `clean` || open === 0 ? `passed` : check.state;
    return { kind: check.kind, outcome, stale: check.stale, by: check.by, own: check.own, findings: check.findings, open };
};

export const stampsOf = (proof: TurnProof | undefined, checks: readonly CheckMarker[]): Stamp[] => {
    const self = selfStamp(proof);
    return [...(self === undefined ? [] : [self]), ...checks.map(checkStamp)].toSorted(
        (a, b) => STAMP_KINDS.indexOf(a.kind) - STAMP_KINDS.indexOf(b.kind),
    );
};

// Whether a stamp asks for the reader: a failure, or findings still open. A stale stamp asks for nothing, since the
// work it judged has moved on (its hover offers to run it again).
const stampNeedsYou = (stamp: Stamp): boolean => !stamp.stale && (stamp.outcome === `failed` || stamp.outcome === `findings`);

// The mark beside the badge: what needs you, or nothing. The count is capped at 9+ so the corner keeps its width.
export const stampMark = (stamp: Stamp): string | undefined => {
    if (!stampNeedsYou(stamp)) {
        return undefined;
    }
    if (stamp.outcome === `failed`) {
        return `!`;
    }
    const open = stamp.open ?? 0;
    return open > 9 ? `9+` : String(open);
};

// The badge's ink. A failure or open findings keep their tone even on a receipt. A pass is green on a live card and
// quiet on a receipt, where it is history. A stale stamp is quiet everywhere. A prose answer is plain ink, because
// green would claim a verdict it never gave.
export const stampTone = (stamp: Stamp, quiet: boolean): string => {
    if (stamp.outcome === `running`) {
        return `text-link`;
    }
    if (stamp.stale) {
        return `text-faint`;
    }
    if (stamp.outcome === `failed`) {
        return `text-danger`;
    }
    if (stamp.outcome === `findings`) {
        return `text-warning`;
    }
    if (stamp.outcome === `passed`) {
        return quiet ? `text-faint` : `text-success`;
    }
    return quiet ? `text-faint` : `text-muted`;
};

// The stamps a corner can show at once. When there are more, the ones that need you are kept first, the rest fold
// into a "+N", and the kept ones stay in their fixed order.
export interface FoldedStamps {
    readonly shown: Stamp[];
    readonly folded: number;
}
export const foldStamps = (stamps: readonly Stamp[], max: number): FoldedStamps => {
    if (stamps.length <= max) {
        return { shown: [...stamps], folded: 0 };
    }
    const kept = new Set([...stamps.filter(stampNeedsYou), ...stamps.filter((stamp) => !stampNeedsYou(stamp))].slice(0, max));
    return { shown: stamps.filter((stamp) => kept.has(stamp)), folded: stamps.length - kept.size };
};

// ONE STAMP IN WORDS, for the card a pointer opens on the rail (CardStamps) and the board's peek (CardPeek) alike.
export const stampName = (stamp: Stamp): string => (stamp.kind === `self` ? t(`agents.stamps.self`) : t(`agents.freshSession.kind.${stamp.kind}`));

// How it came out, in the words after the kind's name.
export const stampState = (stamp: Stamp): string => {
    if (stamp.kind === `self`) {
        return t(`agents.stamps.selfState.${stamp.outcome === `passed` ? `passed` : `failed`}`);
    }
    if (stamp.outcome === `findings`) {
        const count = stamp.findings ?? 0;
        const open = stamp.open ?? count;
        return open < count ? t(`agents.stamps.state.someOpen`, { open, count }) : t(`agents.stamps.state.findings`, { count }, count);
    }
    if (stamp.outcome === `passed` && (stamp.findings ?? 0) > 0) {
        return t(`agents.stamps.state.handled`, { count: stamp.findings ?? 0 }, stamp.findings ?? 0);
    }
    return t(`agents.stamps.state.${stamp.outcome}`);
};

// Where it ran: a fresh session that saw only the work, or the agent's own chat, which had read how the work was made.
// The agent's own check says nothing here: its name already says who ran it.
export const stampWhere = (stamp: Stamp): string | undefined => {
    if (stamp.kind === `self`) {
        return undefined;
    }
    return stamp.own === true ? t(`agents.stamps.whereOwn`) : t(`agents.stamps.whereFresh`);
};

export const stampUnviewed = (stamp: Stamp): string | undefined =>
    stamp.unviewed === undefined ? undefined : t(`agents.stamps.unviewed`, { count: stamp.unviewed }, stamp.unviewed);
