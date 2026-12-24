import { fitLane, type LaneReading } from "../cornerCut";

// Which of Finished's cards stand above the corner, and when the corner gives way: what is unfolded never changes which
// cards are drawn, so the row just pressed stays where it is, and the corner folds only for what needs its room.

// Five cards 90 tall and 10 apart under a 40px header, then the routines' block 200 tall, 20 below them.
const lane = (over: Partial<LaneReading> = {}): LaneReading => ({
    start: 40,
    feet: [130, 230, 330, 430, 530],
    gap: 20,
    routines: 200,
    opened: [0, 0, 0, 0, 0],
    routinesOpened: 0,
    spare: 36,
    ...over,
});
const lines = { full: 600, slim: 860 };
const chip = { height: undefined, folded: false };

it(`draws the cards that stand whole above the corner, less the routines at the lane's foot and one shut tray`, () => {
    expect(fitLane(lane(), lines, chip)).toEqual({ keep: 3, gives: false, cramped: false });
    expect(fitLane(lane({ spare: 0 }), { full: 663, slim: 900 }, chip).keep).toBe(4);
    expect(fitLane(lane(), { full: 663, slim: 900 }, chip).keep).toBe(3);
});

it(`cuts the same cards whatever is unfolded, and has the corner give way only for what outgrows its room`, () => {
    // 330 of cards, 20 + 200 of routines and 10 of padding leave 40 of the 600.
    expect(fitLane(lane({ routinesOpened: 36 }), lines, chip)).toEqual({ keep: 3, gives: false, cramped: false });
    expect(fitLane(lane({ routinesOpened: 240 }), lines, chip)).toEqual({ keep: 3, gives: true, cramped: false });
    expect(fitLane(lane({ opened: [0, 300, 0, 0, 0] }), lines, chip)).toEqual({ keep: 3, gives: true, cramped: false });
});

it(`lets a tray under a card it does not draw change nothing`, () => {
    expect(fitLane(lane({ opened: [0, 0, 0, 0, 900] }), lines, chip)).toEqual({ keep: 3, gives: false, cramped: false });
});

it(`folds the corner at rest where the routines alone do not fit above it, and cuts to what that leaves`, () => {
    expect(fitLane(lane(), { full: 280, slim: 540 }, chip)).toEqual({ keep: 2, gives: true, cramped: true });
    expect(fitLane(lane(), { full: 200, slim: 280 }, chip)).toEqual({ keep: 0, gives: true, cramped: true });
});

it(`always draws one card of a lane without routines`, () => {
    const cards = lane({ gap: 0, routines: 0, spare: 0 });
    expect(fitLane(cards, { full: 100, slim: 360 }, chip)).toEqual({ keep: 3, gives: true, cramped: true });
    expect(fitLane(cards, { full: 60, slim: 100 }, chip)).toEqual({ keep: 1, gives: true, cramped: true });
    expect(fitLane(lane({ feet: [], opened: [], gap: 0, routines: 0, spare: 0 }), lines, chip)).toEqual({ keep: 0, gives: false, cramped: false });
});

it(`keeps room for the "N earlier" row under the cards once anything is folded away`, () => {
    const cards = lane({ gap: 0, routines: 0, spare: 0 });
    expect(fitLane(cards, { full: 545, slim: 800 }, { height: 34, folded: false }).keep).toBe(5);
    expect(fitLane(cards, { full: 545, slim: 800 }, { height: 34, folded: true }).keep).toBe(4);
    expect(fitLane(cards, { full: 440, slim: 800 }, { height: 34, folded: false }).keep).toBe(3);
});
