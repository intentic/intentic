import { cardAskedOf, withoutCardAsked } from "./cardInView";

// Which of This device's cards Intentic OS's system bar asked for on the route, and the route once it has been answered.
// Only the three cards a sign opens, never a guess.

describe(`the card the system bar asks for`, () => {
    test(`is one of the three a sign opens`, () => {
        expect([cardAskedOf(`sound`), cardAskedOf(`network`), cardAskedOf(`system`)]).toEqual([`sound`, `network`, `system`]);
        expect([cardAskedOf(undefined), cardAskedOf(`drives`), cardAskedOf([`sound`, `sound`]), cardAskedOf(null)]).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
    });

    test(`is taken off the route once answered, and nothing else is`, () => {
        expect(withoutCardAsked({ card: `sound`, rail: `folded` })).toEqual({ rail: `folded` });
        expect(withoutCardAsked({})).toEqual({});
    });
});
