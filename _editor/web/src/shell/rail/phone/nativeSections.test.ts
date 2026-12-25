import { ICONS } from "@intentic/ui/icons";
import { nativeSection } from "./nativeSections";

// What the Android app's More is told of a place a view adds. The app keeps no copy of the web's icons and none of its
// words, so both go with it; the sandbox is the app's own to add, as on every page it opens.

const asks = { id: `asks`, to: `/s/box/ext/asks`, label: `Asks`, icon: `check-square` } as const;

it(`names a place by its page below the frame and draws its icon`, () => {
    expect(nativeSection(asks)).toEqual({ path: `/ext/asks`, label: `Asks`, glyph: ICONS[`check-square`] });
});

it(`gives a place the icon the rail gives it, over the one its view names`, () => {
    expect(nativeSection({ ...asks, id: `automations`, icon: `check-square` }).glyph).toBe(ICONS.automations);
});

it(`says how much waits, how bad it is and what it is of`, () => {
    expect(nativeSection(asks, { count: 3, tone: `danger`, tooltip: `3 to answer`, running: `1 working` })).toMatchObject({
        count: 3,
        tone: `danger`,
        says: `3 to answer · 1 working`,
    });
});

it(`says nothing of a place where nothing waits, and no tone that is only the resting one`, () => {
    expect(nativeSection(asks, { count: 0, tone: `info` })).toEqual(nativeSection(asks));
});
