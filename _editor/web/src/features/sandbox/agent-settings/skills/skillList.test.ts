// WHAT THE LIST LOOKED LIKE BEFORE: forty-one rows in the order the daemon happened to return them, of which
// twelve could be switched and the rest were cheatsheets that arrived with an account. Four of those rows were
// the same Product Hunt skill under four connected logins, and the two the reader had written themselves were
// somewhere in the middle of it. What is pinned here is which shelf each skill sits on and in what order, why the
// filter reads more than the name, and when a trigger line earns a doubt.
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { matchesSkill, shelvesOf, triggerDoubt } from "./skillList";

const skill = (over: Partial<SkillSummary> & Pick<SkillSummary, `name`>): SkillSummary => ({
    id: over.name,
    description: `Use when asked.`,
    origin: `own`,
    enabled: true,
    switchable: false,
    editable: false,
    removable: false,
    ...over,
});

const connection = (id: string, kind: CapabilitySummary[`kind`]): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config: {},
    secrets: [],
});

it(`shelves the reader's own first, then role kits, then each connection's tile section, extensions together, built-ins last`, () => {
    const list = [
        skill({ name: `prod-box`, origin: `capability`, owner: `prod` }),
        skill({ name: `lsp`, origin: `builtin`, switchable: true }),
        skill({ name: `documenting`, origin: `extension`, owner: `documentation` }),
        skill({ name: `review`, origin: `plugin`, owner: `pack` }),
        // Its connection is gone or unknown to the catalog: still listed, under a plain heading after the sections.
        skill({ name: `orphan`, origin: `capability`, owner: `removed-long-ago` }),
        skill({ name: `notes` }),
        skill({ name: `scratch`, origin: `dropped`, removable: true }),
        skill({ name: `triage`, origin: `role`, owner: `Support` }),
    ];
    const shelves = shelvesOf(list, { capabilities: [connection(`prod`, `ssh`)], extensions: [] });
    expect(shelves.map((shelf) => [shelf.key, shelf.skills.map((entry) => entry.name)])).toEqual([
        // Written here or dropped into the workspace: both are the reader's to change.
        [`yours`, [`notes`, `scratch`]],
        [`roles`, [`triage`]],
        [`servers`, [`prod-box`]],
        [`connections`, [`orphan`]],
        [`extensions`, [`documenting`, `review`]],
        [`builtin`, [`lsp`]],
    ]);
});

it(`finds a shelved skill by where it came from, not only by its name`, () => {
    const row = skill({ name: `npmjs`, origin: `capability`, owner: `npmjs`, description: `Approve staged publishes.` });
    // The provenance word, which is what somebody accounting for what their agent carries actually types.
    expect(matchesSkill(row, `connection`)).toBe(true);
    expect(matchesSkill(row, `publishes`)).toBe(true);
    expect(matchesSkill(row, `discord`)).toBe(false);
    // An empty query is not a filter: every row survives it.
    expect(matchesSkill(row, ``)).toBe(true);
});

it(`doubts a trigger line that names no occasion, and never one that does or that runs long`, () => {
    expect(triggerDoubt(``)).toBe(`empty`);
    expect(triggerDoubt(`   `)).toBe(`empty`);
    // A label, not a "use when": what the agent reads every turn gives it nothing to match a task against.
    expect(triggerDoubt(`The summary scanner brief for Replay vision`)).toBe(`vague`);
    expect(triggerDoubt(`Use when the user asks for release notes.`)).toBeUndefined();
    expect(triggerDoubt(`Read BEFORE searching for CSS classes.`)).toBeUndefined();
    // Long enough to be describing its occasions in words the check doesn't know.
    expect(
        triggerDoubt(`Read binary files (docx, xlsx, pptx, pdf, odt, epub, ipynb, images, audio, archives, V8 profiles) as budgeted markdown with fileq`),
    ).toBeUndefined();
});
