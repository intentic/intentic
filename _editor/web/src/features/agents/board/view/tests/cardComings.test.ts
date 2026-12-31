import "@intentic/testing/dom";
import { effectScope, nextTick, ref, watch } from "vue";
import { cardComings, useAnswering, useTurning } from "../cardComings";

// The test DOM animates nothing, so what a card was asked to play is recorded, and ended by hand.
const card = () => {
    const el = document.createElement(`div`);
    const played: Keyframe[][] = [];
    const run = new EventTarget();
    Object.assign(el, {
        animate: (frames: Keyframe[]) => {
            played.push(frames);
            return run;
        },
    });
    return { el, played, end: () => run.dispatchEvent(new Event(`finish`)) };
};

it(`fades a card into its lane and out of it, out of the column from the first frame, and gone once it has played`, () => {
    const comings = cardComings(() => false);
    const done = jest.fn();
    const coming = card();
    comings.enter(coming.el, done);
    expect([coming.played.length, done.mock.calls.length]).toEqual([1, 0]);
    coming.end();
    expect(done).toHaveBeenCalledTimes(1);

    const leaving = card();
    comings.leave(leaving.el, done);
    expect([leaving.played.length, leaving.el.classList.contains(`lane-leave-active`), done.mock.calls.length]).toEqual([1, true, 1]);
    leaving.end();
    expect(done).toHaveBeenCalledTimes(2);
});

// The piece of the sheet a row brings is its background: faded with it, the sheet had a hole where the row was to be.
it(`fades in what lies on a sheet's row and leaves its piece of the sheet alone`, () => {
    const row = card();
    row.el.classList.add(`sheet-row`);
    const [face, tray] = [card(), card()];
    row.el.append(face.el, tray.el);
    const done = jest.fn();
    cardComings(() => false).enter(row.el, done);
    expect([row.played.length, face.played, tray.played]).toEqual([0, [[{ opacity: 0 }, {}]], [[{ opacity: 0 }, {}]]]);
    face.end();
    expect(done).toHaveBeenCalledTimes(1);
});

it(`plays nothing for a query's results, however long ago the card was drawn`, () => {
    let answering = false;
    const comings = cardComings(() => answering);
    answering = true;
    const { el, played } = card();
    const done = jest.fn();
    comings.leave(el, done);
    comings.enter(el, done);
    expect([played.length, done.mock.calls.length, el.classList.contains(`lane-leave-active`)]).toEqual([0, 2, false]);
});

it(`counts the render that takes the query back as part of its answer, and nothing after it`, async () => {
    const words = ref(``);
    const scope = effectScope();
    const answering = scope.run(() => useAnswering(words))!;
    expect(answering()).toBe(false);
    words.value = `/se`;
    expect(answering()).toBe(true);
    await nextTick();
    words.value = ``;
    let within: boolean | undefined;
    void Promise.resolve().then(() => {
        within = answering();
    });
    await nextTick();
    expect(within).toBe(true);
    await nextTick();
    expect(answering()).toBe(false);
    scope.stop();
});

// A group that opens is one move (<Fold>): a fade of each card's own beside it was a motion the groups without cards lacked.
it(`says a turn for the render it is made in and none after, so the cards a fold draws play nothing of their own`, async () => {
    const folded = ref(true);
    const scope = effectScope();
    let within: boolean | undefined;
    const turning = scope.run(() => {
        watch(folded, () => (within = turned()), { flush: `post` });
        const turned = useTurning(() => folded.value);
        return turned;
    })!;
    expect(turning()).toBe(false);
    folded.value = false;
    await nextTick();
    expect(within).toBe(true);
    await nextTick();
    expect(turning()).toBe(false);
    scope.stop();
});
