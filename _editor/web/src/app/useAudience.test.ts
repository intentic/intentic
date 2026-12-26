// Pins the words preference: the browser's copy only paints until the sandbox answers, and the sandbox's mode decides the
// words. jsdom: definePreference writes to localStorage.
import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";

// Re-imported fresh per test, since the subject is a module-scope singleton.
const load = () => freshImport<typeof import("./useAudience")>("./useAudience", import.meta.url);

beforeEach(() => {
    localStorage.clear();
});

it(`paints the words it was last told until the sandbox's mode decides them, and keeps those for the next load`, async () => {
    localStorage.setItem(`ui-audience`, `maker`);
    const { adoptSandboxMode, useAudience } = await load();
    const { audience } = useAudience();
    expect(audience.value).toBe(`maker`);
    adoptSandboxMode(`hands-on`);
    expect([audience.value, localStorage.getItem(`ui-audience`)]).toEqual([`developer`, `developer`]);
    adoptSandboxMode(`hands-off`);
    expect([audience.value, localStorage.getItem(`ui-audience`)]).toEqual([`maker`, `maker`]);
    // A daemon from before the mode says none, and is the hands-on sandbox it always was.
    adoptSandboxMode(undefined);
    expect(audience.value).toBe(`developer`);
});

it(`reads a stored value that is no audience as developer`, async () => {
    localStorage.setItem(`ui-audience`, `wizard`);
    expect((await load()).useAudience().audience.value).toBe(`developer`);
});
