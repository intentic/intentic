import "@intentic/testing/dom";
import { useVocabulary, vocabularyFor } from "./vocabulary";
import { adoptSandboxMode } from "../../app/useAudience";

// Both columns are read through the same table, so the checks below are about the table's shape rather than any one
// word: a key present in one column and not the other would be a maker screen with a developer word on it.

// The app's catalog is registered by the package preload, so the words below are the real ones rather than their keys.
beforeEach(() => {
    localStorage.clear();
});

describe(`the vocabulary table`, () => {
    it(`spells every key in both columns, and never with the empty string`, () => {
        const developer = vocabularyFor(`developer`);
        const maker = vocabularyFor(`maker`);

        expect(Object.keys(maker).toSorted()).toEqual(Object.keys(developer).toSorted());
        // The two rows that are a message per argument, read at a count that takes the plural and at a branch.
        for (const { pendingChanges, landOnto, ...rows } of [developer, maker]) {
            for (const [key, value] of Object.entries({ ...rows, pendingChanges: pendingChanges(2), landOnto: landOnto(`main`) })) {
                expect(value.trim(), key).not.toBe(``);
            }
        }
    });

    it(`keeps git's own words for a developer and plain ones for a maker`, () => {
        expect(vocabularyFor(`developer`).land).toBe(`Land now`);
        expect(vocabularyFor(`maker`).land).toBe(`Accept`);
        // The card's standing around the same press, which the desktop app and a browser tab once named two ways.
        expect(vocabularyFor(`developer`).readyToLand).toBe(`Ready to land`);
        expect(vocabularyFor(`maker`).readyToLand).toBe(`Ready to accept`);
        expect(vocabularyFor(`developer`).reviewAndLand).toBe(`View & land`);
        expect(vocabularyFor(`maker`).reviewAndLand).toBe(`Look & accept`);
        expect(vocabularyFor(`maker`).landed).toBe(`Accepted`);
        expect(vocabularyFor(`maker`).couldntLand).toBe(`Couldn't accept`);
        expect(vocabularyFor(`maker`).publish).toBe(vocabularyFor(`maker`).push);
    });

    it(`counts the changes in one message per audience`, () => {
        expect(vocabularyFor(`developer`).pendingChanges(1)).toBe(`1 uncommitted change`);
        expect(vocabularyFor(`developer`).pendingChanges(6)).toBe(`6 uncommitted changes`);
        expect(vocabularyFor(`maker`).pendingChanges(3)).toBe(`3 unsaved changes`);
    });

    it(`follows the sandbox's mode as it changes`, () => {
        const words = useVocabulary();

        expect(words.value.home).toBe(`Workspace`);
        adoptSandboxMode(`hands-off`);
        expect(words.value.home).toBe(`Projects`);
        adoptSandboxMode(`hands-on`);
        expect(words.value.home).toBe(`Workspace`);
    });
});
