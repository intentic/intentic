import { cardKey } from "../../../../models/fleet/board/childFold";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// A COMPACT CARD SAYS ITS MODEL ONLY WHERE THE MODEL IS WHAT TELLS IT FROM ANOTHER (2026-12-30). It draws no facts line
// (CardFacts), so on a phone the chats one message started on several models (severalStarts.ts) were one title three times
// over. Read off the cards themselves, so the same task sent twice by hand reads the same way.

/** The model of each card, by cardKey, that shares its title with a card on another model. */
export const sameTaskModels = (cards: readonly FleetAgent[], modelOf: (card: FleetAgent) => string | undefined): ReadonlyMap<string, string> => {
    const tasks = new Map<string, { readonly key: string; readonly model: string }[]>();
    for (const card of cards) {
        const model = modelOf(card);
        if (card.title !== undefined && model !== undefined) {
            tasks.set(card.title, [...(tasks.get(card.title) ?? []), { key: cardKey(card), model }]);
        }
    }
    return new Map([...tasks.values()].filter((task) => task.some(({ model }) => model !== task[0]?.model)).flatMap((task) => task.map(({ key, model }) => [key, model] as const)));
};
