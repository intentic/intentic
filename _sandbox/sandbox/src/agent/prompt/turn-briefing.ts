import type { Role, TurnBriefingNoteId } from "@intentic/sandbox-contract/schemas/roles";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { SKILL_CATALOG_NOTE_TITLE } from "../../store/loaded-skills.js";
import { REPO_SYNC_NOTE_TITLE } from "../../workspace/layout/sync-repos.js";
import { SETUP_NOTICE_TITLE, STALE_NOTICE_TITLE } from "../../workspace/layout/workspace-setup.js";
import { HANDOFF_STATE_NOTE_TITLE } from "./handoff-state.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { CONTEXT_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE, SPAWN_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";

// Which of the sandbox's own preamble notes a card still wants. The card names ids; the notes themselves are titled
// prose written at a dozen sites, so this is the one place the two meet.

// Each id's titles, imported from the note's own definition rather than restated, so rewording a title moves both
// halves at once. A `Record` over the id union, so adding an id to the contract fails to compile until it is mapped.
export const BRIEFING_NOTE_TITLES: Record<TurnBriefingNoteId, readonly string[]> = {
    map: [WORKSPACE_MAP_NOTE_TITLE],
    context: [CONTEXT_NOTE_TITLE],
    skills: [SKILL_CATALOG_NOTE_TITLE],
    // The iq teaching note, removed with iq (2026-11-18); a saved card may still name it.
    search: [],
    delegation: [SPAWN_NOTE_TITLE],
    checks: [LANDING_CHECKS_NOTE_TITLE],
    // One switch over two notices: missing and behind are the same question asked of a workspace in two states.
    dependencies: [SETUP_NOTICE_TITLE, STALE_NOTICE_TITLE],
    repoSync: [REPO_SYNC_NOTE_TITLE],
    handoff: [HANDOFF_STATE_NOTE_TITLE],
};

export interface TurnBriefing {
    // Whether this turn's card still wants a given note, asked before composing an expensive one.
    readonly sends: (id: TurnBriefingNoteId) => boolean;
    // The same answer applied to an assembled list. Title-matched, so a note the card never named passes through
    // untouched — including every note that has no id here at all, which is how the non-negotiable ones stay.
    readonly keep: (notes: readonly TurnNote[]) => TurnNote[];
}

// Nothing dropped: an unpinned turn, a card with no briefing block, and a card that named nothing all read the same.
const FULL_BRIEFING: TurnBriefing = { sends: () => true, keep: (notes) => [...notes] };

// `without` is what the turn's harness profile does without (contract models/harness/harness-profile.ts `briefingOmit`), in the
// card's own vocabulary: the two lists are one filter, so a note either names is neither composed nor sent.
export const briefingOf = (card: Role | undefined, without: readonly TurnBriefingNoteId[] = []): TurnBriefing => {
    const omit = [...(card?.briefing?.omit ?? []), ...without];
    if (omit.length === 0) {
        return FULL_BRIEFING;
    }
    const dropped = new Set(omit);
    const droppedTitles = new Set(omit.flatMap((id) => BRIEFING_NOTE_TITLES[id]));
    return {
        sends: (id) => !dropped.has(id),
        keep: (notes) => notes.filter((note) => !droppedTitles.has(note.title)),
    };
};
