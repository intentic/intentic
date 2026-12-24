// jsdom because the subject is the file list: a land conflict used to be a paragraph naming a few paths above
// rows that all looked alike, forcing the reader to match strings by eye. The fix (conflicted rows pinned above every
// repo, a glyph per row, a narrowing filter) is entirely in what renders, so only rendering can pin it.
import "@intentic/testing/dom";
import type { WorkspaceModule, AgentChanges, AgentHistory } from "@intentic/sandbox-contract/schemas/git/git";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick, ref, type Ref } from "vue";
import { CONFLICT_ICON } from "../../../models/conversations/review/conflictResolution";
import { useAgentChanges } from "./useAgentChanges";
import { adoptSandboxMode } from "../../../app/useAudience";
import { useKeybindings } from "../../../workbench/commands/useKeybindings";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import { modulesKey } from "../../workspace/health/useModules";
import { router } from "../../../router";
import { IconStub } from "@intentic/ui/testing";
// The threshold the outline itself waits for, read from where it's defined rather than restated as a number here.
import { REVEAL_DELAY_MS } from "@intentic/ui/loading-reveal";

// The import chain pulls in app-wide singletons reading browser globals at import time; matches:false keeps the
// device desktop, where list and diff share the screen.
(() => {
    // jsdom implements no scrolling; selecting a row calls scrollIntoView, so this is stubbed to a no-op.
    globalThis.Element.prototype.scrollIntoView ??= (): void => {};
})();

// The only stand-ins: FileDiffPane's two inner viewers. Monaco is real but decides nothing this suite cares
// about; the list is the subject.
jest.doMock("../../workspace/viewers/DiffView.vue", () => ({ default: { render: () => null } }));
jest.doMock("../../workspace/viewers/BinaryDiffView.vue", () => ({ default: { render: () => null } }));

const { default: AgentReviewPanel } = await import("./AgentReviewPanel.vue");
// The comment toggle that decides which reading every badge prints, imported once globals are in place.
const { showComments, toggleShowComments } = (await import("../../../workbench/window/useLayout")).useLayout();
// The other list preference: size order vs. path order.
const { largestFirst } = (await import("../../../models/workspace/changes/changeWeight")).useChangeWeight();

const AGENT = `a1`;
// A refused land as the daemon reports it: nothing landed (atomic), two of five files blocked for two different
// causes in two repos. The third repo group holds none, proving a heading's count is per repo, not the report's total.
const changes: AgentChanges = {
    // Nothing reached history yet, the state a refusal leaves; that empty state is tested separately below.
    absorbed: 0,
    repos: [
        {
            repo: `root`,
            branch: `agent/a1`,
            changes: [
                // Code-only counts ride on the row; session.ts is mostly comments, so the two readings disagree on it.
                { path: `src/auth/session.ts`, status: `modified`, additions: 12, deletions: 3, code: { additions: 1, deletions: 0 }, landed: false },
                {
                    path: `src/auth/session.test.ts`,
                    status: `modified`,
                    additions: 8,
                    deletions: 0,
                    code: { additions: 8, deletions: 0 },
                    landed: false,
                },
                { path: `src/config.ts`, status: `modified`, additions: 2, deletions: 1, code: { additions: 2, deletions: 1 }, landed: false },
                { path: `assets/logo.png`, status: `modified`, landed: false },
            ],
            modules: [],
        },
        {
            repo: `docs`,
            branch: `agent/a1`,
            changes: [{ path: `README.md`, status: `modified`, additions: 1, deletions: 1, code: { additions: 1, deletions: 1 }, landed: false }],
            modules: [],
        },
    ],
    conflicts: [
        {
            repo: `root`,
            clean: 2,
            paths: [
                { path: `src/config.ts`, reason: `workspace` },
                { path: `assets/logo.png`, reason: `binary` },
            ],
        },
    ],
};

// Agent's own package layout, shipped with the diff, not looked up from /work.
const MODULES: readonly WorkspaceModule[] = [{ dir: `src/auth`, name: `@shop/auth` }];

let app: App | undefined;

// Seeded into the query cache rather than served over a stub, since the diff query is gated on daemon
// reachability nothing here drives; this is also where the real panel reads it from.
const mount = async (modules: readonly WorkspaceModule[] = [], seed?: AgentChanges, history?: AgentHistory): Promise<HTMLElement> => {
    // Empty by default: no packages means every path lands in one unnamed bucket, repo headings only.
    const repos: AgentChanges[`repos`] = [];
    for (const repo of changes.repos) {
        repos.push(repo.repo === `root` ? { ...repo, modules: [...modules] } : repo);
    }
    queryClient.setQueryData(rpcKey(`agents.diff`, { id: AGENT }), seed ?? ({ ...changes, repos } satisfies AgentChanges));
    // History is lazy: the panel only enables it once absorbed work is reported, so it's seeded only for tests about
    // that state, empty otherwise to avoid a permanent loading line.
    if ((seed ?? changes).absorbed > 0) {
        queryClient.setQueryData(rpcKey(`agents.history`, { id: AGENT }), history ?? ({ repos: [], unaccounted: 0 } satisfies AgentHistory));
    }
    const el = document.createElement(`div`);
    document.body.append(el);
    // The review state is created by AgentDetail and shared with the panel in the real page; this host stands in.
    app = createApp({
        setup() {
            const review = useAgentChanges(ref(AGENT));
            // The shell's keystroke dispatcher, which turns the review's registered keys (reviewKeys.ts) into moves.
            useKeybindings();
            return () => h(AgentReviewPanel, { agentId: AGENT, changes: review, streaming: false, writing: false });
        },
    });
    // Icon renders the glyph it's given, since which glyph a mark wears is the link this suite tests.
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();
    await nextTick();
    return el;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    // The reveal-delay test is the only one that fakes them; left on, they would freeze every timer after it.
    jest.useRealTimers();
    // Toggles are app-wide state outliving a mount; reset here so one test can't hand the next a different panel.
    if (showComments.value) {
        toggleShowComments();
    }
    largestFirst.value = false;
    adoptSandboxMode(undefined);
});

// File rows, by container class; substring-matched to sidestep escaping Tailwind's `/`.
const rows = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(`[class*="group/file"]`)];
const rowFor = (el: HTMLElement, path: string): HTMLElement =>
    rows(el).find((row) => row.textContent?.includes(path.slice(path.lastIndexOf(`/`) + 1)))!;
// Rows on screen top to bottom, by filename, the reading a user actually sees.
const NAMES = /session\.test\.ts|session\.ts|config\.ts|logo\.png|README\.md/;
const rowNames = (el: HTMLElement): string[] => rows(el).map((row) => row.textContent?.match(NAMES)?.[0] ?? ``);
// A package heading's fold, told apart from its repo's by the module glyph and from the sweep by its name.
const packageHeading = (el: HTMLElement, name: string): HTMLElement =>
    [...el.querySelectorAll<HTMLElement>(`[class*="group/head"] > button`)].find(
        (button) => button.querySelector(`[data-icon="box"], [data-icon="folder"]`) !== null && button.textContent?.trim().startsWith(name) === true,
    )!;
// The narrowing control's options, in the order offered.
const filters = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(`button`)]
        .map((button) => button.textContent?.trim() ?? ``)
        .filter((label) => /^(All|Conflicts|Code|Tests|Not landed|In history) \d+$/.test(label));
const press = async (el: HTMLElement, label: string): Promise<void> => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!.click();
    await nextTick();
    await nextTick();
};
// A repo or pinned group's heading, by the words it starts with.
const groupHeading = (el: HTMLElement, title: string): HTMLElement =>
    [...el.querySelectorAll<HTMLElement>(`[class*="group/head"] > button`)].find((button) =>
        button.textContent?.trim().toLowerCase().startsWith(title.toLowerCase()),
    )!;
// The diff's own bar: what the open file is, and what it is marked as.
const diffBar = (el: HTMLElement): string => el.querySelector(`section > div`)?.textContent ?? ``;

// An empty list is two opposite facts, and the panel must pick the right sentence: committed-away work reads the
// same as writing nothing, except for `absorbed`.
it(`tells an agent that wrote nothing from one whose work the user has committed`, async () => {
    const wroteNothing = await mount([], { repos: [], absorbed: 0 });
    expect(wroteNothing.textContent).toContain(`hasn't changed any files`);
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();

    // The sentence is a last resort, true only when the carrying commits can't be found; seeded empty here for
    // exactly that.
    const allCommitted = await mount([], { repos: [], absorbed: 3 }, { repos: [], unaccounted: 3 });
    expect(allCommitted.textContent).toContain(`All 3 files this agent wrote are in your workspace's history`);
    expect(allCommitted.textContent).toContain(`nothing of it differs from main`);
    expect(allCommitted.textContent).not.toContain(`hasn't changed any files`);
});

// Committing an agent's work used to empty the whole review at the exact moment a reader came to look at it; the
// panel now reads the same work out of the commit instead, same list and diff.
it(`shows work the user has committed, under the commit that carries it`, async () => {
    const el = await mount(
        [],
        { repos: [], absorbed: 2 },
        {
            repos: [
                {
                    repo: `root`,
                    commits: [
                        {
                            sha: `a3f9c21ddb3f4e0b8a1c2d3e4f5a6b7c8d9e0f1a`,
                            short: `a3f9c21`,
                            subject: `fix: tighten the land anchor`,
                            author: `Radarsu`,
                            // Noon where the test runs, so the card's local date reads Aug 30 in every zone verify-clocks
                            // tries: 10:00 UTC is still Aug 29 at UTC-11 and already Aug 31 at UTC+14.
                            at: new Date(2026, 7, 30, 12).getTime(),
                            changes: [
                                { path: `src/auth/session.ts`, status: `modified`, additions: 12, deletions: 3 },
                                { path: `src/config.ts`, status: `modified`, additions: 2, deletions: 1 },
                            ],
                        },
                    ],
                    modules: [],
                },
            ],
            unaccounted: 0,
        },
    );

    // The commit is named, replacing "somewhere in your history" with a place to actually look: its SHA on the diff
    // toolbar's pill, its subject and size in the card the pill opens.
    expect(el.textContent).toContain(`a3f9c21`);
    el.querySelector<HTMLButtonElement>(`button[aria-expanded]`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`fix: tighten the land anchor`);
    expect(document.body.textContent).toContain(`Radarsu · Aug 30 · 2 files`);
    // And the work itself is on screen as rows, not merely described.
    expect(rowNames(el).toSorted()).toEqual([`config.ts`, `session.ts`]);
    // Panel opens standing in the committed work; `All 0` isn't offered over nothing left to be all of, so with one
    // body of work there's no filter, just a plain count.
    expect(filters(el)).toEqual([]);
    expect(el.textContent?.replace(/\s+/g, ` `)).toContain(`2 files`);
    expect(el.textContent).not.toContain(`hasn't changed any files`);
    // The last-resort sentence is for when commits can't be found; here they were, so it's absent.
    expect(el.textContent).not.toContain(`nothing of it differs from main`);
});

// One commit is named once above the list; several must be told apart on the rows themselves, since the summary
// can't answer for a single file.
// A hands-off sandbox once drew a page of the conversation's documents here instead, so code it had landed by itself read
// as "no recorded documents". The review is one page: the same rows, headings and open diff, whichever way it runs.
it(`draws a hands-off sandbox the same review, before its work lands and after`, async () => {
    const drawn = async (mode: `hands-on` | `hands-off`, seed?: AgentChanges, history?: AgentHistory): Promise<{ rows: string[]; bar: string; text: string }> => {
        adoptSandboxMode(mode);
        const el = await mount(MODULES, seed, history);
        const read = { rows: rowNames(el), bar: diffBar(el), text: el.textContent ?? `` };
        app?.unmount();
        app = undefined;
        document.body.innerHTML = ``;
        queryClient.clear();
        return read;
    };
    const waiting = await drawn(`hands-off`);
    expect(waiting.rows).toHaveLength(5);
    expect(waiting).toEqual(await drawn(`hands-on`));

    const landed: AgentHistory = {
        repos: [
            {
                repo: `root`,
                commits: [
                    {
                        sha: `a3f9c21ddb3f4e0b8a1c2d3e4f5a6b7c8d9e0f1a`,
                        short: `a3f9c21`,
                        subject: `fix: tighten the land anchor`,
                        author: `Radarsu`,
                        at: Date.now(),
                        changes: [{ path: `src/config.ts`, status: `modified`, additions: 2, deletions: 1 }],
                    },
                ],
                modules: [],
            },
        ],
        unaccounted: 0,
    };
    const saved = await drawn(`hands-off`, { repos: [], absorbed: 1 }, landed);
    expect(saved.rows).toEqual([`config.ts`]);
    expect(saved.bar).toContain(`config.ts`);
    expect(saved).toEqual(await drawn(`hands-on`, { repos: [], absorbed: 1 }, landed));
});

it(`stamps each row with its own commit only when the work arrived in more than one`, async () => {
    const commit = (short: string, path: string) => ({
        sha: `${short}0000000000000000000000000000000000`,
        short,
        subject: `took ${path}`,
        author: `Radarsu`,
        at: Date.parse(`2026-08-30T10:00:00Z`),
        changes: [{ path, status: `modified` as const, additions: 1, deletions: 0 }],
    });
    const one = await mount(
        [],
        { repos: [], absorbed: 1 },
        {
            repos: [{ repo: `root`, commits: [commit(`aaaaaaa`, `src/config.ts`)], modules: [] }],
            unaccounted: 0,
        },
    );
    // Named in the summary only, not repeated down the rows, which would cost width for nothing new.
    expect(one.textContent).toContain(`aaaaaaa`);
    expect(rowFor(one, `src/config.ts`).textContent).not.toContain(`aaaaaaa`);
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();

    const two = await mount(
        [],
        { repos: [], absorbed: 2 },
        {
            repos: [{ repo: `root`, commits: [commit(`aaaaaaa`, `src/config.ts`), commit(`bbbbbbb`, `src/auth/session.ts`)], modules: [] }],
            unaccounted: 0,
        },
    );
    expect(rowFor(two, `src/config.ts`).textContent).toContain(`aaaaaaa`);
    expect(rowFor(two, `src/auth/session.ts`).textContent).toContain(`bbbbbbb`);
});

// Absorbed and unattributable at once: content reached main by a road with no commit since; said explicitly so
// the commit list doesn't read as the whole story.
it(`says how much of the work no commit here accounts for`, async () => {
    const el = await mount(
        [],
        { repos: [], absorbed: 3 },
        {
            repos: [
                {
                    repo: `root`,
                    commits: [
                        {
                            sha: `a3f9c21ddb3f4e0b8a1c2d3e4f5a6b7c8d9e0f1a`,
                            short: `a3f9c21`,
                            subject: `fix: tighten the land anchor`,
                            author: `Radarsu`,
                            at: Date.parse(`2026-08-30T10:00:00Z`),
                            changes: [{ path: `src/config.ts`, status: `modified`, additions: 2, deletions: 1 }],
                        },
                    ],
                    modules: [],
                },
            ],
            unaccounted: 2,
        },
    );
    // The note lives in the card the history line opens, drawn over the page rather than inside the panel.
    el.querySelector<HTMLButtonElement>(`button[aria-expanded]`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`2 more files are in your history without a commit here accounting for them`);
});

it(`marks each conflicted row with one glyph, and leaves the rest of the review alone`, async () => {
    const el = await mount();
    // One glyph for every cause: the cause is the hover's, and the width is the name's.
    for (const path of [`src/config.ts`, `assets/logo.png`]) {
        expect(rowFor(el, path).querySelector(`[data-icon="${CONFLICT_ICON}"]`)).not.toBeNull();
        expect(rowFor(el, path).querySelector(`[aria-label="Conflict"]`)).not.toBeNull();
    }
    // Unlanded isn't conflicted: an atomic refusal leaves every row unlanded either way.
    expect(rowFor(el, `src/auth/session.ts`).querySelector(`[data-icon="${CONFLICT_ICON}"]`)).toBeNull();
});

// Spread through the packages by size, the conflicted rows were the hardest ones on the page to find.
it(`pins the conflicted rows above every repo, and opens the first of them`, async () => {
    const el = await mount();
    expect(rowNames(el)).toEqual([`config.ts`, `logo.png`, `session.ts`, `session.test.ts`, `README.md`]);
    expect(groupHeading(el, `Conflicts`).querySelector(`[data-icon="${CONFLICT_ICON}"]`)).not.toBeNull();
    // Pinned out of their repo, so its heading has nothing left to warn about.
    expect(groupHeading(el, `root`).querySelector(`[data-icon="exclamation-triangle"]`)).toBeNull();
    expect(diffBar(el)).toContain(`config.ts`);
    expect(diffBar(el)).toContain(`Conflict`);
});

// Under the Conflicts filter every row is one, so nothing is pinned and the repo heading counts them instead: a
// collapsed group cannot hide one.
it(`counts the conflicts on the repo heading under the Conflicts filter`, async () => {
    const el = await mount();
    await press(el, `Conflicts 2`);
    expect(groupHeading(el, `Conflicts`)).toBeUndefined();
    groupHeading(el, `root`).click();
    await nextTick();
    expect(rowNames(el)).toEqual([]);
    // A warning tag, its glyph in the tone, saying how many.
    const tag = groupHeading(el, `root`).querySelector(`.ui-tag`);
    expect(tag?.textContent?.trim()).toBe(`2`);
    expect(tag?.querySelector(`.ui-icon`)?.classList.contains(`text-warning`)).toBe(true);
});

// The regression: the control used to hide entirely unless the unlanded set was a proper subset, so the one
// state where narrowing thirty files matters most had no control at all.
it(`offers Conflicts first and keeps the control alive when a refusal left nothing landed`, async () => {
    const el = await mount();
    expect(filters(el)).toEqual([`All 5`, `Conflicts 2`, `Code 4`, `Tests 1`]);
});

// A mark every row wears distinguishes nothing. Until a land has actually split the review, "not landed" is true of
// the whole of it — a fact the header's Land button already states once — so the rows and the open file say nothing
// about it, and start saying it the moment part of the work has gone.
it(`points at what is still unlanded only once part of the review has landed`, async () => {
    const dots = (el: HTMLElement): HTMLElement[] => [
        ...el.querySelectorAll<HTMLElement>(`[class*="group/file"] [class*="rounded-full"][class*="bg-warning"]`),
    ];

    const whole = await mount();
    expect(dots(whole)).toHaveLength(0);
    expect(whole.textContent).not.toContain(`Not landed`);

    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();

    // The docs repo landed, the rest did not: now the remainder is a subset worth marking.
    const split: AgentChanges = {
        ...changes,
        repos: changes.repos.map((repo) =>
            repo.repo === `docs` ? { ...repo, changes: repo.changes.map((change) => ({ ...change, landed: true })) } : repo,
        ),
    };
    const mixed = await mount([], split);
    // The two unlanded rows that aren't conflicted; a conflicted row wears its glyph instead, the sharper fact.
    expect(dots(mixed)).toHaveLength(2);
    // Opened, one of them carries the same mark onto the diff's own bar.
    rowFor(mixed, `src/auth/session.ts`).querySelector(`button`)!.click();
    await nextTick();
    expect(diffBar(mixed)).toContain(`Not landed`);
    expect(filters(mixed)).toContain(`Not landed 4`);
});

it(`narrows to exactly the conflicted files`, async () => {
    const el = await mount();
    await press(el, `Conflicts 2`);
    expect(rows(el).map((row) => row.textContent?.match(/config\.ts|logo\.png|session\.ts|README\.md/)?.[0])).toEqual([`config.ts`, `logo.png`]);
});

// An agent's new package exists only in its worktree, so grouping by the workspace-wide read put its files in the
// unnamed bucket. Groups by the agent's own diff instead; the workspace read is seeded to disagree and ignored.
it(`groups by the packages of the agent's own tree, not the workspace's`, async () => {
    queryClient.setQueryData(modulesKey(), { repos: [{ repo: `root`, modules: [] }] });
    const el = await mount(MODULES);
    const heading = packageHeading(el, `@shop/auth`);
    expect(heading.querySelector(`[data-icon="box"]`)).not.toBeNull();
    // Named above, so rows under it are bare filenames, not repeated `src/auth/` prefixes.
    expect(rowFor(el, `src/auth/session.ts`).textContent).not.toContain(`src/auth`);
});

// Folding a package: before this, the only fold available was the whole repo, which in a monorepo is the entire
// review. Pins what disappears, what must not, and that the keyboard can't walk back into a fold.
it(`folds one package's rows away and leaves the rest of the review standing`, async () => {
    const el = await mount(MODULES);
    expect(rowNames(el)).toEqual([`config.ts`, `logo.png`, `session.ts`, `session.test.ts`, `README.md`]);
    packageHeading(el, `@shop/auth`).click();
    await nextTick();
    expect(rowNames(el)).toEqual([`config.ts`, `logo.png`, `README.md`]);
    // Same control both ways: a fold with no way back is a file hidden for good.
    packageHeading(el, `@shop/auth`).click();
    await nextTick();
    expect(rowNames(el)).toEqual([`config.ts`, `logo.png`, `session.ts`, `session.test.ts`, `README.md`]);
});

it(`keeps a folded package saying how big it is`, async () => {
    const el = await mount(MODULES);
    packageHeading(el, `@shop/auth`).click();
    await nextTick();
    // What a folded heading's size means: the reading its rows were drawing (code-only, already counted by the
    // daemon), not a pending recount.
    expect(packageHeading(el, `@shop/auth`).textContent).toContain(`+9`);
    expect(packageHeading(el, `@shop/auth`).querySelector(`.opacity-50`)).toBeNull();

    // With comments shown the same heading totals git's own counts instead.
    toggleShowComments();
    await nextTick();
    expect(packageHeading(el, `@shop/auth`).textContent).toContain(`+20`);
});

it(`steps past a folded package instead of landing inside it`, async () => {
    const el = await mount(MODULES);
    rowFor(el, `src/auth/session.ts`).querySelector(`button`)!.click();
    await nextTick();
    packageHeading(el, `@shop/auth`).click();
    await nextTick();
    // Folding means "give back the space", not "close the open file": the diff stays on session.ts.
    expect(diffBar(el)).toContain(`session.ts`);
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `j` }));
    await nextTick();
    await nextTick();
    // A row still on screen, not the folded package's second file.
    expect(diffBar(el)).toContain(`config.ts`);
});

// Every number a row shows arrives already counted with the list (git/code-counts.ts), so size order is ordering
// on something final rather than re-derived per fetch, which used to re-sort the list under a just-picked row.
it(`orders on the code-only reading the rows are showing, and holds it through a click`, async () => {
    largestFirst.value = true;
    const el = await mount();
    // Git would rank session.ts first; the reading the badges draw puts it below the file it dwarfs. The conflicts
    // stay pinned above every repo whatever their size.
    const order = [`config.ts`, `logo.png`, `session.test.ts`, `session.ts`, `README.md`];
    expect(rowNames(el)).toEqual(order);
    expect(rowFor(el, `src/auth/session.ts`).textContent).toContain(`+1`);

    rowFor(el, `src/config.ts`).querySelector(`button`)!.click();
    await nextTick();
    expect(rowNames(el)).toEqual(order);
    expect(rowFor(el, `src/auth/session.ts`).textContent).toContain(`+1`);
});

// The bar no longer lists paths; its Show narrows the list to them and opens the first.
it(`narrows to the conflicts from the bar's Show, and opens one`, async () => {
    const el = await mount();
    rowFor(el, `src/auth/session.ts`).querySelector(`button`)!.click();
    await nextTick();
    await press(el, `Show`);
    expect(rowNames(el)).toEqual([`config.ts`, `logo.png`]);
    expect(diffBar(el)).toContain(`config.ts`);
    expect(diffBar(el)).toContain(`Conflict`);
});

// An empty review that answers from refs instead of a daemon: which read state the panel is in is the whole subject
// of the two tests below, and useAgentChanges' own query is gated on a daemon this suite doesn't run.
const reading = (state: { fetching: boolean; loaded: boolean }): ReturnType<typeof useAgentChanges> =>
    ({
        repos: ref([]),
        modulesOf: () => [],
        files: ref([]),
        count: ref(0),
        absorbed: ref(0),
        pending: ref([]),
        blocked: ref([]),
        additions: ref(0),
        deletions: ref(0),
        codeStat: ref({ files: 0, additions: 0, deletions: 0 }),
        testStat: ref({ files: 0, additions: 0, deletions: 0 }),
        fetching: ref(state.fetching),
        loaded: ref(
            state.loaded
                ? { state: `ready`, data: { repos: [], absorbed: 0 }, refreshing: state.fetching, refreshError: undefined }
                : { state: `waiting`, since: Date.now(), retry: undefined },
        ),
        error: ref(undefined),
        refresh: jest.fn(),
        fileDiff: jest.fn(),
        marks: ref(new Map<string, string>()),
        viewed: ref(new Set<string>()),
        changed: ref(new Set<string>()),
        viewedCount: ref(0),
        setViewed: jest.fn(),
        land: jest.fn(),
        setAutoLand: jest.fn(),
        askResolve: jest.fn(),
        fixConflicts: jest.fn(),
        cancelFix: jest.fn(),
        fixQueued: ref(false),
        fixable: ref(0),
        discard: jest.fn(),
        includeScratch: jest.fn(),
        deleteScratch: jest.fn(),
        copyIgnored: jest.fn(),
        archive: jest.fn(),
        conflicts: ref(undefined),
        resolving: ref(undefined),
        // Every checkout on its own branch, the state these readings are about.
        elsewhere: ref([]),
        scratch: ref([]),
        ignored: ref([]),
        review: ref(undefined),
        asked: ref(false),
        actionBusy: ref(false),
        actionError: ref(undefined),
    }) as unknown as ReturnType<typeof useAgentChanges>;

const mountReading = async (state: { fetching: boolean; loaded: boolean }): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const review = reading(state);
    app = createApp({ setup: () => () => h(AgentReviewPanel, { agentId: AGENT, changes: review, streaming: false, writing: false }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();
    return el;
};

// The first read used to be a line of text where the review was about to be, then a replay of whatever review was
// seen last (another agent's files, another agent's diff). Pinned here: the wait keeps the branch even before it is old
// enough to be drawn (so the empty state, which says the opposite, can never flash), and once drawn it is the review's
// own two columns with one line in them, never rows guessed for this agent.
it(`holds the review's frame through its first read, with one line and no guessed rows`, async () => {
    jest.useFakeTimers();
    const el = await mountReading({ fetching: true, loaded: false });

    // Below the reveal delay an answer still reads as immediate, so nothing is drawn — least of all the sentence for
    // an agent that changed nothing, which is the opposite of what is on its way.
    expect(el.querySelector(`[role="status"]`)).toBeNull();
    expect(el.textContent).not.toContain(`hasn't changed any files`);

    jest.advanceTimersByTime(REVEAL_DELAY_MS);
    await nextTick();

    // One status region for the whole wait, said in words where the first row will land.
    const status = el.querySelector(`[role="status"]`)!;
    expect(status.getAttribute(`aria-busy`)).toBe(`true`);
    expect(status.textContent).toContain(`Reading this agent's changes…`);
    expect(el.querySelectorAll(`[role="status"]`)).toHaveLength(1);
    expect(el.querySelector(`.skeleton`)).toBeNull();
    // The list and the diff beside it: both halves of what the answer lands in, at the widths it will land at.
    expect(el.querySelector(`aside`)).not.toBeNull();
    expect(el.querySelector(`section`)).not.toBeNull();
    expect(el.textContent).not.toContain(`hasn't changed any files`);
});

// The next read is not another first read. The workspace watcher invalidates every agent diff beside the review it
// refreshes, about once a second while anything writes into /work, so a wait redrawn over an answer already on
// screen would take the reader's place away at that cadence for as long as the writes lasted.
it(`keeps an answer on screen while the daemon is asked again`, async () => {
    const el = await mountReading({ fetching: true, loaded: true });

    expect(el.textContent).toContain(`hasn't changed any files`);
    expect(el.textContent).not.toContain(`Reading this agent's changes…`);
    expect(el.querySelector(`[role="status"]`)).toBeNull();
});

// The rows this panel lists are read off a BRANCH. When the conversation left work on a checkout standing somewhere
// else and could not copy it over, no land reaches it, and no row can show it: a repository whose branch holds nothing
// produces no row at all. Said here as what it means, the branches left to the hover.
it(`says when work the conversation left elsewhere won't land, and nothing about copies that were carried`, async () => {
    const review = reading({ fetching: false, loaded: true });
    (review.elsewhere as unknown as Ref<{ repo: string; branch?: string; carried?: boolean }[]>).value = [
        { repo: `registry`, branch: `ci/extension-admission` },
        { repo: `intent` },
        { repo: `site`, branch: `docs/tidy`, carried: true },
    ];
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ setup: () => () => h(AgentReviewPanel, { agentId: AGENT, changes: review, streaming: false, writing: false }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();

    expect(el.textContent).toContain(`Work in registry, intent isn't on the agent's branch, so it won't land.`);
    expect(el.textContent).not.toContain(`site`);
    expect(el.textContent).toContain(`Ask the agent`);
    // The git of it is the hover's, not the line's.
    expect(el.textContent).not.toContain(`ci/extension-admission`);
});

// Files a turn wrote where its copy carries no repository are on no branch, and no row can show them: the review used to
// read as an agent that wrote nothing. Said as what it means, why each folder is outside left to the hover.
it(`says how many files were written outside the conversation's checkout, and where`, async () => {
    const review = reading({ fetching: false, loaded: true });
    review.review.value = { repos: [], absorbed: 0, outside: [{ repo: `urzednik`, reason: `unborn`, files: 118 }] };
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ setup: () => () => h(AgentReviewPanel, { agentId: AGENT, changes: review, streaming: false, writing: false }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();

    expect(el.textContent).toContain(`118 files in urzednik are outside this conversation's checkout, so they won't land.`);
    // Why is the hover's, not the line's.
    expect(el.textContent).not.toContain(`No commit yet`);
});

// Agents install freely in their own copy, so the review is where a person sees what the project takes on: one line
// per manifest that gained a name, labelled the way the rows are, and nothing at all when none did.
it(`names the dependencies the work adds, per manifest, and says nothing when it adds none`, async () => {
    const quiet = await mount();
    expect(quiet.textContent).not.toContain(`Adds `);

    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();

    const [root, docs] = changes.repos;
    const adding: AgentChanges = {
        ...changes,
        repos: [
            { ...root!, addedDependencies: [{ path: `video/package.json`, added: [`@remotion/cli`, `react`, `remotion`] }] },
            // Another repo's manifest is named from the workspace; `react` again counts once in the heading.
            { ...docs!, addedDependencies: [{ path: `package.json`, added: [`react`] }] },
        ],
    };
    const el = await mount([], adding);

    expect(el.textContent).toContain(`Adds @remotion/cli, react, remotion to video/package.json`);
    expect(el.textContent).toContain(`Adds react to docs/package.json`);
});

// A dependency taken on across a monorepo (typescript into every package.json) used to draw a line per manifest, ninety
// of them, pushing the file list and its diff off the screen. Past a few it is one line naming each dependency once,
// most widespread first, which opens onto where each one goes.
it(`folds a dependency added across many manifests into one line that opens onto where it goes`, async () => {
    const [root, ...rest] = changes.repos;
    const packages = [`a`, `b`, `c`, `d`, `e`];
    const adding: AgentChanges = {
        ...changes,
        repos: [
            {
                ...root!,
                addedDependencies: packages.map((name) => ({
                    path: `packages/${name}/package.json`,
                    added: name === `c` ? [`@typescript/native-preview`, `typescript`] : [`typescript`],
                })),
            },
            ...rest,
        ],
    };
    const el = await mount([], adding);

    expect(el.textContent).toContain(`Adds typescript, @typescript/native-preview to 5 manifests`);
    expect(el.textContent).not.toContain(`packages/a/package.json`);

    const toggle = el.querySelector<HTMLButtonElement>(`button[aria-expanded]`)!;
    expect(toggle.getAttribute(`aria-expanded`)).toBe(`false`);
    toggle.click();
    await nextTick();

    expect(toggle.getAttribute(`aria-expanded`)).toBe(`true`);
    expect(el.textContent).toContain(`typescript5 manifests`);
    expect(el.textContent).toContain(`@typescript/native-preview1 manifest`);
    for (const name of packages) {
        expect(el.textContent).toContain(`packages/${name}/package.json`);
    }
});
