import { FRESH_KINDS, type FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { menuPresses } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { ICONS } from "@intentic/ui/icons";
import type { MenuItem } from "primevue/menuitem";
import type { NativeMenuRow } from "../../../../app/environments/nativeApp";
import type { LiveMenuRow } from "../../../../app/environments/nativeCardPresses";
import { freshAfterTurn, freshAsk } from "../../../../models/fleet/freshSession";
import { type AgentMenuActions, type AgentMenuFacts, agentMenuItems } from "../../../../models/fleet/presses/agentMenu";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

/* WHAT AN AGENT'S MENU OFFERS THAT THE ANDROID APP'S DOES NOT DRAW ITSELF. The app opens its menu from what its board holds, at
   once, and asks this page for the rest of the one menu an agent has (agentMenu.ts): every row by the same rule and in the
   same order, so one added there reaches the phone with it. */

/** How the app comes by each press: it draws it itself, it is told of it and asks first, the page does it out of sight, or the reader finishes it on a page. */
type Way = `app` | `told` | `page` | `shown` | `words`;
// Every press the menu knows, so a new one does not compile until it is said how the app gets it.
const WAYS: Readonly<Record<keyof AgentMenuActions, Way>> = {
    land: `app`,
    rename: `app`,
    react: `app`,
    copySessionName: `app`,
    stopAll: `app`,
    stopWatching: `app`,
    archive: `app`,
    restore: `app`,
    // Pressed on the card, beside when it goes.
    sendBooked: `app`,
    viewChanges: `app`,
    // The agent's own page draws these two, and the board's menu offers neither.
    handOver: `app`,
    discard: `app`,
    // Set from the contact, in Contacts: the app's menu is one flat list, where the row would be a contact's bare name.
    follow: `app`,
    // A card no daemon registered, which the app's board never holds.
    close: `app`,
    tellWhenDone: `page`,
    claim: `page`,
    followUp: `words`,
    startFresh: `words`,
    share: `shown`,
    settings: `shown`,
    undo: `shown`,
};

/** What the page does for the app out of sight, and where it shows an agent with one of its presses begun. */
export interface NativeMenuHost {
    readonly tellWhenDone: (on: boolean) => void;
    readonly claim: () => void;
    readonly page: (act: string) => string;
    /** The app takes words for a new agent. */
    readonly asks: boolean;
}

const freshOf = (agent: FleetAgent, kind: FreshKind): NonNullable<NativeMenuRow[`fresh`]> => ({
    kind,
    ...(freshAfterTurn(agent, kind) ? { afterTurn: true } : {}),
    ...(agent.actsAs === undefined ? {} : { actsAs: agent.actsAs }),
});

// Which press a row is, read by pressing it on hands that only write down what was asked of them.
const pressOf = (item: MenuItem, probe: { asked: readonly [keyof AgentMenuActions, FreshKind | undefined] | undefined }): readonly [keyof AgentMenuActions, FreshKind | undefined] | undefined => {
    probe.asked = undefined;
    item.command?.({ originalEvent: new Event(`click`), item });
    return probe.asked;
};

export const nativeMenuRows = (agent: FleetAgent, facts: AgentMenuFacts, host: NativeMenuHost): readonly LiveMenuRow[] => {
    const probe: { asked: readonly [keyof AgentMenuActions, FreshKind | undefined] | undefined } = { asked: undefined };
    const note =
        (press: keyof AgentMenuActions) =>
        (...given: readonly unknown[]): void => {
            probe.asked = [press, press === `startFresh` ? FRESH_KINDS.find((kind) => kind === given[1]) : undefined];
        };
    // Only the presses every surface hands: what a surface draws a field or a dialog for is the app's own.
    const act: AgentMenuActions = {
        land: note(`land`),
        undo: note(`undo`),
        followUp: note(`followUp`),
        startFresh: note(`startFresh`),
        share: note(`share`),
        copySessionName: note(`copySessionName`),
        settings: note(`settings`),
        claim: note(`claim`),
        tellWhenDone: note(`tellWhenDone`),
        follow: note(`follow`),
        sendBooked: note(`sendBooked`),
        stopAll: note(`stopAll`),
        stopWatching: note(`stopWatching`),
        restore: note(`restore`),
        archive: note(`archive`),
    };
    return menuPresses(agentMenuItems(agent, facts, act)).flatMap((item): LiveMenuRow[] => {
        const asked = pressOf(item, probe);
        if (asked === undefined) {
            return [];
        }
        const [press, kind] = asked;
        // The app offers a land by the card's word for it, which work its next turn lands by itself has none of.
        const way = press === `land` && agent.landsWithNextTurn === true ? `told` : WAYS[press];
        if (way === `app` || (way === `words` && !host.asks)) {
            return [];
        }
        const id = kind === undefined ? press : `${press}:${kind}`;
        const icon = item.icon as keyof typeof ICONS | undefined;
        const row: NativeMenuRow = {
            id,
            label: String(item.label),
            ...(typeof item[`hint`] === `string` ? { hint: item[`hint`] } : {}),
            ...(icon === undefined ? {} : { mark: { glyph: ICONS[icon] } }),
            ...(item[`checked`] === true ? { checked: true } : {}),
        };
        if (way === `told`) {
            return [row];
        }
        if (way === `shown`) {
            return [{ ...row, path: host.page(id) }];
        }
        if (way === `words`) {
            return [kind === undefined ? { ...row, ask: `${t(`agents.agentSessionMenu.followUpOpening`, { name: agent.id })} ` } : { ...row, ask: freshAsk(agent, kind), fresh: freshOf(agent, kind) }];
        }
        const on = item[`checked`] !== true;
        return press === `claim`
            ? [{ ...row, run: host.claim }]
            : [{ ...row, ...(on ? { done: t(`agents.agentSessionMenu.tellWhenDoneSet`) } : {}), run: () => host.tellWhenDone(on) }];
    });
};
