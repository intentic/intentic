// A tab under the pointer: when it is off the strip and when on it again, who steps aside, and what its carrier is told.
import "@intentic/testing/dom";
import { effectScope } from "vue";
import { isOffStrip, type StripCarrier, stepsAside, useStripCarry } from "./stripCarry";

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

it(`has those between its place and the one it is over step toward the place it left`, () => {
    expect([0, 1, 2, 3].map((at) => stepsAside(at, 0, 2, 50))).toEqual([0, -50, -50, 0]);
    expect([0, 1, 2, 3].map((at) => stepsAside(at, 3, 1, 50))).toEqual([0, 50, 50, 0]);
    expect([0, 1].map((at) => stepsAside(at, 1, 1, 50))).toEqual([0, 0]);
});

const pointer = (type: string, clientX: number, clientY: number): PointerEvent =>
    // SAFETY: a pointer's event as the carry reads one: a mouse's, with which pointer it is.
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }), {
        pointerType: `mouse`,
        pointerId: 1,
    }) as unknown as PointerEvent;

describe(`one with somewhere to go`, () => {
    // Three tabs of 100 along a strip 32 high, as a layout would have them.
    const stage = (leaves = true) => {
        const strip = document.createElement(`div`);
        strip.getBoundingClientRect = () => new DOMRect(0, 0, 300, 32);
        const bar = document.createElement(`div`);
        bar.getBoundingClientRect = () => new DOMRect(0, 0, 600, 32);
        const tabs = [`a`, `b`, `c`].map((id, at) => {
            const tab = document.createElement(`div`);
            Object.defineProperties(tab, { offsetWidth: { value: 100 }, offsetLeft: { value: at * 100 } });
            tab.getBoundingClientRect = () => new DOMRect(at * 100, 0, 100, 32);
            return [id, tab] as const;
        });
        const said: string[] = [];
        const carrier: StripCarrier = {
            lift: (id, at, grip) => void said.push(`lift ${id} at ${at.x},${at.y} by ${grip.x},${grip.y}`),
            move: (at, over) => void said.push(`${over ? `over` : `off`} ${at.x}`),
            drop: (landed) => void said.push(landed === undefined ? `dropped off` : `dropped at ${landed.to}`),
            cancel: () => void said.push(`cancelled`),
        };
        const scope = effectScope();
        const carry = scope.run(() =>
            useStripCarry({
                strip: () => strip,
                bar: () => bar,
                elementOf: (id) => new Map(tabs).get(id),
                runOf: () => [`a`, `b`, `c`],
                leaves: () => leaves,
                carrier: () => carrier,
                moved: (id, to) => void said.push(`moved ${id} to ${to}`),
            }),
        );
        if (carry === undefined) {
            throw new Error(`the scope ran nothing`);
        }
        return { said, carry, scope };
    };
    const move = (x: number, y: number): boolean => window.dispatchEvent(pointer(`pointermove`, x, y));

    it(`leaves with the pointer holding it where it was pressed, and lands where it is let go`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(132, 30);
        expect(carry.carrying(`b`)).toBe(true);
        move(140, 80);
        expect(carry.lifted.value).toBe(`b`);
        expect(carry.busy()).toBe(false);
        move(200, 300);
        window.dispatchEvent(pointer(`pointerup`, 200, 300));
        expect(said).toEqual([`lift b at 140,80 by 30,10`, `off 200`, `dropped off`]);
        expect(carry.lifted.value).toBeUndefined();
        scope.stop();
    });

    it(`is a tab among the others again over the strip, and lands in the place it is over`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        move(250, 16);
        expect(carry.lifted.value).toBeUndefined();
        expect(carry.shiftOf(`b`)).toBe(120);
        expect(carry.shiftOf(`c`)).toBe(-100);
        window.dispatchEvent(pointer(`pointerup`, 250, 16));
        expect(said).toEqual([`lift b at 140,80 by 30,10`, `over 250`, `dropped at 2`]);
        scope.stop();
    });

    it(`is on the strip wherever on its bar it is, beside the last tab too`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(500, 16);
        expect(carry.lifted.value).toBeUndefined();
        move(500, 200);
        expect(carry.lifted.value).toBe(`b`);
        move(520, 16);
        expect(carry.lifted.value).toBeUndefined();
        window.dispatchEvent(pointer(`pointerup`, 520, 16));
        expect(said).toEqual([`lift b at 500,200 by 30,10`, `over 520`, `dropped at 2`]);
        scope.stop();
    });

    it(`goes back where it was on Escape, and with the strip that had it`, () => {
        const first = stage();
        first.carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }));
        window.dispatchEvent(pointer(`pointerup`, 140, 80));
        expect(first.said).toEqual([`lift b at 140,80 by 30,10`, `cancelled`]);
        first.scope.stop();
        const second = stage();
        second.carry.press(pointer(`pointerdown`, 130, 10), `b`);
        move(140, 80);
        second.scope.stop();
        expect(second.said.at(-1)).toBe(`cancelled`);
    });

    it(`trades places on the strip and goes no further where it may not leave`, () => {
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
