import type { LocalBrowserPlaying } from "../../../app/environments/localHost";
import { farOf, soundOf, toggled } from "./usePlaying";

const plays = (id: number, more: Partial<LocalBrowserPlaying> = {}): LocalBrowserPlaying => ({
    id,
    going: true,
    at: 10,
    since: 1000,
    length: 60,
    rate: 1,
    muted: false,
    can: [],
    ...more,
});

it(`a tab is heard while something plays in it, and says when that is muted`, () => {
    const playing = [plays(1), plays(2, { muted: true }), plays(3, { going: false })];
    expect([1, 2, 3, 4].map((id) => soundOf(playing, id))).toEqual([`playing`, `muted`, undefined, undefined]);
});

it(`how far it is goes by the clock while it plays, and never past its end`, () => {
    expect(farOf(plays(1), 6000)).toBe(15);
    expect(farOf(plays(1, { rate: 2 }), 6000)).toBe(20);
    expect(farOf(plays(1, { going: false }), 6000)).toBe(10);
    expect(farOf(plays(1), 600_000)).toBe(60);
    expect(farOf(plays(1), 0)).toBe(10);
});

it(`one press quiets all that is heard, and the next goes on with the last of it`, () => {
    expect(toggled([plays(1), plays(2), plays(3, { going: false })]).map(({ id, does }) => [id, does.do])).toEqual([
        [1, `pause`],
        [2, `pause`],
    ]);
    expect(toggled([plays(3, { going: false }), plays(1, { going: false })]).map(({ id, does }) => [id, does.do])).toEqual([[3, `play`]]);
    expect(toggled([])).toEqual([]);
});
