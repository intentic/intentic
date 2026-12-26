// A tab under the pointer: when it is off the strip and when on it again, who steps aside, and what its carrier is told.
import "@intentic/testing/dom";
import { effectScope } from "vue";
import { isOffStrip, slotOnceAt, type StripCarrier, useStripCarry } from "./stripCarry";

const STRIP = { left: 100, right: 900, top: 4, bottom: 36 };

it(`is off the strip a little past its edge, and back nearer than it left`, () => {
    expect(isOffStrip({ x: 400, y: 50 }, STRIP, false)).toBe(false);
    expect(isOffStrip({ x: 400, y: 59 }, STRIP, false)).toBe(true);
    // On its way back it is still off where it was not yet on its way out.
    expect(isOffStrip({ x: 400, y: 50 }, STRIP, true)).toBe(true);
    expect(isOffStrip({ x: 400, y: 40 }, STRIP, true)).toBe(false);
    // Past the end of the strip, where another screen may begin.
    expect(isOffStrip({ x: 920, y: 20 }, STRIP, false)).toBe(false);
    expect(isOffStrip({ x: 960, y: 20 }, STRIP, false)).toBe(true);
});

const pointer = (type: string, clientX: number, clientY: number): PointerEvent =>
    // SAFETY: a pointer's event as the carry reads one: a mouse's, with which pointer it is.
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }), {
        pointerType: `mouse`,
        pointerId: 1,
    }) as unknown as PointerEvent;

it.each<[string, number, number, number]>([
    // Three of 100 and one of 300 among them, at 100 to 400, by how far that one is drawn from its own place.
    [`stays while its edge has not reached the next one's middle`, 100, 49, 1],
    [`goes past it once it has`, 100, 51, 2],
    [`gets to the start as its own start does, however wide it is`, 100, -60, 0],
])(`a wide one %s`, (_what, _left, dx, slot) => {
    expect(slotOnceAt({ middles: [50, 250, 450, 550], from: 1, width: 300 }, dx)).toBe(slot);
});

describe(`one with somewhere to go`, () => {
    // Three things along a strip 32 high, as a layout would have them: a tab of 100, two of 100 that stand as one, a tab of 100.
    const UNITS: Readonly<Record<string, string>> = { a: `a`, b: `b`, b2: `b`, c: `c` };
    const BOXES: Readonly<Record<string, readonly [number, number]>> = { a: [0, 100], b: [100, 200], c: [300, 100] };
    const stage = (leaves = true) => {
        const strip = document.createElement(`div`);
        strip.getBoundingClientRect = () => new DOMRect(0, 0, 400, 32);
        const bar = document.createElement(`div`);
        bar.getBoundingClientRect = () => new DOMRect(0, 0, 600, 32);
        const said: string[] = [];
        const carrier: StripCarrier<string> = {
            over: (id, at) => void said.push(`${id} over ${at.x},${at.y}`),
            back: () => void said.push(`back`),
            drop: (id, at) => void said.push(`${id} dropped at ${at.x},${at.y}`),
        };
        const scope = effectScope();
        const carry = scope.run(() =>
            useStripCarry({
                strip: () => strip,
                bar: () => bar,
                boxOf: (unit) => {
                    const [left, width] = BOXES[unit] ?? [0, 0];
                    return { left, offset: left, width };
                },
                unitOf: (id) => UNITS[id] ?? id,
                runOf: () => [`a`, `b`, `c`],
                carrier: () => (leaves ? carrier : undefined),
                moved: (unit, to) => void said.push(`moved ${unit} to ${to}`),
            }),
        );
        if (carry === undefined) {
            throw new Error(`the scope ran nothing`);
        }
        return { said, carry, scope };
    };
    const move = (x: number, y: number): boolean => window.dispatchEvent(pointer(`pointermove`, x, y));

    it(`leaves alone, with the pointer, and goes where it is let go`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 230, 10), `b2`);
        move(232, 30);
        // Along the strip it has the one it stands with beside it.
        expect([carry.carrying(`b`), carry.carrying(`b2`), carry.carrying(`a`)]).toEqual([true, true, false]);
        move(240, 80);
        expect([carry.lifted.value, carry.busy()]).toEqual([`b2`, false]);
        window.dispatchEvent(pointer(`pointerup`, 240, 80));
        expect(said).toEqual([`b2 over 240,80`, `b2 dropped at 240,80`]);
        expect(carry.lifted.value).toBeUndefined();
        scope.stop();
    });

    it(`is carried along the strip again once it is over it, on any part of its bar`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        move(260, 16);
        expect(carry.lifted.value).toBeUndefined();
        expect([carry.shiftOf(`b`), carry.shiftOf(`b2`), carry.shiftOf(`c`)]).toEqual([130, 130, -200]);
        move(560, 16);
        window.dispatchEvent(pointer(`pointerup`, 560, 16));
        expect(said).toEqual([`b over 140,80`, `back`, `moved b to 2`]);
        scope.stop();
    });

    it(`stays where it was on Escape, and with the strip that had it`, () => {
        const first = stage();
        first.carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }));
        window.dispatchEvent(pointer(`pointerup`, 140, 80));
        expect(first.said).toEqual([`b over 140,80`, `back`]);
        first.scope.stop();
        const second = stage();
        second.carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        second.scope.stop();
        expect(second.said.at(-1)).toBe(`back`);
    });

    it(`trades places on the strip and goes no further where nothing has it off it`, () => {
        const { said, carry, scope } = stage(false);
        carry.press(pointer(`pointerdown`, 130, 10), `b`);
        // Down is no way for it to go.
        move(131, 80);
        expect(carry.busy()).toBe(false);
        move(30, 200);
        window.dispatchEvent(pointer(`pointerup`, 30, 200));
        expect(said).toEqual([`moved b to 0`]);
        scope.stop();
    });
});
