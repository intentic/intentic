import type { LandConflict, LandedRemover } from "@intentic/sandbox-contract/schemas/agents";
import { messageOr } from "@intentic/ui/async";
import { formatList } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { laneOf } from "../../agent-status/agentStatus-lanes";
import { agentDisplayTitle } from "../../agent-status/agentStatus-meta";
import { blockerLabel, blockersOf, userBlockers } from "../../conversations/review/conflictResolution";
import { refreshAcross } from "../../sandbox/live/fleetAcross";
import { invalidateAgentAction, landAgent, nothingLanded } from "../agentActions";
import { landedLine } from "../branches/branchLanding";
import { otherFleet } from "../fleetScope";
import { useAgents } from "../useAgents";
import type { FleetAgent } from "../useAgents-fleet";
import { hold, pendingOn } from "../useAgents-provisional";
import { asksFirst, cleared } from "./foreignPress";

// A land a person presses by hand, from whichever surface offers it: the board card's Land now and Land again, the
// card's menu, and the chat list's menu for the same agent. One runner, so each says a refusal and an empty land the
// same way.

// Land now takes what the workspace does not hold yet; Land again puts back the whole output after some of it left.
export type LandChoice = `land` | `reland`;

// Whether the agent offers Land again: landed work left the workspace, and not by another agent's own doing, since an
// orchestrator tidying away a reviewer's patches did that on purpose (agentStatus-land.landedAway says so on the card).
// Work undone (undoLanded.ts) comes back by the same press until the conversation has new work waiting: that is what was
// asked for in its place, and a land has to carry it alone.
export const offersReland = (agent: {
    readonly landedPresence?: { readonly removedBy?: LandedRemover; readonly undone?: true };
    readonly status?: string;
}): boolean => {
    const away = agent.landedPresence;
    return away !== undefined && away.removedBy?.kind !== `agent` && !(away.undone === true && agent.status === `ready`);
};

// Files a refusal names before counting the rest.
const NAMED = 2;

/**
 * What a refused land says of itself: the files that stopped it and whose they are to clear, since a press answered only
 * with "hit a conflict" on a card that then looked as it had before was pressed again and again (2026-12-22). The
 * reader's own uncommitted edits first, which no agent can move out of the way; a repo the land could not reach names
 * no file at all. An undo that could not go back (undoLanded.ts) is stopped by the same two, in its own words: nothing
 * there is the agent's to rebase.
 */
export const refusalWords = (conflicts: readonly LandConflict[] | undefined, press: `land` | `undo` = `land`): string => {
    const blockers = blockersOf(conflicts);
    const yours = userBlockers(blockers);
    const blocking = yours.length > 0 ? yours : blockers;
    if (blocking.length === 0) {
        const repos = formatList((conflicts ?? []).map((conflict) => conflict.repo));
        return press === `undo` ? t(`agents.undoLanded.couldntReach`, { repos }) : t(`agents.agentActions.landCouldntReach`, { repos });
    }
    const rest = blocking.length - NAMED;
    const files = formatList([...blocking.slice(0, NAMED).map(blockerLabel), ...(rest > 0 ? [t(`agents.landPress.moreFiles`, { count: rest }, rest)] : [])]);
    if (press === `undo`) {
        return yours.length > 0 ? t(`agents.undoLanded.yoursInTheWay`, { files }) : t(`agents.undoLanded.builtOn`, { files });
    }
    return yours.length > 0 ? t(`agents.landPress.yoursInTheWay`, { files }) : t(`agents.landPress.clashesOn`, { files });
};

const cardAt = (id: string, at: string | undefined): FleetAgent | undefined =>
    at === undefined ? useAgents().agentById(id) : otherFleet.value.find((agent) => agent.id === id && agent.sandboxId === at);

/**
 * Lands the agent's work and re-reads it; answers the refusal to say, or undefined when it went. A card in Finished shows
 * that itself, turning to landed where it lies. One in Active stays there with its family at work, and all a press
 * changed on it was that the button went, so it was pressed not knowing whether it did anything (2026-12-25): that land
 * says what it did, and so does an empty one.
 */
export const landByHand = async (id: string, chosen: LandChoice, at: string | undefined): Promise<string | undefined> => {
    // Read before the press, which draws the card `landing` until it answers.
    const card = cardAt(id, at);
    const stays = card !== undefined && laneOf(card) === `active`;
    const result = await landAgent(id, `check`, chosen === `reland` ? `cumulative` : `outstanding`, false, at);
    await invalidateAgentAction(id, at);
    if (!result.landed) {
        return refusalWords(result.conflicts);
    }
    if (!result.changed) {
        // Merged with nothing to show for it. The card carries no trace of that either way, so an unsaid one leaves the
        // press looking like it worked; a receipt, since nothing was refused.
        useNotifications().say(nothingLanded());
    } else if (stays) {
        useNotifications().say(landedLine(agentDisplayTitle(card), card.branches, useVocabulary().value));
    }
    return undefined;
};

/**
 * The same land from a menu drawn away from the board (the chat list's), where no board strip is there to carry a
 * refusal: it is said as a warning toast instead. Holds the card for the press as the board's own runner does
 * (useAgentDrag.perform), so a second press on a card already landing does nothing.
 */
export const landFromMenu = async (agent: Pick<FleetAgent, `id` | `sandboxId`>, chosen: LandChoice): Promise<void> => {
    const { id, sandboxId: at } = agent;
    if (pendingOn(id, at) !== undefined) {
        return;
    }
    // Somebody else's conversation asks first (foreignPress), before the card is held: a no leaves it as it was.
    if (asksFirst(id, at) && !(await cleared(`land`, id, at))) {
        return;
    }
    const lift = hold(id, at, { action: chosen });
    const { warn } = useNotifications();
    try {
        const refused = await landByHand(id, chosen, at);
        if (refused !== undefined) {
            warn(refused);
        }
        await (at === undefined ? useAgents().refresh() : Promise.resolve(refreshAcross()));
    } catch (caught) {
        warn(messageOr(caught, t(`agents.useAgentDrag.didntWork`)));
    } finally {
        lift();
    }
};
