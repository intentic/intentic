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
        // The rows that are a message per argument, read at a count that takes the plural, at a branch and at a name.
        for (const { pendingChanges, landOnto, landedInto, ...rows } of [developer, maker]) {
            for (const [key, value] of Object.entries({ ...rows, pendingChanges: pendingChanges(2), landOnto: landOnto(`main`), landedInto: landedInto(`Fix login`) })) {
                expect(value.trim(), key).not.toBe(``);
            }
        }
    });

    it(`calls hands-off work threads while developer mode keeps agents`, () => {
        expect(vocabularyFor(`developer`)).toMatchObject({ agents: `Agents`, newAgent: `New agent` });
        expect(vocabularyFor(`maker`)).toMatchObject({
            agents: `Threads`,
            newAgent: `New thread`,
            searchAgents: `Search all threads…`,
            renameAgent: `Rename thread`,
            archiveAgent: `Archive thread`,
            untitledAgent: `Untitled thread`,
        });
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
