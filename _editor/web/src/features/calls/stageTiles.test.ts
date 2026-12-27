import type { LiveSeat } from "@intentic/sandbox-contract/schemas/s2s";
import type { TypedT } from "@intentic/ui/i18n";
import type { CallLink } from "../../models/calls/callLink";
import type { CallPerson } from "../../models/calls/callSession";
import { EVERYONE, largeTile, screenKey, stageTiles } from "./stageTiles";

const t = ((key: string) => key) as TypedT;
// SAFETY: a tile hands a person's streams and link on as they are and asks nothing of them.
const link = { person: { of: `person` }, screen: { of: `screen` } } as unknown as CallLink;
const person = (id: string, more: Partial<CallPerson> = {}): CallPerson => ({
    seat: { id, state: `in`, sandbox: `ops`, name: id } as LiveSeat,
    link,
    state: `connected`,
    shows: { voice: true, camera: false, screen: false },
    health: `good`,
    figures: undefined,
    ...more,
});
const me = { name: `Me`, face: undefined, muted: false, facing: undefined };
const tilesOf = (people: readonly CallPerson[], own = me as Parameters<typeof stageTiles>[3]) => stageTiles(people, people.map((each) => each.seat), [], own, t);

it(`draws a picture only of what each shows, and a tile more for a screen`, () => {
    const tiles = tilesOf([person(`ada`), person(`bob`, { shows: { voice: false, camera: true, screen: true } })]);
    expect(tiles.map(({ key, kind, stream, silent }) => ({ key, kind, stream, silent }))).toEqual([
        { key: screenKey(`bob`), kind: `screen`, stream: link.screen, silent: false },
        { key: `ada`, kind: `face`, stream: undefined, silent: false },
        { key: `bob`, kind: `face`, stream: link.person, silent: true },
    ]);
});

it(`shows the reader once their camera is on, as a mirror unless it looks away from them`, () => {
    const face = {} as MediaStream;
    expect(tilesOf([person(`ada`)]).some((tile) => tile.own)).toBe(false);
    expect(tilesOf([person(`ada`)], { ...me, face }).at(-1)).toMatchObject({ own: true, stream: face, mirrored: true });
    expect(tilesOf([person(`ada`)], { ...me, face, facing: `environment` }).at(-1)?.mirrored).toBe(false);
});

it(`gives the room to the newest screen, to whatever was pressed, or to nobody once pressed back`, () => {
    const sharing = { shows: { voice: true, camera: false, screen: true } };
    const tiles = tilesOf([person(`ada`, sharing), person(`bob`, sharing)]);
    const screens = [screenKey(`ada`), screenKey(`bob`)];
    expect(largeTile(tiles, undefined, screens)).toBe(screenKey(`bob`));
    expect(largeTile(tiles, `ada`, screens)).toBe(`ada`);
    expect(largeTile(tiles, EVERYONE, screens)).toBeUndefined();
    // The one pressed has left: the screen again.
    expect(largeTile(tiles, `cy`, screens)).toBe(screenKey(`bob`));
});
