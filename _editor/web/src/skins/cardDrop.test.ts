// A card on the board casts its drop inside a lane that scrolls, and the lane's box gives it 8px at either side (laneBox.ts
// `BLEED`). A drop spreading further is sliced there into a straight dark line down the lane, which no component test sees:
// the DOM lays nothing out, and paints nothing.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOM_PX = 8;
const DROP = /--(?:wallpaper-card|card|sheet)-drop:([^;]+);/g;
// The lengths of one shadow, its colour taken out: across, down, blur, spread.
const lengthsOf = (shadow: string): number[] => (shadow.replace(/rgb\([^)]*\)/, ``).match(/-?[\d.]+/g) ?? []).map(Number);
const reachOf = (shadow: string): number => {
    const [across = 0, , blur = 0, spread = 0] = lengthsOf(shadow);
    return Math.abs(across) + blur + spread;
};

const drops = readdirSync(import.meta.dir)
    .filter((file) => file.endsWith(`.css`))
    .flatMap((file) =>
        [...readFileSync(join(import.meta.dir, file), `utf8`).matchAll(DROP)]
            // A sheet's own drop is what `var(--wallpaper-card-drop, …)` falls back to with no picture behind the board.
            .map(([, value = ``]) => [file, value.trim().replace(/^var\(--wallpaper-card-drop,\s*(.+)\)$/, `$1`)] as const)
            .filter(([, value]) => !value.startsWith(`var(`)),
    );

it(`finds the looks' card drops`, () => {
    expect(drops.length).toBeGreaterThan(5);
});

it.each(drops)(`%s keeps a card's drop inside its lane: %s`, (_file, value) => {
    const wide = value.split(/,(?![^(]*\))/).filter((shadow) => reachOf(shadow) > ROOM_PX);
    expect(wide).toEqual([]);
});
