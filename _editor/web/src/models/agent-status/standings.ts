import type { BoardWhy } from "@intentic/sandbox-contract/schemas/agent-board";
import type { FailureKind } from "@intentic/sandbox-contract/policy/failure-codes";
import type { IconName, StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// HOW A CARD SAYS WHAT HOLDS IT, one row per reason: the corner's word, how its tag says it, and the one press that answers
// it. The web draws its cards from this table and so does the phone app, whose copy is generated from it
// (_editor/android-app/scripts/standings.mjs writes board/Standings.kt). The app's copy was kept by hand until 2026-12-28
// and missed two redesigns in a week: tags lost their pill and every waiting card took one amber press here, while the
// phone went on drawing a "Needs you" pill with nothing to press.
//
// That script runs this file with no install, so it imports types and `t` and nothing else.

/** How a tag (StatusBadge) says a word. `loud` lights its dot, for what waits on the reader, and a card wears one at most;
 *  `icon` is a glyph of the thing itself (a pause for a spent allowance), else the tone's own mark. */
export interface StandingTag {
    readonly variant: StatusVariant;
    readonly loud: boolean;
    readonly icon?: IconName;
}

/** The one press a waiting card carries (CardAsk). It never shrinks beside the card's facts, so it names what it opens
 *  ("What it needs") without a "see" in front. */
export interface StandingPress {
    readonly verb: () => string;
    /** The verb says the noun: "Answer" is only ever said of something asked, so the corner need not name it again and the
     *  press wears the tone instead. Not where the verb leaves the noun out: "See the request" never says a release is
     *  needed, nor "What blocked it" that the land conflicted (or that your edits did). */
    readonly says: boolean;
}

export interface StandingLook {
    /** The corner's word. Absent where it is worded by more than the reason: a failure by its kind (FAILURES), a land that
     *  broke by the sandbox's audience (vocabulary.ts `couldntLand`). Kept short: the chip is `shrink-0` beside the title. */
    readonly word?: () => string;
    readonly tag: StandingTag;
    readonly press?: StandingPress;
}

/** The reasons the daemon gives, and what a card says when it has none: that it goes by itself later, or has news. */
export type Reason = Exclude<BoardWhy, `none`> | `scheduled` | `new` | `updated`;

// Quiet for a spent allowance, and for messages booked to go: each waits on a clock rather than on the reader, and
// nothing is wrong and nothing is lost. A reason that needs the reader is the card's one lit tag; news is said quietly.
export const LIMIT_TAG = { variant: `neutral`, loud: false, icon: `pause` } as const satisfies StandingTag;
export const SCHEDULED_TAG = { variant: `neutral`, loud: false, icon: `clock` } as const satisfies StandingTag;
export const REASON_TAG = { variant: `warning`, loud: true } as const satisfies StandingTag;
export const UNREAD_TAG = { variant: `primary`, loud: false } as const satisfies StandingTag;

const WHAT_BLOCKED = { verb: () => t(`agents.agentStatus.seeWhatBlocked`), says: false } as const satisfies StandingPress;

export const STANDINGS = {
    // "Limit": the vendor's own word, not "allowance" which reads as jargon. One word, since every letter it takes comes
    // out of the title; the hovers that have room say "Usage limit" whole.
    limit: { word: () => t(`agents.agentStatus.limit`), tag: LIMIT_TAG },
    // The word the reader acts on ("send anyway"): "error" sent people hunting a fault.
    held: { word: () => t(`agents.agentStatus.held`), tag: REASON_TAG },
    plan: {
        word: () => t(`agents.agentStatus.approvalNeeded`),
        tag: REASON_TAG,
        press: { verb: () => t(`agents.agentStatus.reviewPlan`), says: true },
    },
    // Parked on a setup only the user can do. The verb names the work, since this press leads into a flow rather than a
    // one-press approval.
    capability: { word: () => t(`agents.agentStatus.setupNeeded`), tag: REASON_TAG, press: { verb: () => t(`agents.words.setUp`), says: true } },
    // Something the agent asked a person for that outlives the turn (a connection, a secret, reach, a tool): worded for
    // what the reader does, which is answer it where it is drawn.
    need: { word: () => t(`agents.agentStatus.needsYou`), tag: REASON_TAG, press: { verb: () => t(`agents.agentStatus.seeWhatItNeeds`), says: true } },
    // Waits for an exact list of addresses the owner named; the daemon refuses everybody else
    // (secrets/credential-gate.ts). The verb names the destination, not the action ("Release" would promise something the
    // reader may be unable to do).
    credential: {
        word: () => t(`agents.agentStatus.releaseNeeded`),
        tag: REASON_TAG,
        press: { verb: () => t(`agents.agentStatus.seeRequest`), says: false },
    },
    // "Question" alone: "Question for you" pushed a lane-width title onto a second line, and the Answer press beside it
    // already says whose it is. The chat's waiting bar, which has the room, keeps it whole.
    question: { word: () => t(`agents.agentStatus.question`), tag: REASON_TAG, press: { verb: () => t(`ui.action.answer`), says: true } },
    // "Permission" alone, not "Approval needed" (a plan's word) or "Permission needed" (too long at the card's lane width).
    permission: { word: () => t(`agents.agentStatus.permission`), tag: REASON_TAG, press: { verb: () => t(`ui.action.approve`), says: true } },
    // The verb names the report, not the fix: where the agent can make the fix, its own button takes the press's place
    // (AgentCard `answeredHere`).
    conflict: { word: () => t(`agents.agentStatus.landConflict`), tag: REASON_TAG, press: WHAT_BLOCKED },
    // The same refused land where only the reader's own uncommitted edits stand in it: the half they can act on, where
    // "Land conflict" read as the agent's problem.
    edits: { word: () => t(`agents.agentStatus.edits`), tag: REASON_TAG, press: WHAT_BLOCKED },
    // What its last turn's closing words asked, or left for a person to do (AgentSummary.leftOpen). What it asked is read
    // in the chat (ChatLeftOpen).
    leftOpen: { word: () => t(`agents.agentStatus.needsYou`), tag: REASON_TAG, press: { verb: () => t(`ui.action.answer`), says: true } },
    couldntLand: { tag: REASON_TAG },
    // Its own short word, since a chip beside the name has no room for "Waiting for input": the readout says that, with
    // the clock.
    needsInput: { word: () => t(`agents.agentStatus.needsInput`), tag: REASON_TAG },
    failure: { tag: REASON_TAG },
    error: { word: () => t(`agents.agentStatus.error`), tag: REASON_TAG },
    // The turn didn't fail or finish, its daemon went away. Sending a message starts a fresh turn on the same session.
    interrupted: { word: () => t(`agents.agentStatus.interrupted`), tag: REASON_TAG },
    // The user's own decision, so the chip reports it rather than addressing them ("Stopped", not "Stopped by you").
    // `stopping` is the same ending a beat earlier, in the tense it's actually in: still unwinding.
    stopping: { word: () => t(`agents.agentStatus.stopping2`), tag: REASON_TAG },
    stopped: { word: () => t(`agents.agentStatus.stopped`), tag: REASON_TAG },
    waitingOn: { word: () => t(`agents.agentStatus.waitingOn`), tag: REASON_TAG },
    scheduled: { word: () => t(`chat.chatHeld.scheduled`), tag: SCHEDULED_TAG },
    new: { word: () => t(`agents.words.new`), tag: UNREAD_TAG },
    updated: { word: () => t(`agents.agentStatus.updated`), tag: UNREAD_TAG },
} as const satisfies Record<Reason, StandingLook>;

/** How a kind of failure is said: in the corner's short word, and in the line a provider's words are led by. */
export interface FailureLook {
    readonly word: () => string;
    /** A warning has none: its own words are its line. */
    readonly line?: () => string;
}

export const FAILURES = {
    access: { word: () => t(`agents.agentStatus.noAccess`), line: () => t(`chat.failure.access`) },
    signedOut: { word: () => t(`agents.agentStatus.signedOut`), line: () => t(`chat.failure.signedOut`) },
    key: { word: () => t(`agents.agentStatus.keyRefused`), line: () => t(`chat.failure.key`) },
    outage: { word: () => t(`agents.agentStatus.providerDown`), line: () => t(`chat.failure.outage`) },
    model: { word: () => t(`agents.agentStatus.modelUnavailable`), line: () => t(`chat.failure.model`) },
    settings: { word: () => t(`agents.agentStatus.settingsRefused`), line: () => t(`chat.failure.settings`) },
    contextFull: { word: () => t(`agents.agentStatus.contextFull`), line: () => t(`chat.failure.contextFull`) },
    update: { word: () => t(`agents.agentStatus.updateNeeded`), line: () => t(`chat.failure.update`) },
    flagged: { word: () => t(`agents.agentStatus.flagged`), line: () => t(`chat.failure.flagged`) },
    limit: { word: () => t(`agents.agentStatus.usageLimit`), line: () => t(`chat.failure.limit`) },
    privacy: { word: () => t(`agents.agentStatus.privacyHold`), line: () => t(`chat.failure.privacy`) },
    held: { word: () => t(`agents.agentStatus.held`), line: () => t(`chat.failure.held`) },
    cutShort: { word: () => t(`agents.agentStatus.cutShort`), line: () => t(`chat.failure.cutShort`) },
    command: { word: () => t(`agents.agentStatus.unknownCommand`), line: () => t(`chat.failure.command`) },
    advisory: { word: () => t(`agents.agentStatus.warned`) },
} as const satisfies Record<FailureKind, FailureLook>;
