import { TURN_CHECKS_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import type { IconName, Tone } from "@intentic/ui";
import { isArrival, isNews, type NoticeTier } from "../../../../models/conversations/transcript/noticeLayout";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";

/* HOW A NOTICE ROW LOOKS: its glyph, and the colour a runtime's own notice is drawn in (ChatMessageView's meta row). */

// A notice the runtime's own extension or loop said (sandbox-contract events/agent-ui.ts): its level's glyph and colour.
// An info line is as quiet as any notice; only a warning or an error is drawn louder.
export const AGENT_NOTICE_LOOK = {
    info: { icon: `info-circle`, tone: `neutral` },
    warning: { icon: `exclamation-triangle`, tone: `warning` },
    error: { icon: `exclamation-circle`, tone: `danger` },
} as const satisfies Readonly<Record<string, { icon: IconName; tone: Tone }>>;

/** A home conversation going on in a fresh session (sandbox-notice.ts `freshStart`): drawn across the column as a
 *  divider (NoticeFreshStart), not as one more line down its edge, since the model's memory starts over there. */
export const isFreshStart = (message: ChatMessage): boolean => message.role === `notice` && message.noticeCode?.code === `freshStart`;

/** What a notice is drawn as where the column laid it out, and by what it is where no column did: one line of the meta lane
 *  (`line`), an arrival's card, news on the owner's edge, or a turn's failure strip. */
export const noticeShape = (message: ChatMessage, tier: NoticeTier | undefined): "line" | "arrival" | "news" | "strip" => {
    if (tier === `strip` || tier === `arrival` || tier === `news`) {
        return tier;
    }
    if (tier !== undefined) {
        return `line`;
    }
    return isNews(message) ? `news` : isArrival(message) ? `arrival` : `line`;
};

/** The repositories' end-of-turn checks said back to the agent: their own glyph, a line that names itself, and the
 *  findings the agent was told one press away. */
export const isTurnChecks = (message: ChatMessage): boolean => message.agentNotice?.source === TURN_CHECKS_SOURCE;

/** The row's glyph: the end-of-turn checks', a runtime notice's level, the board's own watch glyph, an
 *  answered need, another conversation, a child reporting back, or a move to another account. */
export const noticeIconOf = (message: ChatMessage): IconName => {
    if (isTurnChecks(message)) {
        return `list-check`;
    }
    if (message.agentNotice !== undefined) {
        return AGENT_NOTICE_LOOK[message.agentNotice.level].icon;
    }
    if (message.watchWake !== undefined) {
        return message.watchWake.outcome === `due` ? `clock` : `eye`;
    }
    // An answered need: the same glyph as its card, so the two read as one thread.
    if (message.needWake !== undefined) {
        return message.needWake.outcome === `met` ? `check-circle` : `times`;
    }
    if (message.agentWords !== undefined) {
        return message.agentWords.kind === `peer` ? `comments` : `users`;
    }
    // The conversation went on elsewhere: the sandbox moved it to another account, or a person switched it in the composer.
    if (message.noticeCode?.code === `accountMoved` || message.switched === true) {
        return `arrow-right`;
    }
    return `info-circle`;
};
