import "@intentic/testing/dom";
import { nameIn, onRoom, type RoomTold } from "./assistantRoom";

// What the assistant's page on Intentic OS and the strip it stands on say to one another.

it.each([
    [`  steam `, `steam`],
    [`Żółw i spółka`, `Żółw i spółka`],
    // No more is said of what somebody writes than could be a name.
    [`check the checkout flow and tell me what needs fixing`, ``],
    [`two\nlines`, ``],
    [`\u202egnp.exe`, ``],
])(`says of %p that it may be the name %p`, (draft, name) => {
    expect(nameIn(draft)).toBe(name);
});

it(`hears where it stands and what it is to do, and nothing it does not know`, () => {
    const told: RoomTold[] = [];
    const stop = onRoom((what) => void told.push(what));
    const say = (detail: unknown): void => void window.dispatchEvent(new CustomEvent(`intentic-room`, { detail }));
    const stands = { is: `stands`, x: 0, y: 83.5, width: 1280, height: 800 };
    for (const detail of [stands, { is: `keys` }, { is: `took` }, { ...stands, width: `wide` }, { is: `explode` }, null, `keys`]) {
        say(detail);
    }
    stop();
    say({ is: `keys` });
    expect(told).toEqual([stands, { is: `keys` }, { is: `took` }] as RoomTold[]);
});
