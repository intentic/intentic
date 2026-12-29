// A tab under the pointer: when it is off the strip and when on it again, who steps aside, what it comes to let go, and what its
// carrier is told. Where on the strip it comes is stripPlace's.
import "@intentic/testing/dom";
import { effectScope } from "vue";
import { isOffStrip, type StripCarrier, useStripCarry } from "./stripCarry";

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

const pointer = (type: string, clientX: number, clientY: number, buttons = type === `pointerup` ? 0 : 1): PointerEvent =>
    // SAFETY: a pointer's event as the carry reads one: a mouse's, with which pointer it is.
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY, buttons }), {
        pointerType: `mouse`,
        pointerId: 1,
    }) as unknown as PointerEvent;

describe(`one with somewhere to go`, () => {
    // Three things along a strip 32 high, as a layout would have them: a tab of 100, two of 100 that stand as one, a tab of 100.
    const UNITS: Readonly<Record<string, string>> = { a: `a`, b: `b`, b2: `b`, c: `c` };
    const ORDER = [`a`, `b`, `b2`, `c`];
    const stage = ({ leaves = true, joins = false } = {}) => {
        let order = ORDER;
        const strip = document.createElement(`div`);
        strip.getBoundingClientRect = () => new DOMRect(0, 0, 400, 32);
        const bar = document.createElement(`div`);
        bar.getBoundingClientRect = () => new DOMRect(0, 0, 600, 32);
        const said: string[] = [];
        const carrier: StripCarrier<string> = {
            over: (id, at) => void said.push(`${id} over ${at.x},${at.y}`),
            back: () => void said.push(`back`),
            drop: (id, at) => void said.push(`${id} dropped at ${at.x},${at.y}`),
            joins: (id, by, side) => void said.push(`${id} ${side} of ${by}?`),
            apart: () => void said.push(`joins none`),
        };
        const scope = effectScope();
        const carry = scope.run(() =>
            useStripCarry({
                strip: () => strip,
                bar: () => bar,
                boxOf: (id) => (order.includes(id) ? { offset: order.indexOf(id) * 100, width: 100 } : undefined),
                standing: () => order.map((id) => ({ id, unit: UNITS[id] ?? id })),
                runOf: () => order,
                joins: () => joins,
                carrier: () => (leaves ? carrier : undefined),
                moved: (id, to) => void said.push(`moved ${id} to ${to}`),
                parted: (id, to) => void said.push(`parted ${id} to ${to}`),
                joined: (id, { by, side }) => void said.push(`joined ${id} ${side} of ${by}`),
                pressed: (id, whole) => void said.push(`pressed ${id}${whole ? ` and its own` : ``}`),
            }),
        );
        if (carry === undefined) {
            throw new Error(`the scope ran nothing`);
        }
        const now = (ids: readonly string[]): void => {
            order = [...ids];
            carry.changed();
        };
        return { said, carry, scope, strip, now };
    };
    const move = (x: number, y: number): boolean => window.dispatchEvent(pointer(`pointermove`, x, y));

    it(`leaves alone, with the pointer, and goes where it is let go`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 230, 10), `b2`);
        move(232, 30);
        // What is pressed is what moves, and not the one it stands with.
        expect([carry.carrying(`b`), carry.carrying(`b2`), carry.carrying(`a`)]).toEqual([false, true, false]);
        move(240, 80);
        expect([carry.lifted.value, carry.busy()]).toEqual([`b2`, false]);
        window.dispatchEvent(pointer(`pointerup`, 240, 80));
        expect(said).toEqual([`b2 over 240,80`, `b2 dropped at 240,80`]);
        expect(carry.lifted.value).toBeUndefined();
        scope.stop();
    });

    it(`is carried along the strip again once it is over it, on any part of its bar`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 30, 10), `a`);
        move(40, 80);
        move(290, 16);
        expect(carry.lifted.value).toBeUndefined();
        expect([carry.shiftOf(`a`), carry.shiftOf(`b`), carry.shiftOf(`b2`), carry.shiftOf(`c`)]).toEqual([260, -100, -100, -100]);
        move(560, 16);
        window.dispatchEvent(pointer(`pointerup`, 560, 16));
        expect(said).toEqual([`a over 40,80`, `back`, `moved a to 3`]);
        scope.stop();
    });

    it(`is drawn in its new place until the strip has it there`, () => {
        const { carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 30, 10), `a`);
        move(290, 16);
        window.dispatchEvent(pointer(`pointerup`, 290, 16));
        expect([carry.busy(), carry.docked(), carry.shiftOf(`a`), carry.shiftOf(`c`)]).toEqual([true, true, 300, -100]);
        carry.settled();
        expect([carry.busy(), carry.shiftOf(`a`), carry.shiftOf(`c`)]).toEqual([false, 0, 0]);
        scope.stop();
    });

    it(`is pulled out of the ones it stands with, and all of them are moved by what holds them`, () => {
        const { said, carry, scope } = stage();
        carry.press(pointer(`pointerdown`, 150, 10), `b`);
        move(120, 16);
        expect(carry.standing().map((one) => one.unit === carry.standing()[1]?.unit)).toEqual([false, true, false, false]);
        window.dispatchEvent(pointer(`pointerup`, 120, 16));
        // Not far enough to be out, it is where it was, and pressed.
        carry.press(pointer(`pointerdown`, 150, 10), `b`);
        move(140, 16);
        window.dispatchEvent(pointer(`pointerup`, 140, 16));
        carry.press(pointer(`pointerdown`, 150, 10), `b`);
        move(220, 16);
        window.dispatchEvent(pointer(`pointerup`, 220, 16));
        carry.press(pointer(`pointerdown`, 200, 10), `b2`, true);
        move(270, 16);
        expect([carry.carrying(`b`), carry.carrying(`b2`), carry.shiftOf(`b`), carry.shiftOf(`c`)]).toEqual([true, true, 70, -200]);
        // Nor do they leave the strip together.
        move(270, 90);
        window.dispatchEvent(pointer(`pointerup`, 270, 90));
        expect(said).toEqual([`parted b to 1`, `pressed b`, `joined b right of b2`, `moved b2 to 2`]);
        scope.stop();
    });

    it(`joins the one it rests on, and none it only passes`, () => {
        jest.useFakeTimers();
        const { said, carry, scope } = stage({ joins: true });
        carry.press(pointer(`pointerdown`, 350, 10), `c`);
        move(290, 16);
        expect([carry.docked(), carry.joining(`b2`)]).toEqual([false, false]);
        // Still on its way.
        jest.advanceTimersByTime(100);
        move(270, 16);
        jest.advanceTimersByTime(100);
        expect(carry.docked()).toBe(false);
        jest.advanceTimersByTime(60);
        expect([carry.docked(), carry.joining(`b2`), carry.joining(`c`), carry.joining(`a`)]).toEqual([true, true, true, false]);
        // In its place beside it, wherever the pointer is.
        expect(carry.shiftOf(`c`)).toBe(0);
        window.dispatchEvent(pointer(`pointerup`, 270, 16));
        expect(said).toEqual([`c right of b2?`, `joins none`, `joined c right of b2`]);
        said.length = 0;
        // Thrown over it, it is past it.
        carry.press(pointer(`pointerdown`, 50, 10), `a`);
        move(190, 16);
        window.dispatchEvent(pointer(`pointerup`, 190, 16));
        expect(said).toEqual([`moved a to 2`]);
        scope.stop();
        jest.useRealTimers();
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

    it(`is let go of where the button is up and nobody saw it go up`, () => {
        jest.useFakeTimers();
        const { said, carry, scope } = stage({ joins: true });
        carry.press(pointer(`pointerdown`, 350, 10), `c`);
        move(290, 16);
        jest.advanceTimersByTime(200);
        expect(carry.docked()).toBe(true);
        window.dispatchEvent(pointer(`pointermove`, 40, 16, 0));
        expect([carry.busy(), carry.joining(`b2`)]).toEqual([false, false]);
        move(200, 90);
        expect(said).toEqual([`c right of b2?`, `joins none`]);
        scope.stop();
        jest.useRealTimers();
    });

    it(`was pressed all the same by a hand that shook, and not by one that went away and came back`, () => {
        const { said, carry, scope } = stage();
        for (const [id, whole, ...by] of [
            [`a`, false, 9],
            [`b2`, true, -14],
            [`a`, false, 45, 2],
        ] as const) {
            carry.press(pointer(`pointerdown`, 50, 10), id, whole);
            by.forEach((x) => move(50 + x, 12));
            window.dispatchEvent(pointer(`pointerup`, 52, 12));
        }
        expect(said).toEqual([`pressed a`, `pressed b2 and its own`]);
        scope.stop();
    });

    it(`goes on along the strip as that has become meanwhile, and is let go of once it is gone from it`, () => {
        const { said, carry, scope, now } = stage();
        carry.press(pointer(`pointerdown`, 330, 10), `c`);
        move(310, 16);
        // The one before the two is gone: it is a place nearer to the start, and no further from the pointer.
        now([`b`, `b2`, `c`]);
        expect(carry.shiftOf(`c`)).toBe(80);
        move(90, 16);
        window.dispatchEvent(pointer(`pointerup`, 90, 16));
        expect(said).toEqual([`moved c to 0`]);
        carry.press(pointer(`pointerdown`, 230, 10), `c`);
        move(240, 90);
        now([`b`, `b2`]);
        expect([carry.busy(), carry.lifted.value]).toEqual([false, undefined]);
        window.dispatchEvent(pointer(`pointerup`, 240, 90));
        expect(said.slice(1)).toEqual([`c over 240,90`, `back`]);
        scope.stop();
    });

    it(`stays under the pointer as the strip scrolls, and near an end has the rest of it come by as far as it goes`, async () => {
        const { carry, scope, strip } = stage();
        Object.defineProperties(strip, { clientWidth: { value: 250 } });
        strip.getBoundingClientRect = () => new DOMRect(0, 0, 250, 32);
        carry.press(pointer(`pointerdown`, 30, 10), `a`);
        move(60, 16);
        strip.scrollLeft = 70;
        strip.dispatchEvent(new Event(`scroll`));
        expect(carry.shiftOf(`a`)).toBe(100);
        move(245, 16);
        await new Promise((resolve) => setTimeout(resolve, 500));
        // Four of 100, and what is free after them, in 250.
        expect(strip.scrollLeft).toBe(158);
        window.dispatchEvent(pointer(`pointerup`, 245, 16));
        scope.stop();
    });

    it(`trades places on the strip and goes no further where nothing has it off it`, () => {
        const { said, carry, scope } = stage({ leaves: false });
        carry.press(pointer(`pointerdown`, 330, 10), `c`);
        // Down is no way for it to go.
        move(331, 80);
        expect(carry.busy()).toBe(false);
        move(30, 200);
        window.dispatchEvent(pointer(`pointerup`, 30, 200));
        expect(said).toEqual([`moved c to 0`]);
        scope.stop();
    });
});
