import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { modeForRate, modeForSize, recommendedOf, resolutionsOf, sameMode, scalesFor, screenNameOf } from "./displayCard";
import { example, GOLDEN } from "./golden.testing";

// The contract's own example of `ic os display list`: a laptop's built-in screen, a Dell monitor, and a screen that is off.
const screens = example(GOLDEN.displayList).outputs;
const laptop = example(screens, 0);
const monitor = example(screens, 1);
const off = example(screens, 2);

it(`calls a screen built in, else by its model, else its maker, and never by a hex code`, () => {
    const names = [laptop, { ...off, name: `LVDS-1` }, monitor, { ...off, make: `BOE`, model: `0x095F` }, off].map(screenNameOf);
    expect(names).toEqual([
        { kind: `builtIn` },
        { kind: `builtIn` },
        { kind: `named`, name: `DELL U2720Q` },
        { kind: `named`, name: `BOE` },
        { kind: `unnamed` },
    ]);
});

it(`offers the most pixels first, each size's rates fastest first and each rate once`, () => {
    expect(resolutionsOf(monitor)).toEqual([
        { key: `3840x2160`, width: 3840, height: 2160, rates: [60, 29.981] },
        { key: `2560x1440`, width: 2560, height: 1440, rates: [59.951] },
        { key: `1920x1080`, width: 1920, height: 1080, rates: [60, 59.94] },
    ]);
    // 59.999 and 60.004 are one rate; 59.94 and 60 are two.
    expect(resolutionsOf({ ...laptop, modes: [...laptop.modes, { width: 2256, height: 1504, refresh: 60.004 }] })[0]?.rates).toEqual([59.999, 48]);
    const size = { width: 1, height: 2 };
    expect([59.999, 59.94].map((refresh) => sameMode({ ...size, refresh }, { ...size, refresh: 60 }))).toEqual([true, false]);
});

it(`holds what a screen shows now though it lists it nowhere, never as the one recommended`, () => {
    const custom = { ...monitor, current: { width: 5000, height: 2000, refresh: 50 } };
    expect(resolutionsOf(custom)[0]).toEqual({ key: `5000x2000`, width: 5000, height: 2000, rates: [50] });
    expect(recommendedOf(custom)).toBe(`3840x2160`);
    expect(recommendedOf({ ...custom, modes: [] })).toBeUndefined();
    expect(scalesFor(1.333)).toEqual([1, 1.25, 1.333, 1.5, 1.75, 2]);
});

// Sway draws the nearest size the cursor theme holds, unscaled: with none at 40 px, the pointer at 125% was smaller than at 100%.
it(`has a pointer drawn at every size the picker offers`, () => {
    const build = readFileSync(join(repoRoot(import.meta.url), `_hosts/os/cursors/build.py`), `utf8`);
    const drawn = /^SIZES = \((.+)\)$/mu.exec(build)?.[1]?.split(`,`).map(Number);
    expect(drawn).toEqual(expect.arrayContaining(scalesFor(null).map((scale) => 32 * scale)));
});

it(`picks another size at the rate the screen runs at where it can, else the size's fastest, and another rate in the same size`, () => {
    expect(modeForSize(monitor, `1920x1080`)).toEqual({ width: 1920, height: 1080, refresh: 60 });
    expect(modeForSize(monitor, `2560x1440`)).toEqual({ width: 2560, height: 1440, refresh: 59.951 });
    expect(modeForSize(off, `1920x1080`)).toEqual({ width: 1920, height: 1080, refresh: 60 });
    expect(modeForRate(monitor, `29.981`)).toEqual({ width: 3840, height: 2160, refresh: 29.981 });
    expect([modeForSize(monitor, `800x600`), modeForRate(monitor, `59.94`), modeForRate(off, `60`)]).toEqual([undefined, undefined, undefined]);
});
