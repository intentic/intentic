import { type EffectScope, effectScope } from "vue";
import { arrowFor, controlCode, useTouchKeys, withArmedCtrl } from "./useTouchKeys";

// Pins the touch keys: an armed Ctrl bends the next thing typed, once, wherever it was typed; what xterm answers a program
// by itself goes by it; and an arrow goes out in the spelling the program in front asked for.

const scopes: EffectScope[] = [];

const stage = () => {
    const scope = effectScope();
    scopes.push(scope);
    return { scope, keys: scope.run(() => useTouchKeys())! };
};

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

describe(`the touch keys`, () => {
    it(`turns a letter into its control code and passes anything else through`, () => {
        expect([controlCode(`c`), controlCode(`D`), controlCode(`[`), controlCode(`1`)]).toEqual([`\x03`, `\x04`, `\x1b`, `1`]);
    });

    it(`sends the next key typed as its control code, once`, () => {
        const { keys } = stage();
        keys.toggleCtrl();
        expect([withArmedCtrl(`c`), withArmedCtrl(`c`), keys.ctrlArmed.value]).toEqual([`\x03`, `c`, false]);
    });

    it(`takes an arrow a word at a time`, () => {
        const { keys } = stage();
        keys.toggleCtrl();
        expect([withArmedCtrl(`\x1b[D`), withArmedCtrl(`\x1b[D`)]).toEqual([`\x1b[1;5D`, `\x1b[D`]);
        keys.toggleCtrl();
        expect(withArmedCtrl(`\x1bOC`)).toBe(`\x1b[1;5C`);
    });

    it(`waits past what the terminal answers by itself, and lets a whole word through`, () => {
        const { keys } = stage();
        keys.toggleCtrl();
        expect([withArmedCtrl(`\x1b[?62;c`), keys.ctrlArmed.value]).toEqual([`\x1b[?62;c`, true]);
        expect([withArmedCtrl(`hello`), keys.ctrlArmed.value]).toEqual([`hello`, false]);
    });

    it(`is let go by a second press, and by the keys going`, () => {
        const { scope, keys } = stage();
        keys.toggleCtrl();
        keys.toggleCtrl();
        expect(withArmedCtrl(`c`)).toBe(`c`);
        keys.toggleCtrl();
        scope.stop();
        expect(withArmedCtrl(`c`)).toBe(`c`);
    });

    it(`spells an arrow as the program in front asked`, () => {
        expect([arrowFor(`\x1b[A`, false), arrowFor(`\x1b[A`, true), arrowFor(`\t`, true)]).toEqual([`\x1b[A`, `\x1bOA`, `\t`]);
    });

    it(`has what stops, completes and moves before what a phone's keyboard also has`, () => {
        const { keys } = stage();
        expect([keys.KEYS.value.interrupt.data, ...keys.KEYS.value.rest.map((key) => key.data)]).toEqual([
            `\x03`,
            `\t`,
            `\x1b`,
            `\x1b[D`,
            `\x1b[A`,
            `\x1b[B`,
            `\x1b[C`,
            `/`,
            `-`,
            `|`,
            `~`,
        ]);
    });
});
