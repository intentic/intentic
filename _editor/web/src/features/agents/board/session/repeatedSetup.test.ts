import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import { type CardSetup, repeatedSetups } from "./repeatedSetup";

// `model login`; a card with no words does not say what it runs on.
const setup = (words: string): CardSetup | undefined => {
    const [model = ``, login] = words.split(` `);
    return model === `` ? undefined : { model, account: login === undefined ? undefined : { icon: `user`, label: login, hint: { title: login } } };
};
const repeatedIn = (lane: readonly string[], trays: readonly number[] = []): boolean[] => {
    const cards = lane.map((_words, at) => fleetAgent(`c${at}`));
    const at = (card: FleetAgent): number => cards.indexOf(card);
    const repeated = repeatedSetups(cards, { setupOf: (card) => setup(lane[at(card)] ?? ``), hasTray: (card) => trays.includes(at(card)) });
    return cards.map((card) => repeated.has(card.id));
};

it(`leaves out a model and login only where the card right above shows both`, () => {
    expect(repeatedIn([`opus ada`, `opus ada`, `opus ada`, `opus bob`, `opus ada`])).toEqual([false, true, true, false, false]);
    expect(repeatedIn([`opus ada`, `sonnet ada`, `opus`, `opus`])).toEqual([false, false, false, true]);
});

it(`says it again under a card that does not say its own, and under one with its agents' rows below it`, () => {
    expect(repeatedIn([`opus ada`, `opus ada`, ``, `opus ada`, `opus ada`])).toEqual([false, true, false, false, true]);
    expect(repeatedIn([`opus ada`, `opus ada`, `opus ada`], [1])).toEqual([false, true, false]);
});
