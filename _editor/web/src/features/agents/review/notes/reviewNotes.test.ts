import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import { type Component, nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";
import AgentConflictReport from "./AgentConflictReport.vue";
import AgentIgnoredReport from "./AgentIgnoredReport.vue";
import AgentScratchReport from "./AgentScratchReport.vue";
import ReviewDependencyNotes from "./ReviewDependencyNotes.vue";
import ReviewExtensionNotes from "./ReviewExtensionNotes.vue";

// What the notes above a review offer and hand back: which way out a refused land gets, exactly which files a press
// deletes, copies or commits, and what a land takes on or turns on, which the reader agrees to by pressing it.

const onPage = mounting();
const mount = async (note: Component, props: Record<string, unknown>): Promise<HTMLElement> => {
    const host = onPage(note, props);
    await nextTick();
    return host;
};

const text = (el: Element): string => (el.textContent ?? ``).replace(/\s+/g, ` `).trim();
const presses = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll(`button`)];
const named = (el: HTMLElement, label: string): HTMLButtonElement[] => presses(el).filter((button) => text(button) === label);

describe(`a refused land`, () => {
    const blocked = (...paths: readonly (readonly [string, string])[]) => [
        { repo: `root`, clean: 1, mainBranch: `main`, paths: paths.map(([path, reason]) => ({ path, reason })) },
    ];
    const agents = [`src/server.ts`, `diverged`] as const;
    const owners = [`src/schema.ts`, `workspace`] as const;
    const settings = [`${STATE_DIR}/config/roles.json`, `workspace`] as const;
    const RESTING = { streaming: false, writing: false, busy: false, asked: false, queued: false };
    const MARKERS = `Apply with conflict markers`;

    // Merging writes markers through the index, so git refuses it on any file with the owner's edits. Work brought in by
    // hand can always be recorded: without it Discard, which deletes the conversation, was the only way out (2026-10-20).
    it.each([
        [`the agent's own half`, blocked(agents), {}, [`Already merged`, MARKERS]],
        [`the owner's edits too`, blocked(agents, owners), {}, [`Open Changes`, `Already merged`]],
        [`only settings a Sandbox page wrote`, blocked(settings), {}, [`Save settings and apply`, `Already merged`]],
        [`settings and the agent's half`, blocked(settings, agents), {}, [`Save settings and apply`, `Already merged`]],
        [`settings beside a file of the owner's`, blocked(settings, owners), {}, [`Open Changes`, `Already merged`]],
        [`an agent in another sandbox`, blocked(agents), { box: `laptop` }, [`Open in laptop`, `Already merged`, MARKERS]],
        [`the fix running`, blocked(agents), { asked: true, streaming: true }, [`Stop`]],
        [`the fix waiting for a turn`, blocked(agents), { queued: true, streaming: true }, [`Cancel`]],
    ])(`offers what can clear it: %s`, async (_name, conflicts, over, offered) => {
        const el = await mount(AgentConflictReport, { ...RESTING, conflicts, ...over });
        expect(presses(el).map(text)).toEqual([`Show`, ...offered]);
    });

    it(`saves exactly the settings files that held it`, async () => {
        const saved = jest.fn();
        const el = await mount(AgentConflictReport, { ...RESTING, conflicts: blocked(settings, agents), onSaveSettings: saved });
        named(el, `Save settings and apply`)[0]!.click();
        expect(saved.mock.calls).toEqual([[[`${STATE_DIR}/config/roles.json`]]]);
    });
});

describe(`files no land carries`, () => {
    const scratch = [
        { repo: `intentic`, paths: [{ path: `src/debug.log`, reason: `byproduct`, files: 1, bytes: 512 }] },
        { repo: `root`, paths: [{ path: `newrepo/`, reason: `checkout` }] },
    ];

    // A checkout of its own cannot ride a merge, so it is only ever deleted.
    it(`includes or deletes the scratch path pressed, and never offers to include a checkout`, async () => {
        const [include, remove] = [jest.fn(), jest.fn()];
        const el = await mount(AgentScratchReport, { scratch, busy: false, streaming: false, onInclude: include, onDelete: remove });
        expect(presses(el).map(text)).toEqual([`Include`, `Delete`, `Delete`]);
        for (const button of presses(el)) {
            button.click();
        }
        expect(include.mock.calls).toEqual([[`intentic`, [`src/debug.log`]]]);
        expect(remove.mock.calls).toEqual([[`intentic`, [`src/debug.log`]], [`root`, [`newrepo/`]]]);
    });

    const frames = Array.from({ length: 5 }, (_, index) => ({ path: `out/frames/f${index}.png`, kind: `new`, bytes: 1024 }));
    const ignored = [
        { repo: `video`, paths: [{ path: `out/film.mp4`, kind: `new`, bytes: 10 }, ...frames], more: 3 },
        { repo: `root`, paths: [{ path: `poster.png`, kind: `changed`, bytes: 2048 }] },
    ];

    it(`copies one ignored file, a folder of many, or everything listed, repo by repo`, async () => {
        const copy = jest.fn();
        const el = await mount(AgentIgnoredReport, { ignored, busy: false, streaming: false, onCopy: copy });
        expect(text(el)).toContain(`10 files`);
        named(el, `Copy all into my tree`)[0]!.click();
        named(el, `Show`)[0]!.click();
        await nextTick();
        // The five frames are one row.
        expect(named(el, `Copy`)).toHaveLength(3);
        for (const button of named(el, `Copy`)) {
            button.click();
        }
        const all = frames.map((frame) => frame.path);
        expect(copy.mock.calls.map(([groups]) => groups)).toEqual([
            [{ repo: `video`, paths: [`out/film.mp4`, ...all] }, { repo: `root`, paths: [`poster.png`] }],
            [{ repo: `video`, paths: [`out/film.mp4`] }],
            [{ repo: `video`, paths: all }],
            [{ repo: `root`, paths: [`poster.png`] }],
        ]);
    });

    it(`leaves the copy of a running turn alone`, async () => {
        const report = await mount(AgentScratchReport, { scratch, busy: false, streaming: true });
        expect(presses(report).every((button) => button.disabled)).toBe(true);
        const el = await mount(AgentIgnoredReport, { ignored, busy: false, streaming: true });
        expect(named(el, `Copy all into my tree`)).toEqual([]);
        named(el, `Show`)[0]!.click();
        await nextTick();
        expect(named(el, `Copy`).every((button) => button.disabled)).toBe(true);
    });
});

it(`names each extension a land turns on, with every power it is given`, async () => {
    const el = await mount(ReviewExtensionNotes, {
        extensions: [
            { id: `acme.toolbox`, dir: `toolbox`, powers: [`calls GET /panels`, `runs a UI bundle in your browser`], approvedBefore: false },
            { id: `acme.grower`, dir: `grower`, powers: [`calls POST /panels/*/start`], approvedBefore: true },
        ],
    });
    expect([...el.querySelectorAll(`span`)].map(text)).toEqual([
        expect.stringMatching(/acme\.toolbox.*calls GET \/panels; runs a UI bundle in your browser/),
        expect.stringMatching(/acme\.grower.*calls POST \/panels\/\*\/start/),
    ]);
});

// A dependency taken on across a monorepo once drew a line per manifest, ninety of them, and pushed the review off the screen.
it(`names each dependency a land takes on by manifest, and past a few manifests once, most widespread first`, async () => {
    const adding = (paths: readonly string[]) => [
        { repo: `root`, addedDependencies: paths.map((path, index) => ({ path, added: index === 0 ? [`alpha`, `react`] : [`react`] })) },
        { repo: `docs`, addedDependencies: [{ path: `package.json`, added: [`react`] }] },
    ];
    const few = text(await mount(ReviewDependencyNotes, { repos: adding([`a/package.json`]) }));
    expect(few).toContain(`alpha, react to a/package.json`);
    expect(few).toContain(`react to docs/package.json`);
    const many = await mount(ReviewDependencyNotes, { repos: adding([`a/package.json`, `b/package.json`, `c/package.json`]) });
    expect(text(many)).toContain(`react, alpha to 4 manifests`);
    expect(text(many)).not.toContain(`docs/package.json`);
    presses(many)[0]!.click();
    await nextTick();
    expect(text(many)).toContain(`docs/package.json`);
});
