// Pins the words preference: the browser's copy only paints until the sandbox answers, and the sandbox's mode decides the
// words. jsdom: definePreference writes to localStorage.
import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";

// Re-imported fresh per test, since the subject is a module-scope singleton.
const load = () => freshImport<typeof import("./useAudience")>("./useAudience", import.meta.url);

beforeEach(() => {
    localStorage.clear();
});

describe(`useAudience`, () => {
    it(`reads as developer with nothing stored, following no sandbox yet`, async () => {
        const { useAudience } = await load();

        expect(useAudience().audience.value).toBe(`developer`);
        expect(useAudience().maker.value).toBe(false);
        expect(useAudience().mode.value).toBeUndefined();
    });

    it(`paints the words it was last told before any sandbox answers`, async () => {
        localStorage.setItem(`ui-audience`, `maker`);
        const { useAudience } = await load();

        expect(useAudience().maker.value).toBe(true);
    });

    it(`treats a stored value that is not an audience as developer`, async () => {
        localStorage.setItem(`ui-audience`, `wizard`);
        const { useAudience } = await load();

        expect(useAudience().audience.value).toBe(`developer`);
    });

    it(`wears the words the sandbox's mode speaks, and keeps them to paint the next load`, async () => {
        const { adoptSandboxMode, useAudience } = await load();

        adoptSandboxMode(`hands-off`);

        expect(useAudience().audience.value).toBe(`maker`);
        expect(useAudience().mode.value).toBe(`hands-off`);
        expect(localStorage.getItem(`ui-audience`)).toBe(`maker`);

        adoptSandboxMode(`hands-on`);

        expect(useAudience().audience.value).toBe(`developer`);
        expect(localStorage.getItem(`ui-audience`)).toBe(`developer`);
    });

    it(`reads a sandbox that says no mode as the hands-on one it is`, async () => {
        localStorage.setItem(`ui-audience`, `maker`);
        const { adoptSandboxMode, useAudience } = await load();

        adoptSandboxMode(undefined);

        expect(useAudience().audience.value).toBe(`developer`);
        expect(useAudience().mode.value).toBeUndefined();
    });
});
