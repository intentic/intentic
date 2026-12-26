import { freshImport, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { choiceWithNothingStored } from "./analyticsConsent";

// Who is asked before anything is recorded: the EEA (its zones outside Europe/ too), the UK and Switzerland by their
// browser's time zone, erring towards asking. A browser that refuses tracking is a no wherever it is.
it.each([
    [`Europe/London`, false, `unasked`],
    [`Asia/Nicosia`, false, `unasked`],
    [`Indian/Reunion`, false, `unasked`],
    [undefined, false, `unasked`],
    [`America/New_York`, false, `allow`],
    [`UTC`, false, `allow`],
    [`Europe/Berlin`, true, `deny`],
    [`America/Los_Angeles`, true, `deny`],
] as const)(`with nothing stored, a browser in %s refusing tracking: %s starts on %s`, (zone, refuses, choice) => {
    expect(choiceWithNothingStored(zone, refuses)).toBe(choice);
});

// The same rule as the page reads it at load: the browser's own signal, and what this browser stored before.
describe(`analyticsChoice`, () => {
    const KEY = `intentic-product-analytics-consent`;
    const storage = (items: Record<string, string>) => {
        const held = new Map(Object.entries(items));
        stubGlobal(`localStorage`, {
            getItem: (key: string) => held.get(key) ?? null,
            setItem: (key: string, value: string) => held.set(key, value),
            removeItem: (key: string) => held.delete(key),
        });
    };
    const load = async (signals: { globalPrivacyControl?: boolean; doNotTrack?: string | null }, stored: Record<string, string> = {}) => {
        stubGlobal(`navigator`, signals);
        storage(stored);
        return (await freshImport<typeof import("./analyticsConsent")>(`./analyticsConsent`, import.meta.url)).analyticsChoice.value;
    };

    afterEach(() => {
        unstubAllGlobals();
    });

    it(`hears Global Privacy Control and Do Not Track, and nothing weaker`, async () => {
        expect(await load({ globalPrivacyControl: true })).toBe(`deny`);
        expect(await load({ doNotTrack: `1` })).toBe(`deny`);
        expect(await load({ globalPrivacyControl: false, doNotTrack: `0` })).toBe(`allow`);
        expect(await load({ doNotTrack: `unspecified` })).toBe(`allow`);
    });

    // Switching it on under Settings, Data is the person's own later answer for this site, and outranks the signal.
    it(`keeps an allow this browser stored, whatever the browser signals`, async () => {
        expect(await load({ globalPrivacyControl: true }, { [KEY]: `allow` })).toBe(`allow`);
        expect(await load({ globalPrivacyControl: false }, { [KEY]: `deny` })).toBe(`deny`);
    });
});
