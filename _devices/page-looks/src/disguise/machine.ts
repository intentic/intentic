import { apply, kindOf, type Patches } from "./patches.js";

// THE COMPUTER, as a page is told of it: never more than it is, since sites share work out by it, and only numbers and names
// that other computers give too. A made-up one would be a mark of its own.

const CORES = [4, 6, 8, 12, 16, 20, 24, 32];
const MEMORY = [4, 8, 16, 32];

/** The most common card of each maker, in the words Chrome has for one on Windows. */
const CARDS: Readonly<Record<string, string>> = {
    AMD: `AMD Radeon(TM) Graphics (0x0000164E)`,
    Intel: `Intel(R) UHD Graphics (0x00009BC4)`,
    NVIDIA: `NVIDIA GeForce RTX 3060 (0x00002504)`,
};

/** One of `known`, no more than `real`; `real` itself where that is less than any. */
export const lesser = (known: readonly number[], real: number, by: number): number => {
    const open = known.filter((one) => one <= real);
    return open[by % open.length] ?? real;
};

/** `card` as its maker's most common. One this does not know the words of is left: half a name is rarer than a whole one. */
export const commonCard = (card: string): string =>
    card.replace(/^ANGLE \((AMD|Intel|NVIDIA), .+? (Direct3D11 .+)\)$/, (all, maker: string, how: string) => {
        const common = CARDS[maker];
        return common === undefined ? all : `ANGLE (${maker}, ${common} ${how.replace(/, D3D11-.*$/, `, D3D11`)})`;
    });

/** `UNMASKED_RENDERER_WEBGL`. */
const RENDERER = 0x9246;

export const disguiseMachine = (patches: Patches, seed: () => Uint32Array): void => {
    for (const navigator of [kindOf(`Navigator`), kindOf(`WorkerNavigator`)]) {
        patches.read(navigator, `hardwareConcurrency`, (real) => lesser(CORES, real, seed()[6] ?? 0));
        patches.read(navigator, `deviceMemory`, (real) => lesser(MEMORY, real, seed()[7] ?? 0));
    }
    for (const kind of [`WebGLRenderingContext`, `WebGL2RenderingContext`]) {
        patches.call(kindOf(kind), `getParameter`, (real, self, args) => {
            const told: unknown = apply(real, self, args);
            return args[0] === RENDERER && typeof told === `string` ? commonCard(told) : told;
        });
    }
    for (const name of [`architecture`, `device`, `description`]) {
        patches.read(kindOf(`GPUAdapterInfo`), name, () => ``);
    }
    // Plugged in and full, as a computer with no battery says.
    const battery = kindOf(`BatteryManager`);
    patches.read(battery, `charging`, () => true);
    patches.read(battery, `chargingTime`, () => 0);
    patches.read(battery, `dischargingTime`, () => Infinity);
    patches.read(battery, `level`, () => 1);
};
