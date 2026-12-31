// What the app is told of a tab carried past its window's edge, which it has the strip there show (its browser/moving.rs).
import type { LocalBrowserAct } from "../../../app/environments/localHost";
import type { StripTab } from "../../../features/browsers/stripTab";
import type { Landing } from "./splitLayout";
import { useTabCarry } from "./useTabCarry";

const tab: StripTab = { id: `7`, label: `Docs`, icon: `globe`, closable: true, pinned: false };

const carrying = (landing?: Landing) => {
    const asked: LocalBrowserAct[] = [];
    const { carrier } = useTabCarry(
        () => landing,
        (act) => void asked.push(act),
    );
    return { asked, carrier };
};

beforeEach(() => {
    jest.useFakeTimers();
    Object.assign(window, { innerWidth: 1000, innerHeight: 600 });
});
afterEach(() => jest.useRealTimers());

const at = (x: number) => ({ x, y: 300, viewport: 1000 });

it(`says where a tab is past the edge, and once when it is back`, () => {
    const { asked, carrier } = carrying();
    carrier.over(tab, at(500));
    jest.advanceTimersByTime(100);
    expect(asked).toEqual([]);
    carrier.over(tab, at(1100));
    carrier.over(tab, at(1200));
    carrier.over(tab, at(1300));
    jest.advanceTimersByTime(100);
    expect(asked).toEqual([
        { do: `carry`, id: 7, at: at(1100) },
        { do: `carry`, id: 7, at: at(1300) },
    ]);
    carrier.back();
    jest.advanceTimersByTime(100);
    carrier.over(tab, at(400));
    jest.advanceTimersByTime(100);
    expect(asked.slice(2)).toEqual([{ do: `carry`, id: 7 }]);
});

it(`lets go of it there with nothing said after`, () => {
    const { asked, carrier } = carrying();
    carrier.over(tab, at(1100));
    carrier.over(tab, at(1200));
    carrier.drop(tab, at(1200));
    jest.advanceTimersByTime(100);
    expect(asked).toEqual([
        { do: `carry`, id: 7, at: at(1100) },
        { do: `toWindow`, id: 7, at: at(1200) },
    ]);
});
