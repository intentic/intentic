import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { gistOf, isFailing, type ShelfOf, type ShelfWords, shelfOf, shelvesOf } from "./grouping";

const words: ShelfWords = {
    chores: `Code chores`,
    other: `Other`,
    roleLabel: (id) => ({ marketing: `Marketing`, "full-access": `Full access` })[id],
};

const automation = (id: string, extra: Partial<AutomationSummary> = {}): AutomationSummary => ({
    id,
    trigger: { kind: `schedule`, cron: `0 3 * * *` },
    prompt: `Do the thing.`,
    enabled: true,
    runs: [],
    ...extra,
});

it.each<[string, Partial<AutomationSummary>, ShelfOf]>([
    [`its named group first`, { group: ` Releases `, chore: true, actsAs: `marketing` }, { key: `releases`, label: `Releases`, kind: `group` }],
    [`then the chores`, { chore: true, actsAs: `marketing` }, { key: `code chores`, label: `Code chores`, kind: `chores` }],
    [`then its role`, { actsAs: `full-access` }, { key: `full access`, label: `Full access`, kind: `role` }],
    [`a role that is gone, by its id`, { actsAs: `reddit-writer` }, { key: `reddit-writer`, label: `reddit-writer`, kind: `role` }],
    [`No accounts by name as nobody`, { actsAs: `no-accounts` }, { key: `other`, label: `Other`, kind: `other` }],
])(`files an automation by %s`, (_name, extra, shelf) => {
    expect(shelfOf(automation(`a`, extra), words)).toEqual(shelf);
});

it(`puts a group and a role of one name on one shelf, spelled as typed, and Other last`, () => {
    const shelves = shelvesOf(
        [
            automation(`rest`),
            automation(`by-role`, { actsAs: `marketing` }),
            automation(`by-group`, { group: `MARKETING` }),
            automation(`tests`, { group: `Tests` }),
        ],
        words,
    );
    expect(shelves.map((shelf) => [shelf.label, shelf.automations.map((filed) => filed.id)])).toEqual([
        [`MARKETING`, [`by-role`, `by-group`]],
        [`Tests`, [`tests`]],
        [`Other`, [`rest`]],
    ]);
});

// The sandbox's own switch-off for failing still wants somebody; the owner's, over the very same history, does not.
it(`counts as failing a last run that failed, or one the sandbox itself switched off for it`, () => {
    const failed = { at: 1, outcome: `error` as const };
    const fine = { at: 3, outcome: `completed` as const };
    const quarantined = { at: 2, failures: 3 };
    const filed = [
        automation(`failing`, { runs: [failed] }),
        automation(`recovered`, { runs: [fine, failed] }),
        automation(`off-by-hand`, { enabled: false, runs: [failed] }),
        automation(`off-by-sandbox`, { enabled: false, runs: [failed], quarantined }),
        // Nothing runs it until it is switched back on, whatever a run by hand did since.
        automation(`off-by-sandbox-run-by-hand`, { enabled: false, runs: [fine, failed], quarantined }),
        automation(`switched-back-on`, { runs: [fine, failed], quarantined }),
    ];
    expect(filed.filter(isFailing).map(({ id }) => id)).toEqual([`failing`, `off-by-sandbox`, `off-by-sandbox-run-by-hand`]);
    expect(shelvesOf(filed, words)).toMatchObject([{ on: 3, failing: 3 }]);
});

it.each<[string, string, string]>([
    [`Marketing: one post on X`, `Marketing`, `one post on X`],
    // A role's label often carries its owner's name beside the role the notes open with.
    [`growth — answers mentions`, `Owen · Growth`, `answers mentions`],
    [`Marketing: one post on X`, `Other`, `Marketing: one post on X`],
    [`C++ (nightly): build`, `C++ (nightly)`, `build`],
    [`Releases:v2 notes`, `Releases`, `Releases:v2 notes`],
    [` `, `Other`, `First line.`],
])(`says "%s" under %s as "%s"`, (note, shelf, gist) => {
    expect(gistOf({ note, prompt: `\n\n  First line.\nSecond line.` }, shelf)).toBe(gist);
});
