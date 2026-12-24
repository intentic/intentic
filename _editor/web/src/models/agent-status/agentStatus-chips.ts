import type { IconName, StatusVariant, Tip } from "@intentic/ui";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { formatWhen } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../workbench/views/vocabulary";
import { accountName } from "../providers/accountName";
import { attentionReason, endingReason, landFailure } from "./agentStatus-attention";
import { failureKind, failureTone, failureWord } from "./agentStatus-failure";
import { failureView } from "./failureView";
import { movingTitle } from "./agentStatus-clock";
import { laneOf } from "./agentStatus-lanes";
import { agentDisplayTitle } from "./agentStatus-meta";
import { type AgentStanding, limited, memoryHeld, turnInFlight, watching } from "./agentStatus-standing";

// The card without what its last turn left for a person: a follow-up it named (`leftOpen`), something it asked for
// (`need`), or a child's stop the daemon lifted it for (`board`). They keep it in Attention, but its own turn ended and
// its work is all in, so they say nothing about the files it landed.
const withoutFollowUps = (agent: AgentStanding): AgentStanding => ({
    ...agent,
    board: undefined,
    attention: { ...agent.attention, leftOpen: false, need: false },
});

// One bit, "more of this session's work is to come", for surfaces that name an agent by its output rather than itself
// (the Changes panel's From legend). Read off the board's own lane, except that a card in Attention only for a follow-up
// counts as done here (2026-12-22): the dot used to call landed work unfinished for a "left open" line in the chat. A
// static dot, not the running spinner or a per-status icon: this is a filter control, and a chip per landed session would
// make the legend the busiest thing on the panel. `undefined` agent means it left the roster (archived or retired), which
// counts as finished. `provider` is whose account a booked move goes to.
export const unfinishedMark = (card: (AgentStanding & { readonly provider?: AgentProvider }) | undefined): { dot: string; label: string } | undefined => {
    if (card === undefined) {
        return undefined;
    }
    const agent = laneOf(card) === `attention` ? withoutFollowUps(card) : card;
    const lane = laneOf(agent);
    if (lane === `finished`) {
        return undefined;
    }
    return lane === `active`
        ? { dot: `bg-link ring-2 ring-link/30`, label: activeLabel(agent, card.provider) }
        : /* Named by the same reason the board's chip wears — including the bare `awaiting` this used to name
           * for itself. That fallback was the only place in the app that said something for a turn parked with
           * no flag raised, which is why it read as this mark's own quirk rather than as the hole it was; it
           * belongs to `attentionReason`, where every surface gets it. Kept here as a runtime floor for the
           * same reason STATUS_META keeps its `??`: a lane is decided by a status off an untyped wire, so a
           * build one version behind can be handed a standing it has no word for, and a chip reading
           * `undefined` in a legend is worse than one reading the plainest true thing. */
          { dot: `bg-primary-500`, label: attentionReason(agent) ?? t(`agents.agentStatus.waitingOn`) };
};

// "Working" would be wrong for the three Active cards that aren't: one is waiting on the world, one on a spent
// allowance's reset, one is being carried to another account. All restart themselves, so the label says which kind of
// unfinished rather than claiming work.
const activeLabel = (agent: AgentStanding, provider: AgentProvider | undefined): string => {
    const next = agent.next;
    // A booked move names its destination.
    if (next?.kind === `rerun`) {
        return next.onto === undefined ? t(`agents.agentCard.resendBooked`) : movingTitle(provider === undefined ? undefined : accountName(provider, next.onto));
    }
    if (turnInFlight(agent)) {
        return t(`agents.agentStatus.stillWorking`);
    }
    if (watching(agent)) {
        return t(`agents.agentStatus.waitingOnCondition`);
    }
    // Nothing running and something set to go: scheduled, the word its corner wears, never "still working".
    return next === undefined ? t(`agents.agentStatus.stillWorking`) : t(`chat.chatHeld.scheduled`);
};

// "New" (never opened) vs. "Updated" (opened, then worked on since); the marker lives on the daemon entry so
// opening it anywhere clears it everywhere. `seenAt` is returned raw for the caller to format; this module owns no
// clock.
const unreadBadge = (agent: { unread: boolean; seenAt?: number }): { label: string; seenAt?: number } | undefined =>
    !agent.unread
        ? undefined
        : agent.seenAt === undefined
          ? { label: t(`agents.words.new`) }
          : { label: t(`agents.agentStatus.updated`), seenAt: agent.seenAt };

// A CARD'S CORNER IS A WORD, NOT A GLYPH, AND THE SAME WORD EVERYWHERE. "Usage limit" and "Stopped" are what the
// reader needs; a triangle in the corner names neither, and the rail and the board each used to decide the word, the
// tint and the seat for themselves. This decides all three once: what it says, how its tag says it, and (by returning
// nothing) when the resting status glyph may have the corner back.
export interface StandingChip {
    readonly label: string;
    // How its tag (StatusBadge) says it. `loud` lights its dot, for what waits on the reader, and a card wears one at most;
    // `icon` is a glyph of the thing itself (a pause for a spent allowance), else the tone's own mark.
    readonly variant: StatusVariant;
    readonly loud: boolean;
    readonly icon?: IconName;
    // When the reader last opened it, raw, for a host with a clock to phrase; absent on every reason chip.
    readonly seenAt?: number;
    // What the one word stands for, where it stands for more than itself: when a scheduled card's messages go, or the
    // words a failure the word names came with (cardFailure).
    readonly hint?: Tip;
}

// Quiet for a spent allowance, and for messages booked to go: each waits on a clock rather than on the reader, and
// nothing is wrong and nothing is lost. A reason that needs the reader is the card's one lit tag; news is said quietly.
const LIMIT_TAG = { variant: `neutral`, loud: false, icon: `pause` } as const;
const SCHEDULED_TAG = { variant: `neutral`, loud: false, icon: `clock` } as const;
const REASON_TAG = { variant: `warning`, loud: true } as const;
const UNREAD_TAG = { variant: `primary`, loud: false } as const;

export const standingChip = (
    agent: AgentStanding & { readonly unread: boolean; readonly seenAt?: number },
    titleOf?: (conversationId: string) => string | undefined,
): StandingChip | undefined => {
    const reason = attentionReason(agent);
    if (reason !== undefined) {
        // A word naming the failure the card ended on opens what it came with, the same card the body's line raises.
        const failure = cardFailure(agent);
        const chip = { label: reason, ...(limited(agent) ? LIMIT_TAG : REASON_TAG) };
        return failure?.title === reason ? { ...chip, hint: failure.tip } : chip;
    }
    // When it goes by itself outranks news: it is what a card that looks idle is waiting for. One word in the corner,
    // which a title shares the row with; when it goes is the word's hover.
    const scheduled = scheduledWhen(agent, titleOf);
    if (scheduled !== undefined) {
        return {
            label: t(`chat.chatHeld.scheduled`),
            ...SCHEDULED_TAG,
            hint: { title: t(`chat.chatHeld.scheduled`), rows: [{ label: t(`chat.composerIntent.sendsAt`), value: scheduled }] },
        };
    }
    // Never both at once: "needs you" outranks "there is news".
    const badge = unreadBadge(agent);
    if (badge === undefined) {
        return undefined;
    }
    return { label: badge.label, ...UNREAD_TAG, ...(badge.seenAt === undefined ? {} : { seenAt: badge.seenAt }) };
};

// When a conversation's booked messages go, as its card's corner says on hover: "Tue 09:00", or "After <agent> lands"
// for work waiting on another agent's land, that agent named by its card when one does (`titleOf`). Undefined for a
// conversation nothing is booked on.
const scheduledWhen = (agent: Pick<AgentStanding, "next">, titleOf?: (conversationId: string) => string | undefined): string | undefined => {
    const next = agent.next;
    if (next?.kind === `land`) {
        const title = titleOf?.(next.after) ?? t(`chat.sendLater.anotherAgent`);
        return next.turn === true ? t(`chat.sendLater.afterTurn`, { title }) : t(`chat.sendLater.afterLands`, { title });
    }
    return next?.kind === `send` ? formatWhen(next.at) : undefined;
};

// Children a family chip's hover names before counting the rest.
const CALLS_NAMED = 3;

// The corner a card wears for the children calling the reader through it (callsOwner): the one child's own word, or how
// many call, said as an ask (a spent allowance's quiet tag when that is all they stopped on); its hover names them,
// one row each: what stopped it, and which child it is.
// The card's own reason outranks it, since that is the ask the card's own presses answer (AgentCard), and it outranks
// the card's unread mark, as any reason does.
export type FamilyChip = StandingChip & { readonly hint: Tip };
export const familyChip = (calls: readonly (AgentStanding & { readonly title?: string })[]): FamilyChip | undefined => {
    const first = calls[0];
    if (first === undefined) {
        return undefined;
    }
    const why = (child: AgentStanding): string => attentionReason(child) ?? t(`shared.needs`);
    const rest = calls.length - CALLS_NAMED;
    return {
        label: calls.length === 1 ? why(first) : t(`agents.childRows.needYou`, { count: calls.length }, calls.length),
        ...(calls.every(limited) ? LIMIT_TAG : REASON_TAG),
        hint: {
            title: t(`agents.words.childAgents`),
            rows: calls.slice(0, CALLS_NAMED).map((child) => ({ label: why(child), value: agentDisplayTitle(child) })),
            note: rest > 0 ? t(`agents.childRows.callsMore`, { count: rest }) : undefined,
        },
    };
};

// WHAT A CARD SAYS OF THE FAILURE IT ENDED ON. The corner already names the kind (attentionReason), so the body spends
// one line on the gist and keeps the rest for a hover: a red paragraph of the provider's English, clamped at two lines
// beside the corner's "Error", said the same thing twice and neither time what the reader could do. The line is the
// chat's line for the same failure (failureView): the sandbox's own sentence where it worded it, else this build's line
// for the failure's kind, never the provider's words, which the hover keeps whole under the kind. Before 2026-10-20 the
// line was the first sentence of the provider's words, the one place a raw headline outlived the chat's. A spent
// allowance and a memory hold draw none: nothing failed, and the corner and the clock say all there is.
export interface CardFailure {
    // The kind, in the corner's word: the hover's headline.
    readonly title: string;
    // The line at rest: the failure's own line, as the chat says it.
    readonly gist: string;
    // The glyph's ink and the hover's dot: a fault, or a refusal to decide about.
    readonly tone: `danger` | `warning`;
    // The hover: the kind, and the words whole.
    readonly tip: Tip;
}

const capitalised = (words: string): string => `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}`;

export const cardFailure = (agent: AgentStanding): CardFailure | undefined => {
    // A land that broke, in the reader's words rather than git's (landFailure): the command it ran is no instruction to
    // them. The corner says it couldn't land unless an ask outranks that, and only then does the line say so too.
    const land = landFailure(agent);
    if (land !== undefined) {
        const title = useVocabulary().value.couldntLand;
        const gist = attentionReason(agent) === title ? capitalised(land) : t(`agents.agentStatus.couldntLand`, { reason: land });
        return { title, gist, tone: `danger`, tip: { title, tone: `danger`, quote: capitalised(land) } };
    }
    const words = agent.failure?.trim();
    if (words === undefined || words === `` || limited(agent) || memoryHeld(agent)) {
        return undefined;
    }
    const kind = failureKind(agent);
    const title = kind === undefined ? (endingReason(agent.status) ?? t(`agents.agentStatus.error`)) : failureWord(kind);
    const tone = failureTone(kind);
    const gist = failureView({ message: words, error: agent.failureCode, own: agent.failureOwn }).line.replace(/\.$/u, ``);
    return { title, gist, tone, tip: { title, tone, quote: words } };
};

/** The line a card's body spends on how its last turn ended: a failure in its tone, or the move that answered one. */
export interface CardLine {
    readonly gist: string;
    readonly tip: Tip;
    readonly icon: IconName;
    // The glyph's ink; the line itself stays in the card's own.
    readonly ink: string;
    // The refusal it stood for no longer stands: the corner asks nothing for it (cardMoved).
    readonly moved?: true;
}

// What the card's body line needs of the card beyond its standing: which provider and account it runs on now.
type CardAgent = AgentStanding & { readonly provider: AgentProvider; readonly account?: string | undefined };

/** The account the card runs on now, as the caller judged it: its name, and whether it can serve a turn. */
export interface ServingAccount {
    readonly label: string;
    readonly serves: boolean;
}

// A REFUSAL A MOVE ALREADY ANSWERED. The provider refused an account for access, and the conversation now runs on another
// account of the same provider that can serve: the sandbox moved it there, or a person picked it. Until its next turn
// clears the failure, the card says where it went in the refusal's place, rather than "No access" over a fix already made
// (2026-10-28). The refused account's own access coming back is found only by a turn that then runs, which clears the
// failure first, so an account that can serve here is one the conversation moved to. Whether it serves is the caller's
// to judge (features/agents/board/cards/cardServingAccount.ts), since this layer may not read the account verdicts.
const cardMoved = (agent: CardAgent, serving: ServingAccount | undefined): CardLine | undefined => {
    const words = agent.failure?.trim();
    if (failureKind(agent) !== `access` || agent.account === undefined || words === undefined || serving?.serves !== true) {
        return undefined;
    }
    // The hover says what it moved past: the refusal's kind, over the provider's own words.
    const tip = { title: failureWord(`access`), quote: words };
    return { gist: t(`agents.agentStatus.movedTo`, { account: serving.label }), tip, icon: `arrow-right`, ink: `text-subtle`, moved: true };
};

/** The card's line: the move that answered a refusal (cardMoved), else the failure it ended on (cardFailure). */
export const cardLine = (agent: CardAgent, serving: ServingAccount | undefined): CardLine | undefined => {
    const moved = cardMoved(agent, serving);
    if (moved !== undefined) {
        return moved;
    }
    const failure = cardFailure(agent);
    if (failure === undefined) {
        return undefined;
    }
    const danger = failure.tone === `danger`;
    return { gist: failure.gist, tip: failure.tip, icon: danger ? `exclamation-circle` : `exclamation-triangle`, ink: danger ? `text-danger` : `text-warning` };
};
