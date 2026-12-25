// A modifier pressed on the row over a phone's keyboard goes with the next key typed, once.
import { armedKeys } from "./armedKeys";

test("the next letter goes as a chord with what is armed, and the one after it as itself", () => {
    const armed = armedKeys();
    armed.toggle(`ctrl`);
    expect(armed.over({ type: `text`, text: `C` })).toEqual({ type: `key`, key: `c`, code: `KeyC`, action: `press`, ctrl: true });
    expect(armed.over({ type: `text`, text: `c` })).toEqual({ type: `text`, text: `c` });
});

test("a key that names itself takes every modifier armed", () => {
    const armed = armedKeys();
    armed.toggle(`ctrl`);
    armed.toggle(`shift`);
    expect(armed.over({ type: `key`, key: `Tab`, code: `Tab`, action: `press` })).toEqual({
        type: `key`,
        key: `Tab`,
        code: `Tab`,
        action: `press`,
        ctrl: true,
        shift: true,
    });
    expect(armed.on).toEqual({ ctrl: false, alt: false, shift: false });
});

// A pointer moving under an armed Ctrl, or a word a keyboard writes at once, is no key: the modifier waits for one.
test("what is no single key goes by and leaves the modifier armed", () => {
    const armed = armedKeys();
    armed.toggle(`alt`);
    const word = { type: `text`, text: `hello` } as const;
    const move = { type: `mouse`, action: `move`, x: 1, y: 1 } as const;
    expect([armed.over(word), armed.over(move)]).toEqual([word, move]);
    expect(armed.on.alt).toBe(true);
});

test("pressed again, a modifier is let go of", () => {
    const armed = armedKeys();
    armed.toggle(`ctrl`);
    armed.toggle(`ctrl`);
    expect(armed.over({ type: `text`, text: `a` })).toEqual({ type: `text`, text: `a` });
});
