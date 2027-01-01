import { followColourScheme } from "./scheme";

const root = document.documentElement;
const original = globalThis.matchMedia;

const followed = (dark: boolean): void => {
    globalThis.matchMedia = (() => ({ matches: dark, addEventListener: () => {} })) as unknown as typeof matchMedia;
    followColourScheme();
};

afterEach(() => {
    globalThis.matchMedia = original;
    Reflect.deleteProperty(globalThis, `__INTENTIC_MODE__`);
    root.removeAttribute(`data-mode`);
    root.removeAttribute(`data-skin`);
});

// The kit puts its own scheme on as it loads (useTheme.ts), dark unless the page has said: a shared conversation, which
// loads it, was dark to every reader.
it(`hands the kit the reader's own scheme before the kit puts one on`, () => {
    followed(false);
    expect([Reflect.get(globalThis, `__INTENTIC_MODE__`), root.dataset[`mode`], root.dataset[`skin`]]).toEqual([`light`, undefined, undefined]);
    followed(true);
    expect([Reflect.get(globalThis, `__INTENTIC_MODE__`), root.dataset[`mode`], root.dataset[`skin`]]).toEqual([`dark`, `dark`, `sanctum-sunset`]);
});
