import "@intentic/testing/dom";
import type { AgentChanges, AgentHistory } from "@intentic/sandbox-contract/schemas/git/git";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick, ref } from "vue";
import { useAgentChanges } from "./useAgentChanges";
import { useKeybindings } from "../../../workbench/commands/useKeybindings";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import { modulesKey } from "../../workspace/health/useModules";
import { router } from "../../../router";
import { IconStub } from "@intentic/ui/testing";
import { REVEAL_DELAY_MS } from "@intentic/ui/loading-reveal";

// The review as a whole: which files its list holds, in what order and under which heading, and what it says when there
// are none, over the real composable reading the query cache. Only the two viewers inside the diff are stand-ins.

globalThis.Element.prototype.scrollIntoView ??= (): void => {};
jest.doMock("../../workspace/viewers/DiffView.vue", () => ({ default: { render: () => null } }));
jest.doMock("../../workspace/viewers/BinaryDiffView.vue", () => ({ default: { render: () => null } }));
const { default: AgentReviewPanel } = await import("./AgentReviewPanel.vue");

const AGENT = `a1`;
const file = (path: string, landed = false) => ({ path, status: `modified` as const, additions: 10, deletions: 1, code: { additions: 4, deletions: 1 }, landed });
// A refused land as the daemon reports it: nothing landed (atomic), two of five files blocked. The agent's own package
// layout ships with the diff: a new package exists only in its worktree.
const changes: AgentChanges = {
    absorbed: 0,
    repos: [
        {
            repo: `root`,
            branch: `agent/a1`,
            changes: [file(`src/auth/session.ts`), file(`src/auth/session.test.ts`), file(`src/config.ts`), file(`assets/logo.png`)],
            modules: [{ dir: `src/auth`, name: `@shop/auth` }],
        },
        { repo: `docs`, branch: `agent/a1`, changes: [file(`README.md`)], modules: [] },
    ],
    conflicts: [
        { repo: `root`, clean: 2, paths: [{ path: `src/config.ts`, reason: `workspace` }, { path: `assets/logo.png`, reason: `binary` }] },
    ],
};

let app: App | undefined;

const mount = async (seed?: AgentChanges, history?: AgentHistory): Promise<HTMLElement> => {
    if (seed !== undefined) {
        queryClient.setQueryData(rpcKey(`agents.diff`, { id: AGENT }), seed);
    }
    if (history !== undefined) {
        queryClient.setQueryData(rpcKey(`agents.history`, { id: AGENT }), history);
    }
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        setup() {
            const review = useAgentChanges(ref(AGENT));
            // The shell's keystroke dispatcher, which turns the review's registered keys (reviewKeys.ts) into moves.
            useKeybindings();
            return () => h(AgentReviewPanel, { agentId: AGENT, changes: review, streaming: false, writing: false });
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await settle();
    return el;
};
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};
const unmount = (): void => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
};

afterEach(() => {
    unmount();
    jest.useRealTimers();
});

const rows = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(`[class*="group/file"]`)];
// The files on screen, top to bottom.
const listed = (el: HTMLElement): string[] => rows(el).map((row) => row.textContent?.match(/session\.test\.ts|session\.ts|config\.ts|logo\.png|README\.md|main\.ts/)?.[0] ?? ``);
const heading = (el: HTMLElement, name: string): HTMLElement =>
    [...el.querySelectorAll<HTMLElement>(`[class*="group/head"] > button`)].find((button) => button.textContent?.trim().startsWith(name))!;
const filters = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``).filter((label) => /^(All|Conflicts|Code|Tests|Not applied|In history) \d+$/.test(label));
const press = async (button: HTMLElement): Promise<void> => {
    button.click();
    await settle();
};
const labelled = (el: HTMLElement, label: string): HTMLElement => [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!;
// The diff's own bar: the open file, and what it is marked as.
const diffBar = (el: HTMLElement): string => el.querySelector(`section > div`)?.textContent ?? ``;

// An empty list is opposite facts: nothing written, everything committed already, or not read yet. The last must never
// flash as the first.
it(`tells an agent that wrote nothing from one whose work was committed, and from one still being read`, async () => {
    const NOTHING = `hasn't changed any files`;
    expect((await mount({ repos: [], absorbed: 0 })).textContent).toContain(NOTHING);
    unmount();
    const committed = await mount({ repos: [], absorbed: 3 }, { repos: [], unaccounted: 3 });
    expect(committed.textContent).toContain(`All 3 files this agent wrote are in your workspace's history`);
    expect(committed.textContent).not.toContain(NOTHING);
    unmount();

    jest.useFakeTimers();
    const reading = await mount();
    expect(reading.textContent).not.toContain(NOTHING);
    jest.advanceTimersByTime(REVEAL_DELAY_MS);
    await nextTick();
    expect(reading.querySelector(`[role="status"]`)?.textContent).toContain(`Reading this agent's changes…`);
    expect(reading.textContent).not.toContain(NOTHING);
});

// Committing an agent's work used to empty the review at the moment a reader came to look at it.
it(`shows committed work under the commits that carry it, and says how much no commit accounts for`, async () => {
    const commit = (short: string, path: string) => ({
        sha: short.padEnd(40, `0`),
        short,
        subject: `took ${path}`,
        author: `Someone`,
        at: Date.parse(`2026-08-30T10:00:00Z`),
        changes: [{ path, status: `modified` as const, additions: 1, deletions: 0 }],
    });
    const el = await mount(
        { repos: [], absorbed: 4 },
        { repos: [{ repo: `root`, commits: [commit(`aaaaaaa`, `src/config.ts`), commit(`bbbbbbb`, `src/auth/session.ts`)], modules: [] }], unaccounted: 2 },
    );
    expect(rows(el).map((row) => row.textContent?.match(/(config|session)\.ts.*([ab]{7})/)?.slice(1))).toEqual([[`config`, `aaaaaaa`], [`session`, `bbbbbbb`]]);
    await press(el.querySelector<HTMLElement>(`button[aria-expanded]`)!);
    expect(document.body.textContent).toContain(`2 more files are in your history without a commit here`);
});

it(`pins the conflicted files above every repo and opens the first, and narrows to them from the bar or the filter`, async () => {
    const el = await mount(changes);
    expect(listed(el)).toEqual([`config.ts`, `logo.png`, `session.ts`, `session.test.ts`, `README.md`]);
    expect(diffBar(el)).toMatch(/config\.ts.*Conflict/);
    // Offered though a refusal lands nothing, which is when narrowing matters most.
    expect(filters(el)).toEqual([`All 5`, `Conflicts 2`, `Code 4`, `Tests 1`]);

    await press(rows(el)[2]!.querySelector(`button`)!);
    expect(diffBar(el)).toContain(`session.ts`);
    await press(labelled(el, `Show`));
    expect(listed(el)).toEqual([`config.ts`, `logo.png`]);
    expect(diffBar(el)).toContain(`config.ts`);
    // Every row is a conflict now, so nothing is pinned: a folded repo says how many it holds.
    await press(heading(el, `root`));
    expect(listed(el)).toEqual([]);
    expect(heading(el, `root`).querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`2`);
});

// A mark every row wears distinguishes nothing, and the header's Land button already says it for the whole review.
it(`points at what is still unlanded only once part of the review has landed`, async () => {
    expect((await mount(changes)).textContent).not.toContain(`Not applied`);
    unmount();
    const [root, docs] = changes.repos;
    const el = await mount({ ...changes, conflicts: undefined, repos: [root!, { ...docs!, changes: [file(`README.md`, true)] }] });
    expect(filters(el)).toContain(`Not applied 4`);
    expect(diffBar(el)).toContain(`Not applied`);
});

it(`groups by the packages of the agent's own tree, and folds one without losing its size or the open file`, async () => {
    // The workspace's own layout does not have the package yet, and is not asked.
    queryClient.setQueryData(modulesKey(), { repos: [{ repo: `root`, modules: [] }] });
    const [root, docs] = changes.repos;
    const el = await mount({ ...changes, repos: [{ ...root!, changes: [...root!.changes, file(`src/main.ts`)] }, docs!] });
    await press(rows(el)[2]!.querySelector(`button`)!);
    await press(heading(el, `@shop/auth`));
    expect(listed(el)).toEqual([`config.ts`, `logo.png`, `main.ts`, `README.md`]);
    expect(heading(el, `@shop/auth`).textContent).toContain(`+8`);
    // Folding gives back the space, not the file, and the keyboard steps to a row still on screen.
    expect(diffBar(el)).toContain(`session.ts`);
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `j` }));
    await settle();
    expect(diffBar(el)).toContain(`config.ts`);
    await press(heading(el, `@shop/auth`));
    expect(listed(el)).toHaveLength(6);
});

// One package under one repository said the same count, totals and tick twice, a row apart.
it(`names a repository's only package on the repository's own row`, async () => {
    const el = await mount(changes);
    expect(heading(el, `@shop/auth`)).toBeUndefined();
    expect(heading(el, `root`).textContent).toContain(`@shop/auth`);
});

// Work on a branch of its own, or written where the copy carries no repository, produces no row: unsaid, the review
// reads as an agent that wrote less than it did.
it(`says which work no land carries, and nothing about copies that were carried`, async () => {
    const el = await mount({
        repos: [],
        absorbed: 0,
        elsewhere: [{ repo: `registry`, branch: `ci/extension` }, { repo: `intent` }, { repo: `site`, branch: `docs/tidy`, carried: true }],
        outside: [{ repo: `office`, reason: `unborn`, files: 118 }],
    });
    expect(el.textContent).toContain(`Work in registry, intent isn't on the agent's branch, so it won't be applied.`);
    expect(el.textContent).toContain(`118 files in office are outside this conversation's checkout, so they won't be applied.`);
});

// The header says the board card's number (change-modules.ts), so a rebuilt bundle is in the list and not in the total.
it(`leaves a built file's lines out of the review's total, and lists the file`, async () => {
    const built = { path: `dist/server.js`, status: `modified` as const, additions: 16_635, deletions: 15_330, landed: false };
    const el = await mount({ ...changes, repos: [...changes.repos, { repo: `issues`, branch: `agent/a1`, changes: [built], modules: [] }] });
    expect(rows(el).some((row) => row.textContent?.includes(`server.js`) === true && row.textContent.includes(`16635`))).toBe(true);
    const total = [...el.querySelectorAll(`span`)].find((span) => span.textContent?.trim().endsWith(`0/6`) === true);
    expect(total?.textContent).toContain(`+50`);
    expect(total?.textContent).toContain(`−5`);
});
