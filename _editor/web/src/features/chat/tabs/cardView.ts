import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { type StandingChip, standingChip } from "../../../models/agent-status/agentStatus-chips";
import { waitGlyph } from "../../../models/agent-status/agentStatus-clock";
import { activityLine } from "../../../models/agent-status/agentStatus-meta";
import { endingByHand, turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { type CardLead, cardLead } from "../../../models/agent-status/cardLead";
import { sessionKind } from "../../../models/agent-status/sessionKind";
import type { Stamp } from "../../../models/fleet/board/stamps";
import { cardStampsOf } from "../../../models/fleet/board/useCardStamps";
import { type ReachLine, reachLine } from "../../../models/fleet/board/reachLine";
import { type CacheCooling, cacheCooling, type WarmMark, warmMark } from "../../../models/fleet/promptCache";
import { snapshotFingerprint } from "../../../models/fleet/useAgents-registry";
import { fleet, type FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { isArchived, originOf } from "./tabs";
import { statusLookOf } from "./statusLook";
import { t } from "@intentic/ui/i18n";

// Everything a rail row is handed that isn't a primitive, derived in one place per card. Kept apart from the list
// that draws it because a row compares its props by identity: the rule that decides when a card's facts are the SAME
// facts is what stops a pass over the lane from redrawing every row in it, and it is worth reading on its own.

export interface OpenChat {
    readonly conversation: Conversation;
    readonly agent: FleetAgent | undefined;
}

export interface CardView {
    // How it stands, the mark the row starts with (cardLead.ts), decided as its board card's is.
    readonly lead: CardLead;
    readonly chip: StandingChip | undefined;
    // When the turn in flight started, drawn as its running time. What it is doing (liveOf's `text`) stays out: it changes
    // every few seconds, and a card's view that held it redrew the row each time for words the row never drew.
    readonly since: number | undefined;
    readonly model: string | undefined;
    // The board's cooling chip at rail width: the glyph and its sentence, without the countdown, since a second clock
    // beside the title would read as the turn's own.
    readonly cooling: CacheCooling | undefined;
    // A hold on the cache outranks the cooling glyph; the open chat's status bar is where it is changed.
    readonly warm: WarmMark | undefined;
    // What vouches for its work, the board card's stamps (stamps.ts): plain data like everything here.
    readonly stamps: Stamp[];
    // Where its last turn put its work besides its branch (reachLine.ts), the board card's line at rail width.
    readonly reach: ReachLine | undefined;
    readonly meta: boolean;
}

// Model label as the pickers show it, undefined while no model is recorded yet. `activeModel` is what last ran, as its
// runtime reported it; `sentModel` what the last turn went out under, for a runtime that reports none; `model` is what
// the composer would send next, which is only the answer before anything was sent: a pick made while a reply runs
// applies from the next message, so the card must not claim it answers the one in flight.
const recordedModel = (entry: OpenChat): string | undefined => {
    const { agent, conversation } = entry;
    const provider = agent?.provider ?? conversation.selection.provider.value;
    const model = agent?.model ?? conversation.activeModel.value ?? conversation.selection.sentModel.value ?? conversation.selection.model.value;
    return model !== null && model !== `` ? modelLabelFor(provider, model) : undefined;
};

// The card's own model line, shortened as a chip draws it (shortModelLabel); modelOrProvider keeps the full name.
const shortRecordedModel = (entry: OpenChat): string | undefined => {
    const model = recordedModel(entry);
    return model === undefined ? undefined : shortModelLabel(model);
};

// What tells a chat apart from another of the same title: the model it runs on, else at least its provider, since the
// identity tile wears no provider's mark.
export const modelOrProvider = (entry: OpenChat): string =>
    recordedModel(entry) ?? providerLabel(entry.agent?.provider ?? entry.conversation.selection.provider.value);

// Live-line text prefers the registry's activity frames (richer); falls back to the conversation's own streaming state
// so a working card stays findable even when the fleet join is cold.
export const liveOf = (entry: OpenChat): { readonly text: string; readonly since: number | undefined } | undefined => {
    const { agent, conversation } = entry;
    // Ended by a person and only unwinding: the corner's glyph already says how, and a working line under a clock still
    // counting would say the Stop had not taken.
    if ((agent !== undefined && endingByHand(agent)) || conversation.turn.ending.value !== undefined) {
        return undefined;
    }
    if (agent !== undefined && turnInFlight(agent)) {
        return { text: activityLine(agent) ?? t(`ui.status.working`), since: agent.startedAt };
    }
    if (conversation.turn.streaming.value) {
        // On the sandbox's clock the rail counts against (sandboxClock.ts): a turn attached to already is, one this browser
        // sent is put on it.
        const since = conversation.turn.turnStartedAt.value;
        const onSandbox = since === undefined || conversation.turn.turnOnSandboxClock.value ? since : sandboxNow(since);
        return { text: t(`ui.status.working`), since: onSandbox };
    }
    return undefined;
};

// What opened a run a person did not, where the row says it no other way: an automation's wears its own mark (OriginMark).
const OPENERS: ReadonlySet<string> = new Set([`home`, `fixer`, `extension`]);

// Agent standing when fleet-carded, else the conversation's own status, by the same reading the chat's header draws
// (statusLook.ts).
const leadOf = (entry: OpenChat, now: number): CardLead => {
    const { agent, conversation } = entry;
    const look = statusLookOf(conversation, agent);
    const standing = { icon: look.name, spin: look.spin, label: look.label, class: look.ink };
    if (agent === undefined) {
        return liveOf(entry) === undefined ? { kind: `mark`, ...standing } : { kind: `live` };
    }
    const kind = sessionKind(agent);
    return cardLead({
        agent,
        standing,
        waits: agent.archivedAt === undefined ? waitGlyph(agent, now) : undefined,
        opener: OPENERS.has(kind.name) ? kind.icon : undefined,
        quiet: false,
    });
};

// Whether the row has marks to show beside its title; a fresh draft has no numbers, marks or model, so it's asked per card
// rather than assumed. The standing is not counted here: it starts the row, and nor is a draft,
// whose pencil wears the corner too (UnsentMark).
const hasMeta = (entry: OpenChat, reach: ReachLine | undefined): boolean =>
    reach !== undefined ||
    (entry.agent !== undefined && entry.agent.updatedAt > 0) ||
    originOf(entry.conversation) !== undefined ||
    isArchived(entry.conversation) ||
    recordedModel(entry) !== undefined;

export interface CardViews {
    /** This card's view model, the held one when its fields are value-equal to the last pass. */
    readonly of: (entry: OpenChat, now: number) => CardView;
    /** Drops every card no longer drawn; call once per pass, after building them all. */
    readonly prune: (alive: ReadonlySet<string>) => void;
}

/**
 * Per-list view models, held while their fields are value-equal: a row compares its props by identity, so a fresh
 * object for unchanged facts redraws every row in the lane on any pass — and a pass is as cheap as a keystroke. One
 * cache per list rather than one per module, since each list prunes the cards it does not draw.
 */
export const createCardViews = (): CardViews => {
    const held = new Map<string, { print: string; view: CardView }>();
    return {
        of: (entry, now) => {
            // Only a roster agent has work anything checked; an unfiled chat has none.
            const stamps = entry.agent === undefined ? [] : cardStampsOf(entry.agent, fleet.value);
            const reach = entry.agent === undefined ? undefined : reachLine(entry.agent.reach);
            const view: CardView = {
                lead: leadOf(entry, now),
                // The corner's word, from the board's own projection: why this chat needs you, else that it worked
                // since you last looked. A conversation the roster hasn't filed has no standing to report, and no
                // cooling chip for the same reason. An
                // archived one needs nothing (laneOfTab): its row's archive mark is the word, not an ask it no longer makes.
                chip: entry.agent === undefined || entry.agent.archivedAt !== undefined ? undefined : standingChip(entry.agent),
                since: liveOf(entry)?.since,
                // A filed agent always names what it runs on, its provider at least; an unfiled draft only a model picked.
                model: shortRecordedModel(entry) ?? (entry.agent === undefined ? undefined : providerLabel(entry.agent.provider)),
                cooling: entry.agent === undefined ? undefined : cacheCooling(entry.agent, now),
                warm: entry.agent === undefined || turnInFlight(entry.agent) ? undefined : warmMark(entry.agent, now),
                stamps,
                reach,
                meta: hasMeta(entry, reach),
            };
            const print = snapshotFingerprint(view);
            const previous = held.get(entry.conversation.conversationId);
            if (previous?.print === print) {
                return previous.view;
            }
            held.set(entry.conversation.conversationId, { print, view });
            return view;
        },
        prune: (alive) => {
            for (const id of held.keys()) {
                if (!alive.has(id)) {
                    held.delete(id);
                }
            }
        },
    };
};
