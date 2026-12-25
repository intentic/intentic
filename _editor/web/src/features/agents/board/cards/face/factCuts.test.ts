import { CUT_ORDER, cutsFor, type FactCut } from "./factCuts";

const SAVINGS = new Map<FactCut, number>([
    [`from`, 0],
    [`branch`, 90],
    [`clock`, 60],
    [`model`, 30],
    [`metrics`, 60],
    [`diff`, 80],
]);
const cut = (room: number): FactCut[] => [...cutsFor(400, room, SAVINGS)];

it(`gives up facts one at a time from the least missed, and only as many as the room asks for`, () => {
    expect([400, 399, 300, 240, 200, 10].map(cut)).toEqual([
        [],
        [`branch`],
        [`branch`, `clock`],
        [`branch`, `clock`, `model`],
        [`branch`, `clock`, `model`, `metrics`],
        [`branch`, `clock`, `model`, `metrics`, `diff`],
    ]);
});

// Two cards of one width differ only by what they hold: a narrower one never shows what a wider one gave up.
it(`never gives a fact back as the room narrows`, () => {
    for (let room = 400; room > 0; room -= 1) {
        const wider = cut(room);
        expect(cut(room - 1).slice(0, wider.length)).toEqual(wider);
    }
    expect(CUT_ORDER.filter((step) => cut(1).includes(step))).toEqual(cut(1));
});
