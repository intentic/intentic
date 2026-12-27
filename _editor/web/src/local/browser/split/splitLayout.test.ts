import type { LocalBrowserTab } from "../../../app/environments/localHost";
import {
    besideOf,
    comingOf,
    hasRoomFor,
    inFront,
    isOutside,
    landingOf,
    paneBoxes,
    paneStyles,
    pushedOff,
    reachOf,
    sharesOnceAt,
} from "./splitLayout";

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://${id}.test/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});

it(`has in front the tabs of the active one's split, or that one`, () => {
    const tabs = [tab(1), tab(2, { split: 4 }), tab(3, { split: 4 })];
    const ids = (active: number | null): number[] => inFront(tabs, active).map(({ id }) => id);
    expect([ids(1), ids(3), ids(null), ids(9)]).toEqual([[1], [2, 3], [], []]);
});

it(`shares what the gaps leave by each one's part, as the app does`, () => {
    expect(paneBoxes(1008, [1, 1])).toEqual([
        { left: 0, width: 500 },
        { left: 508, width: 500 },
    ]);
    expect(paneBoxes(1016, [1, 3, 1]).map(({ left, width }) => [left, width])).toEqual([
        [0, 200],
        [208, 600],
        [816, 200],
    ]);
    expect(paneBoxes(800, [1])).toEqual([{ left: 0, width: 800 }]);
    expect(paneStyles([1, 3])).toEqual([
        { left: `calc((100% - 8px) * 0 + 0px)`, width: `calc((100% - 8px) * 0.25)` },
        { left: `calc((100% - 8px) * 0.25 + 8px)`, width: `calc((100% - 8px) * 0.75)` },
    ]);
});

describe(`a divider`, () => {
    const boxes = paneBoxes(1208, [1, 1]);
    const at = (wanted: number): readonly number[] => sharesOnceAt(boxes, [1, 1], 0, wanted);

    it(`takes from one what it gives the other, and leaves neither under its least`, () => {
        expect(at(450)).toEqual([0.75, 1.25]);
        expect(paneBoxes(1208, at(10))[0]?.width).toBeCloseTo(320);
        expect(paneBoxes(1208, at(5000))[1]?.width).toBeCloseTo(320);
        expect(sharesOnceAt(paneBoxes(1816, [1, 1, 1]), [1, 1, 1], 1, 750)).toEqual([1, 1.25, 0.75]);
    });

    it(`stops at equal when it is nearly there`, () => {
        expect([at(592), at(609), at(612)]).toEqual([
            [1, 1],
            [1, 1],
            [1.02, 0.98],
        ]);
    });

    it(`has them equal where there is not room for the least of both`, () => {
        expect(reachOf(500)).toEqual({ min: 250, max: 250 });
    });
});

it(`puts a pane away once its divider is halfway from its least to the window's side`, () => {
    const off = (wanted: number): string | undefined => pushedOff(1200, wanted);
    expect([off(159), off(161), off(600), off(1039), off(1041)]).toEqual([`left`, undefined, undefined, undefined, `right`]);
    // With no room for two of the least, from where it stands still.
    expect([pushedOff(500, 126), pushedOff(500, 124)]).toEqual([undefined, `left`]);
});

it(`has no room for a fourth, nor for one that would have less than its least`, () => {
    expect([hasRoomFor(2, 648), hasRoomFor(2, 647), hasRoomFor(3, 1440), hasRoomFor(4, 9000)]).toEqual([true, false, true, false]);
});

describe(`a tab let go over the page`, () => {
    const lands = (id: number, x: number, panes: readonly LocalBrowserTab[], width = 1440) => {
        const landing = landingOf(id, x, width, panes);
        return landing === undefined ? undefined : `${landing.side} of ${landing.by}`;
    };
    const [one, two] = [tab(1, { split: 4 }), tab(2, { split: 4 })];

    it(`goes to the half of the one it is over`, () => {
        expect([lands(9, 100, [tab(1)]), lands(9, 1000, [tab(1)])]).toEqual([`left of 1`, `right of 1`]);
        expect([10, 500, 800, 1400].map((x) => lands(9, x, [one, two]))).toEqual([`left of 1`, `right of 1`, `left of 2`, `right of 2`]);
        expect(landingOf(9, 1000, 1440, [tab(1)])?.box).toEqual({ left: 720, width: 720 });
    });

    it(`changes places in a split, and is offered none where that would leave it as it is`, () => {
        // Over itself, on the side it is on already, and on the other.
        expect([lands(1, 100, [one, two]), lands(1, 800, [one, two]), lands(1, 1400, [one, two])]).toEqual([undefined, undefined, `right of 2`]);
        expect(lands(1, 400, [tab(1)])).toBeUndefined();
    });

    it(`is offered none by three, or where there is no room for it`, () => {
        const three = [one, two, tab(3, { split: 4 })];
        expect([lands(9, 100, three), lands(3, 100, three), lands(9, 100, [one, two], 900), lands(9, -1, [tab(1)])]).toEqual([
            undefined,
            `left of 1`,
            undefined,
            undefined,
        ]);
    });
});

it(`shows a tab held over another where either of them is in front, and the one that would come there`, () => {
    const panes = [tab(1, { split: 4 }), tab(2, { split: 4 })];
    const coming = (id: number, by: number, side: `left` | `right`) => comingOf({ id, by, side }, paneBoxes(1008, [1, 1]), panes);
    expect(coming(9, 2, `right`)).toEqual({ comes: `id`, box: { left: 758, width: 250 } });
    expect(coming(9, 1, `left`)).toEqual({ comes: `id`, box: { left: 0, width: 250 } });
    // The one in front held over one that is not: that one comes, to the other side of it.
    expect(coming(1, 9, `left`)).toEqual({ comes: `by`, box: { left: 250, width: 250 } });
    expect(coming(8, 9, `left`)).toBeUndefined();
});

it(`is outside past any edge of the window`, () => {
    const at = (x: number, y: number): boolean => isOutside({ x, y, viewport: 800, tall: 600 });
    expect([at(400, 300), at(-1, 300), at(801, 300), at(400, -1), at(400, 601)]).toEqual([false, true, true, true, true]);
});

it(`says where what is opened beside a tab comes, and nowhere without the room`, () => {
    const pair = [tab(1, { split: 4 }), tab(2, { split: 4 })];
    expect(besideOf(1, 1008, [tab(1)])).toEqual({ by: 1, side: `right`, box: { left: 504, width: 504 } });
    expect(besideOf(1, 1208, pair)).toEqual({ by: 1, side: `right`, box: { left: 300, width: 300 } });
    expect(besideOf(2, 900, pair)).toBeUndefined();
    expect(besideOf(1, 2000, [...pair, tab(3, { split: 4 })])).toBeUndefined();
    expect(besideOf(9, 1008, [tab(1)])).toBeUndefined();
});
